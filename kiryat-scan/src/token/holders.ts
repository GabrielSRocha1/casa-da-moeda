import type { Amount } from '../model/amount.ts';
import { amountFromRaw } from '../model/amount.ts';
import type { IndexQuery } from '../indexer/query.ts';
import type { AddressLabel, Concentration, HolderEntry } from './types.ts';

/** Parte do IndexQuery de que a análise precisa (permite índices de teste simples). */
export type IntelIndex = Pick<IndexQuery, 'getTransfers' | 'getToken' | 'coverage'>;

/** Endereços de queima por convenção (não implicam nada além de "ninguém tem a chave conhecida"). */
export const BURN_ADDRESSES: Record<string, string[]> = {
  evm: ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dEaD'],
  tron: ['T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'],
  solana: ['1nc1nerator11111111111111111111111111111111'],
};
export const isBurnAddress = (family: string, address: string | null): boolean => !!address && (BURN_ADDRESSES[family] ?? []).some((a) => a.toLowerCase() === address.toLowerCase());

/** Percentual com 2 casas, por inteiros (sem ponto flutuante no cálculo). */
export const pct = (part: bigint, total: bigint): number | null => (total > 0n ? Number((part * 10_000n) / total) / 100 : null);

export interface RawHolder { address: string; raw: bigint; label?: string | null }

export function buildEntries(rows: RawHolder[], total: bigint | null, decimals: number | null, labelOf: (addr: string) => HolderEntry['label']): HolderEntry[] {
  const sorted = rows.filter((r) => r.raw > 0n).sort((a, b) => (a.raw === b.raw ? a.address.localeCompare(b.address) : a.raw > b.raw ? -1 : 1));
  return sorted.map((r, i) => {
    const l = labelOf(r.address) ?? (r.label ? ({ label: r.label, kind: 'other', source: 'holder-source' } as AddressLabel) : null);
    return { rank: i + 1, address: r.address, balance: amountFromRaw(r.raw, decimals), sharePct: total !== null ? pct(r.raw, total) : null, label: l };
  });
}

export function concentration(entries: HolderEntry[], total: bigint | null, decimals: number | null): Concentration {
  if (total === null || total <= 0n || entries.length === 0) return { top1Pct: null, top5Pct: null, top10Pct: null, top50Pct: null, hhi: null, holdersFor50Pct: null, listedSharePct: null, excludingLabeled: null };
  const raws = entries.map((e) => BigInt(e.balance.raw ?? '0'));
  const sum = (a: bigint[], n: number): bigint => a.slice(0, n).reduce((x, y) => x + y, 0n);
  const p = (a: bigint[], n: number): number | null => (a.length >= 1 ? pct(sum(a, n), total) : null);
  let hhi = 0;
  for (const r of raws) { const s = Number((r * 10_000n) / total) / 100; hhi += s * s; }
  let acc = 0n, n50: number | null = null;
  for (let i = 0; i < raws.length; i++) { acc += raws[i]!; if (acc * 2n > total) { n50 = i + 1; break; } }
  const unl = entries.filter((e) => !e.label || !['burn', 'pool', 'exchange', 'locked', 'treasury'].includes(e.label.kind)).map((e) => BigInt(e.balance.raw ?? '0'));
  const labeledAny = unl.length !== raws.length;
  void decimals;
  return {
    top1Pct: p(raws, 1), top5Pct: p(raws, 5), top10Pct: p(raws, 10), top50Pct: p(raws, 50), hhi: Math.round(hhi), holdersFor50Pct: n50, listedSharePct: pct(sum(raws, raws.length), total),
    excludingLabeled: labeledAny ? { top1Pct: p(unl, 1), top10Pct: p(unl, 10) } : null,
  };
}

export function buckets(entries: HolderEntry[], total: bigint | null): { label: string; holders: number; sharePct: number }[] {
  if (total === null || total <= 0n) return [];
  const defs: [string, number, number][] = [['≥ 10% do supply', 10, Infinity], ['1% a < 10%', 1, 10], ['0,1% a < 1%', 0.1, 1], ['< 0,1%', 0, 0.1]];
  return defs.map(([label, lo, hi]) => {
    const inb = entries.filter((e) => e.sharePct !== null && e.sharePct >= lo && e.sharePct < hi);
    const raw = inb.reduce((a, e) => a + BigInt(e.balance.raw ?? '0'), 0n);
    return { label, holders: inb.length, sharePct: pct(raw, total) ?? 0 };
  });
}

export interface IndexScan {
  balances: Map<string, bigint>;
  records: number;
  truncated: boolean;
  negatives: number;
  window: { from: string; to: string };
  mints: IndexedMove[];
  burns: IndexedMove[];
  recent: IndexedMove[];
  holdersByTokenAccount: boolean;
}
export interface IndexedMove { txHash: string; index: string; from: string | null; to: string | null; raw: string; block: string; time: number | null; kind: 'mint' | 'burn' | 'transfer' }

/** Reconstrói saldos somando as transferências/mints/burns do mint dentro da cobertura do índice próprio. */
export function scanIndex(ix: IntelIndex, mint: string, maxRecords: number): IndexScan | null {
  const cov = ix.coverage();
  if (!cov) return null;
  const recs = ix.getTransfers({ from: cov.startHeight, to: cov.cursor, mint, limit: maxRecords + 1 });
  const truncated = recs.length > maxRecords;
  const use = truncated ? recs.slice(0, maxRecords) : recs;
  const balances = new Map<string, bigint>();
  let byAcc = false;
  const add = (k: string | null, d: bigint): void => { if (k) balances.set(k, (balances.get(k) ?? 0n) + d); };
  const moves: IndexedMove[] = [];
  for (const t of use) {
    if (t.kind === 'native') continue;
    const amt = BigInt(t.amount);
    const f = t.fromOwner ?? t.from, to = t.toOwner ?? t.to;
    if ((t.from && !t.fromOwner) || (t.to && !t.toOwner)) byAcc = true;
    if (t.kind === 'spl-mint') add(to, amt);
    else if (t.kind === 'spl-burn') add(f, -amt);
    else { add(f, -amt); add(to, amt); }
    moves.push({ txHash: t.signature, index: `${t.ix}.${t.inner ?? '-'}`, from: f, to, raw: t.amount, block: t.height, time: t.time, kind: t.kind === 'spl-mint' ? 'mint' : t.kind === 'spl-burn' ? 'burn' : 'transfer' });
  }
  let negatives = 0;
  for (const v of balances.values()) if (v < 0n) negatives++;
  return { balances, records: use.length, truncated, negatives, window: { from: cov.startHeight, to: cov.cursor }, mints: moves.filter((m) => m.kind === 'mint'), burns: moves.filter((m) => m.kind === 'burn'), recent: moves.slice(-100).reverse(), holdersByTokenAccount: byAcc };
}

export const sumAmount = (rows: bigint[], decimals: number | null): Amount => amountFromRaw(rows.reduce((a, b) => a + b, 0n), decimals);
