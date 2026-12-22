import { cmp, isDec, parse, pct, sub } from '../util/decimal.ts';
import type { Check } from './types.ts';

export interface PriceSample { t: number; pair: string; source: string; price: string }
export type MarketAlertKind = 'change' | 'threshold' | 'divergence' | 'anomaly';
export interface MarketAlertRule {
  id: string; name?: string; enabled?: boolean; kind: MarketAlertKind;
  /** "BTC/USDT" */
  pair: string;
  /** exchange (ex.: binance) ou "*" = referência validada (mediana). Padrão "*". */
  source?: string;
  /** change: variação mínima em % na janela · divergence: spread mínimo entre fontes em % */
  pct?: number;
  windowSec?: number;
  direction?: 'up' | 'down' | 'any';
  /** threshold */
  op?: 'above' | 'below';
  price?: string;
}
export interface MarketAlertEvent { id: string; ruleId: string; ruleName: string | null; kind: MarketAlertKind; pair: string; source: string; at: string; severity: 'info' | 'attention'; message: string; evidence: Record<string, string | number | null>; note: string }
export interface PairValidation { pair: string; spreadAcrossPct: number | null; status: string; checks: Check[] }
export const MARKET_ALERT_NOTE = 'Alerta calculado a partir de leituras periódicas de preços de fontes públicas; pode atrasar e não indica oportunidade de negociação nem liquidez disponível.';
const KINDS = new Set(['change', 'threshold', 'divergence', 'anomaly']);

export function validateMarketRule(r: unknown): MarketAlertRule {
  const x = r as Partial<MarketAlertRule> | null;
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^[\w-]{1,64}$/.test(x.id) || !KINDS.has(x.kind as string) || typeof x.pair !== 'string' || !/^[A-Z0-9]{2,12}\/[A-Z0-9]{2,12}$/.test(x.pair)) throw new Error('invalid market alert rule');
  if (x.source !== undefined && !/^[a-z0-9*-]{1,30}$/.test(x.source)) throw new Error('invalid source');
  if ((x.kind === 'change' || x.kind === 'divergence') && !(typeof x.pct === 'number' && x.pct > 0 && x.pct <= 1000)) throw new Error('rule needs pct');
  if (x.windowSec !== undefined && !(Number.isInteger(x.windowSec) && x.windowSec >= 30 && x.windowSec <= 7 * 86400)) throw new Error('invalid window');
  if (x.kind === 'threshold' && (!x.price || !isDec(x.price) || (x.op !== 'above' && x.op !== 'below'))) throw new Error('threshold rule needs op and price');
  if (x.direction !== undefined && !['up', 'down', 'any'].includes(x.direction)) throw new Error('invalid direction');
  return x as MarketAlertRule;
}

export interface MarketEvalInput { rules: MarketAlertRule[]; samples: PriceSample[]; validations?: PairValidation[]; now: number }
export function evaluateMarketAlerts(i: MarketEvalInput): MarketAlertEvent[] {
  const out: MarketAlertEvent[] = [];
  const at = new Date(i.now).toISOString();
  for (const r of i.rules) {
    if (r.enabled === false) continue;
    const src = r.source ?? '*';
    const base = { ruleId: r.id, ruleName: r.name ?? null, kind: r.kind, pair: r.pair, source: src, at, note: MARKET_ALERT_NOTE };
    const ss = i.samples.filter((s) => s.pair === r.pair && s.source === src).sort((a, b) => a.t - b.t);
    const L = ss[ss.length - 1];
    if (r.kind === 'change' && L && r.pct) {
      const win = (r.windowSec ?? 3600) * 1000;
      const B = ss.find((s) => s.t >= L.t - win);
      if (!B || B === L || L.t - B.t < win / 2) continue;
      const ch = pct(sub(parse(L.price), parse(B.price)), parse(B.price));
      const dir = r.direction ?? 'any';
      if (ch === null || Math.abs(ch) < r.pct || (dir === 'up' && ch < 0) || (dir === 'down' && ch > 0)) continue;
      out.push({ ...base, id: `${r.id}|${ch > 0 ? 'up' : 'down'}|${Math.floor(L.t / win)}`, severity: 'attention', message: `${r.pair} (${src === '*' ? 'referência' : src}) ${ch > 0 ? 'subiu' : 'caiu'} ${Math.abs(ch).toFixed(2)}% em ${Math.round((L.t - B.t) / 60000)} min (${B.price} → ${L.price})`, evidence: { changePct: ch, from: B.price, to: L.price, windowSec: r.windowSec ?? 3600 } });
    } else if (r.kind === 'threshold' && L && r.price && r.op && ss.length >= 2) {
      const P = ss[ss.length - 2]!, th = parse(r.price);
      const hit = r.op === 'above' ? cmp(parse(P.price), th) <= 0 && cmp(parse(L.price), th) > 0 : cmp(parse(P.price), th) >= 0 && cmp(parse(L.price), th) < 0;
      if (hit) out.push({ ...base, id: `${r.id}|${r.op}|${L.t}`, severity: 'attention', message: `${r.pair} (${src === '*' ? 'referência' : src}) cruzou ${r.op === 'above' ? 'acima' : 'abaixo'} de ${r.price}: agora ${L.price}`, evidence: { price: L.price, previous: P.price, threshold: r.price } });
    } else if (r.kind === 'divergence' && r.pct) {
      const v = i.validations?.find((x) => x.pair === r.pair);
      if (v && v.spreadAcrossPct !== null && v.spreadAcrossPct >= r.pct) out.push({ ...base, id: `${r.id}|${Math.floor(i.now / 300_000)}`, source: '*', severity: 'attention', message: `${r.pair}: fontes divergem ${v.spreadAcrossPct.toFixed(2)}% entre si (limite ${r.pct}%)`, evidence: { spreadAcrossPct: v.spreadAcrossPct, status: v.status } });
    } else if (r.kind === 'anomaly') {
      const v = i.validations?.find((x) => x.pair === r.pair);
      for (const c of v?.checks ?? []) if (c.severity !== 'info' && (src === '*' || c.source === src)) out.push({ ...base, id: `${r.id}|${c.source}|${c.flag}|${Math.floor(i.now / 300_000)}`, source: c.source, severity: c.severity === 'critical' ? 'attention' : 'info', message: `${r.pair} · ${c.source}: ${c.detail}`, evidence: { flag: c.flag, severity: c.severity } });
    }
  }
  return out;
}
