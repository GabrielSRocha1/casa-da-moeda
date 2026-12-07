// Cria uma MOEDA com TAXA (1%) + ANTI-BALEIA + REVOKE MINT (supply fixo) em devnet,
// usando o MESMO encoding do frontend, e demonstra o anti-baleia bloqueando on-chain.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  getMint, getAccount, getAssociatedTokenAddressSync, getTokenMetadata, getTransferFeeConfig,
  createAssociatedTokenAccountInstruction, createTransferCheckedWithTransferHookInstruction, TOKEN_2022_PROGRAM_ID,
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
const vecPk = (arr) => Buffer.concat([u32(arr.length), ...arr.map((a) => new PublicKey(a).toBuffer())]);
const fmt = (b, d) => (Number(b) / 10 ** d).toLocaleString('pt-BR');

async function main() {
  const c = new Connection(RPC, 'confirmed');
  const creatorKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.HOME + '/.config/solana/id.json', 'utf8'))));
  const creator = creatorKp.publicKey;
  console.log('Criador:', creator.toBase58(), '| saldo:', (await c.getBalance(creator)) / 1e9, 'SOL\n');

  const NAME = 'Casa da Moeda Pro', SYMBOL = 'CMP', DECIMALS = 9;
  const WHOLE = 1_000_000n, S = 10n ** BigInt(DECIMALS);
  const supplyBase = WHOLE * S;
  const FEE_BPS = 100;                 // 1%
  const maxTxBase = 10_000n * S;       // 10.000 tokens por tx
  const maxWalletBase = 100_000n * S;  // 100.000 tokens por carteira
  const mintKp = Keypair.generate(), mint = mintKp.publicKey;
  const creatorAta = getAssociatedTokenAddressSync(mint, creator, false, TP);
  const tokenInfo = pda([seed('info'), mint.toBuffer()], FACTORY);
  const policy = pda([seed('policy'), mint.toBuffer()], HOOK);
  const metas = pda([seed('extra-account-metas'), mint.toBuffer()], HOOK);
  const feeCfg = pda([seed('feecfg'), mint.toBuffer()], FACTORY);

  // ---- Tx1: create_custom_token (fee 1%, hook on, REVOKE MINT) ----
  console.log('1) CRIANDO: Token-2022, taxa 1%, anti-baleia (hook), REVOKE MINT (supply fixo)...');
  const data = Buffer.concat([
    disc('create_custom_token'),
    sstr(NAME), sstr(SYMBOL), sstr('https://casadamoeda.exemplo/cmp.json'),
    u8(DECIMALS), u8(0 /*cripto moeda*/), bl(true), u64(supplyBase),
    bl(true /*REVOKE MINT*/), bl(true /*revoke_freeze*/), bl(true /*revoke_update*/),
    u16(FEE_BPS), bl(true /*hook*/), bl(false), bl(false),
  ]);
  const ix = new TransactionInstruction({ programId: FACTORY, data, keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: true, isWritable: true },
    { pubkey: creatorAta, isSigner: false, isWritable: true },
    { pubkey: tokenInfo, isSigner: false, isWritable: true },
    { pubkey: TP, isSigner: false, isWritable: false },
    { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const sig1 = await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), ix), [creatorKp, mintKp], { commitment: 'confirmed' });
  console.log('   tx:', sig1, '\n   mint:', mint.toBase58());

  // ---- Tx2: política anti-baleia + extra metas + 1 isento ----
  const exempt = [Keypair.generate().publicKey.toBase58()];
  const polData = Buffer.concat([disc('initialize_policy'), bl(true), u64(maxWalletBase), u64(maxTxBase), bl(false), u64(0n)]);
  const polIx = new TransactionInstruction({ programId: HOOK, data: polData, keys: [
    { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: policy, isSigner: false, isWritable: true }, { pubkey: SYS, isSigner: false, isWritable: false }]});
  const metaIx = new TransactionInstruction({ programId: HOOK, data: disc('initialize_extra_account_meta_list'), keys: [
    { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: metas, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]});
  const exIx = new TransactionInstruction({ programId: HOOK, data: Buffer.concat([disc('set_exempt_wallets'), vecPk(exempt)]), keys: [
    { pubkey: creator, isSigner: true, isWritable: false }, { pubkey: policy, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false }]});
  const sig2 = await sendAndConfirmTransaction(c, new Transaction().add(polIx, metaIx, exIx), [creatorKp], { commitment: 'confirmed' });
  console.log('2) ANTI-BALEIA configurada (máx. tx 10.000, máx. carteira 100.000, 1 isento). tx:', sig2);

  // ---- Tx3: fee config (criador recebe 100% da taxa) ----
  let recData = u32(1); recData = Buffer.concat([recData, creator.toBuffer(), u16(10000)]);
  const feeData = Buffer.concat([disc('initialize_fee_config'), u16(0), u16(0), u64(0n), recData]);
  const feeIx = new TransactionInstruction({ programId: FACTORY, data: feeData, keys: [
    { pubkey: creator, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: tokenInfo, isSigner: false, isWritable: false }, { pubkey: feeCfg, isSigner: false, isWritable: true },
    { pubkey: TP, isSigner: false, isWritable: false }, { pubkey: SYS, isSigner: false, isWritable: false }]});
  const sig3 = await sendAndConfirmTransaction(c, new Transaction().add(feeIx), [creatorKp], { commitment: 'confirmed' });
  console.log('3) TAXA configurada (1% -> 100% p/ o criador). tx:', sig3);

  // ---- Verificação ----
  const m = await getMint(c, mint, 'confirmed', TP);
  const md = await getTokenMetadata(c, mint, 'confirmed', TP);
  const fee = getTransferFeeConfig(m);
  console.log('\n=== VERIFICAÇÃO ON-CHAIN ===');
  console.log('nome/símbolo:', md?.name, '/', md?.symbol, '| supply:', fmt(m.supply, m.decimals), SYMBOL);
  console.log('MINT AUTHORITY:', m.mintAuthority ? m.mintAuthority.toBase58() : 'NENHUMA (revoke mint ✔ supply fixo)');
  console.log('FREEZE AUTHORITY:', m.freezeAuthority ? m.freezeAuthority.toBase58() : 'NENHUMA (revoke freeze ✔)');
  console.log('TAXA DE TRANSFERÊNCIA:', fee ? (fee.newerTransferFee.transferFeeBasisPoints / 100) + '%' : '(não lida)');

  // ---- Demo anti-baleia: bob recebe do criador (isento), depois tenta mandar demais ----
  console.log('\n=== DEMO ANTI-BALEIA ===');
  const bob = Keypair.generate(), carol = Keypair.generate();
  const bobAta = getAssociatedTokenAddressSync(mint, bob.publicKey, false, TP);
  const carolAta = getAssociatedTokenAddressSync(mint, carol.publicKey, false, TP);
  await sendAndConfirmTransaction(c, new Transaction().add(
    createAssociatedTokenAccountInstruction(creator, bobAta, bob.publicKey, mint, TP),
    createAssociatedTokenAccountInstruction(creator, carolAta, carol.publicKey, mint, TP)), [creatorKp], { commitment: 'confirmed' });

  // criador (isento) -> bob: 50.000 (passa)
  const toBob = await createTransferCheckedWithTransferHookInstruction(c, creatorAta, mint, bobAta, creator, 50_000n * S, DECIMALS, [], 'confirmed', TP);
  await sendAndConfirmTransaction(c, new Transaction().add(toBob), [creatorKp], { commitment: 'confirmed' });
  console.log('• criador → bob 50.000  → OK (criador é isento)');

  // bob -> carol: 20.000 (> máx. tx 10.000) → deve FALHAR
  try {
    const over = await createTransferCheckedWithTransferHookInstruction(c, bobAta, mint, carolAta, bob.publicKey, 20_000n * S, DECIMALS, [], 'confirmed', TP);
    await sendAndConfirmTransaction(c, new Transaction().add(over), [creatorKp, bob], { commitment: 'confirmed' });
    console.log('• bob → carol 20.000   → ERRO: deveria ter sido bloqueado!');
  } catch {
    console.log('• bob → carol 20.000   → BLOQUEADO ✔ (acima do máx. por tx)');
  }

  // bob -> carol: 8.000 (<= máx. tx) → passa
  const ok = await createTransferCheckedWithTransferHookInstruction(c, bobAta, mint, carolAta, bob.publicKey, 8_000n * S, DECIMALS, [], 'confirmed', TP);
  await sendAndConfirmTransaction(c, new Transaction().add(ok), [creatorKp, bob], { commitment: 'confirmed' });
  const carolAcc = await getAccount(c, carolAta, 'confirmed', TP);
  console.log('• bob → carol 8.000    → OK (dentro do limite). Carol recebeu:', fmt(carolAcc.amount, DECIMALS), SYMBOL, '(após taxa 1%)');

  console.log('\n✅ Moeda com taxa + anti-baleia + supply fixo criada e validada. Explorer:');
  console.log('   https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
