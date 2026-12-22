import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ROUTES, ScanApp, ScanService, openApiSpec } from '../src/scan/index.ts';
import { PortfolioMonitor, PortfolioService, MemoryWatchStore, evaluate, looksLikeSecret, toLite, variation, validateRule, type AlertRule } from '../src/portfolio/index.ts';
import * as D from '../src/util/decimal.ts';
import { APP_HTML, PF_MATH_JS, PORTFOLIO_JS } from '../src/scan/ui.ts';
import { ADDR, ADDR2, ETH, SOL, TOKEN, stub } from './scan-fixture.ts';

const T0 = Date.parse('2026-12-14T12:00:00Z');
function mk(withPortfolio = true, withMonitor = false) {
  const s = stub();
  const portfolio = new PortfolioService({ backend: s.backend, now: () => T0, prices: { id: 'px', async usd(n, id) { return id === null ? { usd: '2000', asOf: new Date(T0).toISOString() } : id === TOKEN ? { usd: '1', asOf: new Date(T0).toISOString() } : null; } }, fx: { id: 'fx', async rate(q) { return q === 'BRL' ? { rate: '5', asOf: null } : null; } } });
  const monitor = withMonitor ? new PortfolioMonitor({ service: portfolio, entries: [{ network: ETH, address: ADDR, label: 'Cofre' }], store: new MemoryWatchStore() }) : undefined;
  const a = new ScanApp({ service: new ScanService({ backend: s.backend, cache: { fastMs: 0, slowMs: 0 } }), ...(withPortfolio ? { portfolio } : {}), ...(monitor ? { monitor } : {}) });
  const get = async (url: string, method = 'GET') => { const r = await a.handle({ method, url, headers: {}, ip: '9.9.9.9' }); return { ...r, json: r.body.startsWith('{') ? JSON.parse(r.body) : null }; };
  return { get, s, portfolio, monitor };
}

describe('Portfólio — API', () => {
  it('snapshot: valores, proveniência no envelope e fiat', async () => {
    const { get } = mk();
    const r = await get(`/api/v1/portfolio?items=${ETH}:${ADDR}&fiat=BRL`);
    assert.equal(r.status, 200);
    assert.equal(r.json.data.totals.value.usd, '5002.00');
    assert.equal(r.json.data.totals.value.fiat.value, '25010.00');
    assert.equal(r.json.meta.availability.totals, 'estimated');
    assert.equal(r.json.meta.availability.byAsset, 'estimated');
    assert.ok(r.json.meta.sources.some((x: string) => x.startsWith('kiryat:px')));
  });
  it('rejeita seed phrase/chave privada com 400 sem repetir o valor; nada é processado', async () => {
    const { get, s } = mk();
    const seed = 'abandon+ability+able+about+above+absent+absorb+abstract+absurd+abuse+access+accident';
    const r = await get(`/api/v1/portfolio?items=${seed}`);
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'invalid_input');
    assert.doesNotMatch(r.body, /abandon/);
    const k = await get(`/api/v1/portfolio?items=${ETH}:${'ab'.repeat(32)}`);
    assert.equal(k.status, 400);
    assert.doesNotMatch(k.body, new RegExp('ab'.repeat(32)));
    assert.equal(s.d.calls.getWallet ?? 0, 0);
  });
  it('validação: items ausente, endereço inválido, limite, fiat', async () => {
    const { get } = mk();
    assert.equal((await get('/api/v1/portfolio')).status, 400);
    assert.equal((await get(`/api/v1/portfolio?items=${ETH}:xyz`)).json.error.code, 'invalid_address');
    assert.equal((await get(`/api/v1/portfolio?items=${ETH}:${ADDR}&fiat=ZZZZ`)).status, 400);
    const many = Array.from({ length: 21 }, (_, i) => `${ETH}:0x${i.toString(16).padStart(40, '0')}`).join(',');
    assert.equal((await get(`/api/v1/portfolio?items=${many}`)).status, 400);
  });
  it('movimentações, transações e info', async () => {
    const { get } = mk();
    const m = await get(`/api/v1/portfolio/movements?items=${ETH}:${ADDR},${ETH}:${ADDR2}&limit=10`);
    assert.equal(m.status, 200);
    assert.deepEqual(m.json.data.items.map((x: { direction: string }) => x.direction).sort(), ['in', 'out']);
    const t = await get(`/api/v1/portfolio/transactions?items=${ETH}:${ADDR}&limit=3`);
    assert.equal(t.json.data.items.length, 3);
    const i = await get('/api/v1/portfolio/info');
    assert.equal(i.json.data.prices, 'px');
    assert.equal(i.json.data.watch, false);
  });
  it('rede com falha vira indisponível por endereço, sem derrubar a resposta', async () => {
    const { get } = mk();
    const r = await get(`/api/v1/portfolio?items=${ETH}:${ADDR},${SOL}:DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy`);
    assert.equal(r.status, 200);
    assert.equal(r.json.data.coverage.entriesFailed, 1);
  });
  it('sem módulo: not_configured; watch sem monitor: 404; com monitor: estado público', async () => {
    const a = mk(false);
    assert.equal((await a.get(`/api/v1/portfolio?items=${ETH}:${ADDR}`)).json.error.code, 'not_configured');
    const b = mk(true, false);
    assert.equal((await b.get('/api/v1/portfolio/watch')).status, 404);
    const c = mk(true, true);
    await c.monitor!.tick();
    const w = await c.get('/api/v1/portfolio/watch');
    assert.equal(w.status, 200);
    assert.equal(w.json.data.entries[0].label, 'Cofre');
    assert.equal(w.json.data.run.runs, 1);
    assert.equal((await c.get('/api/v1/portfolio/info')).json.data.watch, true);
  });
  it('somente leitura e documentada no OpenAPI', async () => {
    const { get } = mk();
    assert.equal((await get('/api/v1/portfolio', 'POST')).status, 405);
    const spec = openApiSpec() as { paths: Record<string, unknown> };
    for (const p of ['/portfolio', '/portfolio/movements', '/portfolio/transactions', '/portfolio/info', '/portfolio/watch']) assert.ok(spec.paths[p], p);
    assert.ok(ROUTES.every((r) => !/^(post|put|delete)/i.test(r.summary)));
  });
});

describe('Portfólio — UI', () => {
  it('assets servidos e HTML carrega os scripts próprios', async () => {
    const { get } = mk();
    for (const f of ['/pf-math.js', '/portfolio.js']) { const r = await get(f); assert.equal(r.status, 200); assert.match(r.headers['content-type']!, /javascript/); }
    assert.match(APP_HTML, /src="\/pf-math.js"/);
    assert.match(APP_HTML, /src="\/portfolio.js"/);
    assert.doesNotMatch(APP_HTML, /<script>[^<]/);
  });
  it('segurança: sem recursos externos, sem innerHTML/eval, sem style por atributo; nunca pede segredos', () => {
    for (const src of [PF_MATH_JS, PORTFOLIO_JS]) {
      assert.doesNotMatch(src, /https?:\/\/|\/\/cdn|googleapis|unpkg|jsdelivr|@import/);
      assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|setAttribute\(['"]style/);
    }
    assert.doesNotMatch(PORTFOLIO_JS, /type: 'password'|type: "password"/);
    assert.match(PORTFOLIO_JS, /looksLikeSecret/);
    assert.match(PORTFOLIO_JS, /não é tempo real/);
  });
  it('equivalência TS ↔ JS: segredos, decimais, variação e alertas dão o mesmo resultado', async () => {
    const ctx: Record<string, unknown> = {};
    vm.createContext(ctx);
    vm.runInContext(PF_MATH_JS.replace('typeof window !== \'undefined\' ? window : globalThis', 'globalThis'), ctx);
    const J = ctx.KiryatPF as any;
    const clean = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    for (const s of ['abandon ability able about above absent absorb abstract absurd abuse access accident', 'ab'.repeat(32), '0x' + 'ab'.repeat(32), ADDR, '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ', 'olá mundo']) assert.equal(J.looksLikeSecret(s), looksLikeSecret(s), s);
    for (const [a, b] of [['0.1', '0.2'], ['1.005', '3'], ['-2.5', '1000000.000001']] as const) {
      assert.equal(J.fmt(J.add(J.parse(a), J.parse(b)), 4), D.fmt(D.add(D.parse(a), D.parse(b)), 4));
      assert.equal(J.fmt(J.mul(J.parse(a), J.parse(b)), 2), D.fmt(D.mul(D.parse(a), D.parse(b)), 2));
      assert.equal(J.pct(J.parse(a), J.parse(b)), D.pct(D.parse(a), D.parse(b)));
    }
    const { portfolio, s } = mk();
    const s1 = clean(await portfolio.snapshot([{ network: ETH, address: ADDR }, { network: SOL, address: 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy' }]));
    const l1 = toLite(s1);
    assert.deepEqual(clean(J.toLite(s1)), clean(l1));
    const l2 = { ...l1, t: l1.t + 3600_000, holdings: l1.holdings.map((h) => (h.assetKey.endsWith('native') ? { ...h, qty: '3', priceUsd: '2500' } : h)).concat([{ key: `${ETH}|${ADDR}|0xnew`, assetKey: `${ETH}|0xnew`, network: ETH, address: ADDR, symbol: 'NEW', qty: '7', priceUsd: '1' }]) };
    assert.deepEqual(clean(J.variation(l1, l2)), clean(variation(l1, l2)));
    const rules: AlertRule[] = [{ id: 'a', kind: 'movement', direction: 'any' }, { id: 'b', kind: 'balance', asset: `${ETH}|native`, op: 'above', threshold: '2.6' }, { id: 'c', kind: 'new-asset' }, { id: 'd', kind: 'value-change', pct: 1 }];
    const mv = clean((await portfolio.movements([{ network: ETH, address: ADDR }])).items);
    const input = { rules, prev: l1, curr: l2, movements: mv, labels: { [`${ETH}|${ADDR}`]: 'X' } };
    const ts = clean(evaluate(input)), js = clean(J.evaluate(clean(input)));
    assert.ok(ts.length >= 3);
    assert.deepEqual(js, ts);
    for (const r of rules) assert.deepEqual(clean(J.validateRule(clean(r))), clean(validateRule(r)));
    assert.throws(() => J.validateRule({ id: 'x', kind: 'balance' }));
    void s;
  });
  it('alertas não geram "novo ativo" falso quando um endereço falhou na leitura anterior', async () => {
    const { portfolio, s } = mk();
    s.d.failing.add('getWallet');
    const bad = toLite(await portfolio.snapshot([{ network: ETH, address: ADDR }], { refresh: true }));
    s.d.failing.delete('getWallet');
    const good = toLite(await portfolio.snapshot([{ network: ETH, address: ADDR }], { refresh: true }));
    assert.deepEqual(bad.ok, []);
    assert.equal(evaluate({ rules: [{ id: 'n', kind: 'new-asset' }], prev: bad, curr: good, movements: [] }).length, 0);
  });
});
