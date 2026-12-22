import type { Batch, BlockRecord, Derived, IndexStore } from './types.ts';

export const pad = (h: string | bigint): string => String(h).padStart(16, '0');
export const pad6 = (n: number): string => String(n).padStart(6, '0');

/** Chaves gravadas por uma altura que NÃO começam pela altura (índices secundários), para desfazer exatamente o que foi escrito. */
interface HeightIdx { acct: string[]; tok: string[]; txi: string[]; x?: [string, string][] }
/** Coleções cuja chave começa por `pad(altura):`. */
const BY_HEIGHT = ['txs', 'transfers', 'events', 'bal', 'mintEvents', 'swaps', 'liquidity'] as const;

/** Remove tudo o que foi derivado de uma altura (bloco, tx, transferências, eventos, tokens, saldos, trocas, vínculos e índices). */
export function removeHeight(store: IndexStore, b: Batch, h: string): void {
  const p = pad(h) + ':';
  for (const c of BY_HEIGHT) for (const [k] of store.scan(c, { prefix: p })) b.dels.push({ c, k });
  const idx = store.get<HeightIdx>('hidx', pad(h));
  if (idx) {
    for (const k of idx.acct) b.dels.push({ c: 'acct', k });
    for (const k of idx.tok) b.dels.push({ c: 'tokenSeen', k });
    for (const k of idx.txi) b.dels.push({ c: 'txIdx', k });
    for (const [c, k] of idx.x ?? []) b.dels.push({ c, k });
    b.dels.push({ c: 'hidx', k: pad(h) });
  }
  b.dels.push({ c: 'blocks', k: pad(h) });
}

/**
 * Grava (substituindo) tudo o que foi derivado de uma altura. Regravar a mesma altura é idempotente.
 * `block` é null quando só parte das transações do slot é conhecida (índice por token): nesse caso não há registro de bloco.
 */
export function putHeight(store: IndexStore, b: Batch, height: string, d: Derived, block: BlockRecord | null): void {
  removeHeight(store, b, height);
  const H = pad(height);
  const idx: HeightIdx = { acct: [], tok: [], txi: [], x: [] };
  const x = (c: string, k: string, v: unknown): void => { b.puts.push({ c, k, v }); idx.x!.push([c, k]); };
  if (block) b.puts.push({ c: 'blocks', k: H, v: block });
  const txIndex = new Map<string, number>();
  for (const t of d.txs) {
    txIndex.set(t.signature, t.index);
    b.puts.push({ c: 'txs', k: `${pad(t.height)}:${t.signature}`, v: t });
    b.puts.push({ c: 'txIdx', k: t.signature, v: pad(t.height) });
    idx.txi.push(t.signature);
  }
  for (const t of d.transfers) {
    const k = `${pad(t.height)}:${t.signature}:${t.ix}:${t.inner ?? '-'}`;
    b.puts.push({ c: 'transfers', k, v: t });
    if (t.mint !== null) x('byMint', `${t.mint}:t:${H}:${pad6(txIndex.get(t.signature) ?? 0)}:${t.signature}:${t.ix}:${t.inner ?? '-'}`, k);
  }
  for (const e of d.events) b.puts.push({ c: 'events', k: `${pad(e.height)}:${e.signature}:${e.logIndex}:${e.id.split(':')[2] ?? 0}`, v: e });
  for (const t of d.tokens) { const k = `${t.mint}:${pad(t.height)}`; b.puts.push({ c: 'tokenSeen', k, v: t }); idx.tok.push(k); }
  for (const l of d.accountLinks) { const k = `${l.account}:${H}:${l.signature}`; b.puts.push({ c: 'acct', k, v: 1 }); idx.acct.push(k); }
  for (const r of d.balances ?? []) {
    b.puts.push({ c: 'bal', k: `${H}:${pad6(r.txIndex)}:${r.signature}:${r.account}`, v: r });
    x('byMint', `${r.mint}:b:${r.account}:${H}:${pad6(r.txIndex)}`, r);
  }
  for (const e of d.mintEvents ?? []) {
    const k = `${H}:${e.signature}:${e.ix}:${e.inner ?? '-'}`;
    b.puts.push({ c: 'mintEvents', k, v: e });
    x('byMint', `${e.mint}:e:${H}:${pad6(e.txIndex)}:${e.signature}:${e.ix}:${e.inner ?? '-'}`, k);
  }
  for (const s of d.swaps ?? []) {
    const k = `${H}:${s.id}`;
    b.puts.push({ c: 'swaps', k, v: s });
    for (const m of new Set([s.sold.mint, s.bought.mint])) x('byMint', `${m}:s:${H}:${pad6(s.txIndex)}:${s.id}`, k);
  }
  for (const l of d.liquidity ?? []) {
    const k = `${H}:${l.id}`;
    b.puts.push({ c: 'liquidity', k, v: l });
    for (const m of new Set(l.legs.map((g) => g.mint))) x('byMint', `${m}:l:${H}:${pad6(l.txIndex)}:${l.id}`, k);
  }
  for (const l of d.mintLinks ?? []) x('byMint', `${l.mint}:x:${H}:${pad6(l.txIndex)}:${l.signature}`, 1);
  b.puts.push({ c: 'hidx', k: H, v: idx });
}
