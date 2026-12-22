/**
 * Fase 10 — motor de preço. Rede, pools e provedores simulados (a suíte roda sem internet).
 * Cada teste confere uma das regras: nada de preço inventado, lastro ≠ liquidez, pool tem de existir na rede,
 * liquidez baixa não é confiável, preço velho não é atual, uma negociação isolada não define o mercado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeTransport, rejects, type Req, type Reply } from './helpers.ts';
import { stub } from './scan-fixture.ts';
import { CLMM, CPMM, PLATFORM, V4, addr, pk, rig, type Chain } from './pools-fixture.ts';
import { ChainIntelError } from '../src/model/errors.ts';
import { PoolsView, USDC_MINT } from '../src/pools/index.ts';
import { BirdeyePriceSource, DexScreenerPriceSource, JupiterPriceSource, ONE, PriceEngine, RaydiumPriceSource, buyImpactPct, fmtF, pctDiff, sellImpactPct, spotPrice, toF, twap, type PriceConfig, type UsdQuote, type UsdQuoteSource } from '../src/price/index.ts';
import { ScanApp, ScanService } from '../src/scan/index.ts';

/** Provedor de cotação em dólar controlado pelo teste. */
class Quotes implements UsdQuoteSource {
  readonly id: string;
  prices = new Map<string, string>();
  fail = false;
  ageMs = 0;
  calls = 0;
  constructor(id: string) { this.id = id; }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    this.calls++;
    if (this.fail) throw new ChainIntelError('upstream_unavailable', 'fora do ar', { retriable: true });
    const out = new Map<string, UsdQuote>();
    for (const m of mints) { const usd = this.prices.get(m); if (usd) out.set(m, { source: this.id, usd, at: now - this.ageMs, basis: 'fetched', liquidityUsd: null }); }
    return out;
  }
}
function prig(config: Partial<PriceConfig> = {}) {
  const r = rig();
  const a = new Quotes('prov-a'), b = new Quotes('prov-b');
  for (const s of [a, b]) s.prices.set(r.WS, '50');
  const e = new PriceEngine({ discovery: r.d, sources: [a, b], clock: r.clock, config });
  /** Pool V4 token/SOL: 500 tokens × 40 SOL → 0,08 SOL = US$ 4 por token; US$ 2.000 de cada lado. */
  const pool = (tokens = 500_000_000n, sol = 40_000_000_000n, program = V4) => { const p = r.chain.pool(program, r.KT, r.WS, tokens, sol); r.leads.lead(p.id, [r.KT, r.WS]); return p; };
  return { ...r, a, b, e, pool };
}
/** Cofre da plataforma para `mint`, no formato da conta `Pool` do verum_protocol. */
function vault(chain: Chain, mint: string, o: { initialPrice: bigint; completed?: boolean; inventory: bigint; reserve: bigint; quoteMint: string; program?: string; pointsTo?: string }) {
  const state = addr();
  const tokenVault = chain.token(mint, state, o.inventory), quoteVault = chain.token(o.quoteMint, state, o.reserve);
  const d = Buffer.alloc(387);
  Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]).copy(d, 0);
  pk(o.pointsTo ?? mint).copy(d, 72); pk(o.quoteMint).copy(d, 104); pk(tokenVault).copy(d, 136); pk(quoteVault).copy(d, 168);
  d[200] = 6; d[201] = 6;
  d.writeBigUInt64LE(1_000_000_000n, 202); d.writeBigUInt64LE(1_000_000_000n, 210); d.writeBigUInt64LE(o.initialPrice, 218);
  d.writeUInt16LE(100, 290); d[326] = o.completed ? 1 : 0;
  chain.plain.set(state, { owner: o.program ?? PLATFORM, data: d });
  return { state, tokenVault, quoteVault };
}
const FIELDS = ['usd', 'source', 'mint', 'pool', 'timestamp', 'method', 'reliability'];

// ───────────── preço de mercado ─────────────
test('preço de mercado: sai das reservas do pool conferido × cotação em dólar do outro ativo; leva todos os campos exigidos', async () => {
  const r = prig();
  const p = r.pool();
  const d = await r.e.report(r.KT) as any;
  assert.equal(d.state, 'PRICE_AVAILABLE');
  const m = d.marketPrice;
  for (const f of FIELDS) assert.ok(m[f] !== undefined && m[f] !== null, `campo ausente: ${f}`);
  assert.deepEqual([m.usd, m.source, m.mint, m.pool, m.reliability, m.current], ['4', 'onchain:Raydium AMM v4', r.KT, p.id, 'medium', true]);
  assert.match(m.method, /^spot_of_constant_product_reserves_x_usd_quote_of_counter_asset$/);
  assert.deepEqual([m.inCounterAsset.mint, m.inCounterAsset.value, m.inCounterAsset.usdPerUnit], [r.WS, '0.08', '50']);
  assert.deepEqual([m.twapUsd, m.twap.sufficient], [null, false]); // sem histórico não há TWAP, e isso é dito
  assert.ok(m.reasons.includes('NO_TWAP_HISTORY'));
  assert.equal(d.referencePrice, null); // sem cofre: não existe preço de referência, e nada é presumido
  assert.equal(d.referenceUnavailableReason, 'NO_REFERENCE_POLICY_ONCHAIN');
  assert.equal(d.reserveValue, null);
});

test('não publica preço sem pool conferido: cotação de provedor sozinha NÃO vira preço de mercado', async () => {
  const r = prig();
  r.a.prices.set(r.KT, '3.9'); r.b.prices.set(r.KT, '4.1');
  let d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice, d.stateReasons], ['PRICE_UNAVAILABLE', null, ['POOL_NOT_FOUND']]);
  assert.equal(d.externalQuotesForToken.quotes.length, 2); // fica visível como comparação, com a ressalva
  assert.match(d.externalQuotesForToken.note, /NÃO é publicado/);
  // pool indicado pela fonte mas que não existe na rede: idem
  r.leads.lead(addr(), [r.KT, r.WS]); r.clock.advance(130_000);
  d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice, d.pools.count], ['PRICE_UNAVAILABLE', null, 0]);
});

test('sem cotação em dólar do outro ativo não há preço em dólar; nenhum ativo é presumido igual a US$ 1', async () => {
  const r = prig();
  const usdc = r.chain.mint(6, 10n ** 12n, USDC_MINT);
  const p = r.chain.pool(V4, r.KT, usdc, 500_000_000n, 2_000_000_000n); r.leads.lead(p.id, [r.KT, usdc]);
  let d = await r.e.report(r.KT) as any; // ninguém cotou o USDC
  assert.deepEqual([d.state, d.stateReasons, d.marketPrice], ['PRICE_UNAVAILABLE', ['NO_USD_QUOTE_FOR_COUNTER_ASSET'], null]);
  r.a.prices.set(usdc, '0.98'); r.b.prices.set(usdc, '0.98'); r.clock.advance(30_000);
  d = await r.e.report(r.KT) as any; // 4 USDC por token × US$ 0,98
  assert.deepEqual([d.state, d.marketPrice.usd], ['PRICE_AVAILABLE', '3.92']);
  // cotação velha não é usada como atual
  r.a.ageMs = r.b.ageMs = 6 * 60_000; r.clock.advance(30_000);
  d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.usdQuotes.assets[0].state], ['PRICE_UNAVAILABLE', 'stale']);
});

test('LOW_LIQUIDITY: pool raso tem preço, mas não é tratado como confiável; havendo pool líquido, o raso fica de fora', async () => {
  const r = prig();
  const small = r.pool(5_000_000n, 500_000_000n); // 5 tokens × 0,5 SOL: US$ 25 de cada lado, preço US$ 5
  let d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.usd, d.marketPrice.reliability], ['LOW_LIQUIDITY', '5', 'low']);
  assert.ok(d.stateReasons.includes('LIQUIDITY_BELOW_MINIMUM'));
  const big = r.pool(); r.clock.advance(130_000);
  d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.usd, d.marketPrice.poolsUsed], ['PRICE_AVAILABLE', '4', [big.id]]);
  assert.equal(d.poolLiquidity.pools.find((x: any) => x.poolId === small.id).excludedReason, 'BELOW_MINIMUM_LIQUIDITY');
});

test('STALE_PRICE: leitura antiga do pool não é apresentada como preço atual', async () => {
  const r = prig();
  r.pool();
  assert.equal((await r.e.report(r.KT) as any).state, 'PRICE_AVAILABLE');
  r.chain.down = true; r.clock.advance(11 * 60_000);
  const d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.current, d.pools.stale], ['STALE_PRICE', false, true]);
  assert.ok(d.stateReasons.includes('POOL_READING_TOO_OLD'));
  assert.equal(d.marketPrice.usd, '4'); // o último valor conhecido aparece, marcado como não atual
});

test('PRICE_DISPUTED: provedores divergem na cotação em dólar, provedor diverge do cálculo on-chain, pools divergem entre si', async () => {
  let r = prig();
  r.pool(); r.b.prices.set(r.WS, '60');
  let d = await r.e.report(r.KT) as any;
  assert.equal(d.state, 'PRICE_DISPUTED');
  assert.ok(d.marketPrice.flags.some((f: any) => f.code === 'USD_QUOTE_SOURCES_DIVERGE'));

  r = prig(); r.pool(); r.a.prices.set(r.KT, '5'); // on-chain diz 4
  d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.usd, d.marketPrice.flags.map((f: any) => f.code)], ['PRICE_DISPUTED', '4', ['EXTERNAL_QUOTE_DIVERGES']]);
  assert.equal(d.marketPrice.externalComparison[0].divergencePct, 25);
  // provedor que concorda confirma o preço
  r.a.prices.set(r.KT, '4.04'); r.clock.advance(30_000);
  d = await r.e.report(r.KT) as any;
  assert.equal(d.state, 'PRICE_AVAILABLE');
  assert.ok(!d.marketPrice.reasons.includes('NO_INDEPENDENT_EXTERNAL_CONFIRMATION'));

  r = prig(); r.pool(); r.pool(500_000_000n, 50_000_000_000n, CPMM); // US$ 4 e US$ 5
  d = await r.e.report(r.KT) as any;
  assert.equal(d.state, 'PRICE_DISPUTED');
  assert.ok(d.marketPrice.flags.some((f: any) => f.code === 'POOLS_DIVERGE'));
  assert.match(d.marketPrice.method, /weighted_by_pool_liquidity/);
});

test('pool de liquidez concentrada não dá preço on-chain: sem outro pool, o preço fica indisponível', async () => {
  const r = prig();
  r.pool(500_000_000n, 40_000_000_000n, CLMM);
  const d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.stateReasons, d.marketPrice], ['PRICE_UNAVAILABLE', ['NO_POOL_WITH_COMPUTABLE_PRICE'], null]);
  assert.equal(d.poolLiquidity.pools[0].excludedReason, 'MODEL_WITHOUT_ONCHAIN_PRICE');
  assert.equal(d.poolLiquidity.counterSideUsd, '2000'); // o saldo conferido do outro ativo ainda é informado
});

// ───────────── TWAP e manipulação ─────────────
test('TWAP: com histórico suficiente o valor publicado é a média no tempo; um salto isolado não define o mercado', async () => {
  const r = prig();
  const p = r.pool();
  const ana = r.chain.wallet(), anaT = r.chain.token(r.KT, ana, 0n), anaS = r.chain.token(r.WS, ana, 10n ** 12n);
  for (let i = 0; i < 4; i++) { await r.e.report(r.KT); r.clock.advance(10 * 60_000); } // 40 min de leituras a US$ 4
  let d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.usd, d.marketPrice.twap.sufficient, d.marketPrice.spotVsTwapPct], ['PRICE_AVAILABLE', '4', true, 0]);
  assert.match(d.marketPrice.method, /^twap_3600s_of_constant_product_reserves/);
  // uma compra grande leva o preço à vista para ~US$ 9
  r.chain.tx(V4, ana, [p.id], [[anaS, -20_000_000_000n], [p.vb, 20_000_000_000n], [p.va, -166_000_000n], [anaT, 166_000_000n]]);
  r.clock.advance(130_000);
  d = await r.e.report(r.KT) as any;
  const m = d.marketPrice;
  assert.equal(d.state, 'PRICE_DISPUTED');
  assert.ok(m.flags.some((f: any) => f.code === 'SPOT_DEVIATES_FROM_TWAP'));
  assert.ok(Number(m.spotUsd) > 8.9 && Number(m.spotUsd) < 9.1, m.spotUsd);
  assert.ok(Number(m.usd) >= 4 && Number(m.usd) < 4.5, m.usd); // o publicado continua na média: o salto recém-observado ainda não tem peso no tempo
  assert.equal(m.usd, m.twapUsd);
});

test('sem TWAP, uma negociação recente que deslocou muito o preço deixa o preço em disputa', async () => {
  const r = prig();
  r.clock.advance(10_000_000); // o relógio do teste passa a ficar depois do horário das transações simuladas
  const p = r.pool();
  const ana = r.chain.wallet(), anaT = r.chain.token(r.KT, ana, 0n), anaS = r.chain.token(r.WS, ana, 10n ** 12n);
  r.chain.tx(V4, ana, [p.id], [[anaS, -80_000_000n], [p.vb, 80_000_000n], [p.va, -1_000_000n], [anaT, 1_000_000n]]);            // 0,08 SOL por token
  r.chain.tx(V4, ana, [p.id], [[anaS, -20_000_000_000n], [p.vb, 20_000_000_000n], [p.va, -165_000_000n], [anaT, 165_000_000n]]); // ~0,12 SOL por token
  const d = await r.e.report(r.KT) as any;
  assert.equal(d.state, 'PRICE_DISPUTED');
  assert.ok(d.marketPrice.flags.some((f: any) => f.code === 'LARGE_SINGLE_TRADE_MOVE'));
  assert.equal(d.marketPrice.reliability, 'low');
});

test('relação entre reservas: troca que entrega mais do que a curva x·y=k permite é sinalizada', async () => {
  const r = prig();
  const p = r.pool();
  const ana = r.chain.wallet(), anaT = r.chain.token(r.KT, ana, 0n), anaS = r.chain.token(r.WS, ana, 10n ** 12n);
  r.chain.tx(V4, ana, [p.id], [[anaS, -1_000_000_000n], [p.vb, 1_000_000_000n], [p.va, -12_000_000n], [anaT, 12_000_000n]]); // troca normal
  let d = await r.e.report(r.KT) as any;
  assert.deepEqual(d.poolLiquidity.pools[0].reserveRelation.swapsChecked, 1);
  assert.equal(d.poolLiquidity.pools[0].reserveRelation.violations, 0);
  r.chain.tx(V4, ana, [p.id], [[anaS, -1_000n], [p.vb, 1_000n], [p.va, -100_000_000n], [anaT, 100_000_000n]]); // quase de graça
  r.clock.advance(130_000);
  d = await r.e.report(r.KT) as any;
  assert.ok(d.marketPrice.flags.some((f: any) => f.code === 'RESERVE_RELATION_VIOLATED'));
  assert.equal(d.state, 'PRICE_DISPUTED');
});

// ───────────── referência, reservas e circulação ─────────────
test('preço de referência vem do contrato do cofre e fica SEPARADO do preço de mercado', async () => {
  const r = prig();
  const usdc = r.chain.mint(6, 10n ** 12n, USDC_MINT);
  for (const s of [r.a, r.b]) s.prices.set(usdc, '0.99');
  // cofre: 900 tokens em estoque, 100 em circulação… mais 500 que vão para o pool; preço fixo de 2 USDC
  const v = vault(r.chain, r.KT, { initialPrice: 2_000_000n * 1_000_000_000n, inventory: 400_000_000n, reserve: 150_000_000n, quoteMint: usdc });
  const p = r.pool(); // mercado: US$ 4
  const d = await r.e.report(r.KT) as any;
  const ref = d.referencePrice;
  for (const f of FIELDS) assert.ok(ref[f] !== undefined && ref[f] !== null, `campo ausente: ${f}`);
  assert.deepEqual([ref.usd, ref.source, ref.pool, ref.phase, ref.method, ref.feeBps], ['1.98', 'onchain:vault-policy', v.state, 1, 'vault_fixed_price_phase1_x_usd_quote_of_quote_asset', 200]);
  assert.deepEqual([ref.inQuoteAsset.mint, ref.inQuoteAsset.value, ref.inQuoteAsset.usdPerUnit], [usdc, '2', '0.99']); // 2 USDC ≠ US$ 2
  assert.deepEqual([d.marketPrice.usd, d.marketPrice.pool, d.marketPrice.source], ['4', p.id, 'onchain:Raydium AMM v4']);
  assert.notEqual(ref.usd, d.marketPrice.usd);
  // reservas verificadas: saldo do cofre, não liquidez
  const rv = d.reserveValue;
  for (const f of FIELDS) assert.ok(rv[f] !== undefined && rv[f] !== null, `campo ausente: ${f}`);
  assert.deepEqual([rv.usd, rv.amount, rv.mint, rv.vault, rv.source], ['148.5', '150', usdc, v.quoteVault, 'onchain:vault-quote-reserve']);
  assert.equal(rv.perCirculatingToken.value, '0.25'); // 150 USDC ÷ 600 em circulação pela regra do contrato
  assert.match(rv.note, /Não é liquidez/);
  // a liquidez de pool não inclui a reserva do cofre
  assert.deepEqual([d.poolLiquidity.usd, d.poolLiquidity.counterSideUsd, d.poolLiquidity.tokenSideUsd], ['4000', '2000', '2000']);
});

test('preço de referência na fase 2 = reserva do cofre ÷ circulação; lastro não vira "US$ 1"', async () => {
  const r = prig();
  const usdc = r.chain.mint(6, 10n ** 12n, USDC_MINT);
  for (const s of [r.a, r.b]) s.prices.set(usdc, '1.001');
  vault(r.chain, r.KT, { initialPrice: 2_000_000n * 1_000_000_000n, completed: true, inventory: 900_000_000n, reserve: 150_000_000n, quoteMint: usdc });
  const d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.referencePrice.phase, d.referencePrice.inQuoteAsset.value, d.referencePrice.usd, d.referencePrice.method], [2, '1.5', '1.5015', 'vault_reserve_over_circulating_phase2_x_usd_quote_of_quote_asset']);
  assert.deepEqual([d.state, d.marketPrice], ['PRICE_UNAVAILABLE', null]); // ter cofre e lastro não cria preço de mercado
  assert.equal(d.poolLiquidity.usd, '0');
  // sem cotação do ativo de cotação: a referência existe na unidade do contrato, sem valor em dólar
  r.a.prices.delete(usdc); r.b.prices.delete(usdc); r.clock.advance(30_000);
  const e = await r.e.report(r.KT) as any;
  assert.deepEqual([e.referencePrice.usd, e.referencePrice.inQuoteAsset.value, e.referencePrice.reliability, e.reserveValue.usd, e.reserveValue.amount], [null, '1.5', 'none', null, '150']);
});

test('cofre falso não vira referência: outro programa, outro mint ou cofres que não pertencem a ele', async () => {
  const usdcOf = (r: ReturnType<typeof prig>) => r.chain.mint(6, 10n ** 12n, USDC_MINT);
  let r = prig();
  vault(r.chain, r.KT, { initialPrice: 10n ** 15n, inventory: 900_000_000n, reserve: 1n, quoteMint: usdcOf(r), program: addr() });
  assert.deepEqual([(await r.e.report(r.KT) as any).referencePrice, (await r.e.report(r.KT) as any).referenceUnavailableReason], [null, 'NO_REFERENCE_POLICY_ONCHAIN']);
  r = prig();
  vault(r.chain, r.KT, { initialPrice: 10n ** 15n, inventory: 900_000_000n, reserve: 1n, quoteMint: usdcOf(r), pointsTo: addr() });
  assert.equal((await r.e.report(r.KT) as any).referenceUnavailableReason, 'VAULT_REJECTED:vault_points_to_another_mint');
  r = prig();
  const v = vault(r.chain, r.KT, { initialPrice: 10n ** 15n, inventory: 900_000_000n, reserve: 1n, quoteMint: usdcOf(r) });
  r.chain.tokens.get(v.quoteVault)!.owner = addr(); // a "reserva" é de outra pessoa
  const d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.referencePrice, d.reserveValue, d.referenceUnavailableReason], [null, null, 'VAULT_REJECTED:quote_vault_not_owned_by_vault']);
});

test('supply em circulação: total − estoque do cofre − queima, com os critérios e a marca de incompleto', async () => {
  const r = prig();
  const usdc = r.chain.mint(6, 10n ** 12n, USDC_MINT);
  vault(r.chain, r.KT, { initialPrice: 10n ** 15n, inventory: 600_000_000n, reserve: 1n, quoteMint: usdc });
  r.chain.token(r.KT, '1nc1nerator11111111111111111111111111111111', 50_000_000n);
  r.chain.token(r.KT, r.chain.wallet(), 350_000_000n);
  const c = (await r.e.report(r.KT) as any).circulatingSupply;
  assert.deepEqual([c.raw, c.amount, c.complete, c.reliability, c.method], ['350000000', '350', true, 'high', 'total_supply_minus_platform_vault_minus_burn_addresses']);
  assert.deepEqual(c.components, { totalSupplyRaw: '1000000000', platformVaultRaw: '600000000', burnedRaw: '50000000', ammPoolsRaw: '0' });
  assert.ok(c.criteria.length >= 5);
});

// ───────────── liquidez, taxas e profundidade ─────────────
test('profundidade: o impacto cresce com o tamanho da ordem e inclui a taxa do pool', async () => {
  const r = prig();
  r.pool();
  const pool = (await r.e.report(r.KT) as any).poolLiquidity.pools[0];
  assert.deepEqual(pool.fee, { bps: 25, source: 'assumed-default' });
  const [a, b, c] = pool.depth;
  assert.deepEqual([a.sizeUsd, b.sizeUsd, c.sizeUsd], [10, 100, 1000]);
  assert.ok(a.buyImpactPct > 0.25 && a.buyImpactPct < b.buyImpactPct && b.buyImpactPct < c.buyImpactPct);
  assert.ok(c.buyImpactPct > 50 && c.sellImpactPct > 30); // US$ 1.000 num pool de US$ 2.000 por lado
  const liq = (await r.e.report(r.KT) as any).poolLiquidity;
  assert.deepEqual([liq.tradableWithin1PctUsd, liq.tradableWithin5PctUsd], ['20', '100']);
});

test('aritmética: decimais, preço à vista, impacto e TWAP sem ponto flutuante', () => {
  assert.equal(fmtF(toF('0.000000123456789012345')), '0.000000123456789012');
  assert.equal(fmtF(toF('123456789012345.678')), '123456789012345.67');
  assert.throws(() => toF('1e-3'));
  assert.equal(fmtF(spotPrice(500_000_000n, 6, 40_000_000_000n, 9)!), '0.08');
  assert.equal(spotPrice(0n, 6, 1n, 9), null);
  assert.equal(pctDiff(toF('5'), toF('4')), 25);
  assert.equal(buyImpactPct(1_000_000n, 1_000_000n, 0n, 30), null);
  const buy = buyImpactPct(1_000_000_000n, 1_000_000_000n, 10_000_000n, 30)!, sell = sellImpactPct(1_000_000_000n, 1_000_000_000n, 10_000_000n, 30)!;
  assert.ok(buy > 1.2 && buy < 1.4 && sell > 1.2 && sell < 1.4, `${buy} ${sell}`); // 1% do pool + 0,3% de taxa
  const now = 10_000_000, pts = [{ at: now - 3_000_000, price: 4n * ONE }, { at: now - 600_000, price: 8n * ONE }];
  const t = twap(pts, now, 3_600_000, 0.5);
  assert.deepEqual([t.sufficient, fmtF(t.value!)], [true, '4.8']); // 40 min a 4 e 10 min a 8
  assert.equal(twap([{ at: now - 60_000, price: ONE }], now, 3_600_000, 0.5).sufficient, false);
  assert.equal(twap([], now, 3_600_000, 0.5).value, null);
});

// ───────────── provedores (formato real das respostas) ─────────────
const http = (h: (r: Req) => Reply) => new FakeTransport(h);
test('provedores de cotação: Jupiter, Raydium, DexScreener e Birdeye (chave só em cabeçalho)', async () => {
  const A = addr(), B = addr(), now = 1_700_000_000_000;
  const jup = await new JupiterPriceSource({ transport: http((r) => (r.url.searchParams.get('ids') === `${A},${B}` ? { json: { [A]: { usdPrice: 57.27, liquidity: 1000, blockId: 1 } } } : undefined)) }).quote([A, B], now);
  assert.deepEqual([...jup], [[A, { source: 'jupiter', usd: '57.27', at: now, basis: 'fetched', liquidityUsd: '1000' }]]);
  const ray = await new RaydiumPriceSource({ transport: http((r) => (r.path === '/mint/price' ? { json: { success: true, data: { [A]: '57.39', [B]: '0' } } } : undefined)) }).quote([A, B], now);
  assert.deepEqual([[...ray.keys()], ray.get(A)!.usd], [[A], '57.39']); // preço zero não é preço
  const dex = await new DexScreenerPriceSource({ transport: http((r) => (r.path === `/tokens/v1/solana/${A},${B}` ? { json: [
    { chainId: 'solana', pairAddress: addr(), baseToken: { address: A }, quoteToken: { address: B }, priceUsd: '57.10', liquidity: { usd: 100 } },
    { chainId: 'solana', pairAddress: addr(), baseToken: { address: A }, quoteToken: { address: B }, priceUsd: '57.28', liquidity: { usd: 9000 } },
    { chainId: 'solana', pairAddress: addr(), baseToken: { address: B }, quoteToken: { address: A }, priceUsd: '1', liquidity: { usd: 0 } },
  ] } : undefined)) }).quote([A, B], now);
  assert.deepEqual([[...dex.keys()], dex.get(A)!.usd, dex.get(A)!.liquidityUsd], [[A], '57.28', '9000']); // par de maior liquidez; par sem liquidez não conta
  const tx = http((r) => (r.path === '/defi/price' && r.url.searchParams.get('address') === A ? { json: { success: true, data: { value: 57.3, updateUnixTime: 1_699_999_990, liquidity: 5 } } } : { json: { success: false } }));
  const bird = await new BirdeyePriceSource({ transport: tx, apiKey: 'CHAVE-DE-TESTE' }).quote([A, B], now);
  assert.deepEqual([...bird], [[A, { source: 'birdeye', usd: '57.3', at: 1_699_999_990_000, basis: 'provider', liquidityUsd: '5' }]]);
  assert.ok(tx.calls.every((c) => c.headers['x-api-key'] === 'CHAVE-DE-TESTE' && !c.url.toString().includes('CHAVE-DE-TESTE') && c.method === 'GET'));
  assert.throws(() => new BirdeyePriceSource({ transport: tx, apiKey: '' }), /chave/);
  await rejects(new BirdeyePriceSource({ transport: http(() => ({ status: 401, json: { success: false } })), apiKey: 'x' }).quote([A], now), 'upstream_error');
  await rejects(new JupiterPriceSource({ transport: http(() => ({ json: [] })) }).quote([A], now), 'upstream_error');
  await rejects(new RaydiumPriceSource({ transport: http(() => ({ status: 503, json: {} })) }).quote([A], now), 'upstream_unavailable');
  await rejects(new JupiterPriceSource({ transport: http(() => ({ json: {} })) }).quote(['não é mint'], now), 'invalid_input');
});

test('provedor fora do ar não derruba o relatório; com um só restante a confiabilidade cai', async () => {
  const r = prig();
  r.pool(); r.b.fail = true;
  const d = await r.e.report(r.KT) as any;
  assert.deepEqual([d.state, d.marketPrice.usd, d.marketPrice.reliability], ['PRICE_AVAILABLE', '4', 'low']);
  assert.ok(d.marketPrice.reasons.includes('USD_QUOTE_FROM_SINGLE_SOURCE'));
  assert.deepEqual(d.usdQuotes.sources.map((s: any) => s.state), ['ok', 'error']);
  r.a.fail = true; r.clock.advance(30_000);
  assert.equal((await r.e.report(r.KT) as any).state, 'PRICE_UNAVAILABLE');
});

// ───────────── API ─────────────
test('API: /price/tokens/{mint} e /price/info; mint não acompanhado e motor desligado', async () => {
  const r = prig();
  r.pool();
  const service = new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } });
  const app = new ScanApp({ service, pools: new PoolsView(r.d), price: r.e });
  const get = async (url: string) => { const x = await app.handle({ method: 'GET', url, headers: {}, ip: '9.9.9.9' }); return { status: x.status, json: JSON.parse(x.body) }; };
  const one = await get(`/api/v1/price/tokens/${r.KT}`);
  assert.deepEqual([one.status, one.json.data.state, one.json.data.marketPrice.usd, one.json.data.referencePrice], [200, 'PRICE_AVAILABLE', '4', null]);
  for (const k of ['referencePrice', 'marketPrice', 'reserveValue', 'poolLiquidity', 'circulatingSupply']) assert.ok(k in one.json.data, k);
  const calls = r.a.calls;
  await get(`/api/v1/price/tokens/${r.KT}`);
  assert.equal(r.a.calls, calls); // relatório recente é reaproveitado
  const info = await get('/api/v1/price/info');
  assert.deepEqual([Object.keys(info.json.data.states).sort(), info.json.data.quoteSources], [['LOW_LIQUIDITY', 'PRICE_AVAILABLE', 'PRICE_DISPUTED', 'PRICE_UNAVAILABLE', 'STALE_PRICE'], ['prov-a', 'prov-b']]);
  assert.equal((await get(`/api/v1/price/tokens/${addr()}`)).status, 404);
  assert.equal((await get('/api/v1/price/tokens/xx')).status, 400);
  const off = await new ScanApp({ service }).handle({ method: 'GET', url: `/api/v1/price/tokens/${r.KT}`, headers: {}, ip: '9.9.9.9' });
  assert.equal(JSON.parse(off.body).error.code, 'not_configured');
});

// ───────────── ERR-021: devolver o último relatório enquanto recalcula ─────────────
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };

test('serveStaleMs: com a descoberta de pools vencida, devolve o relatório anterior na hora e recalcula em segundo plano', async () => {
  const r = prig({ serveStaleMs: 240_000 });
  r.pool();
  const first = await r.e.report(r.KT) as any;
  assert.equal(first.marketPrice.usd, '4');
  for (const s of [r.a, r.b]) s.prices.set(r.WS, '60'); // SOL sobe: o preço novo seria US$ 4,8
  r.clock.advance(130_000); // descoberta vencida (limite de 120 s)
  const calls = r.a.calls;
  const served = await r.e.report(r.KT) as any;
  assert.equal(served.marketPrice.usd, '4');
  assert.equal(served.generatedAt, first.generatedAt); // o horário original não é maquiado
  assert.equal(r.a.calls, calls); // ninguém esperou pelos provedores
  await settle();
  const fresh = await r.e.report(r.KT) as any;
  assert.equal(fresh.marketPrice.usd, '4.8');
  assert.notEqual(fresh.generatedAt, first.generatedAt);
});

test('serveStaleMs: passado o prazo, a consulta espera o cálculo novo; desligado (padrão), sempre espera', async () => {
  const r = prig({ serveStaleMs: 240_000 });
  r.pool();
  assert.equal((await r.e.report(r.KT) as any).marketPrice.usd, '4');
  for (const s of [r.a, r.b]) s.prices.set(r.WS, '60');
  r.clock.advance(250_000);
  assert.equal((await r.e.report(r.KT) as any).marketPrice.usd, '4.8');

  const off = prig();
  off.pool();
  assert.equal((await off.e.report(off.KT) as any).marketPrice.usd, '4');
  for (const s of [off.a, off.b]) s.prices.set(off.WS, '60');
  off.clock.advance(130_000);
  assert.equal((await off.e.report(off.KT) as any).marketPrice.usd, '4.8');
});

test('serveStaleMs: rede fora do ar durante o recálculo em segundo plano não vira erro nem preço "atual" indevido', async () => {
  const r = prig({ serveStaleMs: 240_000 });
  r.pool();
  const first = await r.e.report(r.KT) as any;
  r.chain.down = true; r.clock.advance(130_000);
  assert.equal((await r.e.report(r.KT) as any).generatedAt, first.generatedAt); // devolvido na hora
  await settle();
  assert.equal((await r.e.report(r.KT) as any).marketPrice.usd, '4'); // último valor lido; nada inventado
  r.clock.advance(11 * 60_000); // fora do prazo: vale a regra de sempre (leitura antiga não é preço atual)
  const late = await r.e.report(r.KT) as any;
  assert.deepEqual([late.state, late.marketPrice.current], ['STALE_PRICE', false]);
});

test('serveStaleMs: mint que deixou de ser acompanhado não recebe relatório guardado', async () => {
  const r = prig({ serveStaleMs: 240_000 });
  r.pool();
  await r.e.report(r.KT);
  r.clock.advance(130_000);
  await rejects(r.e.report(addr()), 'not_found');
});
