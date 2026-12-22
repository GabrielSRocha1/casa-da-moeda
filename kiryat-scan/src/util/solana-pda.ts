import { base58Decode, base58Encode, sha256 } from './codecs.ts';

/** Endereços derivados de programa (PDA) da Solana, sem dependências: SHA-256 + teste "fora da curva" Ed25519. */
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n; // -121665/121666 mod p
const mod = (a: bigint): bigint => ((a % P) + P) % P;
function pow(b: bigint, e: bigint): bigint {
  let r = 1n; let x = mod(b);
  while (e > 0n) { if (e & 1n) r = mod(r * x); x = mod(x * x); e >>= 1n; }
  return r;
}

/** true se os 32 bytes decodificam para um ponto válido da curva Ed25519 (RFC 8032 §5.1.3). */
export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  if (y >= P) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  // x² = u/v tem raiz? Candidato x = u·v³·(u·v⁷)^((p−5)/8); válido se v·x² = ±u.
  const v3 = mod(v * v * v);
  const x = mod(u * v3 * pow(u * v3 * v3 * v, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 !== u && vx2 !== mod(-u)) return false;
  // x = 0 com o bit de sinal ligado não é uma codificação válida
  if (u === 0n && (bytes[31]! & 0x80) !== 0) return false;
  return true;
}

/** Equivalente a PublicKey.findProgramAddressSync: primeiro bump (255→0) cujo hash cai FORA da curva. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): { address: string; bump: number } | null {
  const pid = base58Decode(programId);
  if (!pid || pid.length !== 32 || seeds.some((s) => s.length > 32)) return null;
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(Buffer.concat([...seeds, Uint8Array.of(bump), pid, Buffer.from('ProgramDerivedAddress')]));
    if (!isOnCurve(h)) return { address: base58Encode(h), bump };
  }
  return null;
}

export const METAPLEX_METADATA_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

/** Conta de metadados Metaplex de um mint: PDA ["metadata", programa, mint]. */
export function metaplexMetadataAddress(mint: string): string | null {
  const m = base58Decode(mint); const pid = base58Decode(METAPLEX_METADATA_PROGRAM);
  if (!m || m.length !== 32 || !pid) return null;
  return findProgramAddress([Buffer.from('metadata'), pid, m], METAPLEX_METADATA_PROGRAM)?.address ?? null;
}

/** Lê name/symbol/uri do layout Borsh da conta Metadata (key u8, updateAuthority 32, mint 32, três strings u32+bytes com preenchimento \0). */
export function parseMetaplexMetadata(data: Uint8Array, expectedMint: string): { name: string | null; symbol: string | null; uri: string | null } | null {
  const b = Buffer.from(data);
  if (b.length < 1 + 32 + 32 + 12 || b[0] !== 4) return null; // 4 = Key::MetadataV1
  if (base58Encode(b.subarray(33, 65)) !== expectedMint) return null;
  let off = 65;
  const read = (max: number): string | null | undefined => {
    if (off + 4 > b.length) return undefined;
    const len = b.readUInt32LE(off); off += 4;
    if (len > max || off + len > b.length) return undefined;
    const s = b.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim(); off += len;
    return s.length ? s : null;
  };
  const name = read(64); const symbol = read(32); const uri = read(256);
  if (name === undefined || symbol === undefined || uri === undefined) return null;
  return { name, symbol, uri };
}
