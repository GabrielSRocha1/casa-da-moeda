// Smoke devnet: valida a codificação CRUA (borsh) das instruções do custom_token_factory
// e do custom_transfer_hook — a MESMA que o frontend (contrato.html) monta no browser.
// Cria um Token-2022 com taxa (1%) + hook (anti-baleia + isento) + fee_config.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} from '@solana/web3.js';

const RPC = 'https://api.devnet.solana.com';
const FACTORY = new PublicKey('9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix');
const HOOK = new PublicKey('6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN');
const TOKEN_2022 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYS = new PublicKey('11111111111111111111111111111111');

const disc = (n) => createHash('sha256').update('global:' + n).digest().subarray(0, 8);
const u8 = (v) => Buffer.from([v & 0xff]);
const bl = (b) => Buffer.from([b ? 1 : 0]);
const u16 = (v) => { const a = Buffer.alloc(2); a.writeUInt16LE(Number(v)); return a; };
const u32 = (v) => { const a = Buffer.alloc(4); a.writeUInt32LE(Number(v)); return a; };
const u64 = (v) => { const a = Buffer.alloc(8); a.writeBigUInt64LE(BigInt(v)); return a; };
const sstr = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };
const strSeed = (s) => Buffer.from(s, 'utf8');
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const ataOf = (owner, mint, tp) => PublicKey.findProgramAddressSync([owner.toBuffer(), tp.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
const vecPk = (arr) => Buffer.concat([u32(arr.length), ...arr.map((a) => new PublicKey(a).toBuffer())]);

function loadKp() {
  const path = process.env.DEPLOY_KEYPAIR || (process.env.HOME + '/.config/solana/id.json');
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}

async function main() {
  const c = new Connection(RPC, 'confirmed');
  const creatorKp = loadKp();
  const creator = creatorKp.publicKey;
  console.log('creator:', creator.toBase58(), 'saldo:', (await c.getBalance(creator)) / 1e9, 'SOL');

  const decimals = 6;
  const supplyBase = 1_000_000n * 10n ** BigInt(decimals);
  const feeBps = 100; // 1%
  const mintKp = Keypair.generate(), mint = mintKp.publicKey;
  const tokenProgram = TOKEN_2022;
  const creatorAta = ataOf(creator, mint, tokenProgram);
  const tokenInfo = pda([strSeed('info'), mint.toBuffer()], FACTORY);

  // ---- Tx1: create_custom_token (Token-2022, taxa 1%, hook on, defl/refl off) ----
  const data1 = Buffer.concat([
    disc('create_custom_token'),
    sstr('Smoke Custom'), sstr('SMKC'), sstr('https://exemplo.org/meta.json'),
    u8(decimals), u8(1 /*utility*/), bl(true /*is2022*/), u64(supplyBase),
    bl(false), bl(true /*revoke_freeze*/), bl(false),
    u16(feeBps), bl(true /*hook*/), bl(false), bl(false),
  ]);
  const createIx = new TransactionInstruction({ programId: FACTORY, data: data1, keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: true, isWritable: true },
    { pubkey: creatorAta, isSigner: false, isWritable: true },
    { pubkey: tokenInfo, isSigner: false, isWritable: true },
    { pubkey: tokenProgram, isSigner: false, isWritable: false },
    { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const tx1 = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), createIx);
  const sig1 = await sendAndConfirmTransaction(c, tx1, [creatorKp, mintKp], { commitment: 'confirmed' });
  console.log('create_custom_token OK:', sig1);
  console.log('  mint:', mint.toBase58());

  // ---- Tx2: hook (initialize_policy + extra metas + set_exempt_wallets) ----
  const policy = pda([strSeed('policy'), mint.toBuffer()], HOOK);
  const metas = pda([strSeed('extra-account-metas'), mint.toBuffer()], HOOK);
  const maxWalletBase = supplyBase * 200n / 10000n; // 2%
  const maxTxBase = supplyBase * 100n / 10000n;     // 1%
  const polData = Buffer.concat([ disc('initialize_policy'), bl(true), u64(maxWalletBase), u64(maxTxBase), bl(false), u64(0n) ]);
  const polIx = new TransactionInstruction({ programId: HOOK, data: polData, keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: policy, isSigner: false, isWritable: true },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const metaIx = new TransactionInstruction({ programId: HOOK, data: disc('initialize_extra_account_meta_list'), keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: metas, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const exempt = [Keypair.generate().publicKey.toBase58()];
  const exIx = new TransactionInstruction({ programId: HOOK, data: Buffer.concat([disc('set_exempt_wallets'), vecPk(exempt)]), keys: [
    { pubkey: creator, isSigner: true, isWritable: false },
    { pubkey: policy, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
  ]});
  const sig2 = await sendAndConfirmTransaction(c, new Transaction().add(polIx, metaIx, exIx), [creatorKp], { commitment: 'confirmed' });
  console.log('hook (policy+metas+exempt) OK:', sig2);

  // ---- Tx3: initialize_fee_config (defl 25% / refl 25% / 1 carteira 100%) ----
  const feeCfg = pda([strSeed('feecfg'), mint.toBuffer()], FACTORY);
  const recips = [{ wallet: creator.toBase58(), bps: 10000 }];
  let recData = u32(recips.length);
  for (const r of recips) recData = Buffer.concat([recData, new PublicKey(r.wallet).toBuffer(), u16(r.bps)]);
  const feeData = Buffer.concat([ disc('initialize_fee_config'), u16(2500), u16(2500), u64(0n), recData ]);
  const feeIx = new TransactionInstruction({ programId: FACTORY, data: feeData, keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: tokenInfo, isSigner: false, isWritable: false },
    { pubkey: feeCfg, isSigner: false, isWritable: true },
    { pubkey: tokenProgram, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const sig3 = await sendAndConfirmTransaction(c, new Transaction().add(feeIx), [creatorKp], { commitment: 'confirmed' });
  console.log('initialize_fee_config OK:', sig3);

  console.log('\nTUDO OK. Explorer do mint:');
  console.log('  https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
