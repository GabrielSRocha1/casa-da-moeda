import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createStore } from '../src/registry/store.js';
import { createRegistryService } from '../src/registry/service.js';
import { createApp } from '../src/api/server.js';
import { PROGRAM, USDC, addr, fakeRpc, issuerPoolToken, vaultToken } from './fixtures.js';

/** Sobe a API de verdade numa porta livre, com rede e Ident de mentira. */
async function setup({ tokens, identity = () => ({ state: 'not_registered', checkedAt: 't' }), clock } = {}) {
  const accounts = Object.assign({}, ...tokens.map((t) => t.accounts));
  const rpc = fakeRpc(accounts), store = createStore({ clock });
  const registry = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', ident: { lookup: async (mint) => identity(mint) }, clock });
  await registry.cycle();
  const app = createApp({ store, registry, rpc, cluster: 'mainnet-beta', program: PROGRAM, scanUrl: 'https://scan.exemplo.test', identUrl: 'https://ident.exemplo.test', clock, maxAgeMs: 60_000 });
  const server = app.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init) => { const res = await fetch(base + path, init); const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* texto */ } return { res, text, body }; };
  return { call, rpc, store, registry, close: () => new Promise((r) => server.close(r)) };
}

test('API: lista, filtros, paginação e registro completo', async () => {
  const a = vaultToken('api-a', { metadata: { name: 'Alfa', symbol: 'ALF' } }), b = vaultToken('api-b'), c = issuerPoolToken('api-c');
  const s = await setup({ tokens: [a, b, c], identity: (mint) => (mint === a.mint ? { state: 'registered', status: 'verified', name: 'Alfa Oficial', symbol: 'ALFA', tokenId: 'ktk_1', checkedAt: 't' } : { state: 'not_registered', checkedAt: 't' }) });
  try {
    const all = await s.call('/v1/tokens');
    assert.equal(all.res.status, 200); assert.equal(all.body.data.total, 3); assert.equal(all.body.meta.stale, false);
    assert.equal(all.body.meta.sources[0].state, 'ok'); assert.equal(all.body.meta.sources[0].slot, 1000);
    const item = all.body.data.items.find((t) => t.mint === a.mint);
    assert.equal(item.verification, 'verified'); assert.deepEqual([item.name.value, item.name.source], ['Alfa Oficial', 'kiryat-ident']);
    assert.equal(item.reserve.asset, 'USDC'); assert.equal(item.reserve.mint, USDC); assert.equal(item.issuancePrice.value, '1'); assert.equal(item.issuancePrice.origin, 'onchain');
    assert.equal(item.links.kiryatScan, `https://scan.exemplo.test/n/solana/token/${a.mint}`);
    // token não registrado no Ident: aparece, como não verificado, com o nome on-chain e o aviso
    const other = all.body.data.items.find((t) => t.mint === b.mint);
    assert.equal(other.verification, 'unverified'); assert.equal(other.name.source, 'onchain-metadata'); assert.match(other.name.warning, /não é prova/);
    assert.equal(other.links.kiryatIdent, null);
    assert.deepEqual((await s.call('/v1/tokens?verification=verified')).body.data.items.map((t) => t.mint), [a.mint]);
    assert.deepEqual((await s.call('/v1/tokens?emissionPath=issuer_pool')).body.data.items.map((t) => t.mint), [c.mint]);
    // paginação por cursor percorre tudo sem repetir
    const seen = []; let cursor = null;
    for (let i = 0; i < 5; i++) { const p = (await s.call('/v1/tokens?limit=2' + (cursor ? '&cursor=' + cursor : ''))).body.data; seen.push(...p.items.map((t) => t.mint)); cursor = p.nextCursor; if (!cursor) break; }
    assert.deepEqual(seen, [a.mint, b.mint, c.mint].sort());
    const reg = (await s.call('/v1/registry')).body.data;
    assert.equal(reg.count, 3); assert.equal(reg.schema, 'kiryat.connect.registry/1'); assert.equal(reg.program, PROGRAM);
    const mints = await s.call('/v1/registry/mints.txt');
    assert.match(mints.res.headers.get('content-type'), /text\/plain/); assert.deepEqual(mints.text.trim().split('\n'), [a.mint, b.mint, c.mint].sort());
  } finally { await s.close(); }
});

test('API: token, contratos e estado do sistema', async () => {
  const a = vaultToken('api-d');
  const s = await setup({ tokens: [a] });
  try {
    const one = await s.call('/v1/tokens/' + a.mint);
    assert.equal(one.body.data.mint, a.mint); assert.deepEqual(one.body.meta.token, { network: 'solana', cluster: 'mainnet-beta', mint: a.mint });
    const k = (await s.call(`/v1/tokens/${a.mint}/contracts`)).body.data;
    assert.deepEqual([k.program, k.pool, k.lockedTokenVault, k.reserveVault, k.reserveMint], [PROGRAM, a.pool, a.lockedTokenVault, a.reserveVault, USDC]);
    assert.deepEqual([k.authorities.mint, k.authorities.freeze], [null, null]); assert.equal(k.origin, 'onchain');
    const st = (await s.call('/v1/system/status')).body.data;
    assert.equal(st.readOnly, true); assert.equal(st.registry.tokens, 1); assert.equal(st.registry.state, 'ok');
    assert.equal((await s.call('/health')).body.status, 'ok');
  } finally { await s.close(); }
});

test('API: entrada inválida, token desconhecido e métodos de escrita', async () => {
  const s = await setup({ tokens: [vaultToken('api-e')] });
  try {
    assert.equal((await s.call('/v1/tokens/nao-e-um-mint')).res.status, 400);
    assert.equal((await s.call('/v1/tokens/' + encodeURIComponent('../../etc/passwd'))).res.status, 400);
    const unknown = await s.call('/v1/tokens/' + addr('desconhecido'));
    assert.equal(unknown.res.status, 404); assert.equal(unknown.body.error.code, 'NOT_FOUND');
    for (const q of ['limit=0', 'limit=201', 'limit=abc', 'limit=-1', 'cursor=xyz', 'verification=talvez', 'emissionPath=outro']) assert.equal((await s.call('/v1/tokens?' + q)).res.status, 400, q);
    assert.equal((await s.call('/v1/nada')).res.status, 404);
    assert.equal((await s.call('/v1/tokens?x=' + 'a'.repeat(600))).res.status, 414);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await s.call('/v1/tokens', { method, body: method === 'DELETE' ? undefined : '{}' });
      assert.equal(r.res.status, 405, method); assert.equal(r.res.headers.get('allow'), 'GET, HEAD, OPTIONS');
    }
    const head = await s.call('/v1/tokens', { method: 'HEAD' });
    assert.equal(head.res.status, 200); assert.equal(head.text, '');
    const ok = await s.call('/v1/tokens');
    assert.equal(ok.res.headers.get('x-content-type-options'), 'nosniff'); assert.equal(ok.res.headers.get('access-control-allow-origin'), '*');
  } finally { await s.close(); }
});

test('API: CSV neutraliza texto vindo da rede que viraria fórmula', async () => {
  const evil = vaultToken('api-f', { metadata: { name: '=HYPERLINK("http://mau.test","clique")', symbol: '+SUM(1)' } });
  const s = await setup({ tokens: [evil] });
  try {
    const csv = await s.call('/v1/registry.csv');
    assert.match(csv.res.headers.get('content-type'), /text\/csv/);
    const [header, row] = csv.text.trim().split('\r\n');
    assert.equal(header.split(',')[0], 'mint');
    assert.match(row, /"'=HYPERLINK\(""http:\/\/mau\.test"",""clique""\)"/); assert.match(row, /"'\+SUM\(1\)"/);
    assert.ok(!/,=|,\+|,"=|,"\+/.test(row), 'nenhuma célula começa com sinal de fórmula');
  } finally { await s.close(); }
});

test('API: dado velho é marcado; fonte fora não some com o registro; nada sensível na resposta', async () => {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const a = vaultToken('api-g');
  const s = await setup({ tokens: [a], clock: () => new Date(now) });
  try {
    assert.equal((await s.call('/v1/tokens')).body.meta.stale, false);
    s.rpc.state.fail = true; await s.registry.cycle(); now += 10 * 60_000;
    const old = await s.call('/v1/tokens');
    assert.equal(old.body.data.total, 1, 'o registro continua respondendo'); assert.equal(old.body.meta.stale, true); assert.equal(old.body.meta.sources[0].state, 'stale');
    const st = await s.call('/v1/system/status');
    assert.equal(st.body.data.registry.discovery.lastError.code, 'RPC_UNAVAILABLE');
    for (const path of ['/v1/tokens', '/v1/registry', '/v1/system/status', `/v1/tokens/${a.mint}/contracts`]) assert.doesNotMatch((await s.call(path)).text, /api[-_]?key|secret|private|https?:\/\/[^"]*rpc/i, path);
  } finally { await s.close(); }
});

test('API: registro vazio responde indisponível, não erro', async () => {
  const s = await setup({ tokens: [] });
  try {
    const r = await s.call('/v1/tokens');
    assert.equal(r.res.status, 200); assert.equal(r.body.data.total, 0);
    assert.equal((await s.call('/v1/registry.csv')).text.trim().split('\r\n').length, 1);
  } finally { await s.close(); }
});
