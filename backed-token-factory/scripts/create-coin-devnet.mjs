// Cria uma MOEDA real em devnet via custom_token_factory (mesmo encoding do frontend)
// e demonstra a CUNHAGEM: create_custom_token cunha 100% do supply; depois cunhamos mais.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import { getMint, getAccount, getAssociatedTokenAddressSync, getTokenMetadata, mintTo, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';

const RPC = 'https://api.devnet.solana.com';
const FACTORY = new PublicKey('9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYS = new PublicKey('11111111111111111111111111111111');

const disc = (n) => createHash('sha256').update('global:' + n).digest().subarray(0, 8);
const u8 = (v) => Buffer.from([v & 0xff]);
const bl = (b) => Buffer.from([b ? 1 : 0]);
const u16 = (v) => { const a = Buffer.alloc(2); a.writeUInt16LE(Number(v)); return a; };
const u32 = (v) => { const a = Buffer.alloc(4); a.writeUInt32LE(Number(v)); return a; };
const u64 = (v) => { const a = Buffer.alloc(8); a.writeBigUInt64LE(BigInt(v)); return a; };
const sstr = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };
const seed = (s) => Buffer.from(s, 'utf8');
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const fmt = (b, d) => (Number(b) / 10 ** d).toLocaleString('pt-BR');

async function main() {
  const c = new Connection(RPC, 'confirmed');
  const creatorKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.HOME + '/.config/solana/id.json', 'utf8'))));
  const creator = creatorKp.publicKey;
  console.log('Criador:', creator.toBase58(), '| saldo:', (await c.getBalance(creator)) / 1e9, 'SOL\n');

  // ---- Parâmetros da moeda ----
  const NAME = 'Casa da Moeda Digital', SYMBOL = 'CMD', DECIMALS = 9;
  const WHOLE = 1_000_000n;                   // 1 milhão de tokens
  const supplyBase = WHOLE * 10n ** BigInt(DECIMALS);
  const tokenProgram = TOKEN_2022_PROGRAM_ID;
  const mintKp = Keypair.generate(), mint = mintKp.publicKey;
  const creatorAta = getAssociatedTokenAddressSync(mint, creator, false, tokenProgram);
  const tokenInfo = pda([seed('info'), mint.toBuffer()], FACTORY);

  console.log('1) CRIANDO a moeda (Token-2022) + cunhando 100% do supply...');
  const data = Buffer.concat([
    disc('create_custom_token'),
    sstr(NAME), sstr(SYMBOL), sstr('https://casadamoeda.exemplo/cmd.json'),
    u8(DECIMALS), u8(1 /*utility*/), bl(true /*is2022*/), u64(supplyBase),
    bl(false /*revoke_mint: NÃO, mantemos p/ cunhar mais*/), bl(true /*revoke_freeze*/), bl(false /*revoke_update*/),
    u16(0 /*sem taxa*/), bl(false /*sem hook*/), bl(false), bl(false),
  ]);
  const ix = new TransactionInstruction({ programId: FACTORY, data, keys: [
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: mint, isSigner: true, isWritable: true },
    { pubkey: creatorAta, isSigner: false, isWritable: true },
    { pubkey: tokenInfo, isSigner: false, isWritable: true },
    { pubkey: tokenProgram, isSigner: false, isWritable: false },
    { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SYS, isSigner: false, isWritable: false },
  ]});
  const sig1 = await sendAndConfirmTransaction(c, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), ix), [creatorKp, mintKp], { commitment: 'confirmed' });
  console.log('   tx:', sig1);

  // ---- Verificação pós-criação ----
  let m = await getMint(c, mint, 'confirmed', tokenProgram);
  let acc = await getAccount(c, creatorAta, 'confirmed', tokenProgram);
  const md = await getTokenMetadata(c, mint, 'confirmed', tokenProgram);
  console.log('   mint:', mint.toBase58());
  console.log('   nome/símbolo on-chain:', md?.name, '/', md?.symbol);
  console.log('   decimais:', m.decimals, '| supply cunhado:', fmt(m.supply, m.decimals), SYMBOL);
  console.log('   saldo do criador:', fmt(acc.amount, m.decimals), SYMBOL);
  console.log('   mint authority:', m.mintAuthority?.toBase58() ?? 'NENHUMA', '| freeze authority:', m.freezeAuthority?.toBase58() ?? 'NENHUMA');

  // ---- CUNHAGEM adicional (mint authority = criador) ----
  console.log('\n2) CUNHANDO mais 500.000', SYMBOL, '(mint authority = criador)...');
  const extra = 500_000n * 10n ** BigInt(DECIMALS);
  const sig2 = await mintTo(c, creatorKp, mint, creatorAta, creator, extra, [], { commitment: 'confirmed' }, tokenProgram);
  console.log('   tx:', sig2);
  m = await getMint(c, mint, 'confirmed', tokenProgram);
  acc = await getAccount(c, creatorAta, 'confirmed', tokenProgram);
  console.log('   NOVO supply:', fmt(m.supply, m.decimals), SYMBOL, '| saldo do criador:', fmt(acc.amount, m.decimals), SYMBOL);

  console.log('\n✅ Moeda criada e cunhada. Explorer:');
  console.log('   https://explorer.solana.com/address/' + mint.toBase58() + '?cluster=devnet');
}
main().catch((e) => { console.error('FALHOU:', e.message || e); process.exit(1); });
