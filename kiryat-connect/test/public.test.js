import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { clientIp, createKeyring, createLimiter, loadApiKeys } from '../src/api/limits.js';
import { ROUTES, docsPage, openApiSpec } from '../src/api/openapi.js';
import { createHistory } from '../src/engines/history.js';
import { createOnchainEngine } from '../src/engines/onchain.js';
import { createDataService } from '../src/engines/data.js';
import { createUpstream } from '../src/sources/upstream.js';
import { createStore } from '../src/registry/store.js';
import { createRegistryService } from '../src/registry/service.js';
import { createApp } from '../src/api/server.js';
import { loadConfig } from '../src/config.js';
import { PROGRAM, addr, fakeRpc, issuerPoolToken, tokenAccount, vaultToken } from './fixtures.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const KEY = 'kgc_chave-de-teste-com-tamanho-suficiente', KEY2 = 'kgc_outra-chave-de-teste-bem-comprida';

/** API completa numa porta livre. */
async function setup(tokens, o = {}) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const clock = () => new Date(t);
  const accounts = Object.assign({}, ...tokens.map((x) => x.accounts));
  const rpc = fakeRpc(accounts), store = createStore({ clock });
  const registry = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', clock, ident: o.identity ? { lookup: async (mint) => o.identity(mint) } : null });
  await registry.cycle();
  const onchain = createOnchainEngine({ rpc, program: PROGRAM, clock });
  const history = createHistory({ clock, minGapMs: 60_000 });
  const ident = o.identBody ? createUpstream({ name: 'ident', baseUrl: 'https://ident.exemplo.test', ttlMs: 0, staleMs: 0, fetch: async (url) => ({ status: 200, text: async () => JSON.stringify(o.identBody(new URL(url).pathname)) }) }) : null;
  const logs = [];
  const app = createApp({ data: createDataService({ onchain, ident, history }), store, registry, rpc, cluster: 'mainnet-beta', program: PROGRAM, clock, log: (e) => logs.push(e), ...o.app });
  const server = app.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, headers = {}) => { const res = await fetch(base + p, { headers }); const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* texto */ } return { res, text, body }; };
  return { call, rpc, store, onchain, history, accounts, logs, advance: (ms) => { t += ms; }, close: () => new Promise((r) => server.close(r)) };
}

test('limite: janela por cliente, saldo, recomeço e memória limitada', () => {
  let t = 0;
  const l = createLimiter({ windowMs: 1000, maxClients: 3, clock: () => new Date(t) });
  assert.deepEqual(l.hit('a', 2), { allowed: true, limit: 2, remaining: 1, resetSeconds: 1 });
  assert.equal(l.hit('a', 2).allowed, true); assert.equal(l.hit('a', 2).allowed, false);
  assert.equal(l.hit('b', 2).allowed, true, 'um cliente não gasta o limite do outro');
  t = 1000; assert.deepEqual([l.hit('a', 2).allowed, l.hit('a', 2).remaining], [true, 0]);
  for (let i = 0; i < 50; i++) l.hit('x' + i, 1);
  assert.ok(l.size() <= 3, 'a tabela não cresce sem limite');
});

test('chaves: só o SHA-256 fica guardado; formato errado impede a subida', () => {
  const ring = createKeyring([{ id: 'parceiro', hash: Buffer.from(sha(KEY), 'hex'), limit: 5 }, { id: 'outro', hash: Buffer.from(sha(KEY2), 'hex'), limit: null }]);
  assert.deepEqual(ring.find(KEY), { id: 'parceiro', limit: 5 }); assert.deepEqual(ring.find(KEY2), { id: 'outro', limit: null });
  for (const bad of [KEY + 'x', '', 'curta', undefined, 5, 'a'.repeat(500), sha(KEY)]) assert.equal(ring.find(bad), null);
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-keys-')), file = path.join(dir, 'keys.json');
  try {
    writeFileSync(file, JSON.stringify([{ id: 'parceiro', sha256: sha(KEY), limit: 5 }]));
    const loaded = loadApiKeys(file);
    assert.equal(createKeyring(loaded).find(KEY).id, 'parceiro');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /kgc_/, 'a chave em si não está no arquivo');
    for (const bad of [{}, [{ id: 'a', sha256: KEY }], [{ id: 'a b', sha256: sha(KEY) }], [{ id: 'a', sha256: sha(KEY), limit: 0 }], [{ id: 'a', sha256: sha(KEY) }, { id: 'a', sha256: sha(KEY2) }]]) {
      writeFileSync(file, JSON.stringify(bad)); assert.throws(() => loadApiKeys(file), /arquivo de chaves/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('IP do cliente: atrás do proxy vale o último endereço; sem proxy o cabeçalho é ignorado', () => {
  const req = (xff) => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.9' } });
  assert.equal(clientIp(req('203.0.113.7'), true), '203.0.113.7');
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2, 203.0.113.7'), true), '203.0.113.7', 'endereços inventados pelo cliente ficam na frente e não contam');
  assert.equal(clientIp(req('2001:db8::1'), true), '2001:db8::1');
  assert.equal(clientIp(req('1.1.1.1'), false), '10.0.0.9');
  for (const junk of ['', 'abc<script>', 'x'.repeat(100), undefined]) assert.equal(clientIp(req(junk), true), '10.0.0.9');
});

test('API: limite anônimo, cabeçalhos, 429 e chave de parceiro', async () => {
  const v = vaultToken('q1');
  const s = await setup([v], { app: { anonymousLimit: 3, keyLimit: 100, apiKeys: [{ id: 'parceiro', hash: Buffer.from(sha(KEY), 'hex'), limit: 5 }, { id: 'outro', hash: Buffer.from(sha(KEY2), 'hex'), limit: null }] } });
  try {
    const first = await s.call('/v1/tokens');
    assert.deepEqual([first.res.status, first.res.headers.get('ratelimit-limit'), first.res.headers.get('ratelimit-remaining')], [200, '3', '2']);
    await s.call('/v1/tokens'); await s.call('/v1/tokens/' + v.mint + '/price');
    const over = await s.call('/v1/tokens');
    assert.equal(over.res.status, 429); assert.equal(over.body.error.code, 'RATE_LIMITED'); assert.equal(over.res.headers.get('retry-after'), '60'); assert.equal(over.res.headers.get('cache-control'), 'no-store');
    assert.equal((await s.call('/health')).res.status, 200, 'a checagem de saúde não entra no limite');
    // cabeçalho x-forwarded-for inventado não escapa do limite quando não há proxy confiável
    assert.equal((await s.call('/v1/tokens', { 'x-forwarded-for': '9.9.9.9' })).res.status, 429);
    // chave válida: limite próprio, mesmo com o IP esgotado
    const keyed = await s.call('/v1/tokens', { 'x-api-key': KEY });
    assert.deepEqual([keyed.res.status, keyed.res.headers.get('ratelimit-limit'), keyed.res.headers.get('ratelimit-remaining')], [200, '5', '4']);
    for (let i = 0; i < 4; i++) assert.equal((await s.call('/v1/tokens', { 'x-api-key': KEY })).res.status, 200);
    assert.equal((await s.call('/v1/tokens', { 'x-api-key': KEY })).res.status, 429);
    assert.equal((await s.call('/v1/tokens', { 'x-api-key': KEY2 })).res.headers.get('ratelimit-limit'), '100', 'chave sem limite próprio usa o padrão de parceiro');
    // chave inválida: recusada, nunca tratada como anônimo
    const bad = await s.call('/v1/tokens', { 'x-api-key': 'kgc_chave-que-nao-existe-em-lugar-nenhum' });
    assert.equal(bad.res.status, 401); assert.equal(bad.body.error.code, 'INVALID_API_KEY');
    // a janela recomeça
    s.advance(61_000);
    assert.equal((await s.call('/v1/tokens')).res.status, 200);
    // nada de chave, IP ou parâmetro no registro de acesso
    const log = JSON.stringify(s.logs);
    assert.doesNotMatch(log, /kgc_|127\.0\.0\.1|9\.9\.9\.9/); assert.match(log, /"key":"parceiro"/); assert.ok(s.logs.some((e) => e.status === 429));
    const st = (await s.call('/v1/system/status')).body.data.access;
    assert.deepEqual(st, { anonymousPerMinute: 3, partnerKeys: true });
  } finally { await s.close(); }
});

test('API: atrás do proxy cada IP real tem o seu limite', async () => {
  const s = await setup([vaultToken('q2')], { app: { anonymousLimit: 1, trustProxy: true } });
  try {
    assert.equal((await s.call('/v1/tokens', { 'x-forwarded-for': '203.0.113.1' })).res.status, 200);
    assert.equal((await s.call('/v1/tokens', { 'x-forwarded-for': '203.0.113.1' })).res.status, 429);
    assert.equal((await s.call('/v1/tokens', { 'x-forwarded-for': '203.0.113.2' })).res.status, 200);
    assert.equal((await s.call('/v1/tokens', { 'x-forwarded-for': '8.8.8.8, 203.0.113.1' })).res.status, 429, 'prefixo inventado não cria um cliente novo');
  } finally { await s.close(); }
});

test('histórico: só leitura real, intervalo mínimo, consulta, limite por token e arquivo', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-hist-')), file = path.join(dir, 'h.jsonl');
  try {
    let t = Date.parse('2026-01-01T00:00:00Z');
    const clock = () => new Date(t);
    const v = vaultToken('h1'), w = vaultToken('h2');
    const rpc = fakeRpc({ ...v.accounts, ...w.accounts }), store = createStore({ clock });
    await createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', clock }).cycle();
    const onchain = createOnchainEngine({ rpc, program: PROGRAM, clock, ttlMs: 1000 });
    const h = createHistory({ file, clock, minGapMs: 60_000, maxPerToken: 4 });
    assert.deepEqual(await h.sample(store, onchain), { tokens: 2, recorded: 2 });
    assert.deepEqual(await h.sample(store, onchain), { tokens: 2, recorded: 0 }, 'cedo demais para outro ponto');
    // a reserva de v cai; a rede cai em seguida: o ponto novo de v entra, o dado antigo NÃO vira ponto
    t += 300_000; rpc.state.accounts[v.reserveVault] = tokenAccount({ mint: store.get(v.mint).contracts.reserveMint, authority: v.pool, amount: 25_000_000n });
    assert.equal((await h.sample(store, onchain)).recorded, 2);
    t += 300_000; rpc.state.fail = true;
    assert.deepEqual(await h.sample(store, onchain), { tokens: 2, recorded: 0 }, 'sem leitura boa não há ponto');
    rpc.state.fail = false;
    const q = h.query(v.mint);
    assert.deepEqual(q.points.map((p) => [p.at, p.price, p.netRedemption, p.coveragePercent, p.reserve, p.unit]), [
      ['2026-01-01T00:05:00.000Z', '1', '0.98', '25.00', '25', 'USDC'], ['2026-01-01T00:00:00.000Z', '1', '0.98', '100.00', '100', 'USDC'],
    ]);
    assert.equal(q.points[0].mint, undefined); assert.equal(q.firstAt, '2026-01-01T00:00:00.000Z');
    assert.equal(h.query(v.mint, { from: Date.parse('2026-01-01T00:01:00Z') }).points.length, 1);
    assert.equal(h.query(v.mint, { to: Date.parse('2026-01-01T00:01:00Z') }).points[0].coveragePercent, '100.00');
    assert.equal(h.query(v.mint, { limit: 1 }).points.length, 1); assert.equal(h.query(addr('nada')).total, 0);
    for (let i = 0; i < 6; i++) { t += 300_000; await h.sample(store, onchain); }
    assert.equal(h.query(v.mint).total, 4, 'limite de pontos por token');
    // reabrir: linha cortada no fim é ignorada, o resto volta
    appendFileSync(file, '{"mint":"' + v.mint + '","at":"2026-01-');
    const again = createHistory({ file, clock, maxPerToken: 4 });
    assert.equal(again.query(v.mint).total, 4); assert.equal(again.query(w.mint).total, 4);
    assert.equal(again.query(v.mint).points[0].at, h.query(v.mint).points[0].at);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('API de histórico: pontos guardados, filtros e parâmetros inválidos', async () => {
  const v = vaultToken('q3'), s = await setup([v]);
  try {
    const empty = await s.call(`/v1/tokens/${v.mint}/price/history`);
    assert.deepEqual([empty.res.status, empty.body.data.count, empty.body.data.historyStartsAt, empty.body.meta.unavailable[0].reason], [200, 0, null, 'NO_HISTORY_YET']);
    await s.history.sample(s.store, s.onchain); s.advance(300_000); await s.history.sample(s.store, s.onchain);
    const two = (await s.call(`/v1/tokens/${v.mint}/price/history`)).body;
    assert.deepEqual([two.data.count, two.data.order, two.data.historyStartsAt, two.data.points[0].at], [2, 'newest_first', '2026-01-01T00:00:00.000Z', '2026-01-01T00:05:00.000Z']);
    assert.equal(two.token.mint, v.mint); assert.match(two.data.note, /Não há série anterior/);
    assert.equal((await s.call(`/v1/tokens/${v.mint}/price/history?from=2026-01-01T00:01:00Z`)).body.data.count, 1);
    assert.equal((await s.call(`/v1/tokens/${v.mint}/price/history?to=2026-01-01T00:01:00Z&limit=5`)).body.data.count, 1);
    for (const q of ['from=ontem', 'to=123', 'limit=0', 'limit=1001', 'limit=x', 'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z', 'from=' + '2'.repeat(60)]) assert.equal((await s.call(`/v1/tokens/${v.mint}/price/history?${q}`)).res.status, 400, q);
    assert.equal((await s.call(`/v1/tokens/${addr('x')}/price/history`)).res.status, 404);
  } finally { await s.close(); }
});

test('API em lote: vários tokens numa leitura só, paginação, filtro e visão geral', async () => {
  const a = vaultToken('m1'), b = vaultToken('m2'), c = issuerPoolToken('m3');
  const s = await setup([a, b, c], { identity: (mint) => (mint === a.mint ? { state: 'registered', status: 'verified', symbol: 'AAA', checkedAt: 't' } : { state: 'not_registered', checkedAt: 't' }) });
  try {
    s.accounts[b.reserveVault] = tokenAccount({ mint: s.store.get(b.mint).contracts.reserveMint, authority: b.pool, amount: 40_000_000n });
    const before = s.rpc.state.calls;
    const all = (await s.call('/v1/market/prices')).body;
    assert.equal(s.rpc.state.calls, before + 1, 'três tokens, um pedido à rede');
    assert.deepEqual([all.data.total, all.data.items.length, all.data.nextCursor], [3, 3, null]);
    const ia = all.data.items.find((x) => x.mint === a.mint), ib = all.data.items.find((x) => x.mint === b.mint), ic = all.data.items.find((x) => x.mint === c.mint);
    assert.deepEqual([ia.symbol, ia.verification, ia.vaultPrice, ia.netRedemptionValue, ia.coveragePercent, ia.unit, ia.state], ['AAA', 'verified', '1', '0.98', '100.00', 'USDC', 'ok']);
    assert.deepEqual([ib.verification, ib.coveragePercent, ib.reserve], ['unverified', '40.00', '40']);
    assert.deepEqual([ic.emissionPath, ic.coveragePercent, ic.circulating], ['issuer_pool', null, '0']);
    assert.equal(ia.issuerReferencePrice, undefined, 'o lote não publica valor declarado');
    assert.deepEqual((await s.call('/v1/market/prices?verification=verified')).body.data.items.map((x) => x.mint), [a.mint]);
    const seen = []; let cursor = null;
    for (let i = 0; i < 5; i++) { const p = (await s.call('/v1/market/prices?limit=2' + (cursor ? '&cursor=' + cursor : ''))).body.data; seen.push(...p.items.map((x) => x.mint)); cursor = p.nextCursor; if (!cursor) break; }
    assert.deepEqual(seen, [a.mint, b.mint, c.mint].sort());
    for (const q of ['limit=101', 'limit=0', 'cursor=x', 'verification=sim']) assert.equal((await s.call('/v1/market/prices?' + q)).res.status, 400, q);
    const ov = (await s.call('/v1/market/overview')).body.data;
    assert.deepEqual(ov.tokens, { total: 3, verified: 1, unverified: 2, vault: 2, issuerPool: 1 });
    assert.deepEqual(ov.coverage, { read: 3, below100Percent: 1, origin: 'computed' });
    assert.deepEqual(ov.reserves.map((r) => [r.asset, r.tokens, r.reserve, r.requiredForFullBuyback]), [['USDC', 3, '140', '200']]);
    // um token com conta trocada: aparece como indisponível, sem derrubar os outros
    s.advance(20_000);
    s.accounts[b.reserveVault] = tokenAccount({ mint: addr('outra'), authority: b.pool, amount: 1n });
    const part = (await s.call('/v1/market/prices')).body;
    const pb = part.data.items.find((x) => x.mint === b.mint);
    assert.deepEqual([pb.state, pb.vaultPrice, pb.coveragePercent], ['unavailable', null, null]);
    assert.equal(part.data.items.find((x) => x.mint === a.mint).vaultPrice, '1');
    assert.deepEqual(part.meta.unavailable, [{ field: b.mint, reason: 'RESERVE_ACCOUNT_INVALID' }]); assert.equal(part.meta.sources[0].state, 'partial');
    // rede fora: a última leitura vale, marcada como antiga; depois some
    s.advance(20_000); s.rpc.state.fail = true;
    const old = (await s.call('/v1/market/prices')).body;
    assert.equal(old.meta.stale, true); assert.equal(old.data.items.find((x) => x.mint === a.mint).state, 'stale');
  } finally { await s.close(); }
});

test('API de identidade: campos públicos do emissor; carteira do emissor não é repassada', async () => {
  const v = vaultToken('i1', { metadata: { name: 'Nome On-chain', symbol: 'ONC' } }), wallet = addr('carteira-do-emissor');
  const s = await setup([v], {
    identity: () => ({ state: 'registered', status: 'verified', name: 'Nome Oficial', symbol: 'OFI', tokenId: 'ktk_1', logo: 'https://x.test/l.svg', website: 'https://x.test', checkedAt: 't' }),
    identBody: () => ({ token: {}, issuer: { name: 'Emissor SA', verification: { status: 'technically_verified', level: 'technical', notice: 'Verificação técnica.' }, legalCertification: { status: 'not_assessed' }, officialDomains: [{ domain: 'x.test', verification: { status: 'verified' } }, { domain: 5 }], wallets: [{ address: wallet, label: 'Carteira do Contrato' }] } }),
  });
  try {
    const r = await s.call(`/v1/tokens/${v.mint}/identity`);
    const d = r.body.data;
    assert.deepEqual([d.verification, d.declared.name, d.declared.symbol, d.declared.origin, d.onchainMetadata.name], ['verified', 'Nome Oficial', 'OFI', 'declared', 'Nome On-chain']);
    assert.deepEqual(d.issuer, { name: 'Emissor SA', verification: { status: 'technically_verified', level: 'technical', notice: 'Verificação técnica.' }, legalCertification: 'not_assessed', officialDomains: [{ domain: 'x.test', status: 'verified' }], origin: 'declared', source: 'kiryat-ident' });
    assert.ok(!r.text.includes(wallet), 'endereço de carteira do emissor não aparece');
  } finally { await s.close(); }
});

test('OpenAPI: arquivo publicado é o que o servidor serve; toda rota documentada responde e toda rota servida está documentada', async () => {
  const file = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(openApiSpec())), 'rode `npm run openapi` ao mudar rotas');
  const v = vaultToken('o1'), s = await setup([v], { app: { anonymousLimit: 1000 } });
  try {
    const served = await s.call('/v1/openapi.json');
    assert.equal(served.res.status, 200); assert.equal(served.body.openapi, '3.1.0'); assert.deepEqual(Object.keys(served.body.paths), ROUTES.map((r) => r.path));
    assert.equal(new Set(Object.values(served.body.paths).map((p) => p.get.operationId)).size, ROUTES.length);
    assert.ok(Object.values(served.body.paths).every((p) => Object.keys(p).join() === 'get'), 'a especificação só tem GET');
    for (const r of ROUTES) {
      const got = await s.call(r.path.replace('{mint}', v.mint));
      assert.equal(got.res.status, 200, r.path);
      assert.match(got.res.headers.get('content-type'), new RegExp(r.type.startsWith('application/json-') ? 'application/json' : r.type.replace('/', '\\/')), r.path);
    }
    // rotas de dados do servidor que não estão na tabela de documentação
    const { default: source } = await import('node:fs').then((fs) => ({ default: fs.readFileSync(new URL('../src/api/server.js', import.meta.url), 'utf8') }));
    const names = [...source.slice(source.indexOf('const DATA_ROUTES'), source.indexOf('const HEADERS')).matchAll(/(?:^|[ ,{])'?([a-z-]+)'?: \(d, t\)/g)].map((m) => m[1]);
    assert.ok(names.length >= 13);
    for (const n of names) assert.ok(ROUTES.some((r) => r.path === `/v1/tokens/{mint}/${n}`), 'rota sem documentação: ' + n);
  } finally { await s.close(); }
});

test('página de documentação: HTML estático, sem script e sem recurso externo', async () => {
  const s = await setup([vaultToken('d1')]);
  try {
    const r = await s.call('/v1/docs');
    assert.match(r.res.headers.get('content-type'), /text\/html/);
    assert.match(r.res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.doesNotMatch(r.text, /<script|javascript:|src=|https?:\/\/(?!api\.kiryatbit\.com)/i);
    for (const route of ROUTES) assert.ok(r.text.includes(route.path), route.path);
    assert.match(docsPage({ cluster: '<b>x</b>' }), /&lt;b&gt;x&lt;\/b&gt;/);
  } finally { await s.close(); }
});

test('configuração da fase 5: limites, proxy, chaves e histórico', () => {
  const base = { KIRYAT_CONNECT_RPC_URLS: 'https://rpc.exemplo.test' };
  const c = loadConfig(base);
  assert.deepEqual([c.anonymousLimit, c.keyLimit, c.trustProxy, c.apiKeysFile, c.historyFile, c.publicUrl], [60, 600, false, null, null, 'https://api.kiryatbit.com']);
  const d = loadConfig({ ...base, KIRYAT_CONNECT_DATA_FILE: '/var/lib/kiryat-connect/registry.json', KIRYAT_CONNECT_TRUST_PROXY: '1', KIRYAT_CONNECT_RATE_LIMIT: '120' });
  assert.deepEqual([d.trustProxy, d.anonymousLimit, path.basename(d.historyFile), path.dirname(d.historyFile) === path.normalize(path.dirname(d.dataFile))], [true, 120, 'price-history.jsonl', true]);
  for (const bad of [{ KIRYAT_CONNECT_TRUST_PROXY: 'sim' }, { KIRYAT_CONNECT_RATE_LIMIT: '0' }, { KIRYAT_CONNECT_KEY_RATE_LIMIT: 'x' }, { KIRYAT_CONNECT_PUBLIC_URL: 'http://api.exemplo.test' }]) assert.throws(() => loadConfig({ ...base, ...bad }));
});

test('supply em um número: mesmo valor da rota completa, JSON e texto, sem número quando a rede falha', async () => {
  const v = vaultToken('s6'), s = await setup([v]);
  try {
    const full = (await s.call(`/v1/tokens/${v.mint}/supply`)).body.data;
    for (const [route, want] of [['circulating', full.circulating.amount], ['total', full.totalSupply.amount]]) {
      const j = await s.call(`/v1/tokens/${v.mint}/supply/${route}`);
      assert.equal(j.res.status, 200); assert.match(j.res.headers.get('content-type'), /^application\/json/);
      assert.equal(j.text, want, 'o corpo é só o número, igual ao da rota completa'); assert.match(j.text, /^\d+(\.\d+)?$/);
      assert.equal(String(JSON.parse(j.text)), String(Number(want)), 'é JSON válido');
      assert.equal(j.res.headers.get('x-kiryat-stale'), '0'); assert.ok(j.res.headers.get('x-kiryat-as-of'));
      const t = await s.call(`/v1/tokens/${v.mint}/supply/${route}?format=text`);
      assert.match(t.res.headers.get('content-type'), /^text\/plain/); assert.equal(t.text, want);
    }
    assert.notEqual(full.circulating.amount, full.totalSupply.amount, 'o teste distingue os dois números');
    assert.equal((await s.call(`/v1/tokens/${v.mint}/supply/circulating?format=xml`)).res.status, 400);
    assert.equal((await s.call(`/v1/tokens/${addr('x')}/supply/total`)).res.status, 404);
    assert.equal((await s.call(`/v1/tokens/${v.mint}/supply/max`)).res.status, 404);
  } finally { await s.close(); }
  // token registrado, mas sem nenhuma leitura da rede possível: 503 com erro, nunca um número
  const w = vaultToken('s7'), s2 = await setup([w]);
  try {
    s2.rpc.state.fail = true;
    const r = await s2.call(`/v1/tokens/${w.mint}/supply/circulating`);
    assert.equal(r.res.status, 503); assert.equal(r.body.error.code, 'ONCHAIN_UNAVAILABLE');
  } finally { await s2.close(); }
});
