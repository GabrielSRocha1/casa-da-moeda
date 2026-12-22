import { createHash } from 'node:crypto';

/** Codecs puros (sem dependências) usados na validação/normalização de endereços e hashes. */

export const sha256 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();
export const sha256d = (b: Uint8Array): Buffer => sha256(sha256(b));

// ───────────── hex ─────────────
export function isHex(s: string, bytes?: number): boolean {
  return /^[0-9a-fA-F]*$/.test(s) && s.length % 2 === 0 && (bytes === undefined || s.length === bytes * 2);
}
export const hexToBytes = (h: string): Buffer => Buffer.from(h.replace(/^0x/i, ''), 'hex');
export const bytesToHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

// ───────────── base58 (alfabeto Bitcoin e Ripple) ─────────────
export const B58_BITCOIN = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const B58_RIPPLE = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';

export function base58Encode(bytes: Uint8Array, alphabet = B58_BITCOIN): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = alphabet[Number(n % 58n)]! + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = alphabet[0]! + out;
  }
  return out;
}

export function base58Decode(s: string, alphabet = B58_BITCOIN): Buffer | null {
  if (s.length === 0) return Buffer.alloc(0);
  let n = 0n;
  for (const ch of s) {
    const i = alphabet.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0;
  for (const ch of s) {
    if (ch !== alphabet[0]) break;
    zeros++;
  }
  body = Buffer.concat([Buffer.alloc(zeros), body]);
  return body;
}

/** base58check (checksum = 4 primeiros bytes de sha256d). Devolve o payload (com byte de versão) ou null. */
export function base58CheckDecode(s: string, alphabet = B58_BITCOIN): Buffer | null {
  const raw = base58Decode(s, alphabet);
  if (!raw || raw.length < 5) return null;
  const payload = raw.subarray(0, -4);
  const sum = raw.subarray(-4);
  return sha256d(payload).subarray(0, 4).equals(sum) ? payload : null;
}
export function base58CheckEncode(payload: Uint8Array, alphabet = B58_BITCOIN): string {
  return base58Encode(Buffer.concat([payload, sha256d(payload).subarray(0, 4)]), alphabet);
}

// ───────────── bech32 / bech32m ─────────────
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}
const hrpExpand = (hrp: string): number[] => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

export interface Bech32Decoded {
  hrp: string;
  words: number[];
  variant: 'bech32' | 'bech32m';
}
export function bech32Decode(s: string, maxLen = 90): Bech32Decoded | null {
  if (s.length < 8 || s.length > maxLen) return null;
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
  const str = s.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length) return null;
  const hrp = str.slice(0, pos);
  const words: number[] = [];
  for (const ch of str.slice(pos + 1)) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    words.push(i);
  }
  const pm = polymod([...hrpExpand(hrp), ...words]);
  const variant = pm === 1 ? 'bech32' : pm === 0x2bc830a3 ? 'bech32m' : null;
  if (!variant) return null;
  return { hrp, words: words.slice(0, -6), variant };
}
export function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from) return null;
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || (acc << (to - bits)) & maxv) return null;
  return out;
}
export function bech32Encode(hrp: string, words: number[], variant: 'bech32' | 'bech32m'): string {
  const c = variant === 'bech32' ? 1 : 0x2bc830a3;
  const pm = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ c;
  const chk = Array.from({ length: 6 }, (_, i) => (pm >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...chk].map((w) => B32[w]).join('');
}

// ───────────── base32 (RFC 4648, usado em Stellar) / base64 ─────────────
const B32R = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Decode(s: string): Buffer | null {
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of s) {
    const i = B32R.indexOf(ch);
    if (i < 0) return null;
    acc = (acc << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}
export function base32Encode(b: Uint8Array): string {
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32R[(acc >> bits) & 31];
    }
  }
  if (bits) out += B32R[(acc << (5 - bits)) & 31];
  return out;
}

/** CRC16-XMODEM (poly 0x1021, init 0) — Stellar (little-endian) e TON (big-endian). */
export function crc16xmodem(b: Uint8Array): number {
  let crc = 0;
  for (const x of b) {
    crc ^= x << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

// ───────────── keccak-256 (NÃO é SHA3-256: padding 0x01) ─────────────
const M64 = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];
const rotl = (x: bigint, n: number): bigint => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);

function keccakF(s: bigint[]): void {
  for (let round = 0; round < 24; round++) {
    const C = Array.from({ length: 5 }, (_, x) => s[x]! ^ s[x + 5]! ^ s[x + 10]! ^ s[x + 15]! ^ s[x + 20]!);
    for (let x = 0; x < 5; x++) {
      const D = C[(x + 4) % 5]! ^ rotl(C[(x + 1) % 5]!, 1);
      for (let y = 0; y < 5; y++) s[x + 5 * y] = s[x + 5 * y]! ^ D;
    }
    const B = new Array<bigint>(25).fill(0n);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y]!, ROT[x]![y]!);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s[x + 5 * y] = B[x + 5 * y]! ^ (~B[(x + 1) % 5 + 5 * y]! & M64 & B[(x + 2) % 5 + 5 * y]!);
    s[0] = s[0]! ^ RC[round]!;
  }
}
export function keccak256(data: Uint8Array): Buffer {
  const rate = 136;
  const padLen = rate - (data.length % rate);
  const msg = Buffer.concat([data, Buffer.alloc(padLen)]);
  msg[data.length] = (msg[data.length] ?? 0) ^ 0x01;
  msg[msg.length - 1] = (msg[msg.length - 1] ?? 0) ^ 0x80;
  const s = new Array<bigint>(25).fill(0n);
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) s[i] = s[i]! ^ msg.readBigUInt64LE(off + i * 8);
    keccakF(s);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i]!, i * 8);
  return out;
}
