import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, makeVerifiedToken, makeVerifiedIssuer, newSolWallet, tokenInput, ACTOR, T0 } from './helpers.js';
import { createApp } from '../src/api/app.js';
import { totpAt, sha256Hex } from '../src/core/crypto.js';
import { PANEL_CSP } from '../src/api/routes.js';

function client(ctx, opts = {}) {
  const app = createApp(ctx.k, opts);
  const c = { app, ip: '10.0.0.1', session: null, creds: null };
  c.req = async (method, url, { body, headers = {}, ip } = {}) => {
    const h = { ...headers };
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const r = await app.handleRequest({ method, url, headers: h, body: body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body)), ip: ip ?? c.ip });
    let json = null; try { json = r.body ? JSON.parse(r.body) : null; } catch { /* html */ }
    return { status: r.status, headers: r.headers, json, raw: r.body };
  };
  c.get = (u, o) => c.req('GET', u, o);
  c.makeUser = (role = 'admin', name = 'Ana') => { const u = ctx.k.auth.createUser({ name, role }, 'test'); return { ...u }; };
  c.login = async (u, ip) => {
    const r = await c.req('POST', '/api/v1/admin/session', { body: { apiKey: u.apiKey, otp: totpAt(u.totpSecret, ctx.clock.now) }, ip });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json.token;
  };
  /** Cliente administrativo: step-up automático (avança 30s para obter OTP novo). */
  c.admin = async (role = 'admin') => {
    const u = c.makeUser(role, 'Adm ' + role); const token = await c.login(u);
    const call = async (method, path, body, { critical = false } = {}) => {
      const headers = { authorization: `Bearer ${token}` };
      if (critical) { ctx.clock.advance(30_000); headers['x-kiryat-otp'] = totpAt(u.totpSecret, ctx.clock.now); }
      return c.req(method, `/api/v1/admin${path}`, { body: body === undefined && ['POST', 'PUT', 'PATCH'].includes(method) ? {} : body, headers });
    };
    return { user: u, token, call, raw: (m, p, o) => c.req(m, p, { ...o, headers: { authorization: `Bearer ${token}`, ...(o?.headers ?? {}) } }) };
  };
  return c;
}

async function verifiedTokenViaCtx(ctx) { return makeVerifiedToken(ctx); }
const pathOf = (key) => { const i = key.indexOf(':'); return `${key.slice(0, i)}/${key.slice(i + 1)}`; };

// ---------- API PÚBLICA ----------
test('API pública: todos os endpoints do Módulo 9 existem e respondem', async () => {
  const ctx = setup(); const c = client(ctx);
  const { key, issuer } = await verifiedTokenViaCtx(ctx);
  ctx.k.manifests.publishToken(key, ACTOR);
  const p = pathOf(key);
  const list = await c.get('/api/v1/tokens');
  assert.equal(list.status, 200); assert.equal(list.json.data[0].key, key); assert.equal(list.json.meta.total, 1);
  for (const suffix of ['', '/identity', '/price', '/liquidity', '/reserves', '/history', '/manifest']) {
    const r = await c.get(`/api/v1/tokens/${p}${suffix}`);
    assert.equal(r.status, 200, `${suffix}: ${r.raw}`);
  }
  assert.equal((await c.get(`/api/v1/issuers/${issuer.id}`)).status, 200);
  assert.equal((await c.get('/api/v1/tokens/verified')).json.data.length, 1);
  const id = (await c.get(`/api/v1/tokens/${p}/identity`)).json;
  assert.equal(id.manifest.verification.valid, true);
  assert.match(id.notice, /não é certificação jurídica/);
  assert.equal(id.issuer.legalCertification.status, 'not_assessed');
  assert.equal(id.trust.badges.backing_seal.granted, false);
  assert.deepEqual(id.externalRecognition, []);
});

test('API pública: reservas sem relatório → "NÃO estão confirmadas"; preço sem fonte → sem preço de mercado', async () => {
  const ctx = setup(); const c = client(ctx); const { key } = await verifiedTokenViaCtx(ctx);
  const r = (await c.get(`/api/v1/tokens/${pathOf(key)}/reserves`)).json;
  assert.equal(r.status, 'no_published_report'); assert.equal(r.report, null); assert.match(r.message, /NÃO estão confirmadas/);
  const p = (await c.get(`/api/v1/tokens/${pathOf(key)}/price`)).json;
  assert.equal(p.marketPrice, null); assert.equal(p.nominalValue.kind, 'declared_nominal');
});

test('API pública: erros — token inexistente, rede/endereço divergentes, checksum EVM, rede pendente', async () => {
  const ctx = setup(); const c = client(ctx);
  const sol = newSolWallet().address;
  assert.equal((await c.get(`/api/v1/tokens/solana/${sol}`)).json.error.code, 'TOKEN_NOT_FOUND');
  assert.equal((await c.get(`/api/v1/tokens/ethereum/${sol}`)).json.error.code, 'ADDRESS_NETWORK_MISMATCH');
  assert.equal((await c.get('/api/v1/tokens/ethereum/0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD')).json.error.code, 'INVALID_CHECKSUM');
  assert.equal((await c.get('/api/v1/tokens/nowhere/abc')).json.error.code, 'UNKNOWN_NETWORK');
  assert.equal((await c.get('/api/v1/nao-existe')).status, 404);
  assert.equal((await c.req('DELETE', '/api/v1/tokens')).status, 405);
  assert.equal((await c.get('/api/v1/issuers/inexistente')).json.error.code, 'ISSUER_NOT_FOUND');
});

test('API pública: paginação limita e valida parâmetros', async () => {
  const ctx = setup(); const c = client(ctx);
  const names = [['QRTZ', 'Quartzo Mineral', 'Mineradora Quartzo', 'quartzo.com.br'], ['BRSM', 'Brisa Maritima', 'Navegacao Brisa', 'brisa.com.br'], ['CAFS', 'Cafe Serrano', 'Cooperativa Serrana', 'serrana.com.br']];
  for (const [symbol, name, iname, domain] of names) await makeVerifiedToken(ctx, { symbol, name, issuerOpts: { name: iname, domain } });
  const r = await c.get('/api/v1/tokens?limit=2&page=2');
  assert.equal(r.json.data.length, 1); assert.deepEqual(r.json.meta, { page: 2, limit: 2, total: 3, totalPages: 2 });
  assert.equal((await c.get('/api/v1/tokens?limit=99999')).json.meta.limit, 100);
  assert.equal((await c.get('/api/v1/tokens?limit=abc&page=-4')).json.meta.page, 1);
  assert.equal((await c.get('/api/v1/tokens?q=brsm')).json.data.length, 1);
});

test('Cache: MISS→HIT, ETag/304 e invalidação após escrita', async () => {
  const ctx = setup(); const c = client(ctx); const { key } = await verifiedTokenViaCtx(ctx);
  const u = `/api/v1/tokens/${pathOf(key)}`;
  const a = await c.get(u); assert.equal(a.headers['x-cache'], 'MISS'); assert.ok(a.headers.etag);
  const b = await c.get(u); assert.equal(b.headers['x-cache'], 'HIT'); assert.equal(b.json.key, key);
  const n = await c.get(u, { headers: { 'if-none-match': a.headers.etag } }); assert.equal(n.status, 304);
  ctx.k.tokens.update(key, { website: 'https://novo.empresa-teste.com.br' }, ACTOR);
  const d = await c.get(u); assert.equal(d.headers['x-cache'], 'MISS'); assert.equal(d.json.website, 'https://novo.empresa-teste.com.br');
  ctx.clock.advance(20_000);
  assert.equal((await c.get(u)).headers['x-cache'], 'MISS', 'TTL expirou');
  assert.match(a.headers['cache-control'], /public, max-age=/);
});

test('Rate limit: 429 com Retry-After; chave de parceiro eleva o limite; admin tem bucket separado', async () => {
  const ctx = setup(); const c = client(ctx, { publicLimitPerMinute: 5 });
  for (let i = 0; i < 5; i++) assert.equal((await c.get('/api/v1/networks')).status, 200);
  const r = await c.get('/api/v1/networks');
  assert.equal(r.status, 429); assert.ok(Number(r.headers['retry-after']) > 0); assert.equal(r.json.error.code, 'RATE_LIMITED');
  assert.equal((await c.get('/api/v1/networks', { ip: '10.9.9.9' })).status, 200, 'outro IP não é afetado');
  const adm = await c.admin();
  const pk = (await adm.call('POST', '/partner-keys', { name: 'Wallet X', limitPerMinute: 50 }, { critical: true })).json;
  for (let i = 0; i < 20; i++) assert.equal((await c.get('/api/v1/networks', { headers: { 'x-partner-key': pk.apiKey } })).status, 200);
  assert.equal((await c.get('/api/v1/networks', { headers: { 'x-partner-key': 'kpk_x.errada' } })).status, 429, 'chave inválida cai no limite do IP');
  ctx.clock.advance(61_000);
  assert.equal((await c.get('/api/v1/networks')).status, 200);
});

test('CORS/segurança: GET público com CORS *, OPTIONS 204, cabeçalhos de segurança, sem vazamento de segredos', async () => {
  const ctx = setup(); const c = client(ctx); const { key } = await verifiedTokenViaCtx(ctx);
  ctx.k.manifests.publishToken(key, ACTOR);
  const r = await c.get('/api/v1/tokens'); assert.equal(r.headers['access-control-allow-origin'], '*'); assert.equal(r.headers['x-content-type-options'], 'nosniff');
  const o = await c.req('OPTIONS', '/api/v1/tokens'); assert.equal(o.status, 204); assert.match(o.headers['access-control-allow-methods'], /GET/);
  const h = await c.req('HEAD', '/api/v1/networks'); assert.equal(h.status, 200); assert.equal(h.raw, '');
  let all = '';
  for (const s of ['', '/identity', '/price', '/liquidity', '/reserves', '/history', '/manifest']) all += (await c.get(`/api/v1/tokens/${pathOf(key)}${s}`)).raw;
  all += (await c.get('/api/v1/manifests/keys')).raw + (await c.get('/api/v1/health')).raw;
  for (const secret of ['PRIVATE KEY', 'challengeToken', 'keyHash', 'totpSecret', 'apiKey', 'BEGIN PRIVATE']) assert.ok(!all.includes(secret), `vazou: ${secret}`);
  assert.ok(all.includes('BEGIN PUBLIC KEY'), 'somente chaves públicas');
});

test('Validação HTTP: content-type, JSON inválido, corpo grande, corpo ausente', async () => {
  const ctx = setup(); const c = client(ctx);
  assert.equal((await c.req('POST', '/api/v1/tokens/check', { body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await c.req('POST', '/api/v1/tokens/check', { body: '{ruim' })).json.error.code, 'INVALID_JSON');
  assert.equal((await c.req('POST', '/api/v1/tokens/check', { body: 'x'.repeat(300_000) })).status, 413);
  assert.equal((await c.req('POST', '/api/v1/tokens/check', { headers: { 'content-type': 'application/json' } })).json.error.code, 'BODY_REQUIRED');
});

test('API pública: POST /tokens/check e POST /manifests/verify', async () => {
  const ctx = setup(); const c = client(ctx); const { key } = await makeVerifiedToken(ctx, { symbol: 'KUSD' });
  const fake = (await c.req('POST', '/api/v1/tokens/check', { body: { network: 'solana', address: newSolWallet().address, name: 'Kiryat Dollar', symbol: 'KUSD' } })).json;
  assert.equal(fake.verdict, 'suspected_impersonation');
  const m = ctx.k.manifests.publishToken(key, ACTOR);
  assert.equal((await c.req('POST', '/api/v1/manifests/verify', { body: m })).json.valid, true);
  const bad = structuredClone(m); bad.token.symbol = 'FAKE';
  assert.equal((await c.req('POST', '/api/v1/manifests/verify', { body: bad })).json.valid, false);
  assert.equal((await c.get('/.well-known/kiryat-keys.json')).json.keys[0].status, 'active');
});

test('Lista de tokens (schema Solana): só verificados COM metadados conferidos', async () => {
  const ctx = setup(); const c = client(ctx); const a = await makeVerifiedToken(ctx, { symbol: 'AAAA', name: 'Alfa Alfa' });
  await makeVerifiedToken(ctx, { symbol: 'BBBB', name: 'Beta Beta', issuerOpts: { name: 'Outro Emissor', domain: 'outro.com.br' } });
  await ctx.k.metadata.publish(a.key, ACTOR); await ctx.k.metadata.verifyPublished(a.key, ACTOR);
  const l = (await c.get('/api/v1/lists/token-list/solana')).json;
  assert.equal(l.tokens.length, 1); assert.equal(l.tokens[0].symbol, 'AAAA'); assert.match(l.extensions.disclaimer, /não a consomem automaticamente/);
  assert.equal((await c.get('/api/v1/lists/token-list/nowhere')).status, 404);
});

test('Saúde: reporta integrações not_connected, assinatura e cadeia de auditoria — sem simular', async () => {
  const ctx = setup(); const c = client(ctx);
  const h = (await c.get('/api/v1/health')).json;
  assert.equal(h.status, 'ok'); assert.equal(h.auditChain.valid, true); assert.ok(h.signer.configured);
  assert.ok(h.integrations.every((i) => i.connected === false));
  const ctx2 = setup({ withSigner: false });
  assert.equal((await client(ctx2).get('/api/v1/health')).json.signer.configured, false);
});

// ---------- OPENAPI ----------
test('OpenAPI 3.1: contém todos os caminhos do spec, segurança e metadados de cache/permissão', async () => {
  const ctx = setup(); const c = client(ctx);
  const o = (await c.get('/api/v1/openapi.json')).json;
  assert.equal(o.openapi, '3.1.0');
  for (const p of ['/api/v1/tokens', '/api/v1/tokens/{network}/{address}', '/api/v1/tokens/{network}/{address}/identity', '/api/v1/tokens/{network}/{address}/price', '/api/v1/tokens/{network}/{address}/liquidity', '/api/v1/tokens/{network}/{address}/reserves', '/api/v1/tokens/{network}/{address}/history', '/api/v1/issuers/{issuerId}']) assert.ok(o.paths[p]?.get, p);
  const rev = o.paths['/api/v1/admin/tokens/{network}/{address}/revoke'].post;
  assert.equal(rev['x-required-permission'], 'revoke'); assert.equal(rev['x-step-up-otp'], true); assert.deepEqual(rev.security, [{ SessionBearer: [] }]);
  assert.ok(o.components.securitySchemes.PartnerKey && o.components.securitySchemes.SessionBearer);
  assert.ok(o.paths['/api/v1/tokens'].get.parameters.some((p) => p.name === 'limit'));
  assert.equal(o.paths['/api/v1/tokens/{network}/{address}/price'].get.responses['200'].content['application/json'].schema.$ref, '#/components/schemas/PriceIntelligence');
  const ops = Object.values(o.paths).flatMap((p) => Object.values(p)).map((x) => x.operationId);
  assert.equal(new Set(ops).size, ops.length, 'operationId únicos');
});

// ---------- PAINEL ----------
test('Painel: HTML autocontido com CSP por hash do script e sem dependências de layout externas', async () => {
  const ctx = setup(); const c = client(ctx);
  const r = await c.get('/admin');
  assert.equal(r.status, 200); assert.match(r.headers['content-type'], /text\/html/); assert.equal(r.headers['content-security-policy'], PANEL_CSP);
  const script = /<script>([\s\S]*?)<\/script>/.exec(r.raw)[1];
  assert.ok(PANEL_CSP.includes('sha256-' + Buffer.from(sha256Hex(script), 'hex').toString('base64')));
  // Sessão sobrevive ao F5 (sessionStorage) e termina ao fechar a aba: nunca localStorage, e a chave de API nunca é guardada.
  assert.match(script, /sessionStorage\.setItem\(SK,JSON\.stringify\(\{token:S\.token,section:S\.section,sel:S\.sel,tokenOpen:S\.tokenOpen,issuerSel:S\.issuerSel,issuerOpen:S\.issuerOpen,tabs:S\.tabs\}\)\)/);
  assert.ok(!/localStorage/.test(script), 'nada persiste além da aba');
  assert.equal((script.match(/sessionStorage\.setItem/g) ?? []).length, 1, 'só o token de sessão é guardado');
  assert.ok(!/<script[^>]+src=/i.test(r.raw), 'sem scripts externos');
  assert.ok(!/innerHTML|outerHTML|document\.write|eval\(/.test(script), 'sem sinks de XSS');
  assert.ok(!/<link[^>]+rel="stylesheet"[^>]+href="https?:\/\/(?!fonts\.googleapis)/.test(r.raw));
  assert.match(r.raw, /Kiryat Identity & Trust/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
});

// ---------- ADMIN: AUTENTICAÇÃO ----------
test('Admin: sem sessão 401; papel insuficiente 403; login errado genérico; sessão expira por inatividade', async () => {
  const ctx = setup(); const c = client(ctx);
  assert.equal((await c.get('/api/v1/admin/issuers')).status, 401);
  assert.equal((await c.get('/api/v1/admin/issuers', { headers: { authorization: 'Bearer kses_falso' } })).status, 401);
  const bad = await c.req('POST', '/api/v1/admin/session', { body: { apiKey: 'kyk_000000000000_' + '0'.repeat(48), otp: '000000' } });
  assert.equal(bad.status, 401); assert.equal(bad.json.error.message, 'Credenciais inválidas.');
  const viewer = await c.admin('viewer');
  assert.equal((await viewer.call('GET', '/issuers')).status, 200);
  assert.equal((await viewer.call('POST', '/issuers', { name: 'Nao Pode' })).status, 403);
  assert.equal((await viewer.call('GET', '/audit')).status, 403);
  ctx.clock.advance(7 * 3600_000);
  assert.equal((await viewer.call('GET', '/issuers')).status, 200, 'sessão dura pelo menos 7 h sem uso');
  ctx.clock.advance(61 * 60_000);
  assert.equal((await viewer.call('GET', '/issuers')).status, 401, 'sessão expirou após 8 h');
});

test('Admin: sessão presa ao IP; logout invalida; ações críticas exigem OTP NOVO', async () => {
  const ctx = setup(); const c = client(ctx);
  const u = c.makeUser('admin'); const tok = await c.login(u);
  const me = await c.req('GET', '/api/v1/admin/me', { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(me.status, 200); assert.ok(me.json.permissions.includes('revoke'));
  const u2 = c.makeUser('admin', 'Outro'); const other = await c.login(u2);
  assert.equal((await c.req('GET', '/api/v1/admin/issuers', { headers: { authorization: `Bearer ${other}` }, ip: '99.99.99.99' })).status, 401, 'IP diferente');
  assert.equal((await c.req('GET', '/api/v1/admin/issuers', { headers: { authorization: `Bearer ${other}` } })).status, 401, 'sessão destruída após uso em outro IP');
  const mk = (extra = {}) => c.req('POST', '/api/v1/admin/users', { body: { name: 'N', role: 'viewer' }, headers: { authorization: `Bearer ${tok}`, ...extra } });
  assert.equal((await mk()).json.error.code, 'STEP_UP_REQUIRED', 'sem OTP');
  assert.equal((await mk({ 'x-kiryat-otp': totpAt(u.totpSecret, ctx.clock.now) })).json.error.code, 'STEP_UP_REQUIRED', 'OTP do login não serve de novo');
  ctx.clock.advance(30_000);
  const ok = await mk({ 'x-kiryat-otp': totpAt(u.totpSecret, ctx.clock.now) });
  assert.equal(ok.status, 201); assert.ok(ok.json.apiKey.startsWith('kyk_')); assert.ok(ok.json.totpSecret);
  assert.equal((await mk({ 'x-kiryat-otp': totpAt(u.totpSecret, ctx.clock.now) })).json.error.code, 'STEP_UP_REQUIRED', 'replay do mesmo OTP');
  await c.req('DELETE', '/api/v1/admin/session', { headers: { authorization: `Bearer ${tok}` } });
  assert.equal((await c.req('GET', '/api/v1/admin/me', { headers: { authorization: `Bearer ${tok}` } })).status, 401);
});

test('Admin: tentativas de login em excesso bloqueiam o IP', async () => {
  const ctx = setup(); const c = client(ctx); const u = c.makeUser('admin');
  for (let i = 0; i < 5; i++) await c.req('POST', '/api/v1/admin/session', { body: { apiKey: u.apiKey, otp: '000000' } });
  const r = await c.req('POST', '/api/v1/admin/session', { body: { apiKey: u.apiKey, otp: totpAt(u.totpSecret, ctx.clock.now) } });
  assert.equal(r.status, 429); assert.equal(r.json.error.code, 'AUTH_LOCKED');
});

// ---------- ADMIN: FLUXO COMPLETO VIA HTTP ----------
test('Admin E2E: emissor → domínio → carteira → token → contrato → metadados → manifesto → consulta pública → revogação', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin');
  const w = newSolWallet();
  const iss = await adm.call('POST', '/issuers', { name: 'Empresa E2E', authorizedNetworks: ['solana'], officialDomains: ['e2e.com.br'], wallets: [{ network: 'solana', address: w.address }] });
  assert.equal(iss.status, 201); const iid = iss.json.id;
  assert.equal((await adm.call('POST', `/issuers/${iid}/domains/verify`, { domain: 'e2e.com.br' })).json.verified, true);
  const ch = (await adm.call('POST', `/issuers/${iid}/wallets/challenge`, { network: 'solana', address: w.address })).json;
  const v = await adm.call('POST', `/issuers/${iid}/wallets/verify-signature`, { network: 'solana', address: w.address, signature: w.sign(ch.message) });
  assert.equal(v.json.verification.status, 'technically_verified');

  const mint = newSolWallet().address;
  ctx.readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'E2E Coin', symbol: 'E2E', totalSupplyRaw: '1000', authorities: { updateAuthority: w.address }, metadata: null };
  const reg = await adm.call('POST', '/tokens', { issuerId: iid, network: 'solana', address: mint, name: 'E2E Coin', symbol: 'E2E', decimals: 6, totalSupplyRaw: '1000', website: 'https://e2e.com.br', issuerAddress: w.address, pricing: { redemption: { value: '1', currency: 'USD', conditions: 'contrato' } } });
  assert.equal(reg.status, 201); assert.equal(reg.json.status, 'pending_verification');
  const pubBefore = (await c.get(`/api/v1/tokens/solana/${mint}`)).json;
  assert.equal(pubBefore.status, 'pending_verification');

  const vc = await adm.call('POST', `/tokens/solana/${mint}/verify-contract`);
  assert.equal(vc.json.contract.status, 'verified'); assert.equal(vc.json.promotion.promoted, true);
  assert.equal((await adm.call('POST', `/tokens/solana/${mint}/metadata/publish`)).status, 201);
  assert.equal((await adm.call('POST', `/tokens/solana/${mint}/metadata/verify`)).json.status, 'ok');
  const noOtp = await adm.raw('POST', `/api/v1/admin/tokens/solana/${mint}/manifest/publish`, { body: {} });
  assert.equal(noOtp.status, 401, 'manifesto exige step-up');
  assert.equal((await adm.call('POST', `/tokens/solana/${mint}/manifest/publish`, {}, { critical: true })).status, 201);

  const id = (await c.get(`/api/v1/tokens/solana/${mint}/identity`)).json;
  assert.equal(id.manifest.verification.valid, true); assert.equal(id.trust.badges.identity_verified.granted, true); assert.equal(id.trust.badges.metadata_published.granted, true);
  assert.equal(id.trust.badges.backing_seal.granted, false);
  assert.ok((await c.get(`/api/v1/tokens/solana/${mint}/history`)).json.changes.data.length >= 3);

  const rv = await adm.call('POST', `/tokens/solana/${mint}/revoke`, { reason: 'teste de revogação' }, { critical: true });
  assert.equal(rv.status, 200); assert.ok(rv.json.manifestRevocation.signature);
  const after = (await c.get(`/api/v1/tokens/solana/${mint}/identity`)).json;
  assert.equal(after.token.status, 'revoked'); assert.equal(after.manifest.verification.valid, false); assert.ok(after.manifest.verification.reasons.includes('MANIFEST_REVOKED'));
  assert.equal(after.trust.badges.identity_verified.granted, false);
  assert.equal((await c.get('/api/v1/tokens/verified')).json.data.length, 0);
  // trilha de auditoria registra tudo e está íntegra
  const au = await adm.call('GET', '/audit?limit=500'); assert.ok(au.json.entries.some((e) => e.action === 'token.revoked'));
  assert.equal((await adm.call('GET', '/audit/verify')).json.valid, true);
  assert.ok(!JSON.stringify(au.json).includes(adm.user.apiKey), 'segredos nunca na auditoria');
});

test('Admin: revogar emissor revoga manifestos dos tokens; suspender exige motivo e é refletido publicamente', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin');
  const t = await makeVerifiedToken(ctx); ctx.k.manifests.publishToken(t.key, ACTOR);
  assert.equal((await adm.call('POST', `/issuers/${t.issuer.id}/suspend`, { reason: '' }, { critical: true })).json.error.code, 'REASON_REQUIRED');
  await adm.call('POST', `/issuers/${t.issuer.id}/suspend`, { reason: 'investigação' }, { critical: true });
  assert.equal((await c.get(`/api/v1/tokens/${pathOf(t.key)}`)).json.status, 'suspended');
  await adm.call('POST', `/issuers/${t.issuer.id}/reinstate`, {}, { critical: true });
  const r = await adm.call('POST', `/issuers/${t.issuer.id}/revoke`, { reason: 'fraude' }, { critical: true });
  assert.deepEqual(r.json.manifestsRevokedForTokens, [t.key]);
  assert.equal((await c.get(`/api/v1/tokens/${pathOf(t.key)}/manifest`)).json.verification.valid, false);
});

test('Admin: reservas e selo via HTTP — relatório publicado aparece publicamente; selo exige step-up e pré-condições', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin');
  const t = await makeVerifiedToken(ctx); const p = pathOf(t.key);
  ctx.k.manifests.publishToken(t.key, ACTOR); await ctx.k.metadata.publish(t.key, ACTOR); await ctx.k.metadata.verifyPublished(t.key, ACTOR);
  const item = { label: 'Conta DPL', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'pluggy:1', asset: 'USD', amount: '1000000', unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'Banco', accountRef: '1' }, asOf: new Date(ctx.clock.now).toISOString() };
  // pela API ninguém grava item 'confirmado por banco': só o caminho do sistema (adapter conectado) marca como confiável
  const forged = await adm.call('POST', `/tokens/${p}/reserves/items`, item);
  assert.equal(forged.status, 400); assert.equal(forged.json.error.code, 'SOURCE_NOT_ALLOWED');
  ctx.k.reserves.addItem(t.key, item, ACTOR, { trusted: true });
  const rep = (await adm.call('POST', `/tokens/${p}/reserves/report`, { liabilities: { eligibleTokens: '1000000' } })).json;
  assert.equal(rep.coverage.confirmedBps, 10000);
  assert.equal((await c.get(`/api/v1/tokens/${p}/reserves`)).json.status, 'no_published_report', 'rascunho não é público');
  const pub = await adm.call('POST', `/tokens/${p}/reserves/report/${rep.reportId}/publish`, {}, { critical: true });
  assert.equal(pub.status, 201);
  const pubView = (await c.get(`/api/v1/tokens/${p}/reserves`)).json;
  assert.equal(pubView.status, 'current'); assert.equal(pubView.report.builtBy, undefined); assert.equal(pubView.report.proofLevel, 'verified_scope');
  const seal = await adm.call('POST', `/tokens/${p}/badges/backing-seal`, { note: 'ok' }, { critical: true });
  assert.equal(seal.status, 201); assert.equal(seal.json.granted, true);
  assert.equal((await c.get(`/api/v1/tokens/${p}/identity`)).json.trust.badges.backing_seal.granted, true);
  const oper = await c.admin('operator');
  assert.equal((await oper.call('POST', `/tokens/${p}/badges/backing-seal`, { note: 'x' }, { critical: true })).status, 403);
});

test('Admin: listagens via HTTP — reconhecimento só aparece após aprovação com evidência', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin'); const t = await makeVerifiedToken(ctx);
  const l = (await adm.call('POST', '/listings', { tokenKey: t.key, platform: 'coingecko' })).json;
  await adm.call('POST', `/listings/${l.id}/transition`, { status: 'prepared' });
  assert.equal((await adm.call('POST', `/listings/${l.id}/transition`, { status: 'approved' })).status, 400);
  await adm.call('POST', `/listings/${l.id}/transition`, { status: 'submitted', submissionRef: 'https://cg/ticket/1' });
  assert.deepEqual((await c.get(`/api/v1/tokens/${pathOf(t.key)}/identity`)).json.externalRecognition[0].listed, false);
  await adm.call('POST', `/listings/${l.id}/transition`, { status: 'approved', evidenceUrl: 'https://coingecko.com/coins/x' });
  const rec = (await c.get(`/api/v1/tokens/${pathOf(t.key)}/identity`)).json.externalRecognition[0];
  assert.equal(rec.listed, true); assert.equal(rec.integrationConfirmed, false);
});

test('Admin: evento da Casa da Moeda via HTTP não concede selos', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin');
  const { issuer, wallet } = await makeVerifiedIssuer(ctx.k); const mint = newSolWallet().address;
  ctx.readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { updateAuthority: wallet.address }, metadata: null };
  const { issuerId, ...tok } = tokenInput(issuer.id, mint, { issuerAddress: wallet.address });
  const r = await adm.call('POST', '/integrations/token-issued', { eventId: 'E-1', issuerId: issuer.id, token: tok });
  assert.equal(r.status, 201); assert.equal(r.json.status, 'verified');
  assert.equal(r.json.steps.find((s) => s.step === 'badges').status, 'not_granted');
  // o evento NÃO publica manifesto assinado (isso exige manifest.publish + OTP na rota própria)
  assert.equal(r.json.steps.find((s) => s.step === 'manifest').status, 'skipped');
  assert.equal((await c.get(`/api/v1/tokens/solana/${mint}/manifest`)).status, 404);
  const integ = (await adm.call('GET', '/integrations')).json.integrations;
  assert.ok(integ.every((i) => !i.connected));
});

test('Admin: gestão de usuários — papel, desativação e rotação invalidam acessos', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin('admin');
  const nu = (await adm.call('POST', '/users', { name: 'Op', role: 'operator' }, { critical: true })).json;
  const tok = await c.login(nu);
  assert.equal((await c.req('GET', '/api/v1/admin/me', { headers: { authorization: `Bearer ${tok}` } })).json.role, 'operator');
  await adm.call('POST', `/users/${nu.user.id}/disable`, {}, { critical: true });
  assert.equal((await c.req('GET', '/api/v1/admin/me', { headers: { authorization: `Bearer ${tok}` } })).status, 401, 'sessão do usuário desativado cai');
  const list = (await adm.call('GET', '/users', undefined, { critical: false })).json;
  assert.ok(!JSON.stringify(list).includes('keyHash') && !JSON.stringify(list).includes('totpSecretEnc'));
});

test('Persistência: reabrir o armazenamento em arquivo preserva registros, manifestos e auditoria', async () => {
  const os = await import('node:os'); const fs = await import('node:fs'); const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-')), 'data.json');
  const { Store } = await import('../src/core/store.js'); const { createKiryat } = await import('../src/index.js');
  const ctx = setup(); const st = new Store({ file });
  // reaproveita o mesmo fluxo gravando em arquivo
  const k2 = createKiryat({ store: st, clock: ctx.clock.fn, signer: ctx.signer, storages: ctx.storages, chainReaders: { solana: ctx.reader }, domainVerifier: async () => ({ ok: true, method: 'dns_txt', evidence: [] }), dataKey: crypto.randomBytes(32).toString('hex') });
  const t = await makeVerifiedToken({ ...ctx, k: k2 }); k2.manifests.publishToken(t.key, ACTOR);
  const reopened = createKiryat({ store: new Store({ file }), clock: ctx.clock.fn, signer: ctx.signer });
  assert.equal(reopened.tokens.getByKey(t.key).status, 'verified');
  assert.ok(reopened.manifests.verify(reopened.manifests.latest('token', t.key)).valid);
  assert.equal(reopened.audit.verify().valid, true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'arquivo 0600'); // o Windows não tem bits de permissão POSIX
  void T0;
});

test('Endereço de reserva: a verificação manual saiu da API; só a assinatura do endereço verifica', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin();
  const { key } = await verifiedTokenViaCtx(ctx);
  const w = newSolWallet(); const base = '/tokens/' + pathOf(key) + '/addresses';
  assert.equal((await adm.call('POST', base, { role: 'reserve', network: 'solana', address: w.address })).status, 201);
  const manual = await adm.call('POST', base + '/verify-manual', { role: 'reserve', network: 'solana', address: w.address, evidence: { txHash: '5abc', description: 'x' } });
  assert.equal(manual.status, 404);
  assert.equal(ctx.k.tokens.getByKey(key).reserveAddresses[0].verification.status, 'unverified');
  const spec = JSON.stringify((await c.get('/api/v1/openapi.json')).json);
  assert.ok(spec.includes('/addresses/verify-signature')); assert.ok(!spec.includes('verify-manual'));
  const ch = (await adm.call('POST', base + '/challenge', { role: 'reserve', network: 'solana', address: w.address })).json;
  const ok = await adm.call('POST', base + '/verify-signature', { role: 'reserve', network: 'solana', address: w.address, signature: w.sign(ch.message) });
  assert.equal(ok.status, 200);
  assert.equal(ctx.k.tokens.getByKey(key).reserveAddresses[0].verification.method, 'challenge_signature');
});

test('Supply circulante: a consulta pública calcula sozinha; verificar um endereço de reserva recalcula na hora', async () => {
  const ctx = setup(); const c = client(ctx); const adm = await c.admin();
  const { key, mint } = await verifiedTokenViaCtx(ctx);
  const pub = await c.get('/api/v1/tokens/' + pathOf(key));
  assert.equal(pub.status, 200);
  assert.equal(pub.json.circulatingSupply.raw, '1000000000000'); assert.equal(pub.json.circulatingSupply.verified, true);

  const w = newSolWallet(); const base = '/tokens/' + pathOf(key) + '/addresses';
  ctx.readerState.balances[`${w.address}|${mint}`] = { amountRaw: '250000000000', slot: 5 };
  await adm.call('POST', base, { role: 'treasury', network: 'solana', address: w.address });
  const ch = (await adm.call('POST', base + '/challenge', { role: 'treasury', network: 'solana', address: w.address })).json;
  const ok = await adm.call('POST', base + '/verify-signature', { role: 'treasury', network: 'solana', address: w.address, signature: w.sign(ch.message) });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.circulatingSupply.raw, '750000000000');
  assert.deepEqual(ok.json.circulatingSupply.excludedBalances.map((x) => [x.role, x.address, x.amountRaw]), [['treasury', w.address, '250000000000']]);

  // Rede sem resposta para o saldo: o endereço fica verificado do mesmo jeito e o circulante anterior continua.
  const w2 = newSolWallet();
  await adm.call('POST', base, { role: 'reserve', network: 'solana', address: w2.address });
  const ch2 = (await adm.call('POST', base + '/challenge', { role: 'reserve', network: 'solana', address: w2.address })).json;
  const ok2 = await adm.call('POST', base + '/verify-signature', { role: 'reserve', network: 'solana', address: w2.address, signature: w2.sign(ch2.message) });
  assert.equal(ok2.status, 200);
  assert.equal(ok2.json.reserveAddresses.find((x) => x.address === w2.address).verification.status, 'verified');
  assert.equal(ok2.json.circulatingSupply.raw, '750000000000');
  const admin = (await adm.call('GET', '/tokens/' + pathOf(key))).json;
  assert.equal(admin.circulatingMaxAgeHours, 24); assert.equal(admin.circulatingFresh, true);
});

// ---------------- /files/:name — metadados do destino de pasta ----------------
test('Arquivos publicados: /files serve logo e JSON da pasta do destino cdn, conferindo o hash; nada além disso', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { FileCdnStorage, MemoryStorage } = await import('../src/storage.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-cdn-'));
  try {
    const ctx = setup({ storages: [new FileCdnStorage({ dir, baseUrl: 'https://ident.example.invalid/files' }), new MemoryStorage('b', 'https://b.cdn.invalid')] });
    const { key } = await makeVerifiedToken(ctx);
    const md = await ctx.k.metadata.publish(key, ACTOR);
    const c = client(ctx);
    const jsonUri = md.uris.find((u) => u.startsWith('https://ident.example.invalid/files/'));
    const logoUri = md.logo.uris.find((u) => u.startsWith('https://ident.example.invalid/files/'));
    assert.ok(jsonUri && logoUri, 'o destino de pasta recebeu JSON e logo');
    const j = await c.get(new URL(jsonUri).pathname);
    assert.equal(j.status, 200); assert.match(j.headers['content-type'], /application\/json/);
    assert.equal(sha256Hex(j.raw), md.sha256);
    const l = await c.get(new URL(logoUri).pathname);
    assert.equal(l.status, 200); assert.equal(l.headers['content-type'], 'image/svg+xml');
    assert.match(l.headers['content-security-policy'], /sandbox/); assert.equal(l.headers['x-content-type-options'], 'nosniff');
    assert.equal(sha256Hex(l.raw), md.logo.sha256);
    // nomes fora do padrão, arquivo ausente e tentativa de sair da pasta
    const absent = 'a'.repeat(64) + '.json';
    for (const bad of ['/files/' + absent, '/files/x.json', '/files/' + 'a'.repeat(64) + '.html', '/files/..%2f..%2fetc%2fpasswd', '/files/' + path.basename(jsonUri).toUpperCase()]) assert.equal((await c.get(bad)).status, 404, bad);
    // arquivo adulterado no disco não é servido
    fs.writeFileSync(path.join(dir, path.basename(jsonUri)), '{"adulterado":true}');
    const ctx2 = setup({ storages: [new FileCdnStorage({ dir, baseUrl: 'https://ident.example.invalid/files' }), new MemoryStorage('b', 'https://b.cdn.invalid')] });
    assert.equal((await client(ctx2).get(new URL(jsonUri).pathname)).status, 500);
    // a conferência de hash dos metadados usa a mesma pasta
    assert.ok((await ctx.k.metadata.verifyPublished(key, ACTOR)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Arquivos publicados: sem destino de pasta configurado a rota /files não existe', async () => {
  const c = client(setup());
  assert.equal((await c.get('/files/' + 'a'.repeat(64) + '.json')).status, 404);
});

test('carteira do emissor: pública só com 6 caracteres do meio; completa no painel; manifesto novo assinado já mascarado', async () => {
  const { maskAddress, maskWallets } = await import('../src/core/mask.js');
  // a máscara em si: no máximo 6 caracteres, nenhum do começo nem do fim
  const sample = 'ERAo8vLcLykhkFoRJM38W8UVzr4c52byam2Xe6epfncs';
  assert.equal(maskAddress(sample), '***8W8UVz***');
  assert.ok(!maskAddress(sample).includes(sample.slice(0, 4)) && !maskAddress(sample).includes(sample.slice(-4)));
  assert.equal(maskAddress('curto'), '***');
  const original = { a: sample, nota: 'controlado por ' + sample, manifest: { w: sample }, lista: [sample, 7, null] };
  assert.deepEqual(maskWallets(original, [sample]), { a: '***8W8UVz***', nota: 'controlado por ***8W8UVz***', manifest: { w: sample }, lista: ['***8W8UVz***', 7, null] });
  assert.equal(original.a, sample, 'o objeto original (do armazenamento) não é alterado');

  const ctx = setup();
  const { key, wallet, issuer } = await verifiedTokenViaCtx(ctx);
  ctx.k.manifests.publishToken(key, ACTOR);
  const c = client(ctx), masked = maskAddress(wallet.address);
  let all = '';
  for (const s of ['', '/identity', '/price', '/liquidity', '/reserves', '/history', '/manifest']) {
    const r = await c.get(`/api/v1/tokens/${pathOf(key)}${s}`);
    assert.equal(r.status, 200, s); all += r.raw;
  }
  all += (await c.get(`/api/v1/issuers/${issuer.id}`)).raw + (await c.get('/api/v1/tokens')).raw + (await c.get('/api/v1/tokens/verified')).raw;
  assert.ok(!all.includes(wallet.address), 'endereço completo da carteira do emissor em rota pública');
  assert.ok(all.includes(masked), 'a forma mascarada aparece');
  const id = (await c.get(`/api/v1/tokens/${pathOf(key)}/identity`)).json;
  assert.equal(id.issuer.wallets[0].address, masked); assert.equal(id.issuer.wallets[0].verification.status, 'verified');
  // manifesto: assinado sobre o valor mascarado, e a assinatura confere
  assert.equal(id.manifest.manifest.issuer.wallets[0].address, masked); assert.equal(id.manifest.manifest.token.issuerAddress, masked);
  assert.equal(id.manifest.verification.valid, true);
  // o endereço completo continua onde é necessário: armazenamento e painel administrativo
  assert.equal(ctx.k.issuers.get(issuer.id).wallets[0].address, wallet.address);
  const adm = await c.admin('admin');
  assert.equal((await adm.call('GET', `/issuers/${issuer.id}`)).json.wallets[0].address, wallet.address);
});
