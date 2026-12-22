import { pad } from './engine.ts';
import type { BlockRecord, Checkpoint, EventRecord, IndexFinality, IndexStore, TokenSeenRecord, TransferRecord, TxRecord } from './types.ts';

/** Consultas sobre o índice local. A finalidade vem do checkpoint: tudo ≤ finalizedCursor é "finalized", o resto "confirmed". */
export class IndexQuery {
  private readonly store: IndexStore;
  constructor(store: IndexStore) {
    this.store = store;
  }
  private cp(): Checkpoint | undefined {
    return this.store.get<Checkpoint>('cp', 'main');
  }
  finalityOf(height: string): IndexFinality | null {
    const c = this.cp();
    if (!c || BigInt(height) > BigInt(c.cursor)) return null; // ainda não indexado
    return BigInt(height) <= BigInt(c.finalizedCursor) ? 'finalized' : 'confirmed';
  }
  getBlock(height: string): (BlockRecord & { finality: IndexFinality }) | null {
    const b = this.store.get<BlockRecord>('blocks', pad(height));
    return b ? { ...b, finality: this.finalityOf(height)! } : null;
  }
  getTransaction(signature: string): { tx: TxRecord; finality: IndexFinality; transfers: TransferRecord[]; events: EventRecord[] } | null {
    const h = this.store.get<string>('txIdx', signature);
    if (!h) return null;
    const tx = this.store.get<TxRecord>('txs', `${h}:${signature}`);
    if (!tx) return null;
    const prefix = `${h}:${signature}:`;
    return { tx, finality: this.finalityOf(tx.height)!, transfers: this.store.scan<TransferRecord>('transfers', { prefix }).map(([, v]) => v), events: this.store.scan<EventRecord>('events', { prefix }).map(([, v]) => v) };
  }
  /** Histórico de uma conta (mais recente primeiro). */
  getAccountHistory(account: string, o: { limit?: number; beforeHeight?: string } = {}): { tx: TxRecord; finality: IndexFinality }[] {
    const rows = this.store.scan<number>('acct', { prefix: `${account}:`, reverse: true, limit: (o.limit ?? 50) * 2 });
    const out: { tx: TxRecord; finality: IndexFinality }[] = [];
    for (const [k] of rows) {
      const [h, sig] = k.slice(account.length + 1).split(':');
      if (!h || !sig) continue;
      if (o.beforeHeight !== undefined && BigInt(h) >= BigInt(o.beforeHeight)) continue;
      const tx = this.store.get<TxRecord>('txs', `${h}:${sig}`);
      if (tx) out.push({ tx, finality: this.finalityOf(tx.height)! });
      if (out.length >= (o.limit ?? 50)) break;
    }
    return out;
  }
  getTransfers(o: { from: string; to: string; mint?: string; account?: string; limit?: number }): TransferRecord[] {
    const out: TransferRecord[] = [];
    for (const [, t] of this.store.scan<TransferRecord>('transfers', { from: pad(o.from), to: pad(BigInt(o.to) + 1n) })) {
      if (o.mint !== undefined && t.mint !== o.mint) continue;
      if (o.account !== undefined && ![t.from, t.to, t.fromOwner, t.toOwner].includes(o.account)) continue;
      out.push(t);
      if (out.length >= (o.limit ?? 1000)) break;
    }
    return out;
  }
  getEvents(o: { from: string; to: string; program?: string; discriminator?: string; limit?: number }): EventRecord[] {
    const out: EventRecord[] = [];
    for (const [, e] of this.store.scan<EventRecord>('events', { from: pad(o.from), to: pad(BigInt(o.to) + 1n) })) {
      if (o.program !== undefined && e.program !== o.program) continue;
      if (o.discriminator !== undefined && e.discriminator !== o.discriminator) continue;
      out.push(e);
      if (out.length >= (o.limit ?? 1000)) break;
    }
    return out;
  }
  getToken(mint: string): { mint: string; decimals: number | null; program: string | null; firstSeenHeight: string; lastSeenHeight: string; blocksSeen: number } | null {
    const rows = this.store.scan<TokenSeenRecord>('tokenSeen', { prefix: `${mint}:` });
    if (rows.length === 0) return null;
    const first = rows[0]![1], last = rows.at(-1)![1];
    return { mint, decimals: last.decimals ?? first.decimals, program: last.program ?? first.program, firstSeenHeight: first.height, lastSeenHeight: last.height, blocksSeen: rows.length };
  }
  /** Blocos mais recentes indexados (mais novo primeiro). */
  latestBlocks(n: number): (BlockRecord & { finality: IndexFinality })[] {
    return this.store.scan<BlockRecord>('blocks', { reverse: true, limit: n }).map(([, b]) => ({ ...b, finality: this.finalityOf(b.height) ?? 'confirmed' }));
  }
  latestTransactions(n: number): { tx: TxRecord; finality: IndexFinality }[] {
    return this.store.scan<TxRecord>('txs', { reverse: true, limit: n }).map(([, tx]) => ({ tx, finality: this.finalityOf(tx.height) ?? 'confirmed' }));
  }
  blockTransactions(height: string): TxRecord[] {
    return this.store.scan<TxRecord>('txs', { prefix: `${pad(height)}:` }).map(([, v]) => v).sort((a, b) => a.index - b.index);
  }
  /** Faixa coberta pelo índice (para avisar que o histórico só vale a partir daqui). */
  coverage(): { startHeight: string; cursor: string; finalizedCursor: string; status: 'running' | 'blocked' } | null {
    const c = this.cp();
    return c ? { startHeight: c.startHeight, cursor: c.cursor, finalizedCursor: c.finalizedCursor, status: c.status } : null;
  }
}
