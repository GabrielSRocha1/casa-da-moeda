// Autenticação servidor-servidor (OAuth 2.0 client credentials + JWT EdDSA). Tudo aqui roda contra a API real em memória.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createKiryat } from '../src/index.js';
import { Store } from '../src/core/store.js';
import { createApp } from '../src/api/app.js';
import { generateEd25519KeyPair, keyIdOf, totpAt } from '../src/core/crypto.js';
import { signJwt, ASSERTION_TYPE, SERVICE_SCOPES } from '../src/service-auth.js';
import { makeClock } from './helpers.js';

const ISSUER = 'https://ident.exemplo.test';
const DATA_KEY = 'ab'.repeat(32);

function setupSvc({ enabled = true, requireTls = false } = {}) {
  const clock = makeClock();
  const serverKey = generateEd25519KeyPair();
  const k = createKiryat({ store: new Store(), clock: clock.fn, dataKey: DATA_KEY, serviceAuth: enabled ? { signingKeyPem: serverKey.privateKeyPem, issuer: ISSUER } : {} });
  const app = createApp(k, { requireTls });
  const req = async (method, url, { body, form, headers = {}, ip = '10.0.0.9', secure = false } = {}) => {
    const h = { ...headers }; let raw = null;
    if (form) { raw = new URLSearchParams(form).toString(); h['content-type'] ??= 'application/x-www-form-urlencoded'; }
    else if (body !== undefined) { raw = JSON.stringify(body); h['content-type'] ??= 'application/json'; }
    const r = await app.handleRequest({ method, url, headers: h, body: raw, ip, secure });
    let json = null; try { json = r.body ? JSON.parse(r.body) : null; } catch { /* não é JSON */ }
    return { status: r.status, headers: r.headers, json };
  };
  const newClient = (clientId, allowedScopes) => {
    const kp = generateEd25519KeyPair();
    k.serviceAuth.createClient({ clientId, name: clientId, allowedScopes, publicKeyPem: kp.publicKeyPem }, 'test');
    return { clientId, ...kp, kid: keyIdOf(kp.publicKeyPem) };
  };
  const assertion = (c, over = {}, headerOver = {}) => {
    const now = Math.floor(clock.now / 1000);
    return signJwt({ header: { kid: c.kid, ...headerOver }, payload: { iss: c.clientId, sub: c.clientId, aud: `${ISSUER}/oauth/token`, iat: now, exp: now + 60, jti: crypto.randomBytes(12).toString('hex'), ...over }, privateKey: over.__key ?? c.privateKeyPem });
  };
  const token = (c, scope, extra = {}) => req('POST', '/oauth/token', { form: { grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(c), ...(scope ? { scope } : {}) }, ...extra });
  const whoami = (t, extra = {}) => req('GET', '/api/v1/service/whoami', { headers: { authorization: `Bearer ${t}` }, ...extra });
  const audits = (action) => k.audit.list({ limit: 500 }).filter((e) => e.action === action);
  return { k, app, clock, req, newClient, assertion, token, whoami, audits, serverKey };
}
const BIT = ['issuers:register', 'tokens:register', 'tokens:read'];
const SCAN = ['tokens:read', 'verification:read'];
const tokenForm = (a, scope) => ({ grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: a, ...(scope ? { scope } : {}) });

test('fluxo feliz: assertion → access token JWT de 5 min → rota de serviço', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const r = await s.token(bit);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.token_type, 'Bearer'); assert.equal(r.json.expires_in, 300); assert.equal(r.json.scope, BIT.join(' '));
  assert.equal(r.headers['cache-control'], 'no-store');
  const [h, p] = r.json.access_token.split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString()));
  assert.deepEqual({ alg: h.alg, typ: h.typ, kid: h.kid }, { alg: 'EdDSA', typ: 'at+jwt', kid: s.k.serviceAuth.kid });
  assert.equal(p.iss, ISSUER); assert.equal(p.aud, ISSUER); assert.equal(p.sub, 'kiryat-bit'); assert.equal(p.exp - p.iat, 300);
  const w = await s.whoami(r.json.access_token);
  assert.equal(w.status, 200);
  assert.deepEqual(w.json, { clientId: 'kiryat-bit', name: 'kiryat-bit', scopes: BIT });
  assert.equal(s.audits('service.token_issued').length, 1);
});

test('o token carrega só os scopes pedidos; scope fora do permitido → invalid_scope', async () => {
  const s = setupSvc(); const scan = s.newClient('kiryat-scan', SCAN);
  const one = await s.token(scan, 'tokens:read');
  assert.equal(one.json.scope, 'tokens:read');
  assert.deepEqual((await s.whoami(one.json.access_token)).json.scopes, ['tokens:read']);
  const bad = await s.token(scan, 'tokens:read tokens:register');
  assert.equal(bad.status, 400); assert.equal(bad.json.error, 'invalid_scope');
  assert.equal(s.audits('service.auth_failed').at(-1).details.reason, 'scope_not_allowed');
});

test('JWKS publica a chave que assina os tokens e ela de fato os verifica', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const jwks = await s.req('GET', '/.well-known/jwks.json');
  assert.equal(jwks.status, 200);
  const [jwk] = jwks.json.keys;
  assert.deepEqual({ kty: jwk.kty, crv: jwk.crv, alg: jwk.alg, use: jwk.use, kid: jwk.kid }, { kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', use: 'sig', kid: s.k.serviceAuth.kid });
  assert.equal(JSON.stringify(jwks.json).includes('"d"'), false, 'nunca expõe a parte privada');
  const t = (await s.token(bit)).json.access_token; const [a, b, sig] = t.split('.');
  assert.equal(crypto.verify(null, Buffer.from(`${a}.${b}`), crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: 'jwk' }), Buffer.from(sig, 'base64url')), true);
});

test('assertion forjada ou malformada → invalid_client 401, sempre a mesma mensagem', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT); const outro = generateEd25519KeyPair();
  const now = Math.floor(s.clock.now / 1000);
  const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT', kid: bit.kid })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: 'kiryat-bit', sub: 'kiryat-bit', aud: ISSUER, iat: now, exp: now + 60, jti: 'aaaaaaaaaaaa' })).toString('base64url')}.`;
  const hs = (() => { const i = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: bit.kid })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: 'kiryat-bit', sub: 'kiryat-bit', aud: ISSUER, iat: now, exp: now + 60, jti: 'bbbbbbbbbbbb' })).toString('base64url')}`; return `${i}.${crypto.createHmac('sha256', bit.publicKeyPem).update(i).digest('base64url')}`; })();
  const cases = {
    'alg=none': none,
    'HS256 com a chave pública como segredo': hs,
    'assinada por outra chave': s.assertion(bit, { __key: outro.privateKeyPem }),
    'kid desconhecido': s.assertion(bit, {}, { kid: 'kkey_naoexiste' }),
    'sub diferente de iss': s.assertion(bit, { sub: 'kiryat-scan' }),
    'cliente inexistente': s.assertion({ ...bit, clientId: 'fantasma' }),
    'aud de outro serviço': s.assertion(bit, { aud: 'https://outro.exemplo.test/oauth/token' }),
    'expirada': s.assertion(bit, { iat: now - 300, exp: now - 200 }),
    'emitida no futuro': s.assertion(bit, { iat: now + 300, exp: now + 360 }),
    'validade longa demais': s.assertion(bit, { exp: now + 3600 }),
    'sem jti': s.assertion(bit, { jti: undefined }),
    'sem exp': s.assertion(bit, { exp: undefined }),
    'lixo': 'isto.nao.e-um-jwt!',
    'ausente': '',
  };
  for (const [nome, a] of Object.entries(cases)) {
    const r = await s.req('POST', '/oauth/token', { form: tokenForm(a) });
    assert.equal(r.status, 401, nome); assert.equal(r.json.error, 'invalid_client', nome);
    assert.equal(r.json.error_description, 'Credenciais do cliente inválidas.', nome);
    assert.equal(r.json.access_token, undefined, nome);
  }
  assert.equal(s.audits('service.auth_failed').length, Object.keys(cases).length);
  assert.equal(s.audits('service.token_issued').length, 0);
});

test('a mesma assertion só vale uma vez (replay recusado)', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT); const a = s.assertion(bit);
  assert.equal((await s.req('POST', '/oauth/token', { form: tokenForm(a) })).status, 200);
  const again = await s.req('POST', '/oauth/token', { form: tokenForm(a) });
  assert.equal(again.status, 401);
  assert.equal(s.audits('service.auth_failed').at(-1).details.reason, 'assertion_replay');
});

test('assertion anterior ao início do processo é recusada (memória de jti não sobrevive a restart)', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const now = Math.floor(s.clock.now / 1000);
  const velha = s.assertion(bit, { iat: now - 50, exp: now + 40 });
  const r = await s.req('POST', '/oauth/token', { form: tokenForm(velha) });
  assert.equal(r.status, 401);
  assert.equal(s.audits('service.auth_failed').at(-1).details.reason, 'assertion_predates_restart');
});

test('requisição de token malformada: grant, tipo de assertion, content-type e parâmetro repetido', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const g = await s.req('POST', '/oauth/token', { form: { ...tokenForm(s.assertion(bit)), grant_type: 'password' } });
  assert.equal(g.status, 400); assert.equal(g.json.error, 'unsupported_grant_type');
  const t = await s.req('POST', '/oauth/token', { form: { ...tokenForm(s.assertion(bit)), client_assertion_type: 'x' } });
  assert.equal(t.status, 400); assert.equal(t.json.error, 'invalid_request');
  const j = await s.req('POST', '/oauth/token', { body: tokenForm(s.assertion(bit)) });
  assert.equal(j.status, 400); assert.equal(j.json.error, 'invalid_request');
  const dup = await s.app.handleRequest({ method: 'POST', url: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials&grant_type=client_credentials', ip: '10.0.0.9' });
  assert.equal(dup.status, 400); assert.equal(JSON.parse(dup.body).error, 'invalid_request');
  assert.equal((await s.req('GET', '/oauth/token')).status, 405);
});

test('access token: expira em 5 min, não aceita adulteração, nem token de outro emissor', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const t = (await s.token(bit)).json.access_token;
  s.clock.advance(299_000); assert.equal((await s.whoami(t)).status, 200);
  s.clock.advance(2_000);
  const exp = await s.whoami(t);
  assert.equal(exp.status, 401); assert.equal(exp.json.error.code, 'UNAUTHORIZED'); assert.equal(exp.headers['www-authenticate'], 'Bearer');

  const fresh = (await s.token(bit)).json.access_token; const [h, p, sig] = fresh.split('.');
  const pl = JSON.parse(Buffer.from(p, 'base64url').toString());
  const forged = `${h}.${Buffer.from(JSON.stringify({ ...pl, scope: SERVICE_SCOPES.join(' '), sub: 'kiryat-bit' })).toString('base64url')}.${sig}`;
  assert.equal((await s.whoami(forged)).status, 401, 'payload trocado');
  const outro = generateEd25519KeyPair();
  const now = Math.floor(s.clock.now / 1000);
  const self = signJwt({ header: { typ: 'at+jwt', kid: s.k.serviceAuth.kid }, payload: { ...pl, iat: now, exp: now + 300 }, privateKey: outro.privateKeyPem });
  assert.equal((await s.whoami(self)).status, 401, 'assinado por chave que não é a do servidor');
  // A própria assertion do cliente não serve de access token.
  assert.equal((await s.whoami(s.assertion(bit))).status, 401);
  assert.equal((await s.req('GET', '/api/v1/service/whoami')).status, 401, 'sem token');
});

test('revogação tem efeito imediato: cliente desativado, chave revogada e scope retirado', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const t1 = (await s.token(bit)).json.access_token;
  s.clock.advance(1000);
  s.k.serviceAuth.setDisabled('kiryat-bit', true, 'adm');
  assert.equal((await s.whoami(t1)).status, 401, 'token já emitido morre na hora');
  assert.equal((await s.token(bit)).status, 401, 'não emite para cliente desativado');
  s.clock.advance(1000);
  s.k.serviceAuth.setDisabled('kiryat-bit', false, 'adm');
  assert.equal((await s.whoami(t1)).status, 401, 'reativar não ressuscita token antigo');
  s.clock.advance(1000);
  const t2 = (await s.token(bit)).json.access_token;
  assert.equal((await s.whoami(t2)).status, 200);

  s.clock.advance(1000);
  s.k.serviceAuth.setScopes('kiryat-bit', ['tokens:read'], 'adm');
  assert.equal((await s.whoami(t2)).status, 401, 'mudar scopes invalida o que foi emitido');
  s.clock.advance(1000);
  const t3 = (await s.token(bit)).json.access_token;
  assert.deepEqual((await s.whoami(t3)).json.scopes, ['tokens:read']);

  s.clock.advance(1000);
  s.k.serviceAuth.revokeKey('kiryat-bit', bit.kid, 'adm');
  assert.equal((await s.whoami(t3)).status, 401);
  assert.equal((await s.token(bit)).status, 401, 'chave revogada não assina mais');
});

test('revogação no MESMO segundo da emissão também derruba o token; o próximo token já nasce válido', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const t1 = (await s.token(bit)).json.access_token;
  s.k.serviceAuth.setScopes('kiryat-bit', ['tokens:read'], 'adm'); // sem avançar o relógio
  assert.equal((await s.whoami(t1)).status, 401);
  assert.equal(s.audits('service.auth_failed').at(-1).details.reason, 'token_revoked');
  const t2 = (await s.token(bit)).json.access_token; // ainda no mesmo segundo
  assert.deepEqual((await s.whoami(t2)).json.scopes, ['tokens:read']);
});

test('rotação: chave nova e antiga convivem; no máximo 2 ativas', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const nova = generateEd25519KeyPair(); const novaKid = keyIdOf(nova.publicKeyPem);
  s.k.serviceAuth.addKey('kiryat-bit', nova.publicKeyPem, 'adm');
  const bitNovo = { ...bit, ...nova, kid: novaKid };
  assert.equal((await s.token(bit)).status, 200); assert.equal((await s.token(bitNovo)).status, 200);
  assert.throws(() => s.k.serviceAuth.addKey('kiryat-bit', generateEd25519KeyPair().publicKeyPem, 'adm'), { code: 'TOO_MANY_KEYS' });
  assert.throws(() => s.k.serviceAuth.addKey('kiryat-bit', nova.publicKeyPem, 'adm'), { code: 'KEY_EXISTS' });
  s.clock.advance(1000);
  s.k.serviceAuth.revokeKey('kiryat-bit', bit.kid, 'adm');
  s.clock.advance(1000);
  assert.equal((await s.token(bit)).status, 401); assert.equal((await s.token(bitNovo)).status, 200);
});

test('credencial de serviço e sessão de operador não se misturam', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  const svc = (await s.token(bit)).json.access_token;
  // token de serviço em rota administrativa → negado
  assert.equal((await s.req('GET', '/api/v1/admin/tokens', { headers: { authorization: `Bearer ${svc}` } })).status, 401);
  assert.equal((await s.req('POST', '/api/v1/admin/service-clients', { headers: { authorization: `Bearer ${svc}` }, body: { clientId: 'intruso', name: 'x', allowedScopes: ['tokens:read'] } })).status, 401);
  // sessão de operador em rota de serviço → negada
  const u = s.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const ses = (await s.req('POST', '/api/v1/admin/session', { body: { apiKey: u.apiKey, otp: totpAt(u.totpSecret, s.clock.now) } })).json.token;
  assert.equal((await s.whoami(ses)).status, 401);
});

test('painel: criar cliente exige user.manage + OTP novo; a listagem nunca traz chave privada', async () => {
  const s = setupSvc();
  const adm = s.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const op = s.k.auth.createUser({ name: 'Beto', role: 'operator' }, 'test');
  const login = async (u) => (await s.req('POST', '/api/v1/admin/session', { body: { apiKey: u.apiKey, otp: totpAt(u.totpSecret, s.clock.now) } })).json.token;
  const kp = generateEd25519KeyPair();
  const body = { clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: SCAN, publicKeyPem: kp.publicKeyPem };
  const opTok = await login(op);
  assert.equal((await s.req('POST', '/api/v1/admin/service-clients', { headers: { authorization: `Bearer ${opTok}` }, body })).status, 403);
  const admTok = await login(adm);
  const semOtp = await s.req('POST', '/api/v1/admin/service-clients', { headers: { authorization: `Bearer ${admTok}` }, body });
  assert.equal(semOtp.status, 401); assert.equal(semOtp.json.error.code, 'STEP_UP_REQUIRED');
  s.clock.advance(30_000);
  const ok = await s.req('POST', '/api/v1/admin/service-clients', { headers: { authorization: `Bearer ${admTok}`, 'x-kiryat-otp': totpAt(adm.totpSecret, s.clock.now) }, body });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  const list = await s.req('GET', '/api/v1/admin/service-clients', { headers: { authorization: `Bearer ${admTok}` } });
  assert.equal(list.json.enabled, true); assert.equal(list.json.clients.length, 1);
  assert.equal(/PRIVATE|publicKeyPem/.test(JSON.stringify(list.json)), false);
  assert.equal(s.audits('client.created').length, 1);
  // o cliente criado pelo painel funciona de ponta a ponta
  const scan = { clientId: 'kiryat-scan', ...kp, kid: keyIdOf(kp.publicKeyPem) };
  assert.equal((await s.token(scan)).status, 200);
});

test('validação do cadastro de cliente', () => {
  const s = setupSvc(); const kp = generateEd25519KeyPair();
  assert.throws(() => s.k.serviceAuth.createClient({ clientId: 'A B', name: 'x', allowedScopes: ['tokens:read'] }, 't'), { code: 'INVALID_CLIENT_ID' });
  assert.throws(() => s.k.serviceAuth.createClient({ clientId: 'abc', name: 'x', allowedScopes: ['admin'] }, 't'), { code: 'INVALID_SCOPES' });
  assert.throws(() => s.k.serviceAuth.createClient({ clientId: 'abc', name: 'x', allowedScopes: [] }, 't'), { code: 'INVALID_SCOPES' });
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => s.k.serviceAuth.createClient({ clientId: 'abc', name: 'x', allowedScopes: ['tokens:read'], publicKeyPem: rsa }, 't'), { code: 'UNSUPPORTED_KEY_TYPE' });
  s.k.serviceAuth.createClient({ clientId: 'abc', name: 'x', allowedScopes: ['tokens:read'], publicKeyPem: kp.publicKeyPem }, 't');
  assert.throws(() => s.k.serviceAuth.createClient({ clientId: 'abc', name: 'y', allowedScopes: ['tokens:read'] }, 't'), { code: 'CLIENT_EXISTS' });
});

test('HTTPS obrigatório: sem TLS o token e as rotas de serviço são recusados; com TLS ou proxy confiável passam', async () => {
  const s = setupSvc({ requireTls: true }); const bit = s.newClient('kiryat-bit', BIT);
  const plain = await s.token(bit);
  assert.equal(plain.status, 400); assert.equal(plain.json.error, 'invalid_request');
  const tls = await s.token(bit, null, { secure: true });
  assert.equal(tls.status, 200);
  const w = await s.whoami(tls.json.access_token);
  assert.equal(w.status, 400); assert.equal(w.json.error.code, 'TLS_REQUIRED');
  assert.equal((await s.whoami(tls.json.access_token, { secure: true })).status, 200);
  // cabeçalho x-forwarded-proto só vale atrás de proxy confiável
  assert.equal((await s.token(bit, null, { headers: { 'x-forwarded-proto': 'https' } })).status, 400);
  const proxied = createApp(s.k, { requireTls: true, trustProxy: true });
  const r = await proxied.handleRequest({ method: 'POST', url: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https', 'x-forwarded-for': '10.0.0.9' }, body: new URLSearchParams(tokenForm(s.assertion(bit))).toString(), ip: '127.0.0.1' });
  assert.equal(r.status, 200);
  // a API pública continua acessível como antes
  assert.equal((await s.req('GET', '/api/v1/tokens')).status, 200);
});

test('sem chave/URL configuradas o serviço fica desligado: 503, JWKS vazio, nada é aceito', async () => {
  const s = setupSvc({ enabled: false });
  assert.equal(s.k.serviceAuth.enabled, false);
  const r = await s.req('POST', '/oauth/token', { form: tokenForm('a.b.c') });
  assert.equal(r.status, 503); assert.equal(r.json.error, 'temporarily_unavailable');
  assert.deepEqual((await s.req('GET', '/.well-known/jwks.json')).json, { keys: [] });
  assert.equal((await s.whoami('a.b.c')).status, 503);
});

test('limite de requisições próprio no endpoint de token', async () => {
  const s = setupSvc(); const bit = s.newClient('kiryat-bit', BIT);
  let last;
  for (let i = 0; i < 31; i++) last = await s.token(bit);
  assert.equal(last.status, 429);
});

test('OpenAPI descreve o endpoint de token e o esquema ServiceBearer', async () => {
  const s = setupSvc();
  const spec = (await s.req('GET', '/api/v1/openapi.json')).json;
  assert.ok(spec.paths['/oauth/token'].post.requestBody.content['application/x-www-form-urlencoded']);
  assert.deepEqual(spec.paths['/api/v1/service/whoami'].get.security, [{ ServiceBearer: [] }]);
  assert.ok(spec.components.securitySchemes.ServiceBearer);
});
