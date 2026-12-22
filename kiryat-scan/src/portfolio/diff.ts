import { add, fmt, mul, parse, pct, sub, ZERO, type Dec } from '../util/decimal.ts';
import type { HoldingLite, PortfolioSnapshot, SnapshotLite, Variation } from './types.ts';

/** Reduz um snapshot completo ao mínimo necessário para séries, variação e alertas (cabe no localStorage). */
export function toLite(s: PortfolioSnapshot): SnapshotLite {
  const holdings: HoldingLite[] = [];
  for (const e of s.entries) for (const h of e.holdings) holdings.push({ key: h.key, assetKey: h.assetKey, network: h.network, address: h.address, symbol: h.symbol, qty: h.amount.value, priceUsd: h.priceUsd });
  const complete = s.coverage.entriesFailed === 0 && s.coverage.unpriced.length === 0 && s.totals.value !== null && s.entries.every((e) => e.tokens.origin === 'onchain');
  const ok = s.entries.filter((e) => e.wallet.origin === 'onchain' && e.tokens.origin === 'onchain').map((e) => e.key);
  return { t: Date.parse(s.generatedAt), holdings, totalUsd: s.totals.value?.usd ?? null, complete, ok };
}

const val = (h: HoldingLite | undefined): Dec | null => (h && h.priceUsd !== null ? mul(parse(h.qty), parse(h.priceUsd)) : null);

/**
 * Variação entre duas leituras gravadas. Decompõe em efeito-preço (qtd final × Δpreço) e efeito-saldo (Δqtd × preço de referência).
 * O que não pode ser atribuído (posição que passou a ter/perdeu preço) vai em `unattributedUsd`; a soma fecha exatamente.
 */
export function variation(a: SnapshotLite, b: SnapshotLite): Variation {
  const notes: string[] = [];
  const ma = new Map(a.holdings.map((h) => [h.key, h]));
  const mb = new Map(b.holdings.map((h) => [h.key, h]));
  let priceFx: Dec = ZERO, balFx: Dec = ZERO, un: Dec = ZERO, ta: Dec = ZERO, tb: Dec = ZERO;
  for (const k of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(k), y = mb.get(k);
    const va = val(x), vb = val(y);
    if (va) ta = add(ta, va);
    if (vb) tb = add(tb, vb);
    const qa = x ? parse(x.qty) : ZERO, qb = y ? parse(y.qty) : ZERO;
    const d = sub(vb ?? ZERO, va ?? ZERO);
    if (va && vb) {
      const pa = parse(x!.priceUsd!), pb = parse(y!.priceUsd!);
      priceFx = add(priceFx, mul(qb, sub(pb, pa)));
      balFx = add(balFx, mul(sub(qb, qa), pa));
    } else if (vb && qa.n === 0n) balFx = add(balFx, d);
    else if (va && qb.n === 0n) balFx = add(balFx, d);
    else if (va || vb) un = add(un, d);
  }
  const addrs = (s: SnapshotLite) => new Set(s.holdings.map((h) => `${h.network}|${h.address}`));
  const A = addrs(a), B = addrs(b);
  const setChanged = [...A].some((x) => !B.has(x)) || [...B].some((x) => !A.has(x));
  if (setChanged) notes.push('O conjunto de endereços mudou entre as leituras: a variação inclui entrada/saída de endereços, não só mercado.');
  if (!a.complete || !b.complete) notes.push('Alguma leitura estava incompleta (endereço com falha, ativo sem preço ou tokens parciais): o total pode não refletir o patrimônio inteiro.');
  if (un.n !== 0n) notes.push('Parte da variação não pôde ser atribuída (posições que passaram a ter ou perderam preço).');
  const total = (d: Dec) => fmt(d, 2);
  const abs = sub(tb, ta);
  const comparable = !setChanged && a.complete && b.complete && un.n === 0n;
  return {
    from: a.t, to: b.t,
    totalFromUsd: a.totalUsd, totalToUsd: b.totalUsd,
    absoluteUsd: total(abs), pct: pct(abs, ta),
    priceEffectUsd: total(priceFx), balanceEffectUsd: total(balFx), unattributedUsd: total(un),
    comparable, notes,
  };
}

/** Série de totais (somente leituras completas, ordenadas no tempo). */
export function series(list: SnapshotLite[]): { t: number; totalUsd: string }[] {
  return list.filter((s) => s.complete && s.totalUsd !== null).sort((x, y) => x.t - y.t).map((s) => ({ t: s.t, totalUsd: s.totalUsd! }));
}

/** Restringe duas leituras aos endereços lidos com sucesso em AMBAS (evita "novo ativo" falso após uma falha de rede). */
export function comparable(prev: SnapshotLite, curr: SnapshotLite): [SnapshotLite, SnapshotLite] {
  if (!prev.ok || !curr.ok) return [prev, curr];
  const both = new Set(prev.ok.filter((k) => curr.ok!.includes(k)));
  const f = (s: SnapshotLite): SnapshotLite => ({ ...s, holdings: s.holdings.filter((h) => both.has(`${h.network}|${h.address}`)) });
  return [f(prev), f(curr)];
}
