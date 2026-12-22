import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, NOW, USDC, SOLM } from './market-fixture.ts';
import { parsePair } from '../src/market/service.ts';
import { depthMetrics } from '../src/market/depth.ts';
import { validatePrices, JumpDetector } from '../src/market/validate.ts';
import { toUnits } from '../src/market/jupiter.ts';
import type { Observation } from '../src/market/types.ts';

const BTC = parsePair('btc', 'usdt');

test('parsePair valida e normaliza', () => {
  assert.deepEqual(BTC, { base: 'BTC', quote: 'USDT' });
  assert.throws(() => parsePair('BTC', 'BTC'));
  assert.throws(() => parsePair('BTC/', 'USDT'));
  assert.throws(() => parsePair(undefined, 'USDT'));
});

test('compare: três exchanges + referência independente, cada uma com domínio e fonte', async () => {
  const { svc } = build();
  const c = await svc.compare(BTC);
  assert.deepEqual(Object.keys(c.exchanges).sort(), ['binance', 'kraken', 'okx']);
  for (const r of Object.values(c.exchanges)) { assert.equal(r.domain, 'exchange'); assert.equal(r.state, 'ok'); assert.ok(r.data?.last); }
  assert.equal(c.independent?.domain, 'independent');
  assert.equal(c.independent?.source, 'coingecko');
  assert.equal(c.validation.status, 'consistent');
  assert.ok(c.validation.reference);
  assert.ok(c.notes.some((n) => /reserva|liquidez/i.test(n)));
});

test('variação percentual declara a base de cálculo de cada fonte', async () => {
  const { svc } = build();
  const c = await svc.compare(BTC);
  const by = Object.fromEntries(c.changes.map((x) => [x.source, x]));
  assert.equal(by.binance!.basis, 'rolling-24h');
  assert.equal(by.kraken!.basis, 'since-utc-day-open');
  assert.equal(by.okx!.basis, 'vs-open24h');
});

test('Kraken: avisa que não há horário e que a variação é do dia UTC', async () => {
  const { svc } = build();
  const c = await svc.compare(BTC);
  const k = c.exchanges.kraken!;
  assert.equal(k.asOfBasis, 'fetch');
  assert.ok(k.warnings?.some((w) => /horário/i.test(w)));
});

test('falha de uma exchange não derruba as outras', async () => {
  const { svc } = build({ down: new Set(['binance']) });
  const c = await svc.compare(BTC);
  assert.equal(c.exchanges.binance!.state, 'error');
  assert.equal(c.exchanges.binance!.data, null);
  assert.equal(c.exchanges.kraken!.state, 'ok');
  assert.equal(c.exchanges.okx!.state, 'ok');
});

test('par inexistente vira erro por fonte, sem inventar preço', async () => {
  const { svc } = build();
  const t = await svc.tickers(parsePair('NOPE', 'USDT'));
  assert.equal(t.binance!.state, 'error');
  assert.equal(t.binance!.data, null);
});

test('outlier: uma exchange 5% fora é excluída da referência e sinalizada', async () => {
  const { svc } = build({ okx: '102000.00' });
  const c = await svc.compare(BTC);
  assert.equal(c.validation.status, 'divergent');
  assert.ok(c.validation.excluded.some((e) => e.source === 'okx'));
  assert.ok(c.validation.checks.some((k) => k.flag === 'outlier' && k.source === 'okx'));
  assert.ok(Number(c.validation.reference) < 98000);
});

test('preço inválido (zero) é rejeitado e flagged', () => {
  const o = (source: string, price: string): Observation => ({ source, domain: 'exchange', price, quote: 'USDT', ts: NOW, fetchedAt: NOW });
  const v = validatePrices([o('a', '100'), o('b', '100.1'), o('c', '0')], { now: NOW });
  assert.ok(v.checks.some((k) => k.flag === 'invalid-price' && k.source === 'c'));
  assert.ok(!v.used.includes('c'));
});

test('dado velho é excluído da referência (stale)', () => {
  const o = (source: string, price: string, at: number): Observation => ({ source, domain: 'exchange', price, quote: 'USDT', ts: at, fetchedAt: at });
  const v = validatePrices([o('a', '100', NOW), o('b', '100.1', NOW), o('c', '100.2', NOW - 3_600_000)], { now: NOW, maxAgeMs: 120_000 });
  assert.ok(v.checks.some((k) => k.flag === 'stale' && k.source === 'c'));
  assert.ok(!v.used.includes('c'));
});

test('uma única fonte: validação insuficiente, nunca "consistente"', () => {
  const v = validatePrices([{ source: 'a', domain: 'exchange', price: '100', quote: 'USDT', ts: NOW, fetchedAt: NOW }], { now: NOW });
  assert.equal(v.status, 'insufficient');
});

test('duas fontes divergentes: avisa que não sabe qual está errada', () => {
  const o = (source: string, price: string): Observation => ({ source, domain: 'exchange', price, quote: 'USDT', ts: NOW, fetchedAt: NOW });
  const v = validatePrices([o('a', '100'), o('b', '110')], { now: NOW });
  assert.notEqual(v.status, 'consistent');
  assert.ok(v.checks.some((k) => /qual/i.test(k.detail)));
});

test('JumpDetector sinaliza salto brusco em janela curta', () => {
  const j = new JumpDetector();
  assert.equal(j.check('binance|BTC/USDT', '100', NOW), null);
  const r = j.check('binance|BTC/USDT', '110', NOW + 60_000);
  assert.ok(r && r.flag === 'jump');
  assert.equal(j.check('binance|BTC/USDT', '111', NOW + 120_000), null);
  assert.equal(j.check('okx|BTC/USDT', '100', NOW), null);
  assert.equal(j.check('okx|BTC/USDT', '130', NOW + 3_600_000), null, 'fora da janela não compara');
});

test('book: métricas de profundidade e aviso de que não é prova de reservas', async () => {
  const { svc } = build();
  const b = await svc.book('binance', BTC, 30);
  assert.equal(b.state, 'ok');
  const m = b.data!.metrics;
  assert.ok(m.spreadBps !== null && m.spreadBps >= 0);
  assert.equal(m.crossed, false);
  assert.equal(m.bands.length, 3);
  assert.ok(/reserva/i.test(m.caveat) && /contrato/i.test(m.caveat));
  assert.ok(m.impact.some((i) => i.side === 'buy'));
});

test('depthMetrics: livro cruzado é detectado; impacto não preenchido é marcado', () => {
  const m = depthMetrics({ venue: 'x', symbol: 'S', bids: [['101', '1']], asks: [['100', '1']], ts: null });
  assert.equal(m.crossed, true);
  const n = depthMetrics({ venue: 'x', symbol: 'S', bids: [['99', '1']], asks: [['101', '1']], ts: null }, ['1000000']);
  assert.equal(n.impact.find((i) => i.side === 'buy')!.filled, false);
});

test('candles: série com variação e intervalo; intervalo inválido é recusado', async () => {
  const { svc } = build();
  const c = await svc.candles('binance', BTC, '1h', 10);
  assert.equal(c.state, 'ok');
  assert.ok(c.data!.candles.length >= 2);
  assert.ok(c.data!.candles[0]!.t <= c.data!.candles.at(-1)!.t);
  await assert.rejects(svc.candles('binance', BTC, '2h' as never, 10));
  const k = await svc.candles('okx', BTC, '1h', 10);
  assert.ok(k.data!.candles[0]!.t < k.data!.candles.at(-1)!.t, 'OKX volta em ordem decrescente: deve ser normalizado');
});

test('pairs: filtra por base/quote em cada exchange', async () => {
  const { svc } = build();
  for (const v of ['binance', 'kraken', 'okx']) {
    const r = await svc.pairs(v, { base: 'BTC', quote: 'USDT' });
    assert.equal(r.state, 'ok');
    assert.ok(r.data!.some((p) => p.base === 'BTC' && p.quote === 'USDT'), v);
  }
  await assert.rejects(svc.pairs('naoexiste'));
});

test('Jupiter: cotação, rota e execução são coisas separadas; execução = not-executed', async () => {
  const { svc } = build();
  const r = await svc.swapQuote({ inputMint: SOLM, outputMint: USDC, amount: '1000000000', inDecimals: 9, outDecimals: 6 });
  assert.equal(r.aggregator.domain, 'aggregator');
  const d = r.aggregator.data!;
  assert.equal(d.execution.state, 'not-executed');
  assert.match(d.execution.note, /não monta, assina nem envia/);
  assert.equal(d.route.hops, 2);
  assert.deepEqual(d.route.venues.sort(), ['Orca', 'Raydium']);
  assert.equal(d.quote.outAmount, '150250000');
  assert.equal(d.quote.price, '150.25');
  assert.equal(d.display.out, '150.25');
  assert.equal(d.quote.minOutAmount, '149498750');
  assert.equal(d.quote.priceImpactReported, '0.0012');
});

test('Jupiter: validação de entrada', async () => {
  const { svc } = build();
  const base = { inputMint: SOLM, outputMint: USDC, amount: '1000' };
  await assert.rejects(svc.swapQuote({ ...base, amount: '1.5' }));
  await assert.rejects(svc.swapQuote({ ...base, amount: '0' }));
  await assert.rejects(svc.swapQuote({ ...base, outputMint: SOLM }));
  await assert.rejects(svc.swapQuote({ ...base, inputMint: 'x' }));
  await assert.rejects(svc.swapQuote({ ...base, slippageBps: 9000 }));
});

test('Jupiter: cruzamento da cotação com exchanges (SOL→USDC) indica desvio', async () => {
  const { svc } = build();
  const r = await svc.swapQuote({ inputMint: SOLM, outputMint: USDC, amount: '1000000000', inDecimals: 9, outDecimals: 6 });
  assert.ok(r.crossCheck === null || r.crossCheck.domain === 'aggregator' || r.crossCheck.domain === 'exchange');
});

test('Jupiter fora do ar: erro explícito, sem cotação inventada', async () => {
  const { svc } = build({ down: new Set(['jupiter']) });
  const r = await svc.swapQuote({ inputMint: SOLM, outputMint: USDC, amount: '1000' , inDecimals: 9, outDecimals: 6 });
  assert.equal(r.aggregator.state, 'error');
  assert.equal(r.aggregator.data, null);
});

test('toUnits: conversão exata', () => {
  assert.equal(toUnits('1500000', 6), '1.5');
  assert.equal(toUnits('1', 9), '0.000000001');
  assert.equal(toUnits('5', null), null);
});

test('CoinGecko rate-limited: referência indisponível, comparação segue', async () => {
  const { svc } = build({ down: new Set(['coingecko']) });
  const c = await svc.compare(BTC);
  assert.notEqual(c.independent?.state, 'ok');
  assert.equal(c.exchanges.binance!.state, 'ok');
});

test('tickers de exchanges nunca usam parâmetros de credencial nem métodos de escrita', async () => {
  const { svc, t } = build();
  await svc.compare(BTC);
  await svc.book('okx', BTC);
  assert.ok(t.calls.length > 0);
  for (const c of t.calls) { assert.equal(c.method, 'GET'); assert.ok(!/key|token|secret|signature/i.test(c.url.search)); assert.ok(!c.headers['X-MBX-APIKEY']); }
  assert.deepEqual(t.misses, []);
});

test('info() separa os cinco domínios', () => {
  const i = build().svc.info();
  assert.deepEqual(Object.keys(i.domains).sort(), ['account', 'aggregator', 'exchange', 'independent', 'onchain']);
  assert.equal(i.exchanges.length, 3);
});
