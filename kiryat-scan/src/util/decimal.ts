/** Decimais exatos (BigInt escalado). Sem ponto flutuante em nenhum cálculo de valor. */
export interface Dec { n: bigint; s: number }
const RE = /^-?\d{1,40}(\.\d{1,40})?$/;
export const isDec = (x: unknown): x is string => typeof x === 'string' && RE.test(x);
export function parse(x: string): Dec {
  if (!RE.test(x)) throw new Error('invalid decimal');
  const neg = x.startsWith('-');
  const [i, f = ''] = (neg ? x.slice(1) : x).split('.');
  const n = BigInt(i + f);
  return { n: neg ? -n : n, s: f.length };
}
const up = (a: Dec, s: number): bigint => a.n * 10n ** BigInt(s - a.s);
export const add = (a: Dec, b: Dec): Dec => { const s = Math.max(a.s, b.s); return { n: up(a, s) + up(b, s), s }; };
export const sub = (a: Dec, b: Dec): Dec => { const s = Math.max(a.s, b.s); return { n: up(a, s) - up(b, s), s }; };
export const mul = (a: Dec, b: Dec): Dec => ({ n: a.n * b.n, s: a.s + b.s });
export const cmp = (a: Dec, b: Dec): -1 | 0 | 1 => { const s = Math.max(a.s, b.s); const x = up(a, s), y = up(b, s); return x < y ? -1 : x > y ? 1 : 0; };
export const ZERO: Dec = { n: 0n, s: 0 };
export const isZero = (a: Dec): boolean => a.n === 0n;
/** Texto com `dp` casas (arredondamento meio-afastado-de-zero). */
export function fmt(a: Dec, dp: number): string {
  let n = a.n, s = a.s;
  if (s > dp) { const div = 10n ** BigInt(s - dp); const neg = n < 0n; const abs = neg ? -n : n; const r = (abs + div / 2n) / div; n = neg ? -r : r; s = dp; }
  else if (s < dp) { n *= 10n ** BigInt(dp - s); s = dp; }
  const neg = n < 0n; const t = (neg ? -n : n).toString().padStart(s + 1, '0');
  const body = s === 0 ? t : `${t.slice(0, t.length - s)}.${t.slice(t.length - s)}`;
  return neg && /[1-9]/.test(body) ? `-${body}` : body;
}
/** a/b em % com 2 casas (inteiros); null se b = 0. */
export function pct(a: Dec, b: Dec): number | null {
  const s = Math.max(a.s, b.s); const x = up(a, s), y = up(b, s);
  if (y === 0n) return null;
  const num = x * 10_000n; const neg = (num < 0n) !== (y < 0n);
  const q = (num < 0n ? -num : num) / (y < 0n ? -y : y);
  return (neg ? -Number(q) : Number(q)) / 100;
}
export const sum = (xs: Dec[]): Dec => xs.reduce(add, ZERO);
/** a / b com `dp` casas (truncado); null se b = 0. */
export function div(a: Dec, b: Dec, dp: number): Dec | null {
  if (b.n === 0n) return null;
  const num = a.n * 10n ** BigInt(dp + b.s);
  const den = b.n * 10n ** BigInt(a.s);
  return { n: num / den, s: dp };
}
