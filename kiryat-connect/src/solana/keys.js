// Endereços Solana sem biblioteca externa: base58, curva ed25519 (só o teste "está na curva") e endereços derivados.
// Nada aqui assina ou guarda chave: o serviço só LÊ a rede.
import { createHash } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));

/** Bytes → texto base58. */
export function encodeBase58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = '1' + out; }
  return out;
}

/** Texto base58 → bytes. Lança erro em caractere inválido. */
export function decodeBase58(text) {
  let n = 0n;
  for (const c of text) {
    const v = INDEX.get(c);
    if (v === undefined) throw new Error('base58 inválido');
    n = n * 58n + v;
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of text) { if (c !== '1') break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

/** Endereço Solana válido: base58 que decodifica em exatamente 32 bytes e volta ao mesmo texto. */
export function isAddress(text) {
  if (typeof text !== 'string' || text.length < 32 || text.length > 44) return false;
  try { const b = decodeBase58(text); return b.length === 32 && encodeBase58(b) === text; } catch { return false; }
}

export function addressToBytes(text) {
  if (!isAddress(text)) throw new Error('endereço inválido');
  return decodeBase58(text);
}

// ── ed25519: um endereço derivado (PDA) é, por definição, um ponto FORA da curva ──
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const mod = (a) => ((a % P) + P) % P;
function pow(base, exp) {
  let r = 1n, b = mod(base), e = exp;
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}
/** O ponto codificado nestes 32 bytes existe na curva ed25519? */
export function isOnCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  // x² = u/v tem solução?  candidato x = u·v³·(u·v⁷)^((p−5)/8)
  const v3 = (v * v % P) * v % P, v7 = (v3 * v3 % P) * v % P;
  const x = (u * v3 % P) * pow(u * v7, (P - 5n) / 8n) % P;
  const vx2 = (v * x % P) * x % P;
  return vx2 === u || vx2 === mod(-u);
}

const MARKER = new TextEncoder().encode('ProgramDerivedAddress');
const asBytes = (s) => (typeof s === 'string' ? new TextEncoder().encode(s) : s);

/** Endereço derivado de seeds + programa. Devolve null se cair na curva (bump inválido). */
export function createProgramAddress(seeds, programId) {
  const h = createHash('sha256');
  for (const s of seeds) { const b = asBytes(s); if (b.length > 32) throw new Error('seed maior que 32 bytes'); h.update(b); }
  h.update(addressToBytes(programId)); h.update(MARKER);
  const out = new Uint8Array(h.digest());
  return isOnCurve(out) ? null : encodeBase58(out);
}

/** Endereço derivado canônico (maior bump que cai fora da curva). */
export function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const address = createProgramAddress([...seeds, Uint8Array.of(bump)], programId);
    if (address) return { address, bump };
  }
  throw new Error('nenhum bump válido');
}

/**
 * Forma pública de uma carteira administradora (decisão do responsável, 2026-12-28): no máximo 6 caracteres do MEIO
 * do endereço, com o começo e o fim ocultos. Mesma regra do Kiryat Ident. null continua null.
 */
export function maskAddress(address) {
  if (address == null) return null;
  if (typeof address !== 'string' || address.length < 14) return '***';
  const mid = Math.floor(address.length / 2);
  return '***' + address.slice(mid - 3, mid + 3) + '***';
}
