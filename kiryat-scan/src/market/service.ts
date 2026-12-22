import { ChainIntelError, isChainError } from '../model/errors.ts';
import type { ChainIntelligence } from '../core/service.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { cmp, div, fmt, parse, pct, sub, ZERO } from '../util/decimal.ts';
import { depthMetrics, type DepthMetrics } from './depth.ts';
import { analyzeExecution, toUnits, WSOL, type ExecutionReport } from './jupiter.ts';
import { JumpDetector, tickerChecks, validatePrices } from './validate.ts';
import { INTERVALS, type AggregatorSource, type Candle, type CandleSeries, type Check, type Domain, type ExchangeSource, type ExchangeTicker, type Interval, type Observation, type OnchainMarketSource, type OnchainPool, type OrderBook, type Pair, type PairInfo, type ReferencePrice, type ReferenceSource, type SourceResult, type SwapQuote, type ValidationReport } from './types.ts';

export type MarketBackend = Pick<ChainIntelligence, 'getToken' | 'getTransfers'>;
export interface MarketServiceOptions {
  exchanges: ExchangeSource[];
  aggregator?: AggregatorSource;
  reference?: ReferenceSource;
  onchain?: OnchainMarketSource;
  backend?: MarketBackend;
  /** BASE → id da fonte de referência (CoinGecko). */
  referenceIds?: Record<string, string>;
  now?: () => number;
  cacheMs?: number;
  maxAgeMs?: number;
  outlierPct?: number;
}
const REF_IDS: Record<string, string> = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', BNB: 'binancecoin', XRP: 'ripple', ADA: 'cardano', DOGE: 'dogecoin', LTC: 'litecoin', DOT: 'polkadot', AVAX: 'avalanche-2', LINK: 'chainlink', TRX: 'tron', USDC: 'usd-coin', USDT: 'tether' };
const KNOWN_MINTS: Record<string, string> = { [WSOL]: 'SOL', EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT' };
const SYM = /^[A-Z0-9]{2,12}$/;
export const parsePair = (base: string | undefined, quote: string | undefined): Pair => {
  const b = (base ?? '').toUpperCase(), q = (quote ?? '').toUpperCase();
  if (!SYM.test(b) || !SYM.test(q)) throw new ChainIntelError('invalid_input', 'base and quote are required (2–12 letters/digits, e.g. BTC and USDT)');
  if (b === q) throw new ChainIntelError('invalid_input', 'base and quote must differ');
  return { base: b, quote: q };
};
export type TickerView = ExchangeTicker & { checks: Check[] };
export interface CompareResult {
  pair: Pair;
  generatedAt: string;
  /** Domínio EXCHANGE: preços de livros de ofertas centralizados. */
  exchanges: Record<string, SourceResult<TickerView>>;
  /** Domínio INDEPENDENTE: apenas referência para validação cruzada. */
  independent: SourceResult<ReferencePrice> | null;
  validation: ValidationReport;
  changes: { source: string; domain: Domain; changePct24h: number | null; basis: string | null }[];
  notes: string[];
}

export class MarketService {
  private readonly o: MarketServiceOptions;
  private readonly now: () => number;
  private readonly cache: TtlCache;
  private readonly jumps = new JumpDetector();
  private readonly ex = new Map<string, ExchangeSource>();

  constructor(o: MarketServiceOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.cache = new TtlCache(this.now, 500);
    for (const e of o.exchanges) this.ex.set(e.id, e);
  }
  info(): { exchanges: { id: string; name: string }[]; aggregator: string | null; reference: string | null; onchain: string | null; intervals: Interval[]; domains: Record<Domain, string> } {
    return {
      exchanges: this.o.exchanges.map((e) => ({ id: e.id, name: e.name })),
      aggregator: this.o.aggregator?.id ?? null, reference: this.o.reference?.id ?? null, onchain: this.o.onchain?.id ?? null, intervals: INTERVALS,
      domains: { exchange: 'Preços e livros de ofertas de exchanges centralizadas (não provam reservas nem liquidez em contratos).', onchain: 'Pools/DEX lidos da cadeia ou de indexador (liquidez de contrato, sujeita a manipulação).', aggregator: 'Cotações e rotas de agregadores (indicativas; não são execução).', independent: 'Fonte independente usada só para validação cruzada.', account: 'Dados de contas autorizadas: disponíveis apenas na biblioteca do operador, nunca nesta API pública.' },
    };
  }
  private venue(id: string | undefined): ExchangeSource {
    const v = id ? this.ex.get(id) : undefined;
    if (!v) throw new ChainIntelError('not_found', `unknown or disabled exchange${id ? ` "${id.slice(0, 20)}"` : ''}`);
    return v;
  }
  private venues(ids: string[] | undefined): ExchangeSource[] {
    return ids?.length ? ids.map((i) => this.venue(i)) : this.o.exchanges;
  }
  /** Executa uma fonte isolando falhas e anotando domínio, fonte e horários. */
  private async run<T>(domain: Domain, source: string, key: string, fn: () => Promise<{ data: T; warnings?: string[]; asOf?: string | null }>, ttl = this.o.cacheMs ?? 5000): Promise<SourceResult<T>> {
    const t0 = this.now();
    try {
      const r = await this.cache.get(key, ttl, async () => ({ ...(await fn()), fetchedAt: this.now() }));
      const fetchedAt = new Date(r.fetchedAt).toISOString();
      return { state: 'ok', domain, source, asOf: r.asOf ?? fetchedAt, asOfBasis: r.asOf ? 'source' : 'fetch', fetchedAt, data: r.data, ...(r.warnings?.length ? { warnings: r.warnings } : {}) };
    } catch (e) {
      const fetchedAt = new Date(t0).toISOString();
      if (e instanceof ChainIntelError && e.code === 'invalid_input') throw e;
      const unsupported = isChainError(e) && e.code === 'unsupported_feature';
      return { state: unsupported ? 'unsupported' : 'error', domain, source, asOf: null, asOfBasis: null, fetchedAt, data: null, reason: e instanceof Error ? e.message.slice(0, 200) : 'falha desconhecida', retriable: isChainError(e) ? e.retriable : true };
    }
  }

  async pairs(venue: string, f: { base?: string; quote?: string } = {}): Promise<SourceResult<PairInfo[]>> {
    const v = this.venue(venue);
    const base = f.base?.toUpperCase(), quote = f.quote?.toUpperCase();
    return this.run('exchange', v.id, `pairs|${v.id}|${base ?? ''}|${quote ?? ''}`, () => v.pairs({ ...(base ? { base } : {}), ...(quote ? { quote } : {}) }), 60_000);
  }

  async tickers(pair: Pair, venues?: string[]): Promise<Record<string, SourceResult<TickerView>>> {
    const out: Record<string, SourceResult<TickerView>> = {};
    await Promise.all(this.venues(venues).map(async (v) => {
      const r = await this.run<TickerView>('exchange', v.id, `tk|${v.id}|${pair.base}/${pair.quote}`, async () => {
        const t = await v.ticker(pair);
        const checks = tickerChecks(t.data, { now: this.now(), ...(this.o.maxAgeMs ? { maxAgeMs: this.o.maxAgeMs } : {}) });
        const j = this.jumps.check(`${v.id}|${pair.base}/${pair.quote}`, t.data.last, this.now());
        if (j) checks.push(j);
        return { data: { ...t.data, checks }, ...(t.warnings ? { warnings: t.warnings } : {}), asOf: t.data.ts };
      });
      out[v.id] = r;
    }));
    return out;
  }

  private refId(base: string, override?: string): string | null { return override ?? this.o.referenceIds?.[base] ?? REF_IDS[base] ?? null; }

  async compare(pair: Pair, o: { venues?: string[]; referenceId?: string } = {}): Promise<CompareResult> {
    const exchanges = await this.tickers(pair, o.venues);
    let independent: SourceResult<ReferencePrice> | null = null;
    const rid = this.o.reference ? this.refId(pair.base, o.referenceId) : null;
    if (this.o.reference && rid) independent = await this.run('independent', this.o.reference.id, `ref|${rid}|usd`, async () => { const r = await this.o.reference!.prices([rid], 'usd'); const p = r.items[0]; if (!p) throw new ChainIntelError('not_found', 'reference source has no price for this asset'); return { data: p, asOf: p.updatedAt, warnings: ['referência em USD: comparada com pares em USD/USDT/USDC apenas como indicação'] }; });
    const obs: Observation[] = [];
    const changes: CompareResult['changes'] = [];
    const checks: Check[] = [];
    for (const [id, r] of Object.entries(exchanges)) if (r.data) {
      obs.push({ source: id, domain: 'exchange', quote: r.data.quote, price: r.data.last, ts: r.data.ts ? Date.parse(r.data.ts) : null, fetchedAt: Date.parse(r.fetchedAt) });
      changes.push({ source: id, domain: 'exchange', changePct24h: r.data.changePct24h, basis: r.data.changeBasis });
      checks.push(...r.data.checks.filter((c) => c.flag !== 'stale' && c.flag !== 'invalid-price'));
    }
    if (independent?.data) {
      obs.push({ source: independent.source, domain: 'independent', quote: 'USD', price: independent.data.price, ts: independent.data.updatedAt ? Date.parse(independent.data.updatedAt) : null, fetchedAt: Date.parse(independent.fetchedAt) });
      changes.push({ source: independent.source, domain: 'independent', changePct24h: independent.data.changePct24h, basis: 'rolling-24h' });
    }
    const validation = validatePrices(obs, { now: this.now(), ...(this.o.maxAgeMs ? { maxAgeMs: this.o.maxAgeMs } : {}), ...(this.o.outlierPct ? { outlierPct: this.o.outlierPct } : {}) });
    validation.checks.push(...checks);
    const failed = Object.values(exchanges).filter((r) => r.state !== 'ok').length;
    const notes = ['Preço de exchange é o preço do livro de ofertas daquela exchange: não é prova de reserva, de liquidez em contrato nem de execução possível ao preço mostrado.', 'Variações de 24 h têm bases diferentes por fonte (ver "basis"); compare com cuidado.'];
    if (failed) notes.push(`${failed} exchange(s) falharam ou não listam o par: a validação usa só as demais.`);
    return { pair, generatedAt: new Date(this.now()).toISOString(), exchanges, independent, validation, changes, notes };
  }

  async candles(venue: string, pair: Pair, interval: Interval, limit = 100): Promise<SourceResult<CandleSeries>> {
    if (!INTERVALS.includes(interval)) throw new ChainIntelError('invalid_input', `interval must be one of ${INTERVALS.join(', ')}`);
    const n = Math.min(Math.max(Math.trunc(limit) || 100, 2), 500);
    const v = this.venue(venue);
    return this.run('exchange', v.id, `cd|${v.id}|${pair.base}/${pair.quote}|${interval}|${n}`, async () => { const r = await v.candles(pair, { interval, limit: n }); return { ...r, data: { ...r.data, candles: r.data.candles.slice(-n) as Candle[] } }; }, 15_000);
  }

  async book(venue: string, pair: Pair, depth = 100): Promise<SourceResult<{ book: OrderBook; metrics: DepthMetrics }>> {
    const v = this.venue(venue);
    const d = Math.min(Math.max(Math.trunc(depth) || 100, 5), 500);
    return this.run('exchange', v.id, `bk|${v.id}|${pair.base}/${pair.quote}|${d}`, async () => {
      const r = await v.book(pair, { depth: d });
      const book = { ...r.data, bids: r.data.bids.slice(0, 50), asks: r.data.asks.slice(0, 50) };
      return { data: { book, metrics: depthMetrics(r.data) }, ...(r.warnings ? { warnings: r.warnings } : {}), asOf: r.data.ts };
    }, 3000);
  }

  private async decimalsOf(mint: string, given?: number | null): Promise<number | null> {
    if (given !== undefined && given !== null) return given;
    if (mint === WSOL) return 9;
    if (!this.o.backend) return null;
    try { const t = await this.o.backend.getToken('solana', mint); return t.decimals ?? null; } catch { return null; }
  }

  /** Domínio AGREGADOR: cotação + rota; execução sempre "não executada". */
  async swapQuote(q: { inputMint: string; outputMint: string; amount: string; slippageBps?: number; inDecimals?: number; outDecimals?: number }): Promise<{ aggregator: SourceResult<SwapQuote & { display: { in: string | null; out: string | null; minOut: string | null } }>; crossCheck: SourceResult<{ pair: string; aggregatorPrice: string; exchangeReference: string; deviationPct: number | null; venues: string[] }> | null }> {
    const agg = this.o.aggregator;
    if (!agg) throw new ChainIntelError('not_configured', 'no aggregator is configured on this server');
    const [inDec, outDec] = await Promise.all([this.decimalsOf(q.inputMint, q.inDecimals), this.decimalsOf(q.outputMint, q.outDecimals)]);
    const slippageBps = q.slippageBps ?? 50;
    const aggregator = await this.run('aggregator', agg.id, `sw|${q.inputMint}|${q.outputMint}|${q.amount}|${slippageBps}|${inDec}|${outDec}`, async () => {
      const r = await agg.quote({ inputMint: q.inputMint, outputMint: q.outputMint, amount: q.amount, slippageBps, inDecimals: inDec, outDecimals: outDec });
      const x = r.data.quote;
      return { data: { ...r.data, display: { in: toUnits(x.inAmount, inDec), out: toUnits(x.outAmount, outDec), minOut: x.minOutAmount ? toUnits(x.minOutAmount, outDec) : null } }, ...(r.warnings ? { warnings: r.warnings } : {}) };
    }, 3000);
    let crossCheck: Awaited<ReturnType<MarketService['swapQuote']>>['crossCheck'] = null;
    const bs = KNOWN_MINTS[q.inputMint], qs = KNOWN_MINTS[q.outputMint];
    const price = aggregator.data?.quote.price;
    if (aggregator.data && price && bs && qs && this.o.exchanges.length) {
      const [base, quote] = ['USDC', 'USDT'].includes(bs) ? [qs, bs] : [bs, qs];
      if (base !== quote && !['USDC', 'USDT'].includes(base)) {
        const t = await this.tickers({ base, quote }).catch(() => ({}) as Record<string, SourceResult<TickerView>>);
        const lasts = Object.values(t).filter((r) => r.data).map((r) => parse(r.data!.last));
        if (lasts.length) {
          lasts.sort(cmp);
          const ref = lasts[lasts.length >> 1]!;
          const jp = bs === base ? parse(price) : div(parse('1'), parse(price), 12)!;
          crossCheck = { state: 'ok', domain: 'aggregator', source: `${agg.id} vs exchanges`, asOf: new Date(this.now()).toISOString(), asOfBasis: 'fetch', fetchedAt: new Date(this.now()).toISOString(), data: { pair: `${base}/${quote}`, aggregatorPrice: fmt(jp, 8), exchangeReference: fmt(ref, 8), deviationPct: cmp(ref, ZERO) > 0 ? pct(sub(jp, ref), ref) : null, venues: Object.entries(t).filter(([, r]) => r.data).map(([id]) => id) }, warnings: ['a cotação do agregador inclui taxas e impacto de preço do tamanho consultado; diferença contra o preço de topo de livro é esperada'] };
        }
      }
    }
    return { aggregator, crossCheck };
  }

  /** Domínio ON-CHAIN: pools informados por fonte do operador. */
  async onchain(network: string, token: string): Promise<SourceResult<{ pools: OnchainPool[]; totalLiquidityUsd: string | null; note: string }>> {
    const src = this.o.onchain;
    if (!src) throw new ChainIntelError('not_configured', 'no on-chain market source is configured on this server');
    if (!/^[a-z0-9-]{2,40}$/.test(network) || token.length < 3 || token.length > 100) throw new ChainIntelError('invalid_input', 'invalid network or token');
    return this.run('onchain', src.id, `oc|${network}|${token}`, async () => {
      const r = await src.pools(network, token);
      let total = ZERO, any = false;
      for (const p of r.items) if (p.liquidityUsd) { try { total = { n: total.n * 10n ** BigInt(Math.max(0, parse(p.liquidityUsd).s - total.s)) + parse(p.liquidityUsd).n * 10n ** BigInt(Math.max(0, total.s - parse(p.liquidityUsd).s)), s: Math.max(total.s, parse(p.liquidityUsd).s) }; any = true; } catch { /* ignora valor inválido */ } }
      return { data: { pools: r.items.slice(0, 50), totalLiquidityUsd: any ? fmt(total, 2) : null, note: 'Liquidez informada por fonte externa para pools identificados; pools podem ser manipulados ou ter liquidez retirada a qualquer momento. Não é comparável a profundidade de livro de exchange.' }, asOf: r.asOf };
    }, 15_000);
  }

  /** Evidência on-chain da execução de um swap já realizado (domínio on-chain). */
  async execution(q: { txHash: string; wallet: string; inputMint: string; outputMint: string; quotedOutUi?: string; minOutUi?: string }): Promise<ExecutionReport> {
    if (!this.o.backend) throw new ChainIntelError('not_configured', 'execution analysis needs the chain backend');
    return analyzeExecution(this.o.backend, q);
  }
}
