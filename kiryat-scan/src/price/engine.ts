import { isChainError } from '../model/errors.ts';
import type { ExternalListingSource } from '../external/jupiter-tokens.ts';
import { realClock, type Clock } from '../providers/resilience.ts';
import { RpcError } from '../transport/http.ts';
import { DEFAULT_CATALOG, type ProgramCatalog } from '../indexer/programs.ts';
import { priceChanges, type PoolDiscovery, type PoolRecord, type TokenPools } from '../pools/discovery.ts';
import { BURN_ADDRESSES } from '../token/holders.ts';
import { ONE, buyImpactPct, divF, fToRaw, fmtF, medianF, mulF, pctDiff, rawToF, sellImpactPct, spotPrice, toF, twap, type Twap } from './math.ts';
import type { UsdQuote, UsdQuoteSource } from './quotes.ts';
import { readVaultPolicy, type VaultPolicy, type VaultRead } from './vault.ts';

export type PriceState = 'PRICE_AVAILABLE' | 'PRICE_UNAVAILABLE' | 'STALE_PRICE' | 'LOW_LIQUIDITY' | 'PRICE_DISPUTED';
export const PRICE_STATE_INFO: Record<PriceState, string> = {
  PRICE_AVAILABLE: 'Preço de mercado calculado a partir de pool conferido na rede, com liquidez suficiente, leitura recente e sem divergência relevante.',
  PRICE_UNAVAILABLE: 'Não há preço de mercado: nenhum pool conferido permite calcular o preço, ou falta cotação em dólar do outro ativo. Nenhum valor é inventado.',
  STALE_PRICE: 'O último preço calculado está desatualizado e NÃO deve ser tratado como preço atual.',
  LOW_LIQUIDITY: 'Existe preço em pool, mas a liquidez é insuficiente para tratá-lo como confiável.',
  PRICE_DISPUTED: 'Há divergência relevante entre fontes, entre pools, ou sinal de distorção por negociação isolada. O valor é exibido com ressalva.',
};
export type Reliability = 'high' | 'medium' | 'low' | 'none';
/** Todo valor publicado leva estes campos. */
export interface Indicator { usd: string | null; source: string; mint: string; pool: string | null; timestamp: string | null; method: string; reliability: Reliability; reasons: string[] }

export interface PriceConfig {
  /** Leitura de pool mais velha que isto não é preço atual. */
  maxPoolAgeMs: number;
  /** Cotação externa mais velha que isto não é usada. */
  maxQuoteAgeMs: number;
  /** Liquidez mínima (US$, os dois lados) para um pool contar como referência de mercado. */
  minLiquidityUsd: number;
  /** A partir daqui a liquidez deixa de limitar a confiabilidade. */
  highLiquidityUsd: number;
  /** Divergência (%) que torna o preço disputado: entre pools e entre o cálculo on-chain e provedores. */
  disputePct: number;
  /** Divergência (%) tolerada entre provedores na cotação em dólar do outro ativo. */
  anchorSpreadPct: number;
  twapWindowMs: number;
  /** Fração da janela que precisa estar coberta por leituras para haver TWAP. */
  twapMinCoverage: number;
  /** Desvio (%) do preço à vista sobre o TWAP que indica distorção. */
  spotVsTwapPct: number;
  /** Variação (%) causada por UMA negociação recente que indica distorção. */
  singleTradeMovePct: number;
  tradeSizesUsd: number[];
  /** Taxa presumida quando nenhuma fonte informa a do pool (pontos-base). */
  defaultFeeBps: number;
  cacheMs: number;
  /**
   * Por quanto tempo um relatório já calculado pode ser devolvido ENQUANTO outro é recalculado em segundo plano.
   * Evita que quem consulta espere a redescoberta dos pools (lenta em RPC público). O relatório devolvido mantém o
   * `generatedAt` e os horários originais; passado este prazo, a consulta volta a esperar o cálculo novo. 0 desliga (padrão do motor; o servidor liga por configuração).
   */
  serveStaleMs: number;
}
export const DEFAULT_PRICE_CONFIG: PriceConfig = {
  maxPoolAgeMs: 10 * 60_000, maxQuoteAgeMs: 5 * 60_000, minLiquidityUsd: 1_000, highLiquidityUsd: 50_000, disputePct: 5, anchorSpreadPct: 2,
  twapWindowMs: 60 * 60_000, twapMinCoverage: 0.5, spotVsTwapPct: 10, singleTradeMovePct: 15, tradeSizesUsd: [10, 100, 1000], defaultFeeBps: 25, cacheMs: 20_000, serveStaleMs: 0,
};
export const CIRCULATING_CRITERIA = [
  'Parte do supply total do mint lido na rede.',
  'Subtrai o saldo em contas do cofre da plataforma (estoque ainda não vendido).',
  'Subtrai o saldo em endereços de queima conhecidos.',
  'Tokens em pools AMM e em carteiras contam como circulação.',
  'Bloqueios, vesting e carteiras do emissor NÃO são detectados: contam como circulação.',
  'Contas fora das maiores examinadas são tratadas como circulação; quando existem, o resultado é marcado como incompleto.',
];
export const PRICE_NOTICE = 'Preço de referência, preço de mercado, valor das reservas, liquidez de pool e supply em circulação são grandezas independentes. Lastro não é liquidez, e ter lastro não torna um token igual a US$ 1.';

interface Flag { code: string; detail: string | null }
interface AnchorCalc { mint: string; value: bigint | null; state: 'ok' | 'single_source' | 'disputed' | 'stale' | 'unavailable'; spreadPct: number | null; at: number | null; quotes: (UsdQuote & { fresh: boolean })[] }
interface PoolCalc {
  p: PoolRecord; stale: boolean; excluded: string | null; spot: bigint | null; spotUsd: bigint | null; tw: Twap | null; twapUsd: bigint | null;
  counterSide: bigint; counterSideUsd: bigint | null; liquidityUsd: bigint | null; feeBps: number; feeSource: string;
  depth: { sizeUsd: number; buyImpactPct: number | null; sellImpactPct: number | null }[]; invariant: { swapsChecked: number; violations: number }; lastTradeMovePct: number | null;
}
export interface PriceEngineOptions { discovery: PoolDiscovery; sources: UsdQuoteSource[]; catalog?: ProgramCatalog; clock?: Clock; config?: Partial<PriceConfig>; /** Ficha do token num provedor externo (informação declarada; não entra em nenhum cálculo). */ listing?: ExternalListingSource }
export type PriceReport = Record<string, unknown> & { state: PriceState; mint: string };
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const usdF = (x: bigint | null): string | null => (x === null ? null : fmtF(x));
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Motor de preço. Cinco indicadores independentes, cada um com fonte, método, horário e confiabilidade:
 *   referência (política do cofre, lida do contrato) · mercado (pools AMM conferidos na rede) · reservas verificadas ·
 *   liquidez de pool · supply em circulação.
 * Provedores externos só convertem o outro ativo para dólar e servem de comparação; nunca viram preço de mercado sozinhos.
 */
export class PriceEngine {
  private readonly d: PoolDiscovery;
  private readonly sources: UsdQuoteSource[];
  private readonly catalog: ProgramCatalog;
  private readonly clock: Clock;
  private readonly listing: ExternalListingSource | undefined;
  readonly cfg: PriceConfig;
  private readonly cache = new Map<string, { key: string; at: number; report: PriceReport }>();
  private readonly inFlight = new Map<string, Promise<PriceReport>>();
  private readonly refreshing = new Set<string>();

  constructor(o: PriceEngineOptions) {
    this.d = o.discovery; this.sources = o.sources; this.catalog = o.catalog ?? DEFAULT_CATALOG; this.clock = o.clock ?? realClock;
    this.cfg = { ...DEFAULT_PRICE_CONFIG, ...(o.config ?? {}) };
    this.listing = o.listing;
  }
  info(): Record<string, unknown> {
    return { states: PRICE_STATE_INFO, quoteSources: this.sources.map((s) => s.id), listingSource: this.listing?.id ?? null, config: this.cfg, circulatingCriteria: CIRCULATING_CRITERIA, notice: PRICE_NOTICE };
  }
  /** `refresh: false` usa a última descoberta de pools guardada (para listagens); não refaz a busca. */
  async report(mint: string, o: { refresh?: boolean } = {}): Promise<PriceReport> {
    let tp = o.refresh === false ? this.d.get(mint) : null;
    if (tp && !this.d.tracked().includes(mint)) tp = null;
    if (!tp) {
      // Já existe um relatório recente e o mint continua acompanhado: devolve-o já e recalcula em segundo plano (ERR-021).
      const prev = this.cache.get(mint), age = prev ? this.clock.now() - prev.at : Infinity;
      // Só quando a descoberta de pools venceu (a parte lenta). Com a descoberta em dia, o cálculo segue síncrono como antes.
      if (prev && age < this.cfg.serveStaleMs && this.d.tracked().includes(mint) && !this.d.isFresh(mint)) {
        this.refreshInBackground(mint);
        return prev.report;
      }
      tp = await this.d.ensure(mint); // só mints acompanhados; recusa o resto
    }
    const hit = this.cache.get(mint);
    if (hit && hit.key === tp.checkedAt && this.clock.now() - hit.at < this.cfg.cacheMs) return hit.report;
    let p = this.inFlight.get(mint);
    if (!p) { p = this.build(tp).finally(() => this.inFlight.delete(mint)); this.inFlight.set(mint, p); }
    const report = await p;
    this.cache.set(mint, { key: tp.checkedAt, at: this.clock.now(), report });
    return report;
  }

  /** Recalcula sem ninguém esperando. Uma falha aqui não apaga o relatório anterior: ele só envelhece até `serveStaleMs`. */
  private refreshInBackground(mint: string): void {
    if (this.refreshing.has(mint)) return;
    this.refreshing.add(mint);
    void (async () => {
      try {
        const tp = await this.d.ensure(mint);
        let p = this.inFlight.get(mint);
        if (!p) { p = this.build(tp).finally(() => this.inFlight.delete(mint)); this.inFlight.set(mint, p); }
        this.cache.set(mint, { key: tp.checkedAt, at: this.clock.now(), report: await p });
      } catch { /* mantém o anterior */ } finally { this.refreshing.delete(mint); }
    })();
  }

  private async vault(tp: TokenPools): Promise<VaultRead | { state: 'unreadable' }> {
    const seen = new Set<string>();
    let invalid: VaultRead | null = null;
    for (const a of tp.breakdown?.accounts ?? []) {
      if (a.category !== 'platform_vault' || !a.owner || seen.has(a.owner) || seen.size >= 3) continue;
      seen.add(a.owner);
      try {
        const r = await readVaultPolicy((m, p) => this.d.read(m, p), this.catalog, tp.mint, a.owner, a.account);
        if (r.state === 'ok') return r;
        if (r.state === 'invalid') invalid = r;
      } catch (e) { if (e instanceof RpcError || isChainError(e)) return { state: 'unreadable' }; throw e; }
    }
    return invalid ?? { state: 'none' };
  }
  private async quotes(mints: string[], now: number): Promise<{ by: Map<string, UsdQuote[]>; runs: { id: string; state: 'ok' | 'error'; quoted: number; error: string | null }[] }> {
    const by = new Map<string, UsdQuote[]>(mints.map((m) => [m, []]));
    const runs = await Promise.all(this.sources.map(async (s) => {
      try {
        const r = await s.quote(mints, now);
        for (const [m, q] of r) by.get(m)?.push(q);
        return { id: s.id, state: 'ok' as const, quoted: r.size, error: null };
      } catch (e) { return { id: s.id, state: 'error' as const, quoted: 0, error: (isChainError(e) ? `${e.code}: ${e.message}` : 'error').slice(0, 160) }; }
    }));
    return { by, runs };
  }
  private anchor(mint: string, list: UsdQuote[], now: number): AnchorCalc {
    const quotes = list.map((q) => ({ ...q, fresh: now - q.at <= this.cfg.maxQuoteAgeMs && q.at - now <= 60_000 }));
    const fresh = quotes.filter((q) => q.fresh);
    if (!fresh.length) return { mint, value: null, state: quotes.length ? 'stale' : 'unavailable', spreadPct: null, at: null, quotes };
    const vals = fresh.map((q) => toF(q.usd));
    const value = medianF(vals);
    const max = vals.reduce((a, b) => (a > b ? a : b)), min = vals.reduce((a, b) => (a < b ? a : b));
    const spreadPct = fresh.length > 1 ? pctDiff(max, min) : null;
    const state = fresh.length === 1 ? 'single_source' : spreadPct !== null && spreadPct > this.cfg.anchorSpreadPct ? 'disputed' : 'ok';
    return { mint, value, state, spreadPct, at: Math.min(...fresh.map((q) => q.at)), quotes };
  }

  private poolCalc(p: PoolRecord, a: AnchorCalc, now: number): PoolCalc {
    const cfg = this.cfg;
    const tRaw = BigInt(p.token.raw), cRaw = BigInt(p.counter.raw);
    const counterSide = rawToF(cRaw, p.counter.decimals);
    const counterSideUsd = a.value === null ? null : mulF(counterSide, a.value);
    const stale = p.stale || now - Date.parse(p.checkedAt) > cfg.maxPoolAgeMs;
    const cp = p.model === 'constant-product';
    const spot = cp ? spotPrice(tRaw, p.token.decimals, cRaw, p.counter.decimals) : null;
    const excluded = !cp ? 'MODEL_WITHOUT_ONCHAIN_PRICE' : spot === null ? 'EMPTY_RESERVES' : a.value === null ? 'NO_USD_QUOTE_FOR_COUNTER_ASSET' : null;
    const spotUsd = spot !== null && a.value !== null ? mulF(spot, a.value) : null;
    const feeBps = p.fee?.bps ?? cfg.defaultFeeBps, feeSource = p.fee?.source ?? 'assumed-default';
    // TWAP sobre as leituras de reservas guardadas pela descoberta (cada leitura vale até a seguinte)
    let tw: Twap | null = null;
    if (cp) {
      const pts = p.history.map((h) => ({ at: Date.parse(h.at), price: spotPrice(BigInt(h.tokenRaw), p.token.decimals, BigInt(h.counterRaw), p.counter.decimals) })).filter((x): x is { at: number; price: bigint } => x.price !== null);
      tw = twap(pts, now, cfg.twapWindowMs, cfg.twapMinCoverage);
    }
    const twapUsd = tw?.sufficient && tw.value !== null && a.value !== null ? mulF(tw.value, a.value) : null;
    // profundidade: impacto de ordens de tamanho fixo em dólar, com a taxa do pool
    const depth = cp && spotUsd !== null && a.value !== null ? cfg.tradeSizesUsd.map((sizeUsd) => {
      const cIn = fToRaw(divF(toF(String(sizeUsd)), a.value!) ?? 0n, p.counter.decimals), tIn = fToRaw(divF(toF(String(sizeUsd)), spotUsd) ?? 0n, p.token.decimals);
      const b = buyImpactPct(tRaw, cRaw, cIn, feeBps), s = sellImpactPct(tRaw, cRaw, tIn, feeBps);
      return { sizeUsd, buyImpactPct: b === null ? null : round2(b), sellImpactPct: s === null ? null : round2(s) };
    }) : [];
    // relação entre as reservas: numa troca em x·y=k o produto das reservas não pode diminuir
    let swapsChecked = 0, violations = 0;
    if (cp) for (const o of p.operations) {
      if (o.kind !== 'buy' && o.kind !== 'sell') continue;
      const ta = BigInt(o.tokenReserveAfter), ca = BigInt(o.counterReserveAfter), dt = BigInt(o.tokenRaw), dc = BigInt(o.counterRaw);
      const tb = o.kind === 'buy' ? ta + dt : ta - dt, cb = o.kind === 'buy' ? ca - dc : ca + dc;
      if (tb <= 0n || cb <= 0n) continue;
      swapsChecked++;
      if (ta * ca * 1_000_000n < tb * cb * 999_999n) violations++;
    }
    const last = priceChanges(p)[0];
    const lastTradeMovePct = last && last.changePct !== null && last.time !== null && now - last.time * 1000 <= cfg.twapWindowMs ? last.changePct : null;
    return { p, stale, excluded, spot, spotUsd, tw, twapUsd, counterSide, counterSideUsd, liquidityUsd: cp && counterSideUsd !== null ? counterSideUsd * 2n : null, feeBps, feeSource, depth, invariant: { swapsChecked, violations }, lastTradeMovePct };
  }

  private async build(tp: TokenPools): Promise<PriceReport> {
    const cfg = this.cfg, mint = tp.mint;
    const vr = await this.vault(tp);
    const policy: VaultPolicy | null = vr.state === 'ok' ? vr.policy : null;
    const now = this.clock.now();
    const mints = [...new Set([mint, ...tp.pools.map((p) => p.counter.mint), ...(policy ? [policy.quoteMint] : [])])];
    const q = await this.quotes(mints, now);
    const anchors = new Map(mints.map((m) => [m, this.anchor(m, q.by.get(m) ?? [], now)]));
    const anchorView = (m: string): Record<string, unknown> => { const a = anchors.get(m)!; return { mint: m, usd: usdF(a.value), state: a.state, spreadPct: a.spreadPct, method: 'median_of_fresh_provider_quotes', quotes: a.quotes.map((x) => ({ source: x.source, usd: x.usd, at: iso(x.at), basis: x.basis, fresh: x.fresh })) }; };
    const anchorRel = (m: string): Reliability => { const s = anchors.get(m)!.state; return s === 'ok' ? 'high' : s === 'single_source' ? 'medium' : s === 'disputed' ? 'low' : 'none'; };

    // ───── 2) PREÇO DE MERCADO: só de pools conferidos na rede ─────
    const calcs = tp.pools.map((p) => this.poolCalc(p, anchors.get(p.counter.mint)!, now));
    const eligible = calcs.filter((c) => c.excluded === null);
    const fresh = eligible.filter((c) => !c.stale);
    const base = fresh.length ? fresh : eligible;
    const liquid = base.filter((c) => Number(fmtF(c.liquidityUsd!)) >= cfg.minLiquidityUsd);
    const used = liquid.length ? liquid : base;
    const flags: Flag[] = [];
    const reasons: string[] = [];
    let state: PriceState; let market: (Indicator & Record<string, unknown>) | null = null; let published: bigint | null = null;
    if (!used.length) {
      state = 'PRICE_UNAVAILABLE';
      reasons.push(tp.status === 'UNAVAILABLE' ? 'POOL_LOOKUP_UNAVAILABLE' : tp.pools.length === 0 ? 'POOL_NOT_FOUND' : calcs.every((c) => c.excluded === 'NO_USD_QUOTE_FOR_COUNTER_ASSET') ? 'NO_USD_QUOTE_FOR_COUNTER_ASSET' : 'NO_POOL_WITH_COMPUTABLE_PRICE');
    } else {
      const wsum = used.reduce((s, c) => s + c.counterSideUsd!, 0n);
      const wavg = (f: (c: PoolCalc) => bigint, set = used, w = wsum): bigint => set.reduce((s, c) => s + f(c) * c.counterSideUsd!, 0n) / w;
      const spot = wavg((c) => c.spotUsd!);
      const withTwap = used.filter((c) => c.twapUsd !== null);
      const wTwap = withTwap.reduce((s, c) => s + c.counterSideUsd!, 0n);
      const tw = wTwap * 2n >= wsum && wTwap > 0n ? wavg((c) => c.twapUsd!, withTwap, wTwap) : null;
      published = tw ?? spot;
      const top = used.reduce((a, b) => (b.counterSideUsd! > a.counterSideUsd! ? b : a));
      const counterAnchors = [...new Set(used.map((c) => c.p.counter.mint))].map((m) => anchors.get(m)!);

      // divergências e sinais de distorção
      for (const a of counterAnchors) if (a.state === 'disputed') flags.push({ code: 'USD_QUOTE_SOURCES_DIVERGE', detail: `${a.mint}: ${a.spreadPct}%` });
      for (const c of used) { const dv = pctDiff(c.spotUsd!, spot); if (dv !== null && Math.abs(dv) > cfg.disputePct) flags.push({ code: 'POOLS_DIVERGE', detail: `${c.p.poolId}: ${round2(dv)}%` }); }
      const spotVsTwap = tw === null ? null : pctDiff(spot, tw);
      if (spotVsTwap !== null && Math.abs(spotVsTwap) > cfg.spotVsTwapPct) flags.push({ code: 'SPOT_DEVIATES_FROM_TWAP', detail: `${round2(spotVsTwap)}%` });
      // sem TWAP, uma negociação isolada que deslocou o preço não pode definir a referência de mercado sem ressalva
      if (tw === null) for (const c of used) if (c.lastTradeMovePct !== null && Math.abs(c.lastTradeMovePct) > cfg.singleTradeMovePct) flags.push({ code: 'LARGE_SINGLE_TRADE_MOVE', detail: `${c.p.poolId}: ${c.lastTradeMovePct}%` });
      for (const c of used) if (c.invariant.violations > 0) flags.push({ code: 'RESERVE_RELATION_VIOLATED', detail: `${c.p.poolId}: ${c.invariant.violations}/${c.invariant.swapsChecked}` });
      const ext = anchors.get(mint)!.quotes.filter((x) => x.fresh).map((x) => { const dv = pctDiff(toF(x.usd), published!); return { source: x.source, usd: x.usd, at: iso(x.at), divergencePct: dv === null ? null : round2(dv), sameVenueAsPool: used.some((c) => c.p.protocol.toLowerCase().startsWith(x.source.toLowerCase())) }; });
      for (const e of ext) if (e.divergencePct !== null && Math.abs(e.divergencePct) > cfg.disputePct) flags.push({ code: 'EXTERNAL_QUOTE_DIVERGES', detail: `${e.source}: ${e.divergencePct}%` });

      const anchorStale = counterAnchors.some((a) => a.state === 'stale');
      const isStale = fresh.length === 0 || tp.stale || anchorStale;
      const lowLiq = liquid.length === 0;
      state = isStale ? 'STALE_PRICE' : flags.length ? 'PRICE_DISPUTED' : lowLiq ? 'LOW_LIQUIDITY' : 'PRICE_AVAILABLE';
      if (isStale) reasons.push(fresh.length === 0 || tp.stale ? 'POOL_READING_TOO_OLD' : 'USD_QUOTE_TOO_OLD');
      if (lowLiq) reasons.push('LIQUIDITY_BELOW_MINIMUM');
      for (const f of flags) reasons.push(f.code);
      const anchorsOk = counterAnchors.every((a) => a.state === 'ok');
      const maxLiq = Number(fmtF(used.reduce((m, c) => (c.liquidityUsd! > m ? c.liquidityUsd! : m), 0n)));
      // confirmação só vale de provedor que não seja o próprio DEX do pool (esse repete o mesmo dado)
      const confirmed = ext.some((e) => !e.sameVenueAsPool && e.divergencePct !== null && Math.abs(e.divergencePct) <= cfg.disputePct);
      if (tw === null) reasons.push('NO_TWAP_HISTORY');
      if (!anchorsOk) reasons.push('USD_QUOTE_FROM_SINGLE_SOURCE');
      if (maxLiq < cfg.highLiquidityUsd) reasons.push('LIQUIDITY_BELOW_HIGH_THRESHOLD');
      if (!confirmed) reasons.push('NO_INDEPENDENT_EXTERNAL_CONFIRMATION');
      const reliability: Reliability = state !== 'PRICE_AVAILABLE' ? 'low' : !anchorsOk ? 'low' : tw !== null && maxLiq >= cfg.highLiquidityUsd && confirmed ? 'high' : 'medium';
      const oldest = Math.min(...used.map((c) => Date.parse(c.p.checkedAt)));
      market = {
        usd: fmtF(published), source: `onchain:${[...new Set(used.map((c) => c.p.protocol))].join('+')}`, mint, pool: top.p.poolId, timestamp: iso(oldest),
        method: `${tw !== null ? `twap_${Math.round(cfg.twapWindowMs / 1000)}s` : 'spot'}_of_constant_product_reserves${used.length > 1 ? '_weighted_by_pool_liquidity' : ''}_x_usd_quote_of_counter_asset`,
        reliability, reasons: [...new Set(reasons)],
        current: !isStale,
        spotUsd: fmtF(spot), twapUsd: usdF(tw), spotVsTwapPct: spotVsTwap === null ? null : round2(spotVsTwap),
        twap: { windowSeconds: Math.round(cfg.twapWindowMs / 1000), sufficient: tw !== null, coveredSeconds: Math.round(Math.max(0, ...used.map((c) => c.tw?.coveredMs ?? 0)) / 1000), note: tw === null ? 'Histórico de leituras insuficiente para TWAP; o valor publicado é o preço à vista.' : null },
        inCounterAsset: { mint: top.p.counter.mint, value: fmtF(top.spot!), usdPerUnit: usdF(anchors.get(top.p.counter.mint)!.value) },
        poolsUsed: used.map((c) => c.p.poolId), flags, externalComparison: ext,
      };
    }

    // ───── 1) PREÇO DE REFERÊNCIA: a política do cofre, lida do contrato ─────
    let reference: (Indicator & Record<string, unknown>) | null = null; let referenceReason: string | null = null;
    if (policy) {
      const a = anchors.get(policy.quoteMint)!;
      reference = {
        usd: a.value === null ? null : fmtF(mulF(policy.price, a.value)), source: 'onchain:vault-policy', mint, pool: policy.pool, timestamp: iso(now), method: `${policy.method}_x_usd_quote_of_quote_asset`,
        reliability: a.value === null ? 'none' : anchorRel(policy.quoteMint), reasons: a.value === null ? ['NO_USD_QUOTE_FOR_QUOTE_ASSET'] : a.state === 'ok' ? [] : [`USD_QUOTE_${a.state.toUpperCase()}`],
        inQuoteAsset: { mint: policy.quoteMint, value: fmtF(policy.price), usdPerUnit: usdF(a.value) },
        phase: policy.phase, slot: policy.slot, programId: policy.programId, paused: policy.paused, feeBps: policy.feeBps,
        policy: { initialPrice: fmtF((BigInt(policy.initialPriceRaw) * ONE) / (1_000_000_000n * 10n ** BigInt(policy.quoteDecimals))), maxSupplyRaw: policy.maxSupplyRaw, rule: policy.phase === 1 ? 'Fase 1: o cofre vende e recompra o estoque a preço fixo.' : 'Fase 2: preço = reserva do cofre ÷ tokens em circulação.' },
        note: 'Preço que o contrato do cofre pratica. É uma política do ativo, não um preço observado em mercado.',
      };
    } else referenceReason = vr.state === 'unreadable' ? 'VAULT_READ_FAILED' : vr.state === 'invalid' ? `VAULT_REJECTED:${vr.reason}` : 'NO_REFERENCE_POLICY_ONCHAIN';

    // ───── 3) VALOR DAS RESERVAS: só o que foi conferido na rede ─────
    let reserve: (Indicator & Record<string, unknown>) | null = null;
    if (policy) {
      const a = anchors.get(policy.quoteMint)!;
      const amount = rawToF(BigInt(policy.reserveRaw), policy.quoteDecimals), circ = rawToF(BigInt(policy.circulatingRaw), policy.tokenDecimals);
      const per = divF(amount, circ);
      reserve = {
        usd: a.value === null ? null : fmtF(mulF(amount, a.value)), source: 'onchain:vault-quote-reserve', mint: policy.quoteMint, pool: policy.pool, timestamp: iso(now), method: 'vault_quote_account_balance_x_usd_quote',
        reliability: a.value === null ? 'none' : anchorRel(policy.quoteMint), reasons: a.value === null ? ['NO_USD_QUOTE_FOR_QUOTE_ASSET'] : [],
        vault: policy.quoteVault, raw: policy.reserveRaw, amount: fmtF(amount), slot: policy.slot,
        perCirculatingToken: per === null ? null : { mint: policy.quoteMint, value: fmtF(per), usd: a.value === null ? null : fmtF(mulF(per, a.value)), basis: 'circulação pela regra do contrato (supply − estoque do cofre)' },
        note: 'Saldo do cofre lido na rede. Não é liquidez de negociação e não torna o token igual a US$ 1. Reservas declaradas fora da rede não entram aqui.',
      };
    }

    // ───── 4) LIQUIDEZ DE POOL: o que está disponível para negociação ─────
    const live = calcs.filter((c) => !c.stale);
    const counterUsd = live.every((c) => c.counterSideUsd !== null) && live.length ? live.reduce((s, c) => s + c.counterSideUsd!, 0n) : null;
    const tokenUsd = published === null || !live.length ? null : live.reduce((s, c) => s + mulF(rawToF(BigInt(c.p.token.raw), c.p.token.decimals), published!), 0n);
    const topLiq = live.length ? live.reduce((a, b) => (b.counterSide > a.counterSide ? b : a)) : null;
    const liquidity: Indicator & Record<string, unknown> = {
      usd: !tp.pools.length ? '0' : counterUsd === null || tokenUsd === null ? null : fmtF(counterUsd + tokenUsd), source: 'onchain:amm-pool-vaults', mint, pool: topLiq?.p.poolId ?? null,
      timestamp: live.length ? iso(Math.min(...live.map((c) => Date.parse(c.p.checkedAt)))) : null, method: 'sum_of_validated_pool_vault_balances(counter_side_x_usd_quote + token_side_x_market_price)',
      reliability: !tp.pools.length ? (tp.status === 'POOL_NOT_FOUND' ? 'high' : 'none') : counterUsd === null || tokenUsd === null ? 'none' : market?.reliability ?? 'low',
      reasons: !tp.pools.length ? [tp.status === 'POOL_NOT_FOUND' ? 'POOL_NOT_FOUND' : 'POOL_LOOKUP_UNAVAILABLE'] : counterUsd === null ? ['NO_USD_QUOTE_FOR_COUNTER_ASSET'] : tokenUsd === null ? ['NO_MARKET_PRICE_FOR_TOKEN_SIDE'] : [],
      counterSideUsd: usdF(counterUsd), tokenSideUsd: usdF(tokenUsd),
      // em x·y=k, uma ordem que move o preço médio em p% tem ~p% do lado do outro ativo
      tradableWithin1PctUsd: counterUsd === null ? null : fmtF(counterUsd / 100n), tradableWithin5PctUsd: counterUsd === null ? null : fmtF(counterUsd / 20n),
      note: 'Soma dos saldos dos cofres de pools AMM conferidos. Saldo de cofre da plataforma e de carteiras não entra.',
      pools: calcs.map((c) => ({
        poolId: c.p.poolId, protocol: c.p.protocol, programId: c.p.programId, model: c.p.model, usedForMarketPrice: used.includes(c), excludedReason: c.excluded ?? (used.includes(c) ? null : c.stale ? 'STALE_READING' : 'BELOW_MINIMUM_LIQUIDITY'),
        checkedAt: c.p.checkedAt, slot: c.p.slot, stale: c.stale,
        token: { vault: c.p.token.vault, amount: c.p.token.amount }, counter: { mint: c.p.counter.mint, vault: c.p.counter.vault, amount: c.p.counter.amount, usd: usdF(c.counterSideUsd) },
        liquidityUsd: usdF(c.liquidityUsd), spotInCounterAsset: c.spot === null ? null : fmtF(c.spot), spotUsd: usdF(c.spotUsd), twapUsd: usdF(c.twapUsd),
        fee: { bps: c.feeBps, source: c.feeSource }, depth: c.depth, reserveRelation: { rule: 'x·y=k: o produto das reservas não diminui numa troca', ...c.invariant },
        externalLiquidityUsd: c.p.liquidityUsd, externalPrice: c.p.price.external,
      })),
    };

    // ───── 5) SUPPLY EM CIRCULAÇÃO ─────
    let circulating: (Record<string, unknown> & { reliability: Reliability }) | null = null;
    const b = tp.breakdown;
    if (b) {
      const burnOwners = new Set(BURN_ADDRESSES.solana ?? []);
      const burned = b.accounts.filter((x) => x.owner !== null && burnOwners.has(x.owner)).reduce((s, x) => s + BigInt(x.raw), 0n);
      const raw = BigInt(b.supply) - BigInt(b.platformVaults) - burned;
      const complete = b.holdersSource !== 'unavailable' && b.notExamined === '0';
      const amount = rawToF(raw < 0n ? 0n : raw, b.decimals);
      circulating = {
        raw: String(raw < 0n ? 0n : raw), amount: fmtF(amount), decimals: b.decimals, source: 'onchain:mint-supply+token-accounts', mint, slot: b.slot, timestamp: tp.checkedAt,
        method: 'total_supply_minus_platform_vault_minus_burn_addresses', reliability: complete ? 'high' : 'medium', complete, reasons: complete ? [] : ['NOT_ALL_ACCOUNTS_EXAMINED'],
        components: { totalSupplyRaw: b.supply, platformVaultRaw: b.platformVaults, burnedRaw: String(burned), ammPoolsRaw: b.ammPools },
        criteria: CIRCULATING_CRITERIA,
        valueAtMarketUsd: published === null ? null : fmtF(mulF(amount, published)),
      };
    }

    let externalListing: Record<string, unknown> | null = null;
    if (this.listing) {
      const note = 'O que o provedor declara sobre o token. Não é verificação do Kiryat e não entra em nenhum cálculo de preço.';
      try { externalListing = { note, state: 'ok', ...(await this.listing.get(mint, now)) }; }
      catch (e) { externalListing = { note, state: 'error', source: this.listing.id, error: (isChainError(e) ? `${e.code}: ${e.message}` : 'error').slice(0, 160) }; }
    }

    return {
      assetId: tp.assetId, network: 'solana', mint, official: tp.official, identityStatus: tp.identityStatus, generatedAt: iso(now),
      state, stateMeaning: PRICE_STATE_INFO[state], stateReasons: [...new Set(reasons)],
      referencePrice: reference, referenceUnavailableReason: referenceReason,
      marketPrice: market,
      reserveValue: reserve,
      poolLiquidity: liquidity,
      circulatingSupply: circulating,
      externalQuotesForToken: { note: 'O que provedores externos informam para este token. Serve de comparação; sozinho NÃO é publicado como preço de mercado.', ...anchorView(mint) },
      usdQuotes: { note: 'Cotação em dólar dos ativos usados na conversão, por provedor. Nenhum ativo é presumido igual a US$ 1.', assets: mints.filter((m) => m !== mint).map(anchorView), sources: q.runs },
      externalListing,
      // crédito exigido pela licença do provedor quando os dados dele aparecem para o usuário
      attribution: this.sources.some((s) => s.id === 'jupiter') || this.listing?.id === 'jupiter-tokens' ? ['Powered by Jupiter'] : [],
      pools: { status: tp.status, stale: tp.stale, checkedAt: tp.checkedAt, count: tp.pools.length },
      notice: PRICE_NOTICE,
    };
  }
}
