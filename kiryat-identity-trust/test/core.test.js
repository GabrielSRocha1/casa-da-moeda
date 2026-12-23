import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, toChecksumAddress, base32Encode, totpAt, verifyTotp, canonicalize, Ed25519Signer, generateEd25519KeyPair, verifySignature, base58Decode, encryptSecret, decryptSecret } from '../src/core/crypto.js';
import { parseDec, fmtDec, rawToScaled, ratioBps } from '../src/core/decimal.js';
import { NetworkRegistry } from '../src/core/networks.js';
import { AuditLog, ChangeHistory, redact } from '../src/core/audit.js';
import { Store } from '../src/core/store.js';
import { newSolWallet, makeClock } from './helpers.js';

test('keccak256 — vetores conhecidos', () => {
  assert.equal(keccak256('').toString('hex'), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256('abc').toString('hex'), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});

test('EIP-55 — vetor oficial', () => {
  assert.equal(toChecksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
});

test('TOTP — vetor RFC 6238 e anti-janela', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totpAt(secret, 59_000), '287082');
  assert.equal(verifyTotp(secret, '287082', 59_000), 1);
  assert.equal(verifyTotp(secret, '287082', 59_000 + 5 * 60_000), null);
  assert.equal(verifyTotp(secret, 'abcdef', 59_000), null);
});

test('JSON canônico é determinístico e rejeita NaN', () => {
  assert.equal(canonicalize({ b: 1, a: [2, { d: 1, c: undefined }] }), '{"a":[2,{"d":1}],"b":1}');
  assert.throws(() => canonicalize({ a: NaN }));
});

test('Ed25519: assina, verifica e detecta adulteração', () => {
  const kp = generateEd25519KeyPair(); const s = new Ed25519Signer(kp);
  const sig = s.sign('mensagem');
  assert.ok(verifySignature('mensagem', sig.value, kp.publicKeyPem));
  assert.ok(!verifySignature('mensagem!', sig.value, kp.publicKeyPem));
});

test('AES-GCM de segredos em repouso', () => {
  const key = 'ab'.repeat(32);
  const blob = encryptSecret('segredo', key);
  assert.equal(decryptSecret(blob, key), 'segredo');
  const [v, iv, tag, enc] = blob.split('.');
  const bytes = Buffer.from(enc, 'base64'); bytes[0] ^= 0xff;
  assert.throws(() => decryptSecret([v, iv, tag, bytes.toString('base64')].join('.')));
});

test('Decimal exato: sem float, sem precisão perdida', () => {
  assert.equal(fmtDec(parseDec('0.1') + parseDec('0.2')), '0.3');
  assert.equal(fmtDec(rawToScaled('123456789', 6)), '123.456789');
  assert.equal(ratioBps(parseDec('99'), parseDec('100')), 9900n);
  assert.throws(() => parseDec('1.0000001'));
  assert.throws(() => parseDec('-1'));
  assert.throws(() => parseDec(1.5));
});

test('Redes: normalização, checksum EVM e divergência rede/endereço', () => {
  const n = new NetworkRegistry();
  const sol = newSolWallet().address;
  assert.equal(n.normalizeAddress('solana', sol), sol);
  assert.equal(n.normalizeAddress('ethereum', '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
  assert.throws(() => n.normalizeAddress('ethereum', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'), { code: 'INVALID_CHECKSUM' });
  assert.throws(() => n.normalizeAddress('ethereum', sol), { code: 'ADDRESS_NETWORK_MISMATCH' });
  assert.throws(() => n.normalizeAddress('solana', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'), { code: 'ADDRESS_NETWORK_MISMATCH' });
  assert.throws(() => n.normalizeAddress('solana', 'abc'), { code: 'INVALID_ADDRESS' });
  assert.throws(() => n.normalizeAddress('tron', 'T...'), { code: 'NETWORK_ADAPTER_PENDING' });
  assert.throws(() => n.normalizeAddress('nowhere', sol), { code: 'UNKNOWN_NETWORK' });
  assert.equal(base58Decode(sol).length, 32);
});

test('Auditoria: cadeia de hash detecta adulteração e redige segredos', () => {
  const store = new Store(); const clock = makeClock();
  const a = new AuditLog(store, clock.fn);
  a.record({ actor: 'x', action: 'one', details: { apiKey: 'segredo', ok: 1 } });
  a.record({ actor: 'x', action: 'two' });
  assert.deepEqual(a.verify(), { valid: true, entries: 2 });
  assert.equal(a.list()[1].details.apiKey, '[REDACTED]');
  const log = store.readLog('audit'); log[0].actor = 'hacker';
  const store2 = new Store(); for (const e of log) store2.append('audit', e);
  assert.equal(new AuditLog(store2, clock.fn).verify().valid, false);
  assert.equal(redact({ nested: { privateKey: 'k', totpSecret: 's', name: 'n' } }).nested.name, 'n');
});

test('Histórico de alterações registra campos modificados', () => {
  const h = new ChangeHistory(new Store(), makeClock().fn);
  h.record({ entity: 'x', id: '1', action: 'updated', actor: 'a', before: { a: 1, b: 2 }, after: { a: 1, b: 3 } });
  assert.deepEqual(h.list('x', '1')[0].changedFields, ['b']);
});

test('verifySolanaSignature aceita assinatura em base64 e em base58; recusa formato ou assinatura errados', async () => {
  const { verifySolanaSignature, base58Encode } = await import('../src/core/crypto.js');
  const w = newSolWallet(); const msg = 'kiryat-issuer-wallet-verification:v1\nnonce:abc';
  const b64 = w.sign(msg); const b58 = base58Encode(Buffer.from(b64, 'base64'));
  assert.equal(verifySolanaSignature(w.address, msg, b64), true);
  assert.equal(verifySolanaSignature(w.address, msg, b58), true);
  assert.equal(verifySolanaSignature(w.address, msg, '  ' + b58 + '\n'), true, 'espaços de colagem são ignorados');
  assert.equal(verifySolanaSignature(w.address, msg + 'x', b58), false);
  assert.equal(verifySolanaSignature(newSolWallet().address, msg, b58), false);
  for (const bad of ['', 'abc', b64.slice(0, 40), b58.slice(0, 40), null, undefined, 12]) assert.equal(verifySolanaSignature(w.address, msg, bad), false);
});
