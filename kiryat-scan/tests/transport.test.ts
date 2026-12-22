import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EndpointPool, JsonRpcClient, RpcError } from '../src/transport/http.ts';
import { FakeTransport, jsonRpc, rejects, RpcFail } from './helpers.ts';

const clock = () => {
  let t = 1_000;
  const sleeps: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; }, sleeps, advance: (ms: number) => { t += ms; } };
};

describe('EndpointPool', () => {
  it('exige endpoint http(s) sem credenciais na URL', () => {
    const tr = new FakeTransport(() => ({ json: {} }));
    assert.throws(() => new EndpointPool([], tr), (e: any) => e.code === 'not_configured');
    assert.throws(() => new EndpointPool([{ url: 'ftp://x' }], tr), (e: any) => e.code === 'invalid_input');
    assert.throws(() => new EndpointPool([{ url: 'https://user:pw@x.test' }], tr), (e: any) => e.code === 'invalid_input');
    assert.throws(() => new EndpointPool([{ url: 'não é url' }], tr), (e: any) => e.code === 'invalid_input');
  });

  it('failover: 5xx no primeiro endpoint usa o segundo e evita o primeiro durante o cooldown', async () => {
    const c = clock();
    const tr = new FakeTransport((r) => (r.url.host === 'a.test' ? { status: 503, json: {} } : { json: { ok: r.url.host } }));
    const pool = new EndpointPool([{ url: 'https://a.test' }, { url: 'https://b.test' }], tr, { now: c.now, sleep: c.sleep, cooldownMs: 10_000 });
    assert.deepEqual((await pool.json('GET', '/x')).json, { ok: 'b.test' });
    const before = tr.calls.length;
    await pool.json('GET', '/x');
    assert.equal(tr.calls.length - before, 1, 'segundo pedido vai direto ao endpoint saudável');
    c.advance(11_000);
    await pool.json('GET', '/x');
    assert.equal(tr.calls.at(-2)!.url.host, 'a.test', 'após o cooldown o primeiro é tentado de novo');
  });

  it('todos indisponíveis → upstream_unavailable (retriable)', async () => {
    const tr = new FakeTransport(() => ({ status: 502, json: {} }));
    const pool = new EndpointPool([{ url: 'https://a.test' }, { url: 'https://b.test' }], tr);
    const e = await rejects(pool.json('GET', '/x'), 'upstream_unavailable');
    assert.equal(e.retriable, true);
  });

  it('4xx (exceto 429) volta ao chamador sem failover', async () => {
    const tr = new FakeTransport(() => ({ status: 404, json: { error: 'nope' } }));
    const pool = new EndpointPool([{ url: 'https://a.test' }, { url: 'https://b.test' }], tr);
    const r = await pool.json('GET', '/x');
    assert.equal(r.status, 404);
    assert.equal(tr.calls.length, 1);
  });

  it('429 com Retry-After curto espera e repete; longo falha sem esperar', async () => {
    const c = clock();
    let n = 0;
    const tr = new FakeTransport(() => (n++ === 0 ? { status: 429, headers: { 'retry-after': '2' }, json: {} } : { json: { ok: 1 } }));
    const pool = new EndpointPool([{ url: 'https://a.test' }], tr, { now: c.now, sleep: c.sleep });
    assert.deepEqual((await pool.json('GET', '/x')).json, { ok: 1 });
    assert.deepEqual(c.sleeps, [2000]);
    const tr2 = new FakeTransport(() => ({ status: 429, headers: { 'retry-after': '3600' }, json: {} }));
    const pool2 = new EndpointPool([{ url: 'https://a.test' }], tr2, { now: c.now, sleep: c.sleep });
    await rejects(pool2.json('GET', '/x'), 'rate_limited');
    assert.equal(tr2.calls.length, 1);
  });

  it('limite de taxa por endpoint espaça as chamadas', async () => {
    const c = clock();
    const tr = new FakeTransport(() => ({ json: {} }));
    const pool = new EndpointPool([{ url: 'https://a.test', maxRequestsPerSecond: 2 }], tr, { now: c.now, sleep: c.sleep });
    await pool.json('GET', '/1');
    await pool.json('GET', '/2');
    await pool.json('GET', '/3');
    assert.ok(c.sleeps.length >= 2 && c.sleeps.every((s) => s > 0 && s <= 500), `esperas: ${c.sleeps}`);
  });

  it('cabeçalhos de autenticação são enviados, mas nunca aparecem em erros', async () => {
    const secret = 'SEGREDO-XYZ-123';
    const tr = new FakeTransport(() => ({ status: 500, json: {} }));
    const pool = new EndpointPool([{ url: 'https://a.test/v1?token=ABC', headers: { 'x-api-key': secret } }], tr);
    const e = await rejects(pool.json('GET', '/x'), 'upstream_unavailable');
    assert.equal(tr.calls[0]!.headers['x-api-key'], secret);
    assert.ok(!JSON.stringify(e.message).includes(secret));
    assert.ok(!e.message.includes('token=ABC'), 'a query string da URL também é redigida');
    assert.ok(!JSON.stringify({ ...e, message: e.message, stack: undefined }).includes(secret));
  });

  it('JSON inválido em 200 → upstream_error; corpo vazio em 4xx é tolerado', async () => {
    const pool = new EndpointPool([{ url: 'https://a.test' }], new FakeTransport(() => ({ text: '<html>' })));
    await rejects(pool.json('GET', '/x'), 'upstream_error');
    const pool2 = new EndpointPool([{ url: 'https://a.test' }], new FakeTransport(() => ({ status: 403, text: '<html>' })));
    assert.equal((await pool2.json('GET', '/x')).status, 403);
  });

  it('query: valores indefinidos são omitidos e o caminho base é preservado', async () => {
    const tr = new FakeTransport(() => ({ json: {} }));
    const pool = new EndpointPool([{ url: 'https://a.test/api/v3/' }], tr);
    await pool.json('GET', '/blocks', { query: { a: 1, b: undefined, c: 'x y' } });
    assert.equal(tr.calls[0]!.url.pathname, '/api/v3/blocks');
    assert.equal(tr.calls[0]!.url.search, '?a=1&c=x+y');
  });
});

describe('JsonRpcClient', () => {
  it('devolve result e lança RpcError (sem failover) para erro de aplicação', async () => {
    const tr = new FakeTransport(jsonRpc({ ok: () => 7, bad: () => new RpcFail(-32000, 'execution reverted') }));
    const rpc = new JsonRpcClient(new EndpointPool([{ url: 'https://a.test' }, { url: 'https://b.test' }], tr));
    assert.equal(await rpc.call('ok'), 7);
    const before = tr.calls.length;
    await assert.rejects(rpc.call('bad'), (e: any) => e instanceof RpcError && e.rpcCode === -32000);
    assert.equal(tr.calls.length - before, 1);
  });
  it('números grandes do resultado chegam sem perda', async () => {
    const tr = new FakeTransport(() => ({ text: '{"jsonrpc":"2.0","id":1,"result":{"supply":18446744073709551615}}' }));
    const rpc = new JsonRpcClient(new EndpointPool([{ url: 'https://a.test' }], tr));
    const r: any = await rpc.call('x');
    assert.equal(String(r.supply.text), '18446744073709551615');
  });
});
