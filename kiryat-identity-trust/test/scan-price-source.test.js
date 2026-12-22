import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedToken, newSolWallet, T0 } from './helpers.js';
import { kiryatScanSource } from '../src/integrations/scan-price.js';

const POOL = newSolWallet().address;
const report = (mint, over = {}) => ({ data: { mint, state: 'PRICE_AVAILABLE', marketPrice: { usd: '0.0028150967', mint, pool: POOL, timestamp: new Date(T0 - 30_000).toISOString(), method: 'spot', reliability: 'medium' }, poolLiquidity: { usd: '1428.08' }, referencePrice: { usd: '1' }, ...over } });
const src = (body, status = 200, calls = []) => kiryatScanSource({ baseUrl: 'https://scan.example.invalid', fetchFn: async (url, init) => { calls.push({ url, init }); return { status, json: async () => body }; } });

test('Fonte kiryat-scan: aceita só PRICE_AVAILABLE e devolve preço, pool, liquidez e horário da leitura on-chain', async () => {
  const mint = newSolWallet().address; const calls = [];
  const q = await src(report(mint), 200, calls).quote({ network: 'solana', address: mint });
  assert.deepEqual([q.price, q.currency, q.poolAddress, q.liquidityUsd, q.asOf, q.asOfBasis], [0.0028150967, 'USD', POOL, 1428.08, T0 - 30_000, 'onchain_pool_read_time']);
  assert.equal(calls[0].url, `https://scan.example.invalid/api/v1/price/tokens/${mint}`);
  assert.equal(calls[0].init.method ?? 'GET', 'GET');
});

test('Fonte kiryat-scan: estados sem preço confiável viram "fonte sem preço" (nunca um número)', async () => {
  const mint = newSolWallet().address;
  for (const state of ['PRICE_UNAVAILABLE', 'STALE_PRICE', 'LOW_LIQUIDITY', 'PRICE_DISPUTED']) {
    await assert.rejects(src(report(mint, { state })).quote({ network: 'solana', address: mint }), (e) => e.code === `SCAN_${state}`);
  }
  // preço de referência do cofre não é usado como preço de mercado
  await assert.rejects(src(report(mint, { state: 'PRICE_UNAVAILABLE', marketPrice: null })).quote({ network: 'solana', address: mint }), (e) => e.code === 'SCAN_PRICE_UNAVAILABLE');
});

test('Fonte kiryat-scan: recusa resposta de outro mint, preço malformado, rede não suportada e URL insegura', async () => {
  const mint = newSolWallet().address;
  await assert.rejects(src(report(newSolWallet().address)).quote({ network: 'solana', address: mint }), (e) => e.code === 'SCAN_BAD_RESPONSE');
  for (const bad of [{ usd: '0' }, { usd: '1e-3' }, { usd: '-1' }, { pool: 'x' }, { timestamp: 'ontem' }, { mint: newSolWallet().address }]) {
    const r = report(mint); Object.assign(r.data.marketPrice, bad);
    await assert.rejects(src(r).quote({ network: 'solana', address: mint }), (e) => e.code === 'SCAN_BAD_RESPONSE', JSON.stringify(bad));
  }
  await assert.rejects(src({}, 404).quote({ network: 'solana', address: mint }), (e) => e.code === 'SOURCE_NO_PRICE');
  await assert.rejects(src(report(mint)).quote({ network: 'ethereum', address: mint }), (e) => e.code === 'SOURCE_UNSUPPORTED_NETWORK');
  await assert.rejects(kiryatScanSource({ baseUrl: 'https://scan.example.invalid', fetchFn: async () => { throw new Error('x'); } }).quote({ network: 'solana', address: mint }), (e) => e.code === 'SCAN_UNAVAILABLE');
  assert.throws(() => kiryatScanSource({ baseUrl: 'http://scan.example.invalid' }), /https/);
});

test('Price Intelligence com a fonte kiryat-scan: mercado vem do Scan; valor nominal e de resgate seguem separados', async () => {
  let mintRef = null;
  const source = kiryatScanSource({ baseUrl: 'https://scan.example.invalid', fetchFn: async () => ({ status: 200, json: async () => report(mintRef) }) });
  const ctx = setup({ priceSources: [source] }); const { key, mint } = await makeVerifiedToken(ctx); mintRef = mint;
  ctx.k.tokens.update(key, { pricing: { nominal: { value: '1', currency: 'USD' } } }, 'tester');
  const v = await ctx.k.price.get(key);
  assert.equal(v.marketPrice.value, '0.0028150967');
  assert.equal(v.marketPrice.sources[0].source, 'kiryat-scan');
  assert.equal(v.marketPrice.sources[0].poolAddress, POOL);
  assert.equal(v.nominalValue.value, '1');            // declarado pelo emissor; não contamina o mercado
  assert.equal(v.referencePrice, null);               // uma fonte só não forma preço de referência agregado
  assert.ok(v.warnings.some((w) => w.code === 'SINGLE_SOURCE'));
});

test('Fonte kiryat-scan: espera o próprio prazo, maior que o limite padrão por fonte (ERR-021)', async () => {
  let mintRef = null;
  const slow = (timeoutMs) => kiryatScanSource({ baseUrl: 'https://scan.example.invalid', timeoutMs, fetchFn: async () => { await new Promise((r) => setTimeout(r, 120)); return { status: 200, json: async () => report(mintRef) }; } });
  // resposta em 120 ms, limite padrão de 40 ms: a fonte, que declara 2 s, é aguardada
  const ok = setup({ priceSources: [slow(2_000)], priceConfig: { sourceTimeoutMs: 40 } }); const a = await makeVerifiedToken(ok); mintRef = a.mint;
  assert.equal((await ok.k.price.get(a.key)).marketPrice.value, '0.0028150967');
  // o prazo da própria fonte continua valendo como teto: 40 ms declarados, resposta em 120 ms → sem preço, sem número inventado
  const ko = setup({ priceSources: [slow(40)], priceConfig: { sourceTimeoutMs: 5_000 } }); const b = await makeVerifiedToken(ko); mintRef = b.mint;
  const v = await ko.k.price.get(b.key);
  assert.equal(v.marketPrice, null);
});
