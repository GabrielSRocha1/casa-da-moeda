/**
 * Aritmética do motor de preço: tudo em inteiros (BigInt) com 30 casas fixas. Nenhum valor monetário passa por ponto flutuante;
 * `number` só aparece em percentuais já arredondados para exibição.
 */
export const SCALE = 30;
export const ONE = 10n ** BigInt(SCALE);

/** Texto decimal não negativo → inteiro com 30 casas. */
export function toF(s: string): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`not a decimal: ${String(s).slice(0, 40)}`);
  return BigInt(m[1]!) * ONE + BigInt((m[2] ?? '').slice(0, SCALE).padEnd(SCALE, '0'));
}
/** Inteiro com 30 casas → texto com até 12 algarismos significativos (truncado, nunca arredondado para cima). */
export function fmtF(x: bigint): string {
  if (x < 0n) throw new Error('negative value');
  const int = (x / ONE).toString();
  const frac = (x % ONE).toString().padStart(SCALE, '0');
  let keep: number;
  if (int !== '0') keep = Math.max(2, 12 - int.length);
  else { const lead = frac.search(/[1-9]/); keep = lead < 0 ? 0 : Math.min(SCALE, lead + 12); }
  const f = frac.slice(0, keep).replace(/0+$/, '');
  return f ? `${int}.${f}` : int;
}
export const mulF = (a: bigint, b: bigint): bigint => (a * b) / ONE;
export const divF = (a: bigint, b: bigint): bigint | null => (b === 0n ? null : (a * ONE) / b);
/** (a − b) / b em %, com 4 casas. null se b = 0. */
export function pctDiff(a: bigint, b: bigint): number | null {
  if (b === 0n) return null;
  return Number(((a - b) * 100_0000n) / b) / 10_000;
}
export function medianF(xs: bigint[]): bigint {
  const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2n;
}
const pow10 = (n: number): bigint => 10n ** BigInt(n);
/** Quantidade em unidades mínimas → valor com 30 casas. */
export const rawToF = (raw: bigint, decimals: number): bigint => (raw * ONE) / pow10(decimals);
/** Valor com 30 casas → unidades mínimas (arredonda para baixo). */
export const fToRaw = (x: bigint, decimals: number): bigint => (x * pow10(decimals)) / ONE;

/** Preço à vista de um pool de produto constante: unidades do outro ativo por 1 token, já com os decimais de cada mint. */
export function spotPrice(tokenRaw: bigint, tokenDec: number, counterRaw: bigint, counterDec: number): bigint | null {
  if (tokenRaw <= 0n || counterRaw <= 0n) return null;
  return (counterRaw * pow10(tokenDec) * ONE) / (tokenRaw * pow10(counterDec));
}
const BPS = 10_000n;
/** Compra em x·y=k: entra `counterIn` do outro ativo (taxa descontada da entrada), saem tokens. Devolve o impacto sobre o preço à vista, em %. */
export function buyImpactPct(tokenRaw: bigint, counterRaw: bigint, counterIn: bigint, feeBps: number): number | null {
  if (counterIn <= 0n || tokenRaw <= 0n || counterRaw <= 0n) return null;
  const net = (counterIn * (BPS - BigInt(feeBps))) / BPS;
  const out = (tokenRaw * net) / (counterRaw + net);
  if (out <= 0n) return null;
  // preço efetivo = counterIn/out; à vista = counterRaw/tokenRaw
  return Number(((counterIn * tokenRaw - out * counterRaw) * 100_0000n) / (out * counterRaw)) / 10_000;
}
/** Venda em x·y=k: entram `tokenIn` tokens, sai o outro ativo. Impacto (quanto pior que o preço à vista), em %. */
export function sellImpactPct(tokenRaw: bigint, counterRaw: bigint, tokenIn: bigint, feeBps: number): number | null {
  if (tokenIn <= 0n || tokenRaw <= 0n || counterRaw <= 0n) return null;
  const net = (tokenIn * (BPS - BigInt(feeBps))) / BPS;
  const out = (counterRaw * net) / (tokenRaw + net);
  return Number(((tokenIn * counterRaw - out * tokenRaw) * 100_0000n) / (tokenIn * counterRaw)) / 10_000;
}

export interface TwapPoint { at: number; price: bigint }
export interface Twap { value: bigint | null; windowMs: number; coveredMs: number; points: number; sufficient: boolean }
/**
 * Média ponderada pelo tempo. Cada leitura vale até a seguinte (a última vale até `now`). Só é "suficiente" quando as
 * leituras cobrem ao menos `minCoverage` da janela: sem histórico, não há TWAP.
 */
export function twap(points: TwapPoint[], now: number, windowMs: number, minCoverage: number): Twap {
  const pts = points.filter((p) => p.at <= now).sort((a, b) => a.at - b.at);
  const start = now - windowMs;
  if (!pts.length) return { value: null, windowMs, coveredMs: 0, points: 0, sufficient: false };
  const from = Math.max(start, pts[0]!.at);
  const coveredMs = now - from;
  let acc = 0n, used = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = Math.max(pts[i]!.at, from), b = i + 1 < pts.length ? Math.max(pts[i + 1]!.at, from) : now;
    if (b <= a) continue;
    acc += pts[i]!.price * BigInt(b - a);
    used++;
  }
  const sufficient = coveredMs > 0 && coveredMs >= windowMs * minCoverage;
  return { value: coveredMs > 0 ? acc / BigInt(coveredMs) : null, windowMs, coveredMs, points: used, sufficient };
}
