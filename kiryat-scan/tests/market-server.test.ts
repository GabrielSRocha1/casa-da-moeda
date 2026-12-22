import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES, ScanApp, ScanService, openApiSpec } from '../src/scan/index.ts';
import { MarketMonitor } from '../src/market/index.ts';
import { parsePair } from '../src/market/service.ts';
import { build, USDC, SOLM } from './market-fixture.ts';
import { stub } from './scan-fixture.ts';

function mk(withMarket = true, withMon = false) {
  const m = build();
  const s = stub();
  const mon = withMon ? new MarketMonitor({ service: m.svc, pairs: [parsePair('BTC', 'USDT')], rules: [] }) : undefined;
  const a = new ScanApp({ service: new ScanService({ backend: s.backend, cache: { fastMs: 0, slowMs: 0 } }), ...(withMarket ? { market: m.svc } : {}), ...(mon ? { marketMonitor: mon } : {}) });
  const get = async (url: string, method = 'GET') => { const r = await a.handle({ method, url, headers: {}, ip: '9.9.9.9' }); return { ...r, json: r.body.startsWith('{') ? JSON.parse(r.body) : null }; };
  return { get, m, mon };
}

describe('Mercado — API', () => {
  it('info lista os cinco domínios', async () => {
    const r = await mk().get('/api/v1/market/info');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json.data.domains).sort(), ['account', 'aggregator', 'exchange', 'independent', 'onchain']);
  });
  it('compare: envelope com fontes e disponibilidade por exchange', async () => {
    const r = await mk().get('/api/v1/market/compare?base=BTC&quote=USDT');
    assert.equal(r.status, 200);
    assert.equal(r.json.data.validation.status, 'consistent');
    assert.ok(['binance', 'kraken', 'okx'].every((v) => r.json.meta.sources.includes(v)));
    assert.equal(r.json.meta.availability['exchanges.binance'], 'ok');
  });
  it('candles, book, pairs', async () => {
    const { get } = mk();
    const c = await get('/api/v1/market/candles?venue=binance&base=BTC&quote=USDT&interval=1h&limit=5');
    assert.equal(c.status, 200); assert.ok(c.json.data.data.candles.length >= 2);
    const b = await get('/api/v1/market/book?venue=okx&base=BTC&quote=USDT');
    assert.equal(b.status, 200); assert.match(b.json.data.data.metrics.caveat, /reserva/i);
    const p = await get('/api/v1/market/pairs?venue=kraken&base=BTC&quote=USDT');
    assert.equal(p.status, 200); assert.equal(p.json.data.domain, 'exchange');
  });
  it('swap/quote: cotação, rota e execução separadas; execução = not-executed', async () => {
    const r = await mk().get(`/api/v1/market/swap/quote?inputMint=${SOLM}&outputMint=${USDC}&amount=1000000000&inDecimals=9&outDecimals=6`);
    assert.equal(r.status, 200);
    const d = r.json.data.aggregator.data;
    assert.ok(d.quote && d.route && d.execution);
    assert.equal(d.execution.state, 'not-executed');
  });
  it('entradas inválidas → 400; módulo ausente → erro explícito, sem dado', async () => {
    const { get } = mk();
    assert.equal((await get('/api/v1/market/compare?base=BTC')).status, 400);
    assert.equal((await get('/api/v1/market/swap/quote?inputMint=x&outputMint=y&amount=1')).status, 400);
    assert.equal((await get('/api/v1/market/candles?venue=binance&base=BTC&quote=USDT&interval=7m')).status, 400);
    const off = await mk(false).get('/api/v1/market/info');
    assert.ok(off.status >= 400); assert.equal(off.json.error.code, 'not_configured');
  });
  it('watch: não configurado → erro; configurado → status', async () => {
    assert.ok((await mk().get('/api/v1/market/watch')).status >= 400);
    const r = await mk(true, true).get('/api/v1/market/watch');
    assert.equal(r.status, 200); assert.equal(r.json.data.configured, true);
  });
  it('somente leitura: POST/PUT/DELETE recusados nas rotas /market', async () => {
    const { get } = mk();
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal((await get('/api/v1/market/compare?base=BTC&quote=USDT', m)).status, 405);
  });
  it('API pública NÃO expõe contas de exchanges nem credenciais', async () => {
    const paths = ROUTES.map((r) => r.pattern);
    assert.ok(paths.some((p) => p.startsWith('/market/')));
    assert.ok(!paths.some((p) => /account|balance|credential|apikey|withdraw|order/i.test(p) && p.startsWith('/market')));
    const spec = JSON.stringify(openApiSpec(ROUTES as never));
    assert.doesNotMatch(spec, /\/market\/(account|balances|orders|withdraw)/);
    assert.ok((await mk().get('/api/v1/market/account')).status === 404);
    assert.ok((await mk().get('/api/v1/market/balances?venue=binance')).status === 404);
  });
  it('OpenAPI documenta /market e declara o que é cotação, rota e execução', () => {
    const spec = JSON.stringify(openApiSpec(ROUTES as never));
    for (const p of ['/market/compare', '/market/swap/quote', '/market/swap/execution', '/market/book', '/market/candles']) assert.ok(spec.includes(p), p);
    assert.match(spec, /QUOTE/); assert.match(spec, /ROUTE/); assert.match(spec, /not-executed/);
  });
});

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { evaluateMarketAlerts, validateMarketRule, type MarketAlertRule } from '../src/market/index.ts';
import { APP_HTML, MARKET_JS, MK_MATH_JS, PF_MATH_JS } from '../src/scan/ui.ts';
import { NOW } from './market-fixture.ts';

describe('Mercado — interface', () => {
  it('assets são servidos e referenciados; navegação inclui Mercado', async () => {
    const { get } = mk();
    for (const p of ['/market.js', '/mk-math.js']) assert.equal((await get(p)).status, 200);
    assert.match(APP_HTML, /\/mk-math\.js/); assert.match(APP_HTML, /\/market\.js/);
    assert.match(readFileSync(new URL('../src/scan/ui/app.js', import.meta.url), 'utf8'), /\['\/market', 'Mercado'\]/);
  });
  it('segurança: sem CDN/URLs externas, sem HTML dinâmico, sem campos de credencial', () => {
    for (const src of [MARKET_JS, MK_MATH_JS]) {
      assert.doesNotMatch(src, /https?:\/\/|\/\/cdn|googleapis|unpkg|jsdelivr|@import/);
      assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|setAttribute\('style/);
    }
    assert.doesNotMatch(MARKET_JS, /type: 'password'/);
    assert.doesNotMatch(MARKET_JS, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
  });
  it('mk-math.js ≡ alerts.ts (mesmos eventos e mesma validação de regras)', () => {
    const ctx: Record<string, unknown> = {};
    vm.createContext(ctx);
    vm.runInContext(PF_MATH_JS, ctx); vm.runInContext(MK_MATH_JS, ctx);
    const J = (ctx as { KiryatMK: { evaluate(i: unknown): unknown; validateRule(r: unknown): unknown } }).KiryatMK;
    const clean = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
    const S = (t: number, price: string, source = '*') => ({ t, pair: 'BTC/USDT', source, price });
    const samples = [S(NOW - 3600_000, '100'), S(NOW - 1800_000, '99'), S(NOW, '103'), S(NOW - 3600_000, '50', 'okx'), S(NOW, '52', 'okx')];
    const validations = [{ pair: 'BTC/USDT', spreadAcrossPct: 3.1, status: 'divergent', checks: [{ source: 'okx', flag: 'outlier', severity: 'critical', detail: '3% de desvio' }, { source: 'kraken', flag: 'stale', severity: 'warning', detail: 'velho' }, { source: 'binance', flag: 'no-timestamp', severity: 'info', detail: 'x' }] }];
    const rules: MarketAlertRule[] = [{ id: 'c', kind: 'change', pair: 'BTC/USDT', pct: 2, windowSec: 3600 }, { id: 'c2', kind: 'change', pair: 'BTC/USDT', source: 'okx', pct: 3, windowSec: 3600, direction: 'up' }, { id: 't', kind: 'threshold', pair: 'BTC/USDT', op: 'above', price: '100' }, { id: 'd', kind: 'divergence', pair: 'BTC/USDT', pct: 2 }, { id: 'a', kind: 'anomaly', pair: 'BTC/USDT' }, { id: 'off', kind: 'anomaly', pair: 'BTC/USDT', enabled: false }];
    const input = { rules, samples, validations: validations as never, now: NOW };
    const ts = clean(evaluateMarketAlerts(input));
    assert.ok(ts.length >= 4);
    assert.deepEqual(clean(J.evaluate(clean(input))), ts);
    for (const r of [...rules, { id: 'z', kind: 'threshold', pair: 'BTC/USDT', op: 'below', price: '1.5' }]) assert.deepEqual(clean(J.validateRule(clean(r))), clean(validateMarketRule(r)));
    for (const bad of [{ id: 'x y', kind: 'change', pair: 'BTC/USDT', pct: 1 }, { id: 'x', kind: 'change', pair: 'BTCUSDT', pct: 1 }, { id: 'x', kind: 'threshold', pair: 'BTC/USDT', op: 'above', price: 'abc' }, { id: 'x', kind: 'divergence', pair: 'BTC/USDT' }]) { assert.throws(() => validateMarketRule(bad)); assert.throws(() => J.validateRule(bad)); }
  });
});
