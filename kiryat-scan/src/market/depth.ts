import { add, cmp, div, fmt, mul, parse, pct, sub, ZERO, type Dec } from '../util/decimal.ts';
import type { BookLevel, OrderBook } from './types.ts';

export interface DepthBand { pct: number; bidQuote: string; askQuote: string; bidLevels: number; askLevels: number }
export interface Impact { side: 'buy' | 'sell'; notionalQuote: string; filled: boolean; avgPrice: string | null; slippagePct: number | null; levelsUsed: number }
export interface DepthMetrics {
  bestBid: string | null; bestAsk: string | null; mid: string | null;
  spreadBps: number | null; crossed: boolean;
  levels: { bids: number; asks: number };
  bands: DepthBand[];
  impact: Impact[];
  /** O livro é um retrato do instante; ordens podem ser canceladas ou executadas a qualquer momento. */
  caveat: string;
}
const BANDS: [number, string, string][] = [[0.5, '0.995', '1.005'], [1, '0.99', '1.01'], [2, '0.98', '1.02']];
const px = (l: BookLevel): Dec => parse(l[0]);
const sz = (l: BookLevel): Dec => parse(l[1]);

export function sortBook(b: OrderBook): { bids: BookLevel[]; asks: BookLevel[] } {
  return { bids: b.bids.slice().sort((x, y) => cmp(px(y), px(x))), asks: b.asks.slice().sort((x, y) => cmp(px(x), px(y))) };
}
/** Compra/venda de um valor em moeda de cotação percorrendo o livro (VWAP e deslizamento vs melhor preço). */
function walk(levels: BookLevel[], notional: Dec): { filled: boolean; base: Dec; spent: Dec; used: number } {
  let left = notional, base = ZERO, spent = ZERO, used = 0;
  for (const l of levels) {
    if (cmp(left, ZERO) <= 0) break;
    const lvl = mul(px(l), sz(l));
    used++;
    if (cmp(lvl, left) <= 0) { base = add(base, sz(l)); spent = add(spent, lvl); left = sub(left, lvl); }
    else { const part = div(left, px(l), 12)!; base = add(base, part); spent = add(spent, left); left = ZERO; }
  }
  return { filled: cmp(left, ZERO) <= 0, base, spent, used };
}
export function depthMetrics(book: OrderBook, notionals: string[] = ['1000', '10000', '100000']): DepthMetrics {
  const { bids, asks } = sortBook(book);
  const bb = bids[0], ba = asks[0];
  const bestBid = bb ? bb[0] : null, bestAsk = ba ? ba[0] : null;
  let mid: Dec | null = null;
  if (bb && ba) mid = div(add(px(bb), px(ba)), parse('2'), 12);
  const crossed = !!(bb && ba && cmp(px(bb), px(ba)) > 0);
  const spreadPct = mid && bb && ba && cmp(mid, ZERO) > 0 ? pct(sub(px(ba), px(bb)), mid) : null;
  const bands: DepthBand[] = mid ? BANDS.map(([p, lo, hi]) => {
    const floor = mul(mid!, parse(lo)), ceil = mul(mid!, parse(hi));
    let bq = ZERO, aq = ZERO, bn = 0, an = 0;
    for (const l of bids) if (cmp(px(l), floor) >= 0) { bq = add(bq, mul(px(l), sz(l))); bn++; }
    for (const l of asks) if (cmp(px(l), ceil) <= 0) { aq = add(aq, mul(px(l), sz(l))); an++; }
    return { pct: p, bidQuote: fmt(bq, 2), askQuote: fmt(aq, 2), bidLevels: bn, askLevels: an };
  }) : [];
  const impact: Impact[] = [];
  if (bb && ba && !crossed) for (const n of notionals) {
    const N = parse(n);
    const buy = walk(asks, N), sell = walk(bids, N);
    const avg = (w: ReturnType<typeof walk>) => (cmp(w.base, ZERO) > 0 ? div(w.spent, w.base, 8) : null);
    const bAvg = avg(buy), sAvg = avg(sell);
    impact.push({ side: 'buy', notionalQuote: n, filled: buy.filled, avgPrice: bAvg ? fmt(bAvg, 8) : null, slippagePct: bAvg ? pct(sub(bAvg, px(ba)), px(ba)) : null, levelsUsed: buy.used });
    impact.push({ side: 'sell', notionalQuote: n, filled: sell.filled, avgPrice: sAvg ? fmt(sAvg, 8) : null, slippagePct: sAvg ? pct(sub(px(bb), sAvg), px(bb)) : null, levelsUsed: sell.used });
  }
  return { bestBid, bestAsk, mid: mid ? fmt(mid, 8) : null, spreadBps: spreadPct === null ? null : Math.round(spreadPct * 100), crossed, levels: { bids: bids.length, asks: asks.length }, bands, impact, caveat: 'Profundidade de livro de ofertas de uma exchange num instante: não prova liquidez disponível em contratos on-chain nem reservas da exchange.' };
}
