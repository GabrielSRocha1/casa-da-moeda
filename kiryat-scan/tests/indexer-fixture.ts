import { FakeTransport, type Req, type Reply } from './helpers.ts';
import { FileIndexStore, Indexer, MemoryIndexStore, RpcManager, SolanaSource, type IndexerConfig, type IndexStore, type RpcEndpointConfig } from '../src/indexer/index.ts';
import type { Clock } from '../src/providers/resilience.ts';

export const SYS = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const MINT = 'MintUSDC1111111111111111111111111111111111';
export const ALICE = 'AliceWallet11111111111111111111111111111111';
export const BOB = 'BobWallet1111111111111111111111111111111111';
export const PROG = 'ProgAnchor1111111111111111111111111111111111';

/** Relógio de teste: dormir avança o tempo e cede o laço de eventos (para o laço contínuo não travar o processo). */
export class TestClock implements Clock {
  t = 1_700_000_000_000;
  now = (): number => this.t;
  sleep = async (ms: number): Promise<void> => { this.t += ms; await new Promise((r) => setImmediate(r)); };
  advance(ms: number): void { this.t += ms; }
}

export interface FakeTx { raw: unknown }
const keyObj = (pubkey: string, signer = false) => ({ pubkey, signer, writable: true, source: 'transaction' });
const meta = (o: Record<string, unknown> = {}) => ({ err: null, fee: 5000, preTokenBalances: [], postTokenBalances: [], innerInstructions: [], logMessages: [], ...o });
export const transferTx = (sig: string, from: string, to: string, lamports: number | string, err: unknown = null) => ({
  transaction: { signatures: [sig], message: { header: { numRequiredSignatures: 1 }, accountKeys: [keyObj(from, true), keyObj(to), keyObj(SYS)], instructions: [{ program: 'system', programId: SYS, parsed: { type: 'transfer', info: { source: from, destination: to, lamports } } }] } },
  meta: meta({ err }), version: 'legacy',
});
export const splTx = (sig: string, owner: string, src: string, dst: string, dstOwner: string, mint: string, amount: string, type: 'transfer' | 'transferChecked' = 'transfer') => ({
  transaction: { signatures: [sig], message: { header: { numRequiredSignatures: 1 }, accountKeys: [keyObj(owner, true), keyObj(src), keyObj(dst), keyObj(TOKEN)], instructions: [{ program: 'spl-token', programId: TOKEN, parsed: { type, info: type === 'transfer' ? { source: src, destination: dst, authority: owner, amount } : { source: src, destination: dst, authority: owner, mint, tokenAmount: { amount, decimals: 6 } } } }] } },
  meta: meta({ preTokenBalances: [{ accountIndex: 1, mint, owner, programId: TOKEN, uiTokenAmount: { amount, decimals: 6 } }], postTokenBalances: [{ accountIndex: 1, mint, owner, programId: TOKEN, uiTokenAmount: { amount: '0', decimals: 6 } }, { accountIndex: 2, mint, owner: dstOwner, programId: TOKEN, uiTokenAmount: { amount, decimals: 6 } }] }), version: 0,
});
export const eventTx = (sig: string, signer: string, program: string, b64: string[]) => ({
  transaction: { signatures: [sig], message: { header: { numRequiredSignatures: 1 }, accountKeys: [keyObj(signer, true), keyObj(program)], instructions: [{ programId: program, accounts: [], data: '3Bxs' }] } },
  meta: meta({ logMessages: [`Program ${program} invoke [1]`, 'Program log: Instruction: Swap', `Program data: ${b64.join(' ')}`, `Program ${program} success`] }), version: 0,
});

interface Blk { hash: string; parent: number | null; prevHash: string; time: number; txs: unknown[] }
export interface EpBehavior { offline?: boolean; status?: number; behind?: number; failMethods?: Set<string>; latencyCalls?: number[]; hashSalt?: string }

/** Cadeia Solana simulada (slots com saltos, confirmed/finalized, forks) servindo vários endpoints com comportamentos próprios. */
export class FakeSolana {
  blocks = new Map<number, Blk>();
  confirmed = 0;
  finalized = 0;
  eps = new Map<string, EpBehavior>();
  calls: { host: string; method: string }[] = [];
  timeBase = 1_700_000_000 - 100_000;
  hashOf = (slot: number, fork = 0): string => `Hash${fork}x${slot}`;
  private produced(): number[] { return [...this.blocks.keys()].sort((a, b) => a - b); }
  /** Produz o bloco no `slot`; o pai é o bloco anterior produzido (ou `parent`). */
  add(slot: number, txs: unknown[] = [], o: { fork?: number; parent?: number | null } = {}): void {
    const prev = o.parent !== undefined ? o.parent : (this.produced().filter((s) => s < slot).at(-1) ?? null);
    const pb = prev === null ? null : this.blocks.get(prev) ?? null;
    this.blocks.set(slot, { hash: this.hashOf(slot, o.fork ?? 0), parent: prev, prevHash: pb?.hash ?? 'GenesisHash', time: this.timeBase + slot, txs });
  }
  /** Produz blocos em todos os slots de `from` a `to`, exceto os de `skip`. */
  fill(from: number, to: number, skip: number[] = [], txOf: (s: number) => unknown[] = () => []): void {
    for (let s = from; s <= to; s++) if (!skip.includes(s)) this.add(s, txOf(s));
  }
  setHeads(confirmed: number, finalized: number): void { this.confirmed = confirmed; this.finalized = finalized; }
  /** Substitui os blocos de `from` em diante por uma versão alternativa (fork), mantendo a mesma altura da cabeça. */
  reorg(from: number, to: number, txOf: (s: number) => unknown[] = () => [], fork = 1, skip: number[] = []): void {
    for (const s of this.produced()) if (s >= from && s <= to) this.blocks.delete(s);
    for (let s = from; s <= to; s++) if (!skip.includes(s)) this.add(s, txOf(s), { fork });
    // reaponta filhos órfãos acima de `to`
    for (const s of this.produced()) if (s > to) { const b = this.blocks.get(s)!; const p = this.produced().filter((x) => x < s).at(-1) ?? null; b.parent = p; b.prevHash = p === null ? 'GenesisHash' : this.blocks.get(p)!.hash; }
  }
  ep(host: string, b: EpBehavior = {}): void { this.eps.set(host, b); }
  handler = (r: Req): Reply => {
    const host = r.url.host;
    const b = this.eps.get(host) ?? {};
    const m = r.body?.method as string;
    this.calls.push({ host, method: m });
    if (b.offline) return { status: 503, json: {} };
    if (b.status) return { status: b.status, json: {} };
    if (b.failMethods?.has(m)) return { status: 500, json: {} };
    const behind = b.behind ?? 0;
    const head = (c: string): number => Math.max(0, (c === 'finalized' ? this.finalized : this.confirmed) - behind);
    const err = (code: number, message: string): Reply => ({ json: { jsonrpc: '2.0', id: r.body.id, error: { code, message } } });
    const ok = (result: unknown): Reply => ({ json: { jsonrpc: '2.0', id: r.body.id, result } });
    const p = r.body.params as any[];
    if (m === 'getSlot') return ok(head(p?.[0]?.commitment ?? 'confirmed'));
    if (m === 'getBlocks') {
      const [s, e, o] = p;
      const h = head(o?.commitment ?? 'confirmed');
      return ok(this.produced().filter((x) => x >= s && x <= Math.min(e, h)));
    }
    if (m === 'getBlock') {
      const [slot, o] = p;
      const h = head(o?.commitment ?? 'confirmed');
      if (slot > h) return err(-32004, 'Block not available for slot ' + slot);
      const blk = this.blocks.get(slot);
      if (!blk) return err(-32007, `Slot ${slot} was skipped, or missing due to ledger jump to recent snapshot`);
      const salt = b.hashSalt ?? '';
      return ok({ blockhash: blk.hash + salt, previousBlockhash: blk.prevHash, parentSlot: blk.parent ?? 0, blockTime: blk.time, blockHeight: slot - 10, transactions: blk.txs });
    }
    return err(-32601, 'Method not found');
  };
}

export interface Rig {
  chain: FakeSolana; tx: FakeTransport; mgr: RpcManager; source: SolanaSource; store: IndexStore; indexer: Indexer; clock: TestClock;
}
export function makeRig(o: { hosts?: string[]; roles?: Record<string, RpcEndpointConfig['role']>; store?: IndexStore; config?: Partial<IndexerConfig>; chain?: FakeSolana; clock?: TestClock; cooldownMs?: number; lagTolerance?: number } = {}): Rig {
  const chain = o.chain ?? new FakeSolana();
  const hosts = o.hosts ?? ['rpc-a.test', 'rpc-b.test'];
  for (const h of hosts) if (!chain.eps.has(h)) chain.ep(h);
  const clock = o.clock ?? new TestClock();
  const tx = new FakeTransport(chain.handler);
  const mgr = new RpcManager({ endpoints: hosts.map((h) => ({ id: h.split('.')[0]!, url: `https://${h}`, role: o.roles?.[h] ?? 'primary' })), transport: tx, clock, cooldownMs: o.cooldownMs ?? 30_000, lagTolerance: o.lagTolerance ?? 50 });
  const source = new SolanaSource(mgr);
  const store = o.store ?? new MemoryIndexStore();
  const indexer = new Indexer({ source, store, clock, probe: () => mgr.probe(), config: { start: { kind: 'height', height: '100' }, batchSpan: 50, concurrency: 4, batchBlocks: 5, ...(o.config ?? {}) } });
  return { chain, tx, mgr, source, store, indexer, clock };
}
/** Roda ciclos até não haver mais trabalho (ou `max`). */
export async function drain(ix: Indexer, max = 50): Promise<number> {
  let n = 0;
  for (; n < max; n++) { const r = await ix.runOnce(); if (!r.worked) break; }
  return n;
}
/** Estado comparável (sem campos dependentes do relógio/execução). */
export function snapshotOf(store: IndexStore): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of ['blocks', 'txs', 'txIdx', 'transfers', 'events', 'tokenSeen', 'acct', 'hidx']) {
    out[c] = store.scan(c).map(([k, v]) => [k, c === 'blocks' ? { ...(v as object), indexedAt: '', source: '' } : v]);
  }
  const cp = store.get<any>('cp', 'main');
  out.cp = cp ? { cursor: cp.cursor, finalizedCursor: cp.finalizedCursor, startHeight: cp.startHeight } : null;
  return out;
}
export { FileIndexStore };
