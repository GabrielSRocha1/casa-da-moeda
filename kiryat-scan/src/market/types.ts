/**
 * Domínios de dado — NUNCA misturados numa mesma resposta/linha sem o rótulo do domínio:
 *  exchange    — mercado centralizado (preço de livro de ofertas da exchange; não prova reservas nem liquidez em contrato)
 *  onchain     — pools/DEX lidos da cadeia ou de indexador (liquidez do contrato, mas sujeita a manipulação de pool)
 *  aggregator  — cotação de agregador (ex.: Jupiter): indicativa, não é execução
 *  independent — fonte de referência independente (só para validação cruzada)
 *  account     — dados de contas autorizadas do operador (NUNCA expostos na API pública)
 */
export type Domain = 'exchange' | 'onchain' | 'aggregator' | 'independent' | 'account';

export interface Pair { base: string; quote: string }
export type Interval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
export const INTERVALS: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

/** Resultado de uma fonte, com domínio, fonte e horários. Falhas viram estado, nunca dado inventado. */
export interface SourceResult<T> {
  state: 'ok' | 'error' | 'unsupported' | 'unavailable';
  domain: Domain;
  source: string;
  /** Horário do dado: da exchange quando informado, senão da leitura (ver asOfBasis). */
  asOf: string | null;
  asOfBasis: 'source' | 'fetch' | null;
  fetchedAt: string;
  data: T | null;
  reason?: string;
  retriable?: boolean;
  warnings?: string[];
}

export interface ExchangeTicker {
  venue: string;
  /** Símbolo nativo da exchange (ex.: BTCUSDT, XXBTZUSD, BTC-USDT). */
  symbol: string;
  base: string;
  quote: string;
  last: string;
  bid: string | null;
  ask: string | null;
  open24h: string | null;
  high24h: string | null;
  low24h: string | null;
  volumeBase24h: string | null;
  volumeQuote24h: string | null;
  changePct24h: number | null;
  /** rolling-24h: janela móvel da exchange · vs-open24h: derivado do open informado · since-utc-day-open: desde a abertura do dia UTC (Kraken). */
  changeBasis: 'rolling-24h' | 'vs-open24h' | 'since-utc-day-open' | null;
  ts: string | null;
}
export interface Candle { t: number; o: string; h: string; l: string; c: string; v: string }
export interface CandleSeries { venue: string; symbol: string; interval: Interval; candles: Candle[]; changePct: number | null; high: string | null; low: string | null }
export type BookLevel = [price: string, size: string];
export interface OrderBook { venue: string; symbol: string; bids: BookLevel[]; asks: BookLevel[]; ts: string | null }
export interface PairInfo { venue: string; symbol: string; base: string; quote: string; status: string | null }

export interface ExchangeSource {
  readonly id: string;
  readonly name: string;
  ticker(pair: Pair): Promise<{ data: ExchangeTicker; warnings?: string[] }>;
  candles(pair: Pair, o: { interval: Interval; limit: number }): Promise<{ data: CandleSeries; warnings?: string[] }>;
  book(pair: Pair, o: { depth: number }): Promise<{ data: OrderBook; warnings?: string[] }>;
  pairs(filter?: { base?: string; quote?: string }): Promise<{ data: PairInfo[]; warnings?: string[] }>;
}

// ── agregador ──
export interface RouteLeg { venue: string | null; pool: string | null; inputMint: string; outputMint: string; inAmount: string; outAmount: string; feeAmount: string | null; feeMint: string | null; percent: number }
export interface SwapQuote {
  /** COTAÇÃO: estimativa do agregador no instante da consulta. Não é preço executado. */
  quote: {
    inputMint: string; outputMint: string; inAmount: string; outAmount: string; minOutAmount: string | null; slippageBps: number | null;
    inDecimals: number | null; outDecimals: number | null;
    /** unidades de saída por 1 unidade de entrada (decimal exato; só com os decimais conhecidos). */
    price: string | null;
    /** Valor informado pelo provedor, sem reinterpretação. */
    priceImpactReported: string | null;
    contextSlot: number | null;
  };
  /** ROTA: caminho proposto pelo agregador. Pode mudar entre a cotação e a execução. */
  route: { legs: RouteLeg[]; hops: number; venues: string[] };
  /** EXECUÇÃO EFETIVA: o Kiryat não executa swaps. Para ver o que ocorreu de fato, analise uma transação on-chain. */
  execution: { state: 'not-executed'; note: string };
}
export interface AggregatorSource {
  readonly id: string;
  quote(q: { inputMint: string; outputMint: string; amount: string; slippageBps: number; inDecimals?: number | null; outDecimals?: number | null }): Promise<{ data: SwapQuote; warnings?: string[] }>;
}

// ── on-chain / independente ──
export interface OnchainPool { network: string; pool: string | null; dex: string | null; pair: string | null; priceUsd: string | null; liquidityUsd: string | null; volume24hUsd: string | null; createdAt: string | null }
export interface OnchainMarketSource {
  readonly id: string;
  pools(network: string, token: string): Promise<{ items: OnchainPool[]; asOf: string | null }>;
}
export interface ReferencePrice { id: string; vs: string; price: string; changePct24h: number | null; volume24h: string | null; updatedAt: string | null }
export interface ReferenceSource {
  readonly id: string;
  prices(ids: string[], vs: string): Promise<{ items: ReferencePrice[] }>;
}

// ── validação ──
export interface Observation { source: string; domain: Domain; quote: string; price: string; ts: number | null; fetchedAt: number }
export type Flag =
  | 'stale' | 'invalid-price' | 'crossed-book' | 'wide-spread' | 'outlier' | 'outside-day-range' | 'jump' | 'zero-volume' | 'quote-asset-differs' | 'no-timestamp';
export interface Check { source: string; flag: Flag; severity: 'info' | 'warning' | 'critical'; detail: string }
export interface ValidationReport {
  status: 'consistent' | 'divergent' | 'suspect' | 'insufficient';
  /** Mediana dos preços aceitos (referência da comparação; não é "o preço verdadeiro"). */
  reference: string | null;
  used: string[];
  excluded: { source: string; reason: string }[];
  spreadAcrossPct: number | null;
  checks: Check[];
  basis: string;
}
