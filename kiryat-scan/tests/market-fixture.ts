import { FakeTransport, type Req, type Reply } from './helpers.ts';
import { MarketHttp } from '../src/market/http.ts';
import { BinanceSource, KrakenSource, OkxSource } from '../src/market/exchanges.ts';
import { JupiterSource } from '../src/market/jupiter.ts';
import { CoinGeckoSource } from '../src/market/independent.ts';
import { MarketService } from '../src/market/service.ts';

export const NOW = Date.parse('2026-12-14T21:00:00Z');
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLM = 'So11111111111111111111111111111111111111112';
export const prices = { binance: '97000.10', kraken: '97010.50', okx: '96995.00', gecko: 97005 };

export interface Fx { binance?: string; kraken?: string; okx?: string; gecko?: number; down?: Set<string> }
export function handler(fx: Fx = {}): (r: Req) => Reply {
  const p = { ...prices, ...fx };
  const down = fx.down ?? new Set<string>();
  const bk = (mid: number, n = 20) => ({ bids: Array.from({ length: n }, (_, i) => [String(mid - 1 - i), '0.5']), asks: Array.from({ length: n }, (_, i) => [String(mid + 1 + i), '0.5']) });
  return (r) => {
    const q = r.url.searchParams;
    const h = r.url.host;
    if (h === 'api.binance.com') {
      if (down.has('binance')) return { status: 503, json: {} };
      if (r.path === '/api/v3/ticker/24hr') { if (q.get('symbol') === 'NOPEUSDT') return { status: 400, json: { code: -1121, msg: 'Invalid symbol.' } }; return { json: { symbol: 'BTCUSDT', lastPrice: p.binance, openPrice: '95000.00', highPrice: '98000.00', lowPrice: '94500.00', volume: '1200.5', quoteVolume: '115000000', bidPrice: '97000.00', askPrice: '97000.20', priceChangePercent: '2.105', closeTime: NOW - 1000 } }; }
      if (r.path === '/api/v3/klines') return { json: [[NOW - 7200000, '95000', '96000', '94900', '95500', '10'], [NOW - 3600000, '95500', '97100', '95400', '97000', '12'], [NOW, '97000', '97200', '96900', '97100', '3']] };
      if (r.path === '/api/v3/depth') return { json: bk(97000, 30) };
      if (r.path === '/api/v3/exchangeInfo') return { json: { symbols: [{ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING' }, { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', status: 'TRADING' }] } };
    }
    if (h === 'api.kraken.com') {
      if (down.has('kraken')) return { status: 503, json: {} };
      if (r.path === '/0/public/Ticker') { if (q.get('pair') !== 'XBTUSDT') return { json: { error: ['EQuery:Unknown asset pair'] } }; return { json: { error: [], result: { XBTUSDT: { a: [p.kraken, '1', '1.000'], b: [String(Number(p.kraken) - 0.5), '1', '1.000'], c: [p.kraken, '0.1'], v: ['500', '900'], h: ['97500', '98000'], l: ['94600', '94500'], o: '95100' } } } }; }
      if (r.path === '/0/public/OHLC') return { json: { error: [], result: { XBTUSDT: [[Math.floor((NOW - 3600000) / 1000), '95500', '97100', '95400', '97000', '96000', '12', 100], [Math.floor(NOW / 1000), '97000', '97200', '96900', '97100', '97000', '3', 20]], last: 1 } } };
      if (r.path === '/0/public/Depth') return { json: { error: [], result: { XBTUSDT: { asks: Array.from({ length: 10 }, (_, i) => [String(Number(p.kraken) + 1 + i), '0.4', 1]), bids: Array.from({ length: 10 }, (_, i) => [String(Number(p.kraken) - 1 - i), '0.4', 1]) } } } };
      if (r.path === '/0/public/AssetPairs') return { json: { error: [], result: { XBTUSDT: { wsname: 'XBT/USDT', status: 'online' }, XETHZUSD: { wsname: 'ETH/USD', status: 'online' } } } };
    }
    if (h === 'www.okx.com') {
      if (down.has('okx')) return { status: 503, json: {} };
      if (r.path === '/api/v5/market/ticker') return { json: { code: '0', data: [{ instId: 'BTC-USDT', last: p.okx, open24h: '95050', high24h: '98000', low24h: '94600', bidPx: '96994', askPx: '96996', vol24h: '3000', volCcy24h: '290000000', ts: String(NOW - 500) }] } };
      if (r.path === '/api/v5/market/candles') return { json: { code: '0', data: [[String(NOW), '97000', '97200', '96900', '97100', '3'], [String(NOW - 3600000), '95500', '97100', '95400', '97000', '12']] } };
      if (r.path === '/api/v5/market/books') return { json: { code: '0', data: [{ ...bk(96995, 20), ts: String(NOW - 200) }] } };
      if (r.path === '/api/v5/public/instruments') return { json: { code: '0', data: [{ instId: 'BTC-USDT', baseCcy: 'BTC', quoteCcy: 'USDT', state: 'live' }] } };
    }
    if (h === 'lite-api.jup.ag' && r.path.endsWith('/quote')) {
      if (down.has('jupiter')) return { status: 500, json: {} };
      const amount = q.get('amount')!;
      return { json: { inputMint: q.get('inputMint'), outputMint: q.get('outputMint'), inAmount: amount, outAmount: '150250000', otherAmountThreshold: '149498750', slippageBps: Number(q.get('slippageBps')), priceImpactPct: '0.0012', contextSlot: 123456, routePlan: [{ percent: 70, swapInfo: { ammKey: 'AmmA1111111111111111111111111111111111111111', label: 'Orca', inputMint: q.get('inputMint'), outputMint: q.get('outputMint'), inAmount: '700000000', outAmount: '105100000', feeAmount: '100', feeMint: q.get('inputMint') } }, { percent: 30, swapInfo: { ammKey: 'AmmB1111111111111111111111111111111111111111', label: 'Raydium', inputMint: q.get('inputMint'), outputMint: q.get('outputMint'), inAmount: '300000000', outAmount: '45150000', feeAmount: '50', feeMint: q.get('inputMint') } }] } };
    }
    if (h === 'api.coingecko.com' && r.path.endsWith('/simple/price')) {
      if (down.has('coingecko')) return { status: 429, json: {} };
      return { json: { bitcoin: { usd: p.gecko, last_updated_at: Math.floor((NOW - 30000) / 1000), usd_24h_change: 1.9 } } };
    }
    return undefined;
  };
}
export function build(fx: Fx = {}, extra: { now?: () => number } = {}) {
  const t = new FakeTransport(handler(fx));
  const http = new MarketHttp({ transport: t });
  const svc = new MarketService({ exchanges: [new BinanceSource({ http }), new KrakenSource({ http }), new OkxSource({ http })], aggregator: new JupiterSource({ http }), reference: new CoinGeckoSource({ http }), now: extra.now ?? (() => NOW), cacheMs: 0 });
  return { t, http, svc };
}
