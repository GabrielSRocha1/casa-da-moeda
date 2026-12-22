// Endereços derivados de programa (PDA) da Solana e leitura da conta de metadados Metaplex, sem dependências.
// Mesma derivação usada no Kiryat Scan (kiryat-scan/src/util/solana-pda.ts), conferida contra contas reais da mainnet.
import crypto from 'node:crypto';
import { base58Decode, base58Encode } from '../core/crypto.js';

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n; // -121665/121666 mod p
const mod = (a) => ((a % P) + P) % P;
function pow(b, e) {
  let r = 1n; let x = mod(b);
  while (e > 0n) { if (e & 1n) r = mod(r * x); x = mod(x * x); e >>= 1n; }
  return r;
}

/** true se os 32 bytes decodificam para um ponto válido da curva Ed25519 (RFC 8032 §5.1.3). */
export function isOnCurve(bytes) {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = mod(y * y); const u = mod(y2 - 1n); const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const x = mod(u * v3 * pow(u * v3 * v3 * v, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 !== u && vx2 !== mod(-u)) return false;
  if (u === 0n && (bytes[31] & 0x80) !== 0) return false;
  return true;
}

/** Equivalente a PublicKey.findProgramAddressSync: primeiro bump (255→0) cujo hash cai FORA da curva. */
export function findProgramAddress(seeds, programId) {
  let pid; try { pid = Buffer.from(base58Decode(programId)); } catch { return null; }
  if (pid.length !== 32 || seeds.some((s) => s.length > 32)) return null;
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256').update(Buffer.concat([...seeds, Buffer.from([bump]), pid, Buffer.from('ProgramDerivedAddress')])).digest();
    if (!isOnCurve(h)) return { address: base58Encode(h), bump };
  }
  return null;
}

export const METAPLEX_METADATA_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

/** Conta de metadados Metaplex de um mint: PDA ["metadata", programa, mint]. */
export function metaplexMetadataAddress(mint) {
  let m; let pid;
  try { m = Buffer.from(base58Decode(mint)); pid = Buffer.from(base58Decode(METAPLEX_METADATA_PROGRAM)); } catch { return null; }
  if (m.length !== 32) return null;
  return findProgramAddress([Buffer.from('metadata'), pid, m], METAPLEX_METADATA_PROGRAM)?.address ?? null;
}

/**
 * Layout Borsh da conta Metadata: key u8 (4), updateAuthority 32, mint 32, name/symbol/uri (u32 + bytes, preenchidos com \0),
 * sellerFeeBasisPoints u16, creators Option<Vec<34 bytes>>, primarySaleHappened bool, isMutable bool.
 * Devolve null se a conta não for de metadados DESTE mint.
 */
export function parseMetaplexMetadata(data, expectedMint) {
  const b = Buffer.from(data);
  if (b.length < 1 + 32 + 32 + 12 || b[0] !== 4) return null;
  if (base58Encode(b.subarray(33, 65)) !== expectedMint) return null;
  let off = 65;
  const read = (max) => {
    if (off + 4 > b.length) return undefined;
    const len = b.readUInt32LE(off); off += 4;
    if (len > max || off + len > b.length) return undefined;
    const s = b.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim(); off += len;
    return s.length ? s : null;
  };
  const name = read(64); const symbol = read(32); const uri = read(256);
  if (name === undefined || symbol === undefined || uri === undefined) return null;
  let isMutable = null;
  if (off + 3 <= b.length) {
    off += 2; // sellerFeeBasisPoints
    const has = b[off]; off += 1;
    let ok = has === 0 || has === 1;
    if (ok && has === 1) { if (off + 4 <= b.length) { const n = b.readUInt32LE(off); off += 4 + n * 34; ok = n <= 5 && off <= b.length; } else ok = false; }
    if (ok && off + 2 <= b.length && b[off + 1] <= 1) isMutable = b[off + 1] === 1;
  }
  return { updateAuthority: base58Encode(b.subarray(1, 33)), name, symbol, uri, isMutable };
}
