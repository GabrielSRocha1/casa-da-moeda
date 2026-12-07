// Demonstra a REFLEXÃO em devnet: token Token-2022 com taxa 2% + reflexão 50% (sem hook).
// Um holder (bob) se registra, geramos taxa -> distribute manda 50% da taxa p/ o cofre de
// reflexão e sobe o índice; bob saca sua parcela proporcional (claim_reflection).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, SystemProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import { getAccount, getAssociatedTokenAddressSync, createAssociatedTokenAccountInstruction, transferCheckedWithFee, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';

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

  const DEC = 9, S = 10n ** BigInt(DEC), FEE_BPS = 200;
  const mintKp = Keypair.generate(), mint = mintKp.publicKey;
  const creatorAta = ata(creator, mint);
  const tokenInfo = pda([seed('info'), mint.toBuffer()], FACTORY);
  const feeCfg = pda([seed('feecfg'), mint.toBuffer()], FACTORY);
  const feeAuth = pda([seed('fee_auth'), mint.toBuffer()], FACTORY);
  const reflAuth = pda([seed('refl'), mint.toBuffer()], FACTORY);
  const treasury = ata(feeAuth, mint, true), reflVault = ata(reflAuth, mint, true);
  const bob = Keypair.generate(), bobAta = ata(bob.publicKey, mint);
  const bobReward = pda([seed('holder'), mint.toBuffer(), bob.publicKey.toBuffer()], FACTORY);

  // 1) cria token (taxa 2%, reflexão ON, sem hook)
  const dC = Buffer.concat([disc('create_custom_token'), sstr('Reflect Demo'), sstr('RFL'), sstr('https://x/r.json'),
    u8(DEC), u8(1), bl(true), u64(1_000_000n * S), bl(false), bl(true), bl(false), u16(FEE_BPS), bl(false), bl(false), bl(true /*reflexão*/)]);
  await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }),
    new TransactionInstruction({ programId: FACTORY, data: dC, keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: true, isWritable: true },
      { pubkey: creatorAta, isSigner: false, isWritable: true }, { pubkey: tokenInfo, isSigner: false, isWritable: true },
      { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SYS, isSigner: false, isWritable: false }]})), [kp, mintKp], { commitment: 'confirmed' });
  console.log('1) Token criado (taxa 2%, reflexão 50%). mint:', mint.toBase58());

  // 2) fee config: reflexão 50% da taxa; o restante (50%) vai p/ o criador
  const rec = Buffer.concat([u32(1), creator.toBuffer(), u16(10000)]);
  await sendAndConfirmTransaction(c, new Transaction().add(new TransactionInstruction({ programId: FACTORY,
    data: Buffer.concat([disc('initialize_fee_config'), u16(0), u16(5000 /*reflexão 50%*/), u64(0n), rec]), keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: tokenInfo, isSigner: false, isWritable: false }, { pubkey: feeCfg, isSigner: false, isWritable: true },
      { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]})), [kp], { commitment: 'confirmed' });
  console.log('2) Fee config: 50% da taxa -> reflexão; 50% -> criador.');

  // 3) ATAs (bob + cofre de reflexão pré-criado) e fundo de SOL p/ bob
  await sendAndConfirmTransaction(c, new Transaction().add(
    createAssociatedTokenAccountInstruction(creator, bobAta, bob.publicKey, mint, TP),
    createAssociatedTokenAccountInstruction(creator, reflVault, reflAuth, mint, TP),
    SystemProgram.transfer({ fromPubkey: creator, toPubkey: bob.publicKey, lamports: 50_000_000 })), [kp], { commitment: 'confirmed' });

  // bob recebe 500.000 (holder). Esta transferência já gera taxa (2% retidos em bob).
  await transferCheckedWithFee(c, kp, creatorAta, mint, bobAta, creator, 500_000n * S, DEC, 500_000n * S * BigInt(FEE_BPS) / 10000n, [], { commitment: 'confirmed' }, TP);
  const bobStart = (await getAccount(c, bobAta, 'confirmed', TP)).amount;
  console.log('3) bob virou holder com', fmt(bobStart, DEC), 'RFL (após taxa). Cofre de reflexão criado.');

  // helper: claim_reflection (bob assina e paga)
  const claimIx = () => new TransactionInstruction({ programId: FACTORY, data: disc('claim_reflection'), keys: [
    { pubkey: bob.publicKey, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: feeCfg, isSigner: false, isWritable: true }, { pubkey: bobAta, isSigner: false, isWritable: true },
    { pubkey: bobReward, isSigner: false, isWritable: true }, { pubkey: reflAuth, isSigner: false, isWritable: false },
    { pubkey: reflVault, isSigner: false, isWritable: true }, { pubkey: TP, isSigner: false, isWritable: false },
    { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]});

  // 4) bob SE REGISTRA (1º claim): checkpoint = índice atual (0). Sem pagamento ainda.
  await sendAndConfirmTransaction(c, new Transaction().add(claimIx()), [bob], { commitment: 'confirmed' });
  console.log('4) bob registrado na reflexão (checkpoint no índice atual, sem pagamento).');

  // 5) gera taxa (criador->bob mais 100.000) -> harvest -> distribute (50% p/ reflexão)
  await transferCheckedWithFee(c, kp, creatorAta, mint, bobAta, creator, 100_000n * S, DEC, 100_000n * S * BigInt(FEE_BPS) / 10000n, [], { commitment: 'confirmed' }, TP);
  await sendAndConfirmTransaction(c, new Transaction().add(new TransactionInstruction({ programId: FACTORY, data: disc('harvest_fees'), keys: [
    { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: bobAta, isSigner: false, isWritable: true }]})), [kp], { commitment: 'confirmed' });
  await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
    new TransactionInstruction({ programId: FACTORY, data: disc('distribute_fees'), keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: feeCfg, isSigner: false, isWritable: true }, { pubkey: feeAuth, isSigner: false, isWritable: false },
      { pubkey: treasury, isSigner: false, isWritable: true }, { pubkey: reflAuth, isSigner: false, isWritable: false },
      { pubkey: reflVault, isSigner: false, isWritable: true }, { pubkey: TP, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false },
      { pubkey: creatorAta, isSigner: false, isWritable: true }]})), [kp], { commitment: 'confirmed' });
  const vaultBal = (await getAccount(c, reflVault, 'confirmed', TP)).amount;
  console.log('5) Taxa distribuída. Cofre de reflexão agora tem', fmt(vaultBal, DEC), 'RFL (50% da taxa coletada).');

  // 6) bob SACA a reflexão (2º claim): recebe proporcional ao que segura
  const before = (await getAccount(c, bobAta, 'confirmed', TP)).amount;
  await sendAndConfirmTransaction(c, new Transaction().add(claimIx()), [bob], { commitment: 'confirmed' });
  const after = (await getAccount(c, bobAta, 'confirmed', TP)).amount;
  console.log('6) bob sacou a reflexão.');
  console.log('\n=== RESULTADO ===');
  console.log('Saldo de bob ANTES do saque: ', fmt(before, DEC), 'RFL');
  console.log('Saldo de bob DEPOIS do saque:', fmt(after, DEC), 'RFL');
  console.log('Reflexão recebida por bob:   ', fmt(after - before, DEC), 'RFL');
  console.log('\n✅ Reflexão demonstrada. Explorer do mint:');
  console.log('   https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
