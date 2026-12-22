import type { Amount } from '../model/amount.ts';
import type { PricePoint } from './types.ts';

const DEC = /^\d{1,30}(\.\d{1,30})?$/;
export const isDecimal = (s: unknown): s is string => typeof s === 'string' && DEC.test(s);

const parts = (s: string): { n: bigint; scale: number } => { const [i, f = ''] = s.split('.'); return { n: BigInt(i + f), scale: f.length }; };

/** a × b exato (decimais em texto), arredondado para `dp` casas (padrão 2). */
export function mulDecimal(a: string, b: string, dp = 2): string {
  const x = parts(a), y = parts(b);
  let n = x.n * y.n;
  let scale = x.scale + y.scale;
  if (scale > dp) { const div = 10n ** BigInt(scale - dp); n = (n + div / 2n) / div; scale = dp; }
  else if (scale < dp) { n *= 10n ** BigInt(dp - scale); scale = dp; }
  const s = n.toString().padStart(scale + 1, '0');
  return scale === 0 ? s : `${s.slice(0, s.length - scale)}.${s.slice(s.length - scale)}`;
}

/** Quantidade × preço (USD) → texto com 2 casas; nunca ponto flutuante. */
export const valueUsd = (amount: Amount, price: string, dp = 2): string | null => (isDecimal(amount.value) && isDecimal(price) ? mulDecimal(amount.value, price, dp) : null);

export function summarizeHistory(points: PricePoint[]): { points: PricePoint[]; changePct: number | null; min: string | null; max: string | null } {
  const seen = new Set<number>();
  const clean = points.filter((p) => Number.isFinite(p.t) && p.t > 0 && isDecimal(p.usd) && Number(p.usd) > 0 && !seen.has(p.t) && seen.add(p.t)).sort((a, b) => a.t - b.t).slice(-1000);
  if (clean.length === 0) return { points: [], changePct: null, min: null, max: null };
  const first = Number(clean[0]!.usd), last = Number(clean.at(-1)!.usd);
  let min = clean[0]!, max = clean[0]!;
  for (const p of clean) { if (Number(p.usd) < Number(min.usd)) min = p; if (Number(p.usd) > Number(max.usd)) max = p; }
  return { points: clean, changePct: clean.length > 1 ? Math.round(((last - first) / first) * 10_000) / 100 : null, min: min.usd, max: max.usd };
}
