/**
 * Preço do portfólio vindo do motor de preço do Scan. Regras conferidas: preço de mercado só com PRICE_AVAILABLE;
 * sem mercado, vale o preço de referência do cofre, marcado como referência; mint não acompanhado nem é consultado;
 * cofre pausado, referência sem valor ou relatório de outro mint ficam sem preço. Nada é presumido.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PortfolioService, enginePriceSource } from '../src/portfolio/index.ts';
import { ETH, TOKEN, ADDR, stub } from './scan-fixture.ts';

const MINT = 'tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC';
const AT = '2026-12-24T19:00:00.000Z';
const ref = (extra: Record<string, unknown> = {}) => ({ usd: '0.9998', source: 'onchain:vault-policy', timestamp: AT, reliability: 'high', paused: false, ...extra });
const market = (extra: Record<string, unknown> = {}) => ({ usd: '1.02', source: 'onchain:amm-pool', timestamp: AT, ...extra });
function src(report: Record<string, unknown> | Error, tracked = [MINT]) {
  const calls: { mint: string; refresh: boolean | undefined }[] = [];
  const s = enginePriceSource({ tracked: () => tracked, engine: { async report(mint, o) { calls.push({ mint, refresh: o?.refresh }); if (report instanceof Error) throw report; return { mint: MINT, ...report }; } } });
  return { s, calls };
}

test('preço do motor: sem pool, usa o preço de referência do cofre e marca como referência', async () => {
  const { s, calls } = src({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref() });
  assert.deepEqual(await s.usd('solana', MINT), { usd: '0.9998', asOf: AT, source: 'onchain:vault-policy', kind: 'reference' });
  assert.deepEqual(calls, [{ mint: MINT, refresh: false }]);
});

test('preço do motor: com PRICE_AVAILABLE o preço de mercado tem prioridade sobre a referência', async () => {
  const { s } = src({ state: 'PRICE_AVAILABLE', marketPrice: market(), referencePrice: ref() });
  assert.deepEqual(await s.usd('solana', MINT), { usd: '1.02', asOf: AT, source: 'onchain:amm-pool', kind: 'market' });
});

test('preço do motor: mercado não confiável (velho, ilíquido, em disputa) não entra; cai na referência', async () => {
  for (const state of ['STALE_PRICE', 'LOW_LIQUIDITY', 'PRICE_DISPUTED']) {
    const { s } = src({ state, marketPrice: market(), referencePrice: ref() });
    assert.equal((await s.usd('solana', MINT))?.kind, 'reference', state);
  }
});

test('preço do motor: mint não acompanhado, outra rede e ativo nativo não consultam o motor', async () => {
  const { s, calls } = src({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref() });
  assert.equal(await s.usd('solana', 'So11111111111111111111111111111111111111112'), null);
  assert.equal(await s.usd('ethereum', MINT), null);
  assert.equal(await s.usd('solana', null), null);
  assert.equal(calls.length, 0);
});

test('preço do motor: cofre pausado, referência sem valor, zero, sem horário ou de outro mint ficam sem preço', async () => {
  const none = async (r: Record<string, unknown>) => assert.equal(await src(r).s.usd('solana', MINT), null, JSON.stringify(r));
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ paused: true }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ usd: null }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ usd: '0' }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ usd: '1e0' }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ timestamp: null }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref({ reliability: 'none' }) });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: null });
  await none({ state: 'PRICE_UNAVAILABLE', marketPrice: null, referencePrice: ref(), mint: 'outro' });
});

test('portfólio: a origem e o tipo do preço chegam à posição; falha do motor deixa o saldo sem valor', async () => {
  const s = stub();
  const now = Date.parse(AT);
  const px = (kind: 'market' | 'reference' | undefined) => ({ id: 'px', async usd(n: string, id: string | null) { return n === ETH && id === TOKEN ? { usd: '0.9998', asOf: AT, ...(kind ? { source: 'onchain:vault-policy', kind } : {}) } : null; } });
  const tok = async (prices: Parameters<typeof px>[0] | 'fail') => {
    const svc = new PortfolioService({ backend: s.backend, now: () => now, prices: prices === 'fail' ? { id: 'px', async usd() { throw new Error('motor fora do ar'); } } : px(prices) });
    const snap = await svc.snapshot([{ network: ETH, address: ADDR, tokens: [TOKEN] }]);
    return snap.entries[0]!.holdings.find((h) => h.id === TOKEN)!;
  };
  const r = await tok('reference');
  assert.equal(r.priceKind, 'reference'); assert.equal(r.priceSource, 'onchain:vault-policy'); assert.equal(r.priceUsd, '0.9998'); assert.ok(r.valueUsd);
  const plain = await tok(undefined);
  assert.equal(plain.priceKind, null); assert.equal(plain.priceSource, 'px');
  const f = await tok('fail');
  assert.equal(f.priceUsd, null); assert.equal(f.priceKind, null); assert.equal(f.valueUsd, null);
});

test('portfólio: nome, situação e símbolo vêm do registro Kiryat pelo endereço; fora do registro ficam null', async () => {
  const s = stub();
  const seen: string[] = [];
  const svc = new PortfolioService({ backend: s.backend, now: () => Date.parse(AT), known: (n, id) => { seen.push(`${n}|${id}`); return n === ETH && id === TOKEN ? { name: 'Dólar Verum', symbol: 'USDV', identityStatus: 'VERIFIED_BY_KIRYAT' } : null; } });
  const snap = await svc.snapshot([{ network: ETH, address: ADDR, tokens: [TOKEN] }]);
  const hs = snap.entries[0]!.holdings;
  const tok = hs.find((h) => h.id === TOKEN)!, native = hs.find((h) => h.kind === 'native')!;
  assert.equal(tok.name, 'Dólar Verum'); assert.equal(tok.identityStatus, 'VERIFIED_BY_KIRYAT');
  assert.ok(tok.symbol); // o símbolo lido da rede tem prioridade; o do registro só preenche quando a rede não informa
  assert.equal(native.name, null); assert.equal(native.identityStatus, null);
  assert.deepEqual(seen, [`${ETH}|${TOKEN}`]); // ativo nativo não consulta o registro
  // registro que falha não derruba a leitura
  const broken = new PortfolioService({ backend: s.backend, now: () => Date.parse(AT), known: () => { throw new Error('registro fora do ar'); } });
  const b = (await broken.snapshot([{ network: ETH, address: ADDR, tokens: [TOKEN] }])).entries[0]!.holdings.find((h) => h.id === TOKEN)!;
  assert.equal(b.name, null); assert.equal(b.identityStatus, null);
});
