import { add, cmp, fmt, isDec, parse, ZERO } from '../util/decimal.ts';
import { comparable, variation } from './diff.ts';
import type { AlertEvent, AlertRule, Movement, SnapshotLite } from './types.ts';

export const ALERT_NOTE = 'Alerta gerado a partir de leituras pontuais via RPC; pode chegar com atraso e não substitui monitoramento em tempo real. Movimentações recebidas de terceiros desconhecidos (ex.: tokens não solicitados) podem ser golpes: não interaja com contratos que você não reconhece.';
const KINDS = new Set(['movement', 'balance', 'new-asset', 'value-change']);

export function validateRule(r: unknown): AlertRule {
  const x = r as Partial<AlertRule> | null;
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^[\w-]{1,64}$/.test(x.id) || !KINDS.has(x.kind as string)) throw new Error('invalid alert rule');
  if (x.threshold !== undefined && !isDec(x.threshold)) throw new Error('invalid threshold');
  if (x.kind === 'balance' && (!x.threshold || (x.op !== 'below' && x.op !== 'above') || !x.asset)) throw new Error('balance rule needs asset, op and threshold');
  if (x.kind === 'value-change' && !(typeof x.pct === 'number' && x.pct > 0 && x.pct <= 1000)) throw new Error('value-change rule needs pct');
  if (x.direction !== undefined && !['in', 'out', 'any'].includes(x.direction)) throw new Error('invalid direction');
  return x as AlertRule;
}

export interface EvalInput {
  rules: AlertRule[];
  prev: SnapshotLite | null;
  curr: SnapshotLite;
  movements: Movement[];
  labels?: Record<string, string | null | undefined>;
}
const scope = (r: AlertRule, network: string, address: string): boolean => (!r.network || r.network === network) && (!r.address || r.address === address);
const qtyOf = (s: SnapshotLite, network: string, address: string, asset: string): string => {
  let t = ZERO;
  for (const h of s.holdings) if (h.network === network && h.address === address && h.assetKey === asset) t = add(t, parse(h.qty));
  return fmt(t, t.s);
};

/** Avalia regras de forma pura e determinística. Quem chama deduplica por `id` (e faz a linha de base na primeira leitura). */
export function evaluate(i: EvalInput): AlertEvent[] {
  const out: AlertEvent[] = [];
  const [prevC, currC] = i.prev ? comparable(i.prev, i.curr) : [null, i.curr];
  const at = new Date(i.curr.t).toISOString();
  const label = (n: string, a: string) => i.labels?.[`${n}|${a}`] ?? null;
  for (const r of i.rules) {
    if (r.enabled === false) continue;
    const base = { ruleId: r.id, ruleName: r.name ?? null, kind: r.kind, at, note: ALERT_NOTE };
    if (r.kind === 'movement') {
      for (const m of i.movements) {
        if (!scope(r, m.network, m.address)) continue;
        const dir = r.direction ?? 'any';
        if (dir !== 'any' && m.direction !== dir && !(m.direction === 'self')) continue;
        if (r.asset && r.asset !== `${m.network}|${m.assetId ?? 'native'}`) continue;
        if (r.threshold && isDec(m.amount) && cmp(parse(m.amount), parse(r.threshold)) < 0) continue;
        out.push({ ...base, id: `${r.id}|${m.network}|${m.address}|${m.txHash}|${m.index}`, network: m.network, address: m.address, label: label(m.network, m.address), severity: m.direction === 'out' ? 'attention' : 'info', message: `${m.direction === 'in' ? 'Entrada' : m.direction === 'out' ? 'Saída' : 'Movimento interno'} de ${m.amount} ${m.symbol ?? 'token sem símbolo'}${m.counterparty && m.direction !== 'self' ? ` ${m.direction === 'in' ? 'de' : 'para'} ${m.counterparty}` : ''}`, evidence: { txHash: m.txHash, block: m.block, time: m.time, amount: m.amount, asset: m.assetId ?? 'native' } });
      }
    } else if (r.kind === 'balance' && prevC && r.asset && r.threshold) {
      const keys = new Set([...currC.holdings, ...prevC.holdings].filter((h) => scope(r, h.network, h.address) && h.assetKey === r.asset).map((h) => `${h.network}|${h.address}`));
      for (const k of keys) {
        const [n, a] = k.split('|') as [string, string];
        const q0 = qtyOf(prevC, n, a, r.asset), q1 = qtyOf(currC, n, a, r.asset);
        const th = parse(r.threshold);
        const hit = (q: string) => (r.op === 'below' ? cmp(parse(q), th) < 0 : cmp(parse(q), th) > 0);
        if (!hit(q0) && hit(q1)) out.push({ ...base, id: `${r.id}|${n}|${a}|${r.op}|${currC.t}`, network: n, address: a, label: label(n, a), severity: 'attention', message: `Saldo ${r.op === 'below' ? 'abaixo' : 'acima'} de ${r.threshold}: agora ${q1} (antes ${q0})`, evidence: { before: q0, after: q1, threshold: r.threshold, asset: r.asset } });
      }
    } else if (r.kind === 'new-asset' && prevC) {
      const before = new Set(prevC.holdings.filter((h) => cmp(parse(h.qty), ZERO) > 0).map((h) => h.key));
      for (const h of currC.holdings) {
        if (!scope(r, h.network, h.address) || before.has(h.key) || cmp(parse(h.qty), ZERO) <= 0) continue;
        out.push({ ...base, id: `${r.id}|${h.key}`, network: h.network, address: h.address, label: label(h.network, h.address), severity: 'attention', message: `Novo ativo no endereço: ${h.symbol ?? 'token sem símbolo'} (${h.qty})`, evidence: { asset: h.assetKey, qty: h.qty } });
      }
    } else if (r.kind === 'value-change' && prevC && r.pct) {
      const v = variation(prevC, currC);
      if (v.comparable && v.pct !== null && Math.abs(v.pct) >= r.pct) out.push({ ...base, id: `${r.id}|${currC.t}`, network: r.network ?? '*', address: r.address ?? '*', label: null, severity: 'attention', message: `Patrimônio estimado variou ${v.pct.toFixed(2)}% (${v.absoluteUsd} USD): preço ${v.priceEffectUsd}, saldo ${v.balanceEffectUsd}`, evidence: { pct: v.pct, absoluteUsd: v.absoluteUsd, priceEffectUsd: v.priceEffectUsd, balanceEffectUsd: v.balanceEffectUsd } });
    }
  }
  return out;
}
