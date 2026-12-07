// Smoke passo 4: cofre (vault_initialize_pool/buy/sell) + self-CPI (issuer_create_backed_token).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, ComputeBudgetProgram } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo,
} from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet, BN } = require('@coral-xyz/anchor');

const RPC = 'https://api.devnet.solana.com';
const IDL_PATH = new URL('./src/modules/factory/idl/verum_protocol.json', import.meta.url);
const WALLET_PATH = process.env.WALLET;
// mintA que foi gravado nas configs (init_config/issuer_initialize_config) no passo 1-2:
const MINTA = new PublicKey(process.env.MINTA || '2hsX94MWJwrC7H5e45JFzz8sEJDGcDhQcmTSFbHBGNpQ');
const loadKp = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));
const log = (...a) => console.log(...a);
const opts = { commitment: 'confirmed' };

(async () => {
  const conn = new Connection(RPC, 'confirmed');
  const payer = loadKp(WALLET_PATH);
  const provider = new AnchorProvider(conn, new Wallet(payer), opts);
  const program = new Program(JSON.parse(readFileSync(IDL_PATH, 'utf8')), provider);
  const pid = program.programId;
  const me = payer.publicKey;
  log('Program:', pid.toBase58(), '| wallet:', me.toBase58(), '| quote(MINTA):', MINTA.toBase58());

  const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, pid)[0];
  const B = (s) => Buffer.from(s);

  // Garante saldo de quote (MINTA) na carteira (sou a mint authority do MINTA criado no passo 1).
  log('\n[setup] mint 1.000.000 MINTA p/ a carteira...');
  const myQuoteAta = (await getOrCreateAssociatedTokenAccount(conn, payer, MINTA, me, false, 'confirmed', undefined, TOKEN_PROGRAM_ID)).address;
  try { await mintTo(conn, payer, MINTA, myQuoteAta, payer, 1_000_000_000000n); log('   quote ATA:', myQuoteAta.toBase58()); }
  catch (e) { log('   (mint falhou, talvez sem authority):', e.message); }

  // ===================== COFRE =====================
  log('\n===== COFRE (vault) =====');
  const tokKp = Keypair.generate();
  const tok = tokKp.publicKey;
  const poolV = pda([B('mf_pool'), tok.toBuffer()]);
  const tokVault = pda([B('token_vault'), poolV.toBuffer()]);
  const quoteVault = pda([B('quote_vault'), poolV.toBuffer()]);
  const buyerTok = getAssociatedTokenAddressSync(tok, me, false, TOKEN_PROGRAM_ID);

  try {
    log('[4.1] vault_initialize_pool token=', tok.toBase58());
    const sig = await program.methods.vaultInitializePool({
      tokenDecimals: 6, maxSupply: new BN('1000000000000'),
      initialPrice: new BN('1000000000000'), buyFeeBps: 0, sellFeeBps: 0, feeMode: 0, casaRecipient: me,
    }).accountsStrict({
      authority: me, pool: poolV, tokenMint: tok, quoteMint: MINTA,
      tokenVault: tokVault, quoteVault: quoteVault,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
    }).signers([tokKp]).rpc(opts);
    log('   OK:', sig);
  } catch (e) { log('   FALHOU 4.1:', e.message); if (e.logs) log(e.logs.slice(-12).join('\n')); }

  try {
    log('[4.2] buy (100 MINTA)...');
    const sig = await program.methods.buy(new BN('100000000'), new BN(0)).accountsStrict({
      buyer: me, pool: poolV, tokenMint: tok, quoteMint: MINTA, tokenVault: tokVault, quoteVault: quoteVault,
      buyerQuoteAccount: myQuoteAta, buyerTokenAccount: buyerTok, casaQuoteAccount: myQuoteAta,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(opts);
    const bal = await conn.getTokenAccountBalance(buyerTok);
    log('   OK:', sig, '| recebi tokens:', bal.value.uiAmountString);
  } catch (e) { log('   FALHOU 4.2:', e.message); if (e.logs) log(e.logs.slice(-12).join('\n')); }

  try {
    log('[4.3] sell (50 tokens de volta)...');
    const sig = await program.methods.sell(new BN('50000000'), new BN(0)).accountsStrict({
      seller: me, pool: poolV, tokenMint: tok, quoteMint: MINTA, tokenVault: tokVault, quoteVault: quoteVault,
      sellerTokenAccount: buyerTok, sellerQuoteAccount: myQuoteAta, casaQuoteAccount: myQuoteAta,
      tokenProgram: TOKEN_PROGRAM_ID,
    }).rpc(opts);
    log('   OK:', sig);
  } catch (e) { log('   FALHOU 4.3:', e.message); if (e.logs) log(e.logs.slice(-12).join('\n')); }

  // ===================== SELF-CPI (issuer -> pool) =====================
  log('\n===== SELF-CPI issuer_create_backed_token =====');
  const bKp = Keypair.generate();
  const bMint = bKp.publicKey;
  const T22 = TOKEN_2022_PROGRAM_ID;
  const issuerCfg = pda([B('btf_config')]);
  const factoryAuth = pda([B('factory')]);
  const poolCfg = pda([B('lp_config')]);
  const mintAuth = pda([B('mint_authority'), bMint.toBuffer()]);
  const poolB = pda([B('lp_pool'), bMint.toBuffer(), MINTA.toBuffer()]);
  const lockedVault = getAssociatedTokenAddressSync(bMint, poolB, true, T22);
  const reserveVault = pda([B('reserve_vault'), poolB.toBuffer()]);
  const feeVault = pda([B('fee_vault'), poolB.toBuffer()]);
  const creatorQuote = myQuoteAta; // ATA(creator, MINTA) classic
  const initialRecipient = getAssociatedTokenAddressSync(bMint, me, false, T22);

  try {
    log('[4.4] issuer_create_backed_token mint=', bMint.toBase58());
    const sig = await program.methods.issuerCreateBackedToken({
      name: 'Backed', symbol: 'BKD', uri: 'https://x/b.json', decimals: 6,
      totalSupply: new BN('25000000'), initialPrice: new BN('1000000'), initialDeposit: new BN('100000000'), feeBps: 100,
    }).accountsStrict({
      creator: me, config: issuerCfg, factoryAuthority: factoryAuth, verumProgram: pid, poolConfig: poolCfg,
      mint: bMint, mintAuthority: mintAuth, quoteMint: MINTA, pool: poolB, lockedTokenVault: lockedVault,
      reserveVault: reserveVault, feeVault: feeVault, creatorQuoteAta: creatorQuote, initialRecipient: initialRecipient,
      tokenProgram: T22, quoteTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    })
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 })])
      .signers([bKp]).rpc(opts);
    log('   >>> SELF-CPI OK:', sig);
    const ps = await conn.getAccountInfo(poolB);
    log('   pool criado?', ps ? 'SIM (' + ps.data.length + ' bytes)' : 'NAO');
  } catch (e) { log('   FALHOU 4.4:', e.message); if (e.logs) log(e.logs.slice(-18).join('\n')); }

  log('\n[smoke 4] fim.');
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
