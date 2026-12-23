// Primitivas criptográficas: JSON canônico, SHA-256, Ed25519, Keccak-256 (EIP-55), Base58, TOTP, AES-GCM.
import crypto from 'node:crypto';
import { err } from './errors.js';

// ---------- Hash / JSON canônico ----------
export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** JSON determinístico: chaves ordenadas, sem undefined, sem NaN/Infinity. */
export function canonicalize(value) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw err('CANONICAL_INVALID', 'Número não finito não é canonicalizável.');
      return JSON.stringify(value);
    case 'string': return JSON.stringify(value);
    case 'bigint': throw err('CANONICAL_INVALID', 'BigInt deve ser serializado como string.');
    case 'object': {
      if (Array.isArray(value)) return '[' + value.map((v) => (v === undefined ? 'null' : canonicalize(v))).join(',') + ']';
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
    }
    default: throw err('CANONICAL_INVALID', `Tipo não suportado: ${typeof value}`);
  }
}
export const hashObject = (obj) => sha256Hex(canonicalize(obj));

export function randomId(prefix, bytes = 10) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

export function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------- Ed25519 ----------
export function generateEd25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

export function parsePublicKeyPem(pem) {
  let key;
  try { key = crypto.createPublicKey(pem); } catch { throw err('INVALID_PUBLIC_KEY', 'Chave pública PEM inválida.'); }
  if (key.asymmetricKeyType !== 'ed25519') throw err('UNSUPPORTED_KEY_TYPE', 'Somente chaves Ed25519 são aceitas.');
  return key;
}

export function keyIdOf(publicKeyPem) {
  const key = parsePublicKeyPem(publicKeyPem);
  const der = key.export({ type: 'spki', format: 'der' });
  return 'kkey_' + sha256Hex(der).slice(0, 24);
}

/** Signer local. A chave privada nunca é persistida pelo registro; vem do ambiente/arquivo/KMS. */
export class Ed25519Signer {
  #privateKey;
  constructor({ privateKeyPem, publicKeyPem }) {
    try { this.#privateKey = crypto.createPrivateKey(privateKeyPem); } catch { throw err('INVALID_PRIVATE_KEY', 'Chave privada inválida.', 500); }
    this.publicKeyPem = publicKeyPem ?? crypto.createPublicKey(this.#privateKey).export({ type: 'spki', format: 'pem' });
    this.keyId = keyIdOf(this.publicKeyPem);
  }
  sign(canonicalString) {
    return { alg: 'Ed25519', keyId: this.keyId, value: crypto.sign(null, Buffer.from(canonicalString), this.#privateKey).toString('base64') };
  }
  toJSON() { return { keyId: this.keyId }; }
}

export function verifySignature(canonicalString, signatureB64, publicKeyPem) {
  try {
    const key = parsePublicKeyPem(publicKeyPem);
    return crypto.verify(null, Buffer.from(canonicalString), key, Buffer.from(signatureB64, 'base64'));
  } catch { return false; }
}

// ---------- Base58 / Solana ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Decode(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  let n = 0n;
  for (const ch of str) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0;
  for (const ch of str) { if (ch === '1') zeros++; else break; }
  return Buffer.concat([Buffer.alloc(zeros), bytes]);
}
export function base58Encode(buf) {
  let n = BigInt('0x' + (buf.length ? Buffer.from(buf).toString('hex') : '0'));
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out;
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
/** Verifica assinatura Ed25519 usando um endereço Solana (chave pública de 32 bytes). */
export function verifySolanaSignature(address, messageUtf8, signature) {
  const raw = base58Decode(address);
  if (!raw || raw.length !== 32) return false;
  const sig = decodeSolanaSignature(signature);
  if (!sig) return false;
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(messageUtf8), key, sig);
  } catch { return false; }
}
/** Assinatura Ed25519 (64 bytes) em base64 ou em base58 (formato que carteiras e a CLI da Solana mostram). */
export function decodeSolanaSignature(signature) {
  if (typeof signature !== 'string') return null;
  const s = signature.trim();
  if (/^[A-Za-z0-9+/]{86}==$/.test(s)) return Buffer.from(s, 'base64');
  const b58 = base58Decode(s);
  return b58 && b58.length === 64 ? b58 : null;
}

// ---------- Keccak-256 (para EIP-55) ----------
const M64 = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];
const rotl = (x, n) => ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64;

function keccakF(st) {
  const bc = new Array(5);
  for (let round = 0; round < 24; round++) {
    for (let i = 0; i < 5; i++) bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5] ^ rotl(bc[(i + 1) % 5], 1);
      for (let j = 0; j < 25; j += 5) st[j + i] ^= t;
    }
    let t = st[1];
    for (let i = 0; i < 24; i++) {
      const j = PILN[i];
      const tmp = st[j];
      st[j] = rotl(t, ROTC[i]);
      t = tmp;
    }
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = st[j + i];
      for (let i = 0; i < 5; i++) st[j + i] ^= (~bc[(i + 1) % 5] & M64) & bc[(i + 2) % 5];
    }
    st[0] ^= RC[round];
  }
}

export function keccak256(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const rate = 136;
  const padLen = rate - (data.length % rate);
  const padded = Buffer.concat([data, Buffer.alloc(padLen)]);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const st = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) st[i] ^= padded.readBigUInt64LE(off + i * 8);
    keccakF(st);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(st[i], i * 8);
  return out;
}

export function toChecksumAddress(address) {
  const lower = address.toLowerCase().replace(/^0x/, '');
  const hash = keccak256(Buffer.from(lower, 'ascii')).toString('hex');
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

// ---------- TOTP (RFC 6238, SHA-1, 6 dígitos, passo 30s) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw err('INVALID_BASE32', 'Segredo TOTP inválido.');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const generateTotpSecret = () => base32Encode(crypto.randomBytes(20));

export function totpAt(secretB32, timeMs, step = 30) {
  const counter = Math.floor(timeMs / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(code % 1_000_000).padStart(6, '0');
}
/** Retorna o passo (counter) válido ou null. Janela ±1 passo. */
export function verifyTotp(secretB32, code, timeMs, window = 1, step = 30) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const base = Math.floor(timeMs / 1000 / step);
  for (let w = -window; w <= window; w++) {
    if (timingSafeEqualStr(totpAt(secretB32, (base + w) * step * 1000, step), String(code))) return base + w;
  }
  return null;
}

// ---------- AES-256-GCM para segredos em repouso ----------
export function encryptSecret(plain, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw err('INVALID_DATA_KEY', 'KIRYAT_DATA_KEY deve ter 32 bytes (64 hex).', 500);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}
export function decryptSecret(blob, keyHex) {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw err('INVALID_SECRET_BLOB', 'Formato de segredo desconhecido.', 500);
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}
