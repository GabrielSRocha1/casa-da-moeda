import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP (RFC 6238) e criptografia do segredo — implementado com node:crypto,
 * sem dependências externas. Compatível com Google Authenticator/Authy/1Password
 * (SHA-1, 6 dígitos, passo de 30 s — o perfil que os apps suportam de fato).
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
/** Janela de tolerância: aceita o passo anterior e o seguinte (clock skew de ±30 s). */
const WINDOW = 1;

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('base32 inválido');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Gera um segredo TOTP novo (20 bytes, como recomenda a RFC 4226). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

function hotp(secret: Buffer, counter: bigint): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const digest = createHmac('sha1', secret).update(msg).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code = ((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS).toString().padStart(DIGITS, '0');
  return code;
}

/** Código TOTP para um instante (default: agora). Exportado para os testes gerarem códigos válidos. */
export function totpCode(secretB32: string, atMs = Date.now()): string {
  return hotp(base32Decode(secretB32), BigInt(Math.floor(atMs / 1000 / STEP_SECONDS)));
}

/** Verifica o código com janela ±1 passo e comparação em tempo constante. */
export function verifyTotp(secretB32: string, code: string, atMs = Date.now()): boolean {
  const normalized = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;
  const counter = BigInt(Math.floor(atMs / 1000 / STEP_SECONDS));
  const secret = base32Decode(secretB32);
  const given = Buffer.from(normalized);
  for (let i = -WINDOW; i <= WINDOW; i++) {
    const expected = Buffer.from(hotp(secret, counter + BigInt(i)));
    if (expected.length === given.length && timingSafeEqual(expected, given)) return true;
  }
  return false;
}

/** URL otpauth:// para o QR code do app autenticador. */
export function otpauthUrl(secretB32: string, accountEmail: string, issuer = 'Casa da Moeda'): string {
  const label = encodeURIComponent(`${issuer}:${accountEmail}`);
  const params = new URLSearchParams({ secret: secretB32, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------------------------------------------------------------- Criptografia do segredo em repouso

/** Aceita a chave em base64 ou hex; exige exatamente 32 bytes. */
export function parseMfaKey(raw: string): Buffer {
  const tryBufs = [/^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : null, Buffer.from(raw, 'base64')];
  for (const b of tryBufs) if (b && b.length === 32) return b;
  throw new Error('MFA_TOTP_KEY deve ter 32 bytes (base64 ou hex).');
}

/** AES-256-GCM: devolve iv.tag.ciphertext em base64 — nunca registre o retorno em log. */
export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
}

export function decryptSecret(enc: string, key: Buffer): string {
  const [ivB64, tagB64, ctB64] = enc.split('.');
  if (!ivB64 || !tagB64 || !ctB64) throw new Error('segredo MFA corrompido');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
}
