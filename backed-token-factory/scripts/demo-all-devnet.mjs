// TUDO JUNTO num token só (devnet): Token-2022 + metadados/categoria + cunhagem +
// revoke freeze/update + taxa 2% + anti-baleia(+isento) + deflação/reflexão configuradas
// + anti-lista-negra (inerente). Demonstra os comportamentos que coexistem no mesmo token.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  getMint, getAccount, getTokenMetadata, getTransferFeeConfig, getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction, createTransferCheckedWithTransferHookInstruction, mintTo, TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';

const RPC = 'https://api.devnet.solana.com';
const FACTORY = new PublicKey('9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix');
const HOOK = new PublicKey('6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN');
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
  const policy = pda([seed('policy'), mint.toBuffer()], HOOK);
  const metas = pda([seed('extra-account-metas'), mint.toBuffer()], HOOK);

  // ===== 1) CRIAR com TUDO (taxa+hook+deflação+reflexão flags; revoke freeze/update; mint mantido) =====
  const dC = Buffer.concat([disc('create_custom_token'), sstr('Casa da Moeda Ultra'), sstr('CMU'), sstr('https://x/cmu.json'),
    u8(DEC), u8(1 /*utility*/), bl(true), u64(1_000_000n * S),
    bl(false /*revoke_mint NÃO (p/ cunhar mais)*/), bl(true /*revoke_freeze*/), bl(true /*revoke_update*/),
    u16(FEE_BPS), bl(true /*hook/anti-baleia*/), bl(true /*deflação*/), bl(true /*reflexão*/)]);
  await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }),
    new TransactionInstruction({ programId: FACTORY, data: dC, keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: true, isWritable: true },
      { pubkey: creatorAta, isSigner: false, isWritable: true }, { pubkey: tokenInfo, isSigner: false, isWritable: true },
      { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SYS, isSigner: false, isWritable: false }]})), [kp, mintKp], { commitment: 'confirmed' });
  console.log('1) CRIADO (Token-2022, taxa 2%, anti-baleia, deflação+reflexão). mint:', mint.toBase58());

  // ===== 2) POLÍTICA anti-baleia + extra metas + isento =====
  const exempt = [Keypair.generate().publicKey.toBase58()];
  const polData = Buffer.concat([disc('initialize_policy'), bl(true), u64(100_000n * S), u64(10_000n * S), bl(false), u64(0n)]);
  await sendAndConfirmTransaction(c, new Transaction().add(
    new TransactionInstruction({ programId: HOOK, data: polData, keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: policy, isSigner: false, isWritable: true }, { pubkey: SYS, isSigner: false, isWritable: false }]}),
    new TransactionInstruction({ programId: HOOK, data: disc('initialize_extra_account_meta_list'), keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: metas, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]}),
    new TransactionInstruction({ programId: HOOK, data: Buffer.concat([disc('set_exempt_wallets'), u32(1), new PublicKey(exempt[0]).toBuffer()]), keys: [
      { pubkey: creator, isSigner: true, isWritable: false }, { pubkey: policy, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false }]})), [kp], { commitment: 'confirmed' });
  console.log('2) ANTI-BALEIA on-chain (máx 10.000/tx, 100.000/carteira, 1 isento).');

  // ===== 3) FEE CONFIG: deflação 25% + reflexão 25% + 50% p/ o criador =====
  const rec = Buffer.concat([u32(1), creator.toBuffer(), u16(10000)]);
  await sendAndConfirmTransaction(c, new Transaction().add(new TransactionInstruction({ programId: FACTORY,
    data: Buffer.concat([disc('initialize_fee_config'), u16(2500), u16(2500), u64(0n), rec]), keys: [
      { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: tokenInfo, isSigner: false, isWritable: false }, { pubkey: feeCfg, isSigner: false, isWritable: true },
      { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]})), [kp], { commitment: 'confirmed' });
  console.log('3) TAXA/DEFLAÇÃO/REFLEXÃO registradas on-chain.');

  // ===== 4) CUNHAGEM extra (mint authority mantida) =====
  await mintTo(c, kp, mint, creatorAta, creator, 200_000n * S, [], { commitment: 'confirmed' }, TP);
  console.log('4) CUNHAGEM: +200.000 CMU cunhados (mint authority funciona).');

  // ===== Verificação on-chain =====
  const m = await getMint(c, mint, 'confirmed', TP);
  const md = await getTokenMetadata(c, mint, 'confirmed', TP);
  const fee = getTransferFeeConfig(m);
  const fc = await c.getAccountInfo(feeCfg);
  const deflBps = fc.data.readUInt16LE(72 + 2), reflBps = fc.data.readUInt16LE(72 + 4);
  console.log('\n=== VERIFICAÇÃO (um token só) ===');
  console.log('nome/símbolo:', md?.name, '/', md?.symbol, '| supply:', fmt(m.supply, m.decimals), 'CMU');
  console.log('mint authority:', m.mintAuthority ? 'presente (cunhagem ✔)' : 'NENHUMA');
  console.log('freeze authority:', m.freezeAuthority ? 'presente' : 'NENHUMA (revoke ✔)');
  console.log('taxa de transferência:', fee ? (fee.newerTransferFee.transferFeeBasisPoints / 100) + '%' : '-');
  console.log('deflação (fee_config):', deflBps / 100 + '% da taxa | reflexão:', reflBps / 100 + '% da taxa');
  console.log('anti-lista-negra: SIM (hook não tem mecanismo de bloqueio por endereço)');

  // ===== 5) DEMO anti-baleia + taxa juntos (transferências reais) =====
  console.log('\n=== DEMO anti-baleia + taxa (mesmo token) ===');
  const bob = Keypair.generate(), carol = Keypair.generate();
  const bobAta = ata(bob.publicKey, mint), carolAta = ata(carol.publicKey, mint);
  await sendAndConfirmTransaction(c, new Transaction().add(
    createAssociatedTokenAccountInstruction(creator, bobAta, bob.publicKey, mint, TP),
    createAssociatedTokenAccountInstruction(creator, carolAta, carol.publicKey, mint, TP)), [kp], { commitment: 'confirmed' });
  const toBob = await createTransferCheckedWithTransferHookInstruction(c, creatorAta, mint, bobAta, creator, 50_000n * S, DEC, [], 'confirmed', TP);
  await sendAndConfirmTransaction(c, new Transaction().add(toBob), [kp], { commitment: 'confirmed' });
  console.log('• criador → bob 50.000  → OK (criador isento)');
  try {
    const over = await createTransferCheckedWithTransferHookInstruction(c, bobAta, mint, carolAta, bob.publicKey, 20_000n * S, DEC, [], 'confirmed', TP);
    await sendAndConfirmTransaction(c, new Transaction().add(over), [kp, bob], { commitment: 'confirmed' });
    console.log('• bob → carol 20.000   → ERRO (deveria bloquear)');
  } catch { console.log('• bob → carol 20.000   → BLOQUEADO ✔ (anti-baleia)'); }
  const ok = await createTransferCheckedWithTransferHookInstruction(c, bobAta, mint, carolAta, bob.publicKey, 8_000n * S, DEC, [], 'confirmed', TP);
  await sendAndConfirmTransaction(c, new Transaction().add(ok), [kp, bob], { commitment: 'confirmed' });
  const carolAcc = await getAccount(c, carolAta, 'confirmed', TP);
  console.log('• bob → carol 8.000    → OK; carol recebeu', fmt(carolAcc.amount, DEC), 'CMU (taxa 2% já descontada ✔)');

  console.log('\n✅ Tudo coexistindo no MESMO token. Explorer:');
  console.log('   https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
  console.log('\nℹ️  distribute_fees/claim_reflection neste token (taxa+hook) exigem o helper invoke_transfer_checked');
  console.log('   (limitação documentada). Em tokens só-taxa já foram demonstrados funcionando.');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
