import { cmp, div, fmt, parse, pct, sub, ZERO, type Dec } from '../util/decimal.ts';
import type { Check, ExchangeTicker, Observation, ValidationReport } from './types.ts';

export interface ValidateOptions { now: number; maxAgeMs?: number; outlierPct?: number; minSources?: number }
const median = (xs: Dec[]): Dec => {
  const s = xs.slice().sort((a, b) => cmp(a, b));
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : div({ n: s[m - 1]!.n * 10n ** BigInt(Math.max(0, s[m]!.s - s[m - 1]!.s)) + s[m]!.n * 10n ** BigInt(Math.max(0, s[m - 1]!.s - s[m]!.s)), s: Math.max(s[m - 1]!.s, s[m]!.s) }, parse('2'), 12)!;
};
const USD_LIKE = new Set(['USD', 'USDT', 'USDC', 'DAI', 'FDUSD', 'USDE', 'TUSD']);

/** Checagens de um único ticker de exchange (livro cruzado, spread, faixa do dia, volume, horário). */
export function tickerChecks(t: ExchangeTicker, o: { now: number; maxAgeMs?: number; maxSpreadPct?: number }): Check[] {
  const out: Check[] = [];
  const s = `${t.venue}`;
  const last = parse(t.last);
  if (cmp(last, ZERO) <= 0) out.push({ source: s, flag: 'invalid-price', severity: 'critical', detail: 'preço não positivo' });
  if (t.bid && t.ask) {
    const b = parse(t.bid), a = parse(t.ask);
    if (cmp(b, a) > 0) out.push({ source: s, flag: 'crossed-book', severity: 'critical', detail: `bid ${t.bid} acima do ask ${t.ask}` });
    else if (cmp(b, ZERO) > 0) {
      const mid = div({ n: b.n * 10n ** BigInt(Math.max(0, a.s - b.s)) + a.n * 10n ** BigInt(Math.max(0, b.s - a.s)), s: Math.max(a.s, b.s) }, parse('2'), 12)!;
      const sp = pct(sub(a, b), mid);
      if (sp !== null && sp > (o.maxSpreadPct ?? 1)) out.push({ source: s, flag: 'wide-spread', severity: 'warning', detail: `spread de ${sp.toFixed(2)}% entre bid e ask` });
    }
  }
  if (t.high24h && t.low24h) {
    const hi = parse(t.high24h), lo = parse(t.low24h);
    const tol = parse('1.001'), tolLo = parse('0.999');
    const mul = (a: Dec, b: Dec): Dec => ({ n: a.n * b.n, s: a.s + b.s });
    if (cmp(last, mul(hi, tol)) > 0 || cmp(last, mul(lo, tolLo)) < 0) out.push({ source: s, flag: 'outside-day-range', severity: 'warning', detail: `último preço ${t.last} fora da faixa do dia (${t.low24h}–${t.high24h})` });
  }
  if (t.volumeBase24h && cmp(parse(t.volumeBase24h), ZERO) === 0) out.push({ source: s, flag: 'zero-volume', severity: 'warning', detail: 'volume 24h zero: preço pouco confiável' });
  if (!t.ts) out.push({ source: s, flag: 'no-timestamp', severity: 'info', detail: 'a fonte não informa horário; usado o da leitura' });
  else if (o.now - Date.parse(t.ts) > (o.maxAgeMs ?? 60_000)) out.push({ source: s, flag: 'stale', severity: 'warning', detail: `dado com ${Math.round((o.now - Date.parse(t.ts)) / 1000)} s de idade` });
  return out;
}

/** Validação cruzada entre fontes: mediana como referência, exclusão de inválidos/antigos, outliers por desvio percentual. */
export function validatePrices(obs: Observation[], o: ValidateOptions): ValidationReport {
  const maxAge = o.maxAgeMs ?? 60_000, thr = o.outlierPct ?? 1, minSources = o.minSources ?? 2;
  const checks: Check[] = [];
  const excluded: { source: string; reason: string }[] = [];
  const ok: { src: string; p: Dec; quote: string }[] = [];
  for (const x of obs) {
    let p: Dec;
    try { p = parse(x.price); } catch { excluded.push({ source: x.source, reason: 'preço inválido' }); checks.push({ source: x.source, flag: 'invalid-price', severity: 'critical', detail: 'preço não numérico' }); continue; }
    if (cmp(p, ZERO) <= 0) { excluded.push({ source: x.source, reason: 'preço não positivo' }); checks.push({ source: x.source, flag: 'invalid-price', severity: 'critical', detail: 'preço não positivo' }); continue; }
    const age = o.now - (x.ts ?? x.fetchedAt);
    if (age > maxAge) { excluded.push({ source: x.source, reason: 'dado antigo' }); checks.push({ source: x.source, flag: 'stale', severity: 'warning', detail: `dado com ${Math.round(age / 1000)} s de idade (limite ${Math.round(maxAge / 1000)} s)` }); continue; }
    ok.push({ src: x.source, p, quote: x.quote });
  }
  const quotes = new Set(ok.map((x) => x.quote));
  const basisBase = `Mediana de ${ok.length} fonte(s) com dado recente e válido; desvio máximo aceito ${thr}%. A mediana é uma referência de comparação, não o preço "verdadeiro".`;
  if (quotes.size > 1) checks.push({ source: '*', flag: 'quote-asset-differs', severity: 'info', detail: `moedas de cotação diferentes (${[...quotes].join(', ')}): ${[...quotes].every((q) => USD_LIKE.has(q)) ? 'todas "dólar-like", mas stablecoins podem se desviar do dólar' : 'a comparação direta pode não fazer sentido'}` });
  if (ok.length < minSources) return { status: ok.length === 0 && checks.some((c) => c.severity === 'critical') ? 'suspect' : 'insufficient', reference: ok.length ? fmt(ok[0]!.p, 12) : null, used: ok.map((x) => x.src), excluded, spreadAcrossPct: null, checks, basis: `Fontes válidas insuficientes (${ok.length} de ${minSources} necessárias) para validar o preço.` };
  const med = median(ok.map((x) => x.p));
  const devs = ok.map((x) => ({ x, dev: Math.abs(pct(sub(x.p, med), med) ?? 0) }));
  const out = devs.filter((d) => d.dev > thr);
  const lo = ok.reduce((a, b) => (cmp(b.p, a.p) < 0 ? b : a)), hi = ok.reduce((a, b) => (cmp(b.p, a.p) > 0 ? b : a));
  const spread = pct(sub(hi.p, lo.p), med);
  const twoOnly = ok.length === 2;
  for (const d of out) checks.push({ source: d.x.src, flag: 'outlier', severity: twoOnly ? 'warning' : 'critical', detail: `${d.dev.toFixed(2)}% de desvio da mediana (${fmt(med, 8)})${twoOnly ? '; com apenas 2 fontes não é possível dizer qual diverge' : ''}` });
  const used = twoOnly ? ok : ok.filter((x) => !out.some((d) => d.x === x));
  for (const d of out) if (!twoOnly) excluded.push({ source: d.x.src, reason: 'outlier' });
  const hasCritical = checks.some((c) => c.severity === 'critical' && c.flag !== 'outlier');
  const status = hasCritical ? 'suspect' : out.length ? 'divergent' : 'consistent';
  return { status, reference: fmt(med, 8), used: used.map((x) => x.src), excluded, spreadAcrossPct: spread, checks, basis: basisBase };
}

/** Detector de saltos entre leituras consecutivas da mesma fonte. */
export class JumpDetector {
  private readonly last = new Map<string, { p: string; t: number }>();
  private readonly o: { jumpPct: number; windowMs: number };
  constructor(o: { jumpPct?: number; windowMs?: number } = {}) { this.o = { jumpPct: 5, windowMs: 10 * 60_000, ...o }; }
  check(key: string, price: string, t: number): Check | null {
    const prev = this.last.get(key);
    this.last.set(key, { p: price, t });
    if (this.last.size > 2000) this.last.delete(this.last.keys().next().value as string);
    if (!prev || t - prev.t > this.o.windowMs || t < prev.t) return null;
    const ch = pct(sub(parse(price), parse(prev.p)), parse(prev.p));
    return ch !== null && Math.abs(ch) > this.o.jumpPct ? { source: key.split('|')[0]!, flag: 'jump', severity: 'warning', detail: `salto de ${ch.toFixed(2)}% em ${Math.round((t - prev.t) / 1000)} s (${prev.p} → ${price})` } : null;
  }
}
