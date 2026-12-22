import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import { cmp, isDec, parse, pct, sub, ZERO } from '../util/decimal.ts';
import { MarketHttp } from './http.ts';
import type { Candle, CandleSeries, ExchangeSource, ExchangeTicker, Interval, BookLevel, OrderBook, Pair, PairInfo } from './types.ts';

const bad = (m: string): ChainIntelError => new ChainIntelError('upstream_error', m, { retriable: false });
/** Texto decimal exato ou null. Nunca converte por Number. */
export function dstr(x: unknown): string | null {
  if (typeof x === 'number' && Number.isFinite(x)) x = String(x);
  if (typeof x !== 'string') return null;
  const t = x.trim();
  return isDec(t) ? t : null;
}
const iso = (ms: unknown): string | null => { const n = typeof ms === 'string' ? Number(ms) : typeof ms === 'number' ? ms : NaN; return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null; };
const need = (x: unknown, what: string): string => { const v = dstr(x); if (v === null) throw bad(`invalid ${what} in response`); return v; };
const changeOf = (last: string, open: string | null): number | null => (open && cmp(parse(open), ZERO) > 0 ? pct(sub(parse(last), parse(open)), parse(open)) : null);
const levels = (x: unknown, what: string): BookLevel[] => {
  if (!Array.isArray(x)) throw bad(`invalid ${what} in response`);
  const out: BookLevel[] = [];
  for (const r of x) { if (!Array.isArray(r)) continue; const p = dstr(r[0]), s = dstr(r[1]); if (p && s) out.push([p, s]); }
  return out;
};
const obj = (x: unknown, what: string): Record<string, unknown> => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad(`invalid ${what} response`); return x as Record<string, unknown>; };
function series(venue: string, symbol: string, interval: Interval, candles: Candle[]): CandleSeries {
  candles.sort((a, b) => a.t - b.t);
  const first = candles[0], last = candles[candles.length - 1];
  let hi: string | null = null, lo: string | null = null;
  for (const c of candles) { if (hi === null || cmp(parse(c.h), parse(hi)) > 0) hi = c.h; if (lo === null || cmp(parse(c.l), parse(lo)) < 0) lo = c.l; }
  return { venue, symbol, interval, candles, changePct: first && last ? changeOf(last.c, first.o) : null, high: hi, low: lo };
}
const pairOk = (p: Pair): void => { if (!/^[A-Z0-9]{2,12}$/.test(p.base) || !/^[A-Z0-9]{2,12}$/.test(p.quote)) throw new ChainIntelError('invalid_input', 'pair must be BASE/QUOTE with 2–12 alphanumerics'); };

export interface ExchangeOptions { http: MarketHttp; baseUrl?: string }

// ───────── Binance (spot) ─────────
export class BinanceSource implements ExchangeSource {
  readonly id = 'binance';
  readonly name = 'Binance';
  private readonly http: MarketHttp;
  private readonly base: string;
  constructor(o: ExchangeOptions) { this.http = o.http; this.base = o.baseUrl ?? MARKET_ENDPOINTS.binance; }
  private sym(p: Pair): string { pairOk(p); return p.base + p.quote; }
  async ticker(p: Pair) {
    const symbol = this.sym(p);
    const j = obj(await this.http.get(this.base, '/api/v3/ticker/24hr', { symbol }), 'ticker');
    const last = need(j.lastPrice, 'lastPrice');
    const open = dstr(j.openPrice);
    const chg = dstr(j.priceChangePercent);
    const data: ExchangeTicker = { venue: this.id, symbol, base: p.base, quote: p.quote, last, bid: dstr(j.bidPrice), ask: dstr(j.askPrice), open24h: open, high24h: dstr(j.highPrice), low24h: dstr(j.lowPrice), volumeBase24h: dstr(j.volume), volumeQuote24h: dstr(j.quoteVolume), changePct24h: chg !== null ? Number(chg) : changeOf(last, open), changeBasis: chg !== null ? 'rolling-24h' : open ? 'vs-open24h' : null, ts: iso(j.closeTime) };
    return { data };
  }
  async candles(p: Pair, o: { interval: Interval; limit: number }) {
    const symbol = this.sym(p);
    const j = await this.http.get(this.base, '/api/v3/klines', { symbol, interval: o.interval, limit: o.limit });
    if (!Array.isArray(j)) throw bad('invalid klines response');
    const cs: Candle[] = [];
    for (const r of j) if (Array.isArray(r) && typeof r[0] === 'number') { const [, op, h, l, c, v] = r; const O = dstr(op), H = dstr(h), L = dstr(l), C = dstr(c), V = dstr(v); if (O && H && L && C && V) cs.push({ t: r[0], o: O, h: H, l: L, c: C, v: V }); }
    if (!cs.length) throw bad('no valid candles in response');
    return { data: series(this.id, symbol, o.interval, cs) };
  }
  async book(p: Pair, o: { depth: number }) {
    const symbol = this.sym(p);
    const j = obj(await this.http.get(this.base, '/api/v3/depth', { symbol, limit: o.depth }), 'depth');
    return { data: { venue: this.id, symbol, bids: levels(j.bids, 'bids'), asks: levels(j.asks, 'asks'), ts: null } as OrderBook, warnings: ['a Binance não informa horário no livro de ofertas; o horário exibido é o da leitura'] };
  }
  async pairs(f: { base?: string; quote?: string } = {}) {
    const j = obj(await this.http.get(this.base, '/api/v3/exchangeInfo', f.base && f.quote ? { symbol: f.base + f.quote } : { permissions: 'SPOT' }), 'exchangeInfo');
    const list = Array.isArray(j.symbols) ? j.symbols : [];
    const data: PairInfo[] = [];
    for (const s of list as Record<string, unknown>[]) if (typeof s.symbol === 'string' && typeof s.baseAsset === 'string' && typeof s.quoteAsset === 'string' && (!f.base || s.baseAsset === f.base) && (!f.quote || s.quoteAsset === f.quote)) data.push({ venue: this.id, symbol: s.symbol, base: s.baseAsset, quote: s.quoteAsset, status: typeof s.status === 'string' ? s.status : null });
    return { data: data.slice(0, 500) };
  }
}

// ───────── Kraken ─────────
const K_ALIAS: Record<string, string> = { BTC: 'XBT', DOGE: 'XDG' };
const K_BACK: Record<string, string> = { XBT: 'BTC', XDG: 'DOGE' };
export class KrakenSource implements ExchangeSource {
  readonly id = 'kraken';
  readonly name = 'Kraken';
  private readonly http: MarketHttp;
  private readonly base: string;
  constructor(o: ExchangeOptions) { this.http = o.http; this.base = o.baseUrl ?? MARKET_ENDPOINTS.kraken; }
  private sym(p: Pair): string { pairOk(p); return (K_ALIAS[p.base] ?? p.base) + (K_ALIAS[p.quote] ?? p.quote); }
  private async result(path: string, q: Record<string, string | number>): Promise<Record<string, unknown>> {
    const j = obj(await this.http.get(this.base, path, q), 'kraken');
    const errs = Array.isArray(j.error) ? (j.error as unknown[]).map(String) : [];
    if (errs.length) throw new ChainIntelError(/unknown asset pair/i.test(errs.join()) ? 'not_found' : 'upstream_error', `Kraken: ${errs.join('; ').slice(0, 120)}`, { retriable: false });
    return obj(j.result, 'kraken result');
  }
  private first(r: Record<string, unknown>): [string, unknown] {
    const k = Object.keys(r).filter((x) => x !== 'last')[0];
    if (!k) throw bad('empty Kraken result');
    return [k, r[k]];
  }
  async ticker(p: Pair) {
    const [symbol, raw] = this.first(await this.result('/0/public/Ticker', { pair: this.sym(p) }));
    const t = obj(raw, 'ticker');
    const at = (k: string, i: number): string | null => { const a = t[k]; return Array.isArray(a) ? dstr(a[i]) : null; };
    const last = need(at('c', 0), 'last price');
    const open = dstr(t.o);
    const data: ExchangeTicker = { venue: this.id, symbol, base: p.base, quote: p.quote, last, bid: at('b', 0), ask: at('a', 0), open24h: open, high24h: at('h', 1), low24h: at('l', 1), volumeBase24h: at('v', 1), volumeQuote24h: null, changePct24h: changeOf(last, open), changeBasis: open ? 'since-utc-day-open' : null, ts: null };
    return { data, warnings: ['a Kraken não informa horário no ticker; a variação é desde a abertura do dia UTC, não uma janela móvel de 24 h; o volume em moeda de cotação não é informado'] };
  }
  async candles(p: Pair, o: { interval: Interval; limit: number }) {
    const min = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 }[o.interval];
    const r = await this.result('/0/public/OHLC', { pair: this.sym(p), interval: min });
    const [symbol, raw] = this.first(r);
    if (!Array.isArray(raw)) throw bad('invalid OHLC response');
    const cs: Candle[] = [];
    for (const x of raw) if (Array.isArray(x) && typeof x[0] === 'number') { const O = dstr(x[1]), H = dstr(x[2]), L = dstr(x[3]), C = dstr(x[4]), V = dstr(x[6]); if (O && H && L && C && V) cs.push({ t: x[0] * 1000, o: O, h: H, l: L, c: C, v: V }); }
    if (!cs.length) throw bad('no valid candles in response');
    return { data: series(this.id, symbol, o.interval, cs.slice(-o.limit)), warnings: ['a última vela da Kraken pode estar em formação'] };
  }
  async book(p: Pair, o: { depth: number }) {
    const [symbol, raw] = this.first(await this.result('/0/public/Depth', { pair: this.sym(p), count: o.depth }));
    const b = obj(raw, 'depth');
    return { data: { venue: this.id, symbol, bids: levels(b.bids, 'bids'), asks: levels(b.asks, 'asks'), ts: null } as OrderBook, warnings: ['horário do livro não informado pela Kraken; usado o da leitura'] };
  }
  async pairs(f: { base?: string; quote?: string } = {}) {
    const r = await this.result('/0/public/AssetPairs', f.base && f.quote ? { pair: this.sym({ base: f.base, quote: f.quote }) } : {});
    const data: PairInfo[] = [];
    for (const [name, v] of Object.entries(r)) {
      const s = v as Record<string, unknown>;
      const ws = typeof s.wsname === 'string' ? s.wsname.split('/') : null;
      if (!ws || ws.length !== 2) continue;
      const base = K_BACK[ws[0]!] ?? ws[0]!, quote = K_BACK[ws[1]!] ?? ws[1]!;
      if ((f.base && base !== f.base) || (f.quote && quote !== f.quote)) continue;
      data.push({ venue: this.id, symbol: name, base, quote, status: typeof s.status === 'string' ? s.status : null });
    }
    return { data: data.slice(0, 500) };
  }
}

// ───────── OKX ─────────
export class OkxSource implements ExchangeSource {
  readonly id = 'okx';
  readonly name = 'OKX';
  private readonly http: MarketHttp;
  private readonly base: string;
  constructor(o: ExchangeOptions) { this.http = o.http; this.base = o.baseUrl ?? MARKET_ENDPOINTS.okx; }
  private sym(p: Pair): string { pairOk(p); return `${p.base}-${p.quote}`; }
  private async data(path: string, q: Record<string, string | number>): Promise<unknown[]> {
    const j = obj(await this.http.get(this.base, path, q), 'okx');
    if (String(j.code) !== '0') throw new ChainIntelError(/doesn't exist|51001/i.test(String(j.msg) + String(j.code)) ? 'not_found' : 'upstream_error', `OKX: ${String(j.msg ?? 'error').slice(0, 120)}`, { retriable: false });
    if (!Array.isArray(j.data)) throw bad('invalid OKX data');
    return j.data;
  }
  async ticker(p: Pair) {
    const symbol = this.sym(p);
    const t = obj((await this.data('/api/v5/market/ticker', { instId: symbol }))[0], 'ticker');
    const last = need(t.last, 'last price'), open = dstr(t.open24h);
    const data: ExchangeTicker = { venue: this.id, symbol, base: p.base, quote: p.quote, last, bid: dstr(t.bidPx), ask: dstr(t.askPx), open24h: open, high24h: dstr(t.high24h), low24h: dstr(t.low24h), volumeBase24h: dstr(t.vol24h), volumeQuote24h: dstr(t.volCcy24h), changePct24h: changeOf(last, open), changeBasis: open ? 'vs-open24h' : null, ts: iso(t.ts) };
    return { data };
  }
  async candles(p: Pair, o: { interval: Interval; limit: number }) {
    const symbol = this.sym(p);
    const bar = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' }[o.interval];
    const rows = await this.data('/api/v5/market/candles', { instId: symbol, bar, limit: Math.min(o.limit, 300) });
    const cs: Candle[] = [];
    for (const x of rows) if (Array.isArray(x)) { const t = Number(x[0]); const O = dstr(x[1]), H = dstr(x[2]), L = dstr(x[3]), C = dstr(x[4]), V = dstr(x[5]); if (Number.isFinite(t) && O && H && L && C && V) cs.push({ t, o: O, h: H, l: L, c: C, v: V }); }
    if (!cs.length) throw bad('no valid candles in response');
    return { data: series(this.id, symbol, o.interval, cs) };
  }
  async book(p: Pair, o: { depth: number }) {
    const symbol = this.sym(p);
    const b = obj((await this.data('/api/v5/market/books', { instId: symbol, sz: Math.min(o.depth, 400) }))[0], 'books');
    return { data: { venue: this.id, symbol, bids: levels(b.bids, 'bids'), asks: levels(b.asks, 'asks'), ts: iso(b.ts) } as OrderBook };
  }
  async pairs(f: { base?: string; quote?: string } = {}) {
    const rows = await this.data('/api/v5/public/instruments', f.base && f.quote ? { instType: 'SPOT', instId: this.sym({ base: f.base, quote: f.quote }) } : { instType: 'SPOT' });
    const data: PairInfo[] = [];
    for (const r of rows as Record<string, unknown>[]) if (typeof r.instId === 'string' && typeof r.baseCcy === 'string' && typeof r.quoteCcy === 'string' && (!f.base || r.baseCcy === f.base) && (!f.quote || r.quoteCcy === f.quote)) data.push({ venue: this.id, symbol: r.instId, base: r.baseCcy, quote: r.quoteCcy, status: typeof r.state === 'string' ? r.state : null });
    return { data: data.slice(0, 500) };
  }
}
