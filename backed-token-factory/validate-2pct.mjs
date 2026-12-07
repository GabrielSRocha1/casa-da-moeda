// Validação on-chain do modelo 2% (vault do verum_protocol) em devnet.
// Cria USDC de teste, inicializa o pool (cunha 100% + queima authority),
// faz buy + sell e confere as taxas caindo nas 3 carteiras (Casa 1% + 0,6% + 0,4%).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, ComputeBudgetProgram } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, createMint, mintTo,
} from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet, BN } = require('@coral-xyz/anchor');

const RPC = process.env.RPC;
const WALLET_PATH = process.env.WALLET;
const IDL_PATH = new URL('./target/idl/verum_protocol.json', import.meta.url);
const loadKp = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));
const opts = { commitment: 'confirmed' };
const log = (...a) => console.log(...a);
const usd = (n) => (Number(n) / 1e6).toFixed(6);

let failures = 0;
function check(label, got, want) {
  const ok = got === want;
  if (!ok) failures++;
  log(`   ${ok ? 'PASS' : 'FALHOU'}  ${label}: got=${got} want=${want}`);
}

(async () => {
  const conn = new Connection(RPC, 'confirmed');
  const payer = loadKp(WALLET_PATH);
  const provider = new AnchorProvider(conn, new Wallet(payer), opts);
  const program = new Program(JSON.parse(readFileSync(IDL_PATH, 'utf8')), provider);
  const pid = program.programId;
  const me = payer.publicKey;
  const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, pid)[0];
  const B = (s) => Buffer.from(s);
  log('Program:', pid.toBase58(), '| wallet:', me.toBase58());

  // 1) USDC de teste (6 casas), mint 1.000.000 p/ a carteira (comprador)
  log('\n[1] cria USDC de teste + funding...');
  const usdc = await createMint(conn, payer, me, null, 6, undefined, opts, TOKEN_PROGRAM_ID);
  const myUsdc = (await getOrCreateAssociatedTokenAccount(conn, payer, usdc, me, false, 'confirmed', undefined, TOKEN_PROGRAM_ID)).address;
  await mintTo(conn, payer, usdc, myUsdc, me, 1_000_000_000000n, [], opts, TOKEN_PROGRAM_ID);
  log('   USDC:', usdc.toBase58());

  // 2) 3 carteiras de taxa DISTINTAS do comprador: Casa (1% fixo), taxa1 (60 bps), taxa2 (40 bps)
  const casaW = Keypair.generate().publicKey;
  const walletA = Keypair.generate().publicKey;
  const walletB = Keypair.generate().publicKey;
  const casaAta = (await getOrCreateAssociatedTokenAccount(conn, payer, usdc, casaW, false, 'confirmed', undefined, TOKEN_PROGRAM_ID)).address;
  const fee1Ata = (await getOrCreateAssociatedTokenAccount(conn, payer, usdc, walletA, false, 'confirmed', undefined, TOKEN_PROGRAM_ID)).address;
  const fee2Ata = (await getOrCreateAssociatedTokenAccount(conn, payer, usdc, walletB, false, 'confirmed', undefined, TOKEN_PROGRAM_ID)).address;
  log('   casa=' + casaW.toBase58() + ' (100 bps)');
  log('   taxa1=' + walletA.toBase58() + ' (60 bps)  taxa2=' + walletB.toBase58() + ' (40 bps)');

  // 3) vault_initialize_pool — cunha 100% no estoque + queima a mint authority
  const tokKp = Keypair.generate();
  const tok = tokKp.publicKey;
  const pool = pda([B('mf_pool'), tok.toBuffer()]);
  const tokVault = pda([B('token_vault'), pool.toBuffer()]);
  const quoteVault = pda([B('quote_vault'), pool.toBuffer()]);
  log('\n[2] vault_initialize_pool  token=' + tok.toBase58());
  {
    const sig = await program.methods.vaultInitializePool({
      tokenDecimals: 6,
      maxSupply: new BN('1000000000000'),   // 1.000.000 tokens
      initialPrice: new BN('1000000000000'), // US$0,001/token  (1000 atomic × 1e9)
      casaRecipient: casaW, feeRecipient1: walletA, feeBps1: 60, feeRecipient2: walletB, feeBps2: 40,
    }).accountsStrict({
      authority: me, pool, tokenMint: tok, quoteMint: usdc, tokenVault: tokVault, quoteVault,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
    }).signers([tokKp]).rpc(opts);
    log('   OK:', sig);
  }
  const sup = await conn.getTokenSupply(tok);
  const inv = await conn.getTokenAccountBalance(tokVault);
  const mintInfo = await conn.getParsedAccountInfo(tok);
  const mAuth = mintInfo.value?.data?.parsed?.info?.mintAuthority ?? null;
  log('   supply=' + sup.value.uiAmountString + ' | estoque cofre=' + inv.value.uiAmountString + ' | mintAuthority=' + mAuth);
  check('supply == maxSupply (pré-cunhado)', sup.value.amount, '1000000000000');
  check('estoque == 100% no cofre', inv.value.amount, '1000000000000');
  check('mint authority queimada (null)', mAuth, null);

  const buyerTok = getAssociatedTokenAddressSync(tok, me, false, TOKEN_PROGRAM_ID);
  const bal = async (a) => BigInt((await conn.getTokenAccountBalance(a)).value.amount);
  const snap = async () => ({ casa: await bal(casaAta), f1: await bal(fee1Ata), f2: await bal(fee2Ata) });

  // 4) BUY 100 USDC  → fee 2% = 2 USDC (casa 1,0 / taxa1 0,6 / taxa2 0,4); net 98 → 98.000 tokens
  log('\n[3] buy 100 USDC...');
  const b0 = await snap();
  {
    const sig = await program.methods.buy(new BN('100000000'), new BN('0')).accountsStrict({
      buyer: me, pool, tokenMint: tok, quoteMint: usdc, tokenVault: tokVault, quoteVault,
      buyerQuoteAccount: myUsdc, buyerTokenAccount: buyerTok,
      casaQuoteAccount: casaAta, feeAccount1: fee1Ata, feeAccount2: fee2Ata,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })]).rpc(opts);
    log('   OK:', sig);
  }
  const b1 = await snap();
  const tokRecv = await bal(buyerTok);
  log('   tokens recebidos:', usd(tokRecv), '| casa +' + usd(b1.casa - b0.casa) + ' taxa1 +' + usd(b1.f1 - b0.f1) + ' taxa2 +' + usd(b1.f2 - b0.f2) + ' USDC');
  check('buy: casa +1,0 USDC', (b1.casa - b0.casa).toString(), '1000000');
  check('buy: taxa1 +0,6 USDC', (b1.f1 - b0.f1).toString(), '600000');
  check('buy: taxa2 +0,4 USDC', (b1.f2 - b0.f2).toString(), '400000');
  check('buy: tokens recebidos = 98.000', tokRecv.toString(), '98000000000');

  // 5) SELL 50.000 tokens  → gross 50 USDC, fee 2% = 1 USDC (casa 0,5 / taxa1 0,3 / taxa2 0,2)
  log('\n[4] sell 50.000 tokens...');
  const s0 = await snap();
  {
    const sig = await program.methods.sell(new BN('50000000000'), new BN('0')).accountsStrict({
      seller: me, pool, tokenMint: tok, quoteMint: usdc, tokenVault: tokVault, quoteVault,
      sellerTokenAccount: buyerTok, sellerQuoteAccount: myUsdc,
      casaQuoteAccount: casaAta, feeAccount1: fee1Ata, feeAccount2: fee2Ata,
      tokenProgram: TOKEN_PROGRAM_ID,
    }).preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })]).rpc(opts);
    log('   OK:', sig);
  }
  const s1 = await snap();
  log('   casa +' + usd(s1.casa - s0.casa) + ' taxa1 +' + usd(s1.f1 - s0.f1) + ' taxa2 +' + usd(s1.f2 - s0.f2) + ' USDC');
  check('sell: casa +0,5 USDC', (s1.casa - s0.casa).toString(), '500000');
  check('sell: taxa1 +0,3 USDC', (s1.f1 - s0.f1).toString(), '300000');
  check('sell: taxa2 +0,2 USDC', (s1.f2 - s0.f2).toString(), '200000');

  log('\n=========================================');
  log(failures === 0 ? '>>> VALIDAÇÃO PASSOU (todas as taxas corretas on-chain)' : `>>> ${failures} checagem(ns) FALHARAM`);
  log('token de teste:', tok.toBase58());
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL:', e.message); if (e.logs) console.error(e.logs.slice(-15).join('\n')); process.exit(1); });
