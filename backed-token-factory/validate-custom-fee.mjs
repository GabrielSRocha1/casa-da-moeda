// Validação on-chain do novo modelo de taxa do Token-2022 (custom):
// Casa SEMPRE 1% + parcela do usuário (0–9%) rateada entre até 4 carteiras.
// Fluxo: (config Casa) → create_custom_token(2022, user 2% → total 3%) →
//        initialize_fee_config([A:60%, B:40%]) → transfer (acumula taxa retida) →
//        harvest_fees → distribute_fees → confere Casa/A/B.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import {
  TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, transferChecked,
} from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet, BN } = require('@coral-xyz/anchor');

const RPC = process.env.RPC;
const WALLET_PATH = process.env.WALLET;
const IDL_PATH = new URL('./target/idl/verum_protocol.json', import.meta.url);
const BPF_LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const loadKp = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));
const opts = { commitment: 'confirmed' };
const log = (...a) => console.log(...a);

let failures = 0;
function check(label, got, want) {
  const ok = String(got) === String(want);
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
  const T22 = TOKEN_2022_PROGRAM_ID;
  const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, pid)[0];
  const B = (s) => Buffer.from(s);
  log('Program:', pid.toBase58(), '| wallet:', me.toBase58());

  // ---- 1) config da Casa (carteira de teste casaW) ----
  const casaW = Keypair.generate().publicKey;
  const customConfig = pda([B('custom_cfg')]);
  const programData = PublicKey.findProgramAddressSync([pid.toBuffer()], BPF_LOADER)[0];
  log('\n[1] custom_config → casa =', casaW.toBase58());
  const exists = await conn.getAccountInfo(customConfig);
  if (!exists) {
    await program.methods.customInitializeConfig(casaW).accountsStrict({
      authority: me, config: customConfig, programData, systemProgram: SystemProgram.programId,
    }).rpc(opts);
    log('   config inicializada.');
  } else {
    await program.methods.customUpdateConfig(casaW, null).accountsStrict({
      admin: me, config: customConfig,
    }).rpc(opts);
    log('   config atualizada (casa trocada p/ o teste).');
  }

  // ---- 2) create_custom_token Token-2022, user 2% (total 3%) ----
  const DEC = 6, UNIT = 10n ** BigInt(DEC);
  const SUPPLY = 1_000_000n * UNIT;
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const tokenInfo = pda([B('info'), mint.toBuffer()]);
  const creatorAta = getAssociatedTokenAddressSync(mint, me, false, T22);
  log('\n[2] create_custom_token (2022) mint =', mint.toBase58());
  await program.methods.createCustomToken({
    name: 'Fee Test', symbol: 'FEET', uri: 'https://x/f.json',
    decimals: DEC, category: 1, isToken2022: true, initialSupply: new BN(SUPPLY.toString()),
    revokeMint: false, revokeFreeze: false, revokeUpdate: false,
    userFeeBps: 200, hookEnabled: false,
  }).accountsStrict({
    creator: me, mint, creatorTokenAccount: creatorAta, tokenInfo,
    tokenProgram: T22, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).signers([mintKp]).rpc(opts);
  const info = await program.account.tokenInfo.fetch(tokenInfo);
  check('taxa total gravada = 300 bps (Casa 100 + user 200)', info.transferFeeBps, 300);

  // ---- 3) initialize_fee_config: carteiras do usuario A 60% / B 40% ----
  const A = Keypair.generate().publicKey, Bw = Keypair.generate().publicKey;
  const feeConfig = pda([B('feecfg'), mint.toBuffer()]);
  log('\n[3] initialize_fee_config  A=60% B=40%');
  await program.methods.initializeFeeConfig([
    { wallet: A, bps: 6000 }, { wallet: Bw, bps: 4000 },
  ]).accountsStrict({
    creator: me, mint, tokenInfo, feeConfig, tokenProgram: T22, systemProgram: SystemProgram.programId,
  }).rpc(opts);

  // ATAs dos destinatarios (Casa + A + B) precisam existir p/ a distribuicao.
  const casaAta = (await getOrCreateAssociatedTokenAccount(conn, payer, mint, casaW, false, 'confirmed', undefined, T22)).address;
  const aAta = (await getOrCreateAssociatedTokenAccount(conn, payer, mint, A, false, 'confirmed', undefined, T22)).address;
  const bAta = (await getOrCreateAssociatedTokenAccount(conn, payer, mint, Bw, false, 'confirmed', undefined, T22)).address;

  // ---- 4) transfer para acumular taxa retida (3% de 100k tokens) ----
  const holder = Keypair.generate().publicKey;
  const holderAta = (await getOrCreateAssociatedTokenAccount(conn, payer, mint, holder, false, 'confirmed', undefined, T22)).address;
  const XFER = 100_000n * UNIT; // 100k tokens
  log('\n[4] transfer 100.000 tokens (taxa 3% retida no destino)...');
  await transferChecked(conn, payer, creatorAta, mint, holderAta, me, XFER, DEC, [], opts, T22);
  const collected = (XFER * 300n) / 10_000n; // 3% = 3.000 tokens
  log('   taxa retida esperada:', (Number(collected) / Number(UNIT)).toString(), 'tokens');

  // ---- 5) harvest_fees → distribute_fees ----
  const feeAuth = pda([B('fee_auth'), mint.toBuffer()]);
  const treasury = getAssociatedTokenAddressSync(mint, feeAuth, true, T22);
  log('\n[5] harvest_fees + distribute_fees...');
  await program.methods.harvestFees().accountsStrict({ mint, tokenProgram: T22 })
    .remainingAccounts([{ pubkey: holderAta, isSigner: false, isWritable: true }]).rpc(opts);
  await program.methods.distributeFees().accountsStrict({
    caller: me, mint, feeConfig, customConfig, feeAuth, treasury,
    casaWallet: casaW, casaTreasury: casaAta,
    tokenProgram: T22, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).remainingAccounts([
    { pubkey: aAta, isSigner: false, isWritable: true },
    { pubkey: bAta, isSigner: false, isWritable: true },
  ]).rpc(opts);

  // ---- 6) conferencias ----
  const bal = async (a) => BigInt((await conn.getTokenAccountBalance(a)).value.amount);
  const casaGross = (collected * 100n) / 300n;   // corte da Casa (bruto)
  const toUser = collected - casaGross;
  const aGross = (toUser * 6000n) / 10_000n;
  const bGross = (toUser * 4000n) / 10_000n;
  // O Token-2022 re-aplica a taxa (3%) em TODO repasse (não há isenção por conta),
  // então o líquido que chega = bruto − 3% (os 3% re-retidos voltam ao próximo ciclo).
  const net = (x) => x - (x * 300n) / 10_000n;
  log('\n[6] conferindo saldos (líquido = corte − re-taxa 2022 de 3%)...');
  check('Casa: corte 1% (líquido)', await bal(casaAta), net(casaGross).toString());
  check('Carteira A: 60% do usuário (líquido)', await bal(aAta), net(aGross).toString());
  check('Carteira B: 40% do usuário (líquido)', await bal(bAta), net(bGross).toString());

  log('\n=========================================');
  log(failures === 0 ? '>>> VALIDAÇÃO PASSOU (Casa 1% + rateio do usuário corretos on-chain)' : `>>> ${failures} checagem(ns) FALHARAM`);
  log('mint de teste:', mint.toBase58());
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL:', e.message); if (e.logs) console.error(e.logs.slice(-20).join('\n')); process.exit(1); });
