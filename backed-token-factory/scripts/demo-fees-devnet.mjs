// Demonstra o CICLO DE TAXA em devnet: cria token Token-2022 com taxa 2% (sem hook) +
// deflação 25%, gera taxa com uma transferência, depois harvest_fees -> distribute_fees
// (queima 25% + envia o restante p/ a carteira recebedora).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  getMint, getAccount, getAssociatedTokenAddressSync, createAssociatedTokenAccountInstruction,
  transferCheckedWithFee, TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';

const RPC = 'https://api.devnet.solana.com';
const FACTORY = new PublicKey('9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYS = new PublicKey('11111111111111111111111111111111');
const TP = TOKEN_2022_PROGRAM_ID;

const disc = (n) => createHash('sha256').update('global:' + n).digest().subarray(0, 8);
const u8 = (v) => Buffer.from([v & 0xff]);
const bl = (b) => Buffer.from([b ? 1 : 0]);
const u16 = (v) => { const a = Buffer.alloc(2); a.writeUInt16LE(Number(v)); return a; };
const u32 = (v) => { const a = Buffer.alloc(4); a.writeUInt32LE(Number(v)); return a; };
const u64 = (v) => { const a = Buffer.alloc(8); a.writeBigUInt64LE(BigInt(v)); return a; };
const sstr = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };
const seed = (s) => Buffer.from(s, 'utf8');
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const ata = (owner, mint, off = false) => getAssociatedTokenAddressSync(mint, owner, off, TP);
const fmt = (b, d) => (Number(b) / 10 ** d).toLocaleString('pt-BR');

async function main() {
  const c = new Connection(RPC, 'confirmed');
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.HOME + '/.config/solana/id.json', 'utf8'))));
  const creator = kp.publicKey;
  console.log('Criador:', creator.toBase58(), '| saldo:', (await c.getBalance(creator)) / 1e9, 'SOL\n');

  const DEC = 9, S = 10n ** BigInt(DEC), FEE_BPS = 200; // 2%
  const supplyBase = 1_000_000n * S;
  const mintKp = Keypair.generate(), mint = mintKp.publicKey;
  const creatorAta = ata(creator, mint);
  const tokenInfo = pda([seed('info'), mint.toBuffer()], FACTORY);
  const feeCfg = pda([seed('feecfg'), mint.toBuffer()], FACTORY);
  const feeAuth = pda([seed('fee_auth'), mint.toBuffer()], FACTORY);
  const reflAuth = pda([seed('refl'), mint.toBuffer()], FACTORY);
  const treasury = ata(feeAuth, mint, true);
  const reflVault = ata(reflAuth, mint, true);
  const recipient = Keypair.generate();
  const recipientAta = ata(recipient.publicKey, mint);

  // 1) cria token (taxa 2%, SEM hook)
  const dC = Buffer.concat([disc('create_custom_token'), sstr('Fee Demo'), sstr('FEE'), sstr('https://x/f.json'),
    u8(DEC), u8(1), bl(true), u64(supplyBase), bl(false), bl(true), bl(false), u16(FEE_BPS), bl(false), bl(true /*deflação on*/), bl(false)]);
  const ixC = new TransactionInstruction({ programId: FACTORY, data: dC, keys: [
    { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: true, isWritable: true },
    { pubkey: creatorAta, isSigner: false, isWritable: true }, { pubkey: tokenInfo, isSigner: false, isWritable: true },
    { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false }]});
  await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), ixC), [kp, mintKp], { commitment: 'confirmed' });
  console.log('1) Token criado (taxa 2%, deflação 25%). mint:', mint.toBase58());

  // 2) fee config: deflação 25%, 1 carteira recebe o restante (75%)
  let rec = Buffer.concat([u32(1), recipient.publicKey.toBuffer(), u16(10000)]);
  const dF = Buffer.concat([disc('initialize_fee_config'), u16(2500 /*deflação 25% da taxa*/), u16(0), u64(0n), rec]);
  const ixF = new TransactionInstruction({ programId: FACTORY, data: dF, keys: [
    { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: tokenInfo, isSigner: false, isWritable: false }, { pubkey: feeCfg, isSigner: false, isWritable: true },
    { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]});
  await sendAndConfirmTransaction(c, new Transaction().add(ixF), [kp], { commitment: 'confirmed' });
  console.log('2) Fee config: 25% da taxa queima (deflação), 75% vai p/ a carteira recebedora.');

  // 3) gera taxa: cria ATAs (bob + recebedora) e transfere 100.000 do criador p/ bob (taxa 2% = 2.000 retidos em bob)
  const bob = Keypair.generate(), bobAta = ata(bob.publicKey, mint);
  await sendAndConfirmTransaction(c, new Transaction().add(
    createAssociatedTokenAccountInstruction(creator, bobAta, bob.publicKey, mint, TP),
    createAssociatedTokenAccountInstruction(creator, recipientAta, recipient.publicKey, mint, TP)), [kp], { commitment: 'confirmed' });
  const amt = 100_000n * S, fee = amt * BigInt(FEE_BPS) / 10000n;
  await transferCheckedWithFee(c, kp, creatorAta, mint, bobAta, creator, amt, DEC, fee, [], { commitment: 'confirmed' }, TP);
  console.log('3) Transferência de 100.000 FEE (criador→bob): taxa retida =', fmt(fee, DEC), 'FEE');

  // 4) harvest_fees: recolhe a taxa retida (em bob) para o mint
  const ixH = new TransactionInstruction({ programId: FACTORY, data: disc('harvest_fees'), keys: [
    { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: TP, isSigner: false, isWritable: false },
    { pubkey: bobAta, isSigner: false, isWritable: true }]});
  await sendAndConfirmTransaction(c, new Transaction().add(ixH), [kp], { commitment: 'confirmed' });
  console.log('4) harvest_fees: taxa retida recolhida das contas p/ o mint.');

  const supplyBefore = (await getMint(c, mint, 'confirmed', TP)).supply;

  // 5) distribute_fees: saca do mint, queima 25%, manda 75% p/ a carteira recebedora
  const ixD = new TransactionInstruction({ programId: FACTORY, data: disc('distribute_fees'), keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: feeCfg, isSigner: false, isWritable: true },
    { pubkey: feeAuth, isSigner: false, isWritable: false },
    { pubkey: treasury, isSigner: false, isWritable: true },
    { pubkey: reflAuth, isSigner: false, isWritable: false },
    { pubkey: reflVault, isSigner: false, isWritable: true },
    { pubkey: TP, isSigner: false, isWritable: false },
    { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
    { pubkey: recipientAta, isSigner: false, isWritable: true }, // remaining: carteira recebedora
  ]});
  const sigD = await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }), ixD), [kp], { commitment: 'confirmed' });
  console.log('5) distribute_fees OK. tx:', sigD);

  // 6) verificação
  const supplyAfter = (await getMint(c, mint, 'confirmed', TP)).supply;
  const recAcc = await getAccount(c, recipientAta, 'confirmed', TP);
  const burned = supplyBefore - supplyAfter;
  console.log('\n=== RESULTADO ===');
  console.log('Taxa coletada:        ', fmt(fee, DEC), 'FEE');
  console.log('Queimado (deflação):  ', fmt(burned, DEC), 'FEE  (supply caiu de', fmt(supplyBefore, DEC), 'p/', fmt(supplyAfter, DEC) + ')');
  console.log('Carteira recebedora:  ', fmt(recAcc.amount, DEC), 'FEE');
  console.log('\n✅ Ciclo de taxa demonstrado. Explorer do mint:');
  console.log('   https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
