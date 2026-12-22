import { ChainIntelError, isChainError } from '../model/errors.ts';
import { realClock, type Clock } from '../providers/resilience.ts';
import { evaluateAlerts, type Alert } from './monitor.ts';
import {
  DEFAULT_INDEXER_CONFIG, emptyBatch, type Batch, type BlockRecord, type ChainSource, type Checkpoint, type Derived, type EndpointHealth, type IndexStore, type IndexerConfig, type Level, type SourceBlock, type SyncLogEntry, type SyncRun,
} from './types.ts';

export const pad = (h: string | bigint): string => String(h).padStart(16, '0');
const num = (h: string): bigint => BigInt(h);
const iso = (ms: number): string => new Date(ms).toISOString();

interface HeightIdx { acct: string[]; tok: string[]; txi: string[] }
export interface IndexerStatus {
  network: string;
  state: 'idle' | 'running' | 'blocked' | 'stopped';
  cursor: string | null;
  finalizedCursor: string | null;
  heads: { latest: string; finalized: string; at: string } | null;
  /** Alturas entre a cabeça confirmada e o cursor. */
  lagHeights: number | null;
  /** Alturas entre a cabeça finalizada e o cursor finalizado. */
  finalizedLagHeights: number | null;
  /** Idade (s) do bloco no cursor. */
  lagSeconds: number | null;
  lastProgressAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  blockedReason: string | null;
  endpoints: EndpointHealth[];
  healthyEndpoints: number;
  counts: Record<string, number>;
  alerts: Alert[];
}
export interface ReprocessReport { from: string; to: string; blocksRefetched: number; blocksRemoved: number; txsAdded: number; txsRemoved: number; transfersDelta: number; eventsDelta: number }
export interface ReconcileReport {
  from: string; to: string; checked: number;
  missing: string[]; extra: string[]; hashMismatch: string[];
  contentMismatch: { height: string; stored: { txs: number; transfers: number; events: number }; fresh: { txs: number; transfers: number; events: number } }[];
  repaired: number; consistent: boolean;
}
class BlockedError extends Error {}

/**
 * Motor de indexação independente de rede. Princípios:
 *  - O checkpoint é gravado NO MESMO lote atômico que os dados: reiniciar nunca perde nem duplica eventos.
 *  - Aplicar o mesmo bloco duas vezes dá o mesmo estado (idempotente): troca-se o conteúdo derivado da altura inteira.
 *  - O cursor só avança depois de gravado; erro de rede nunca avança o cursor; erro de interpretação BLOQUEIA (nunca pula em silêncio).
 *  - Blocos "confirmed" podem ser revertidos; só blocos até `finalizedCursor` são definitivos.
 */
export class Indexer {
  readonly source: ChainSource;
  readonly store: IndexStore;
  readonly cfg: IndexerConfig;
  private readonly clock: Clock;
  private readonly probe: (() => Promise<unknown>) | undefined;
  private lock: Promise<unknown> = Promise.resolve();
  private running = false;
  private loop: Promise<void> | null = null;
  private heads: { latest: string; finalized: string; at: number } | null = null;
  private lastProgress: number | null = null;
  private lastError: { at: number; msg: string } | null = null;
  private failures = 0;
  private seqRun = 0;
  private seqLog = 0;
  private recoveryDone = false;
  private lastProbe = 0;

  constructor(o: { source: ChainSource; store: IndexStore; config?: Partial<IndexerConfig>; clock?: Clock; probe?: () => Promise<unknown> }) {
    this.source = o.source;
    this.store = o.store;
    this.cfg = { ...DEFAULT_INDEXER_CONFIG, ...(o.config ?? {}), scope: { ...DEFAULT_INDEXER_CONFIG.scope, ...(o.config?.scope ?? {}) }, retry: { ...DEFAULT_INDEXER_CONFIG.retry, ...(o.config?.retry ?? {}) } };
    this.clock = o.clock ?? realClock;
    this.probe = o.probe;
    this.seqRun = Number(this.store.scan<unknown>('runs', { reverse: true, limit: 1 })[0]?.[0] ?? 0);
    this.seqLog = Number(this.store.scan<unknown>('log', { reverse: true, limit: 1 })[0]?.[0] ?? 0);
  }

  // ───────────── utilidades de gravação ─────────────
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }
  checkpoint(): Checkpoint | null {
    return this.store.get<Checkpoint>('cp', 'main') ?? null;
  }
  private cpOp(b: Batch, cp: Checkpoint): void {
    cp.updatedAt = iso(this.clock.now());
    b.puts.push({ c: 'cp', k: 'main', v: cp });
  }
  private async log(level: SyncLogEntry['level'], kind: string, detail: Record<string, unknown>): Promise<void> {
    const id = String(++this.seqLog).padStart(10, '0');
    const b = emptyBatch();
    b.puts.push({ c: 'log', k: id, v: { id, ts: iso(this.clock.now()), level, kind, detail } satisfies SyncLogEntry });
    if (this.seqLog % 200 === 0) this.pruneOps(b, 'log', 5000);
    await this.store.commit(b).catch(() => undefined); // log nunca derruba o indexador
  }
  private pruneOps(b: Batch, c: string, keep: number): void {
    const n = this.store.count(c);
    if (n > keep) for (const [k] of this.store.scan(c, { limit: n - keep })) b.dels.push({ c, k });
  }
  private async recordRun(r: Omit<SyncRun, 'id' | 'endedAt'>): Promise<void> {
    const id = String(++this.seqRun).padStart(10, '0');
    const b = emptyBatch();
    b.puts.push({ c: 'runs', k: id, v: { ...r, id, endedAt: iso(this.clock.now()) } satisfies SyncRun });
    this.pruneOps(b, 'runs', this.cfg.historyKeep);
    await this.store.commit(b).catch(() => undefined);
  }

  /** Remove tudo o que foi derivado de uma altura (bloco, tx, transferências, eventos, tokens, vínculos de conta). */
  private removeHeight(b: Batch, h: string): void {
    const p = pad(h) + ':';
    for (const c of ['txs', 'transfers', 'events']) for (const [k] of this.store.scan(c, { prefix: p })) b.dels.push({ c, k });
    const idx = this.store.get<HeightIdx>('hidx', pad(h));
    if (idx) {
      for (const k of idx.acct) b.dels.push({ c: 'acct', k });
      for (const k of idx.tok) b.dels.push({ c: 'tokenSeen', k });
      for (const k of idx.txi) b.dels.push({ c: 'txIdx', k });
      b.dels.push({ c: 'hidx', k: pad(h) });
    }
    b.dels.push({ c: 'blocks', k: pad(h) });
  }
  private putBlock(b: Batch, sb: SourceBlock, d: Derived): void {
    this.removeHeight(b, sb.height);
    const rec: BlockRecord = { network: this.source.network, height: sb.height, hash: sb.hash, parentHeight: sb.parentHeight, parentHash: sb.parentHash, time: sb.time, txCount: sb.txCount, indexedTxCount: d.txs.length, indexedAt: iso(this.clock.now()), source: sb.source };
    const idx: HeightIdx = { acct: [], tok: [], txi: [] };
    b.puts.push({ c: 'blocks', k: pad(sb.height), v: rec });
    for (const t of d.txs) {
      b.puts.push({ c: 'txs', k: `${pad(t.height)}:${t.signature}`, v: t });
      b.puts.push({ c: 'txIdx', k: t.signature, v: pad(t.height) });
      idx.txi.push(t.signature);
    }
    for (const t of d.transfers) b.puts.push({ c: 'transfers', k: `${pad(t.height)}:${t.signature}:${t.ix}:${t.inner ?? '-'}`, v: t });
    for (const e of d.events) b.puts.push({ c: 'events', k: `${pad(e.height)}:${e.signature}:${e.logIndex}:${e.id.split(':')[2] ?? 0}`, v: e });
    for (const t of d.tokens) { const k = `${t.mint}:${pad(t.height)}`; b.puts.push({ c: 'tokenSeen', k, v: t }); idx.tok.push(k); }
    for (const l of d.accountLinks) { const k = `${l.account}:${pad(sb.height)}:${l.signature}`; b.puts.push({ c: 'acct', k, v: 1 }); idx.acct.push(k); }
    b.puts.push({ c: 'hidx', k: pad(sb.height), v: idx });
  }
  private derive(sb: SourceBlock): Derived {
    try {
      return this.source.derive(sb, this.cfg.scope);
    } catch (e) {
      throw new BlockedError(`cannot interpret block ${sb.height}: ${e instanceof Error ? e.message : 'error'}`);
    }
  }
  private async block(cp: Checkpoint, reason: string): Promise<never> {
    cp.status = 'blocked';
    cp.blockedReason = reason.slice(0, 500);
    const b = emptyBatch();
    this.cpOp(b, cp);
    await this.store.commit(b);
    await this.log('error', 'blocked', { reason });
    throw new BlockedError(reason);
  }

  // ───────────── ciclo ─────────────
  private async ensureCheckpoint(heads: { latest: string; finalized: string }): Promise<Checkpoint> {
    const have = this.checkpoint();
    if (have) return have;
    const startH = this.cfg.start.kind === 'height' ? num(this.cfg.start.height) : (num(heads.finalized) > BigInt(this.cfg.start.back) ? num(heads.finalized) - BigInt(this.cfg.start.back) : 0n);
    const cp: Checkpoint = { cursor: String(startH - 1n < 0n ? 0n : startH - 1n), finalizedCursor: String(startH - 1n < 0n ? 0n : startH - 1n), startHeight: String(startH), status: 'running', blockedReason: null, updatedAt: iso(this.clock.now()) };
    const b = emptyBatch();
    this.cpOp(b, cp);
    await this.store.commit(b);
    await this.log('info', 'start', { startHeight: cp.startHeight, scope: this.cfg.scope.mode });
    return cp;
  }

  /** Um ciclo completo: sondar nós → ingerir → conferir cauda → finalizar. Devolve se houve trabalho. */
  runOnce(): Promise<{ worked: boolean; blocked: boolean }> {
    return this.exclusive(async () => {
      if (this.probe && this.clock.now() - this.lastProbe >= 5_000) { this.lastProbe = this.clock.now(); await this.probe().catch(() => undefined); }
      const h = await this.source.heads();
      this.heads = { ...h, at: this.clock.now() };
      const cp = await this.ensureCheckpoint(h);
      if (cp.status === 'blocked') return { worked: false, blocked: true };
      if (!this.recoveryDone) await this.recover(cp, h);
      let worked = false;
      try {
        worked = (await this.tailCheck(cp)) || worked;
        worked = (await this.finalizePass(cp, h)) || worked; // primeiro valida/promove a cauda já gravada
        worked = (await this.ingest(cp, h)) || worked;
        worked = (await this.finalizePass(cp, h)) || worked;
      } catch (e) {
        if (e instanceof BlockedError) {
          if ((cp as Checkpoint).status !== 'blocked') await this.block(cp, e.message).catch(() => undefined); // persiste o bloqueio: nunca pular em silêncio
          return { worked, blocked: true };
        }
        throw e;
      }
      if (worked) this.lastProgress = this.clock.now();
      return { worked, blocked: false };
    });
  }

  private async fetchOrdered(heights: string[], level: Level, crossCheck: boolean, onBlock: (sb: SourceBlock | null, h: string) => Promise<void>): Promise<void> {
    const n = Math.max(1, this.cfg.concurrency);
    const pending = new Map<number, Promise<SourceBlock | null>>();
    const start = (i: number): void => {
      if (i < heights.length && !pending.has(i)) {
        const p = this.source.fetchBlock(heights[i]!, level, { crossCheck });
        p.catch(() => undefined);
        pending.set(i, p);
      }
    };
    for (let i = 0; i < Math.min(n, heights.length); i++) start(i);
    for (let i = 0; i < heights.length; i++) {
      const sb = await pending.get(i)!;
      pending.delete(i);
      start(i + n);
      await onBlock(sb, heights[i]!);
    }
  }

  private async ingest(cp: Checkpoint, heads: { latest: string; finalized: string }): Promise<boolean> {
    const margin = BigInt(this.source.model.heights === 'slot-with-skips' ? this.source.model.skipMargin : 0);
    const latest = num(heads.latest), fin = num(heads.finalized);
    const safe = latest - margin;
    let cursor = num(cp.cursor);
    const startCursor = cursor;
    if (safe <= cursor) return false;
    const to = safe < cursor + BigInt(this.cfg.batchSpan) ? safe : cursor + BigInt(this.cfg.batchSpan);
    const t0 = this.clock.now();
    let blocks = 0, txs = 0, transfers = 0, events = 0, endpoint: string | null = null;
    const parts: [bigint, bigint, Level][] = [];
    const finTo = fin < to ? fin : to;
    if (finTo > cursor) parts.push([cursor + 1n, finTo, 'finalized']);
    if (to > (finTo > cursor ? finTo : cursor)) parts.push([(finTo > cursor ? finTo : cursor) + 1n, to, 'confirmed']);
    const mode: SyncRun['mode'] = fin - cursor > 2n * BigInt(this.cfg.batchSpan) ? 'backfill' : 'tail';
    let err: unknown = null;
    try {
      for (const [pf, pt, level] of parts) {
        const list = await this.source.listHeights(String(pf), String(pt), level);
        let batch = emptyBatch();
        let inBatch = 0;
        const flush = async (upTo: bigint): Promise<void> => {
          // só promove direto a finalizado se não há cauda confirmada sem validar atrás do cursor
          const noTail = cp.finalizedCursor === cp.cursor;
          cp.cursor = String(upTo);
          if (level === 'finalized' && noTail) cp.finalizedCursor = String(upTo);
          this.cpOp(batch, cp);
          await this.store.commit(batch);
          cursor = upTo;
          batch = emptyBatch();
          inBatch = 0;
        };
        try {
          await this.fetchOrdered(list, level, this.cfg.crossCheck === 'all' || (this.cfg.crossCheck === 'finalized' && level === 'finalized'), async (sb, h) => {
            if (sb === null) { await this.log('info', 'height-vanished', { height: h, level }); return; }
            if (this.parentMismatch(sb, cp)) {
              if (level === 'finalized') await this.block(cp, `finalized block ${sb.height} does not link to the stored parent (hash mismatch at ${sb.parentHeight}); manual review required`);
              await this.rollbackTo(cp, num(cp.finalizedCursor), `parent mismatch at ${sb.height}`);
              throw new ReorgAbort();
            }
            const d = this.derive(sb);
            this.putBlock(batch, sb, d);
            blocks++; txs += d.txs.length; transfers += d.transfers.length; events += d.events.length; endpoint = sb.source;
            if (++inBatch >= this.cfg.batchBlocks) await flush(BigInt(h));
          });
          await flush(pt); // fecha o trecho (inclui alturas vazias até pt)
        } catch (e) {
          if (e instanceof ReorgAbort) return true;
          // preserva o progresso já montado até a última altura completa, sem cruzar a falha
          throw e;
        }
      }
    } catch (e) {
      err = e;
    }
    if (blocks > 0 || err) await this.recordRun({ mode, startedAt: iso(t0), from: String(startCursor + 1n), to: cp.cursor, blocks, txs, transfers, events, error: err ? (err instanceof Error ? err.message : 'error').slice(0, 300) : null, endpoint });
    if (err) throw err;
    return blocks > 0 || num(cp.cursor) > cursor;
  }

  private parentMismatch(sb: SourceBlock, cp: Checkpoint): boolean {
    if (sb.parentHeight === null || sb.parentHash === null) return false;
    const par = this.store.get<BlockRecord>('blocks', pad(sb.parentHeight));
    if (par) return par.hash !== sb.parentHash;
    if (this.source.model.heights === 'contiguous' && num(sb.parentHeight) >= num(cp.startHeight)) throw new ChainIntelError('data_inconsistent', `gap: parent ${sb.parentHeight} of ${sb.height} is not indexed`, { retriable: true });
    return false;
  }

  /** Desfaz TUDO acima de `height` (somente não finalizado) e recua o cursor. */
  private async rollbackTo(cp: Checkpoint, height: bigint, why: string): Promise<number> {
    if (height < num(cp.finalizedCursor)) throw new ChainIntelError('invalid_input', 'refusing to roll back finalized data');
    const rows = this.store.scan<BlockRecord>('blocks', { from: pad(height + 1n) });
    const b = emptyBatch();
    for (const [, r] of rows) this.removeHeight(b, r.height);
    cp.cursor = String(height);
    this.cpOp(b, cp);
    await this.store.commit(b);
    await this.log('warn', 'reorg', { why, rolledBackTo: String(height), blocksRemoved: rows.length, firstRemoved: rows[0]?.[1].height ?? null, lastRemoved: rows.at(-1)?.[1].height ?? null });
    return rows.length;
  }

  /** Conferência da cauda não finalizada: reorganizações (blocos que sumiram) e blocos tardios (lacunas). */
  private async tailCheck(cp: Checkpoint): Promise<boolean> {
    const from = num(cp.finalizedCursor) + 1n, to = num(cp.cursor);
    if (to < from) return false;
    // ponta: o último bloco gravado ainda é o da cadeia? (detecta troca de fork sem blocos novos)
    const tail = this.store.scan<BlockRecord>('blocks', { from: pad(from), to: pad(to + 1n), reverse: true, limit: 64 });
    for (let i = 0; i < tail.length; i++) {
      const r = tail[i]![1];
      const sb = await this.source.fetchBlock(r.height, 'confirmed');
      if (sb && sb.hash === r.hash) {
        if (i > 0) { await this.rollbackTo(cp, num(r.height), `tip block ${tail[0]![1].height} was replaced (hash changed)`); return true; }
        break;
      }
      if (i === tail.length - 1) { await this.rollbackTo(cp, from - 1n, 'every unfinalized block was replaced'); return true; }
    }
    const list = new Set(await this.source.listHeights(String(from), String(to), 'confirmed'));
    const stored = this.store.scan<BlockRecord>('blocks', { from: pad(from), to: pad(to + 1n) });
    const extra = stored.filter(([, r]) => !list.has(r.height));
    if (extra.length > 0) {
      const lowest = num(extra[0]![1].height);
      await this.rollbackTo(cp, lowest - 1n, `blocks ${extra.map(([, r]) => r.height).slice(0, 5).join(',')} are no longer on the canonical chain`);
      return true;
    }
    const have = new Set(stored.map(([, r]) => r.height));
    const missing = [...list].filter((h) => !have.has(h));
    if (missing.length === 0) return false;
    const b = emptyBatch();
    let n = 0;
    for (const h of missing) {
      const sb = await this.source.fetchBlock(h, 'confirmed', { crossCheck: this.cfg.crossCheck === 'all' });
      if (!sb) continue;
      this.putBlock(b, sb, this.derive(sb));
      n++;
    }
    if (n > 0) { await this.store.commit(b); await this.log('warn', 'late-block-repaired', { heights: missing.slice(0, 10), count: n }); }
    return n > 0;
  }

  /** Passa para "finalizado" o que a cadeia já finalizou, confirmando que o que está gravado é o que foi finalizado. */
  private async finalizePass(cp: Checkpoint, heads: { latest: string; finalized: string }): Promise<boolean> {
    const fc = num(cp.finalizedCursor);
    const fin = num(heads.finalized);
    if (fin <= fc) return false;
    const from = fc + 1n;
    let to = fin < fc + BigInt(this.cfg.finalizeSpan) ? fin : fc + BigInt(this.cfg.finalizeSpan);
    if (to > num(cp.cursor)) to = num(cp.cursor);
    if (to < from) return false;
    const t0 = this.clock.now();
    const canon = await this.source.listHeights(String(from), String(to), 'finalized');
    const canonSet = new Set(canon);
    const stored = this.store.scan<BlockRecord>('blocks', { from: pad(from), to: pad(to + 1n) });
    const b = emptyBatch();
    let repaired = 0, orphaned = 0;
    for (const [, r] of stored) if (!canonSet.has(r.height)) { this.removeHeight(b, r.height); orphaned++; }
    const have = new Map(stored.filter(([, r]) => canonSet.has(r.height)).map(([, r]) => [r.height, r]));
    // blocos finalizados que faltam (lacuna): busca já no nível finalizado
    for (const h of canon) {
      if (have.has(h)) continue;
      const sb = await this.source.fetchBlock(h, 'finalized', { crossCheck: this.cfg.crossCheck !== 'off' });
      if (!sb) continue;
      this.putBlock(b, sb, this.derive(sb));
      have.set(h, { network: this.source.network, height: h, hash: sb.hash, parentHeight: sb.parentHeight, parentHash: sb.parentHash } as BlockRecord);
      repaired++;
    }
    // continuidade da cadeia finalizada: cada bloco deve apontar para o hash do bloco anterior gravado
    let prev: BlockRecord | undefined = this.store.get<BlockRecord>('blocks', pad(fc));
    for (const h of canon) {
      const r = have.get(h);
      if (!r) continue;
      if (r.parentHeight !== null && r.parentHash !== null) {
        const par = r.parentHeight === prev?.height ? prev : (have.get(r.parentHeight) ?? this.store.get<BlockRecord>('blocks', pad(r.parentHeight)));
        if (par && par.hash !== r.parentHash) {
          await this.log('error', 'finalized-continuity-break', { height: h, parentHeight: r.parentHeight, expected: r.parentHash, stored: par.hash });
          // reconstrói a vizinhança a partir da cadeia finalizada; se persistir, exige revisão humana
          const sbP = await this.source.fetchBlock(r.parentHeight, 'finalized', { crossCheck: true });
          const sbC = await this.source.fetchBlock(h, 'finalized', { crossCheck: true });
          if (!sbP || !sbC || sbC.parentHash !== sbP.hash) return this.block(cp, `finalized chain does not link at ${h}; manual review required`);
          this.putBlock(b, sbP, this.derive(sbP));
          this.putBlock(b, sbC, this.derive(sbC));
          repaired += 2;
        }
      }
      prev = r;
    }
    cp.finalizedCursor = String(to);
    this.cpOp(b, cp);
    await this.store.commit(b);
    if (orphaned > 0) await this.log('warn', 'orphaned-at-finalization', { count: orphaned, from: String(from), to: String(to) });
    if (repaired > 0) await this.log('warn', 'gap-repaired', { count: repaired, from: String(from), to: String(to) });
    await this.recordRun({ mode: 'finalize', startedAt: iso(t0), from: String(from), to: String(to), blocks: repaired, txs: 0, transfers: 0, events: 0, error: null, endpoint: null });
    return true;
  }

  /** Recuperação ao iniciar: confere consistência do que está gravado e revalida a cauda não finalizada. */
  private async recover(cp: Checkpoint, heads: { latest: string; finalized: string }): Promise<void> {
    this.recoveryDone = true;
    const t0 = this.clock.now();
    const above = this.store.scan<BlockRecord>('blocks', { from: pad(num(cp.cursor) + 1n) });
    const b = emptyBatch();
    for (const [, r] of above) this.removeHeight(b, r.height); // defensivo: nada pode existir acima do cursor
    if (b.dels.length) await this.store.commit(b);
    // revalida a cauda: o bloco que ficou gravado ainda é o da cadeia?
    const tail = this.store.scan<BlockRecord>('blocks', { from: pad(num(cp.finalizedCursor) + 1n), to: pad(num(cp.cursor) + 1n) });
    let bad: BlockRecord | null = null;
    for (const [, r] of tail) {
      const sb = await this.source.fetchBlock(r.height, 'confirmed');
      if (!sb || sb.hash !== r.hash) { bad = r; break; }
    }
    if (bad) await this.rollbackTo(cp, num(bad.height) - 1n, `restart: stored block ${bad.height} no longer matches the chain`);
    await this.log('info', 'recovery', { cursor: cp.cursor, finalizedCursor: cp.finalizedCursor, tailChecked: tail.length, rolledBack: bad !== null, abovecursorRemoved: above.length, headLatest: heads.latest });
    await this.recordRun({ mode: 'recovery', startedAt: iso(t0), from: cp.finalizedCursor, to: cp.cursor, blocks: tail.length, txs: 0, transfers: 0, events: 0, error: null, endpoint: null });
  }

  // ───────────── operações do operador ─────────────
  /** Reprocessa um intervalo: rebusca na cadeia e substitui o derivado (idempotente). Devolve o que mudou. */
  reprocess(from: string, to: string, o: { crossCheck?: boolean } = {}): Promise<ReprocessReport> {
    return this.exclusive(async () => {
      const cp = this.checkpoint();
      if (!cp) throw new ChainIntelError('invalid_input', 'indexer has no checkpoint yet');
      if (num(to) < num(from) || num(to) - num(from) > 5000n) throw new ChainIntelError('invalid_input', 'range must be 1..5001 heights');
      if (num(to) > num(cp.cursor)) throw new ChainIntelError('invalid_input', `range goes beyond the indexed cursor (${cp.cursor})`);
      const finalized = num(to) <= num(cp.finalizedCursor);
      const level: Level = finalized ? 'finalized' : 'confirmed';
      const list = await this.source.listHeights(from, to, level);
      const set = new Set(list);
      const rep: ReprocessReport = { from, to, blocksRefetched: 0, blocksRemoved: 0, txsAdded: 0, txsRemoved: 0, transfersDelta: 0, eventsDelta: 0 };
      const b = emptyBatch();
      for (const [, r] of this.store.scan<BlockRecord>('blocks', { from: pad(from), to: pad(num(to) + 1n) })) {
        if (!set.has(r.height)) { rep.blocksRemoved++; rep.txsRemoved += this.store.scan('txs', { prefix: pad(r.height) + ':' }).length; this.removeHeight(b, r.height); }
      }
      for (const h of list) {
        const sb = await this.source.fetchBlock(h, level, { crossCheck: o.crossCheck ?? false });
        if (!sb) continue;
        const d = this.derive(sb);
        const old = (c: string): number => this.store.scan(c, { prefix: pad(h) + ':' }).length;
        const oldTx = new Set(this.store.scan('txs', { prefix: pad(h) + ':' }).map(([k]) => k));
        rep.txsAdded += d.txs.filter((t) => !oldTx.has(`${pad(t.height)}:${t.signature}`)).length;
        rep.txsRemoved += [...oldTx].filter((k) => !d.txs.some((t) => `${pad(t.height)}:${t.signature}` === k)).length;
        rep.transfersDelta += d.transfers.length - old('transfers');
        rep.eventsDelta += d.events.length - old('events');
        this.putBlock(b, sb, d);
        rep.blocksRefetched++;
      }
      await this.store.commit(b);
      await this.log('info', 'reprocess', { ...rep });
      await this.recordRun({ mode: 'reprocess', startedAt: iso(this.clock.now()), from, to, blocks: rep.blocksRefetched, txs: rep.txsAdded, transfers: 0, events: 0, error: null, endpoint: null });
      return rep;
    });
  }

  /** Compara o índice com a cadeia (opcionalmente com OUTRA fonte/endpoint) e, se pedido, corrige. */
  reconcile(from: string, to: string, o: { repair?: boolean; against?: ChainSource } = {}): Promise<ReconcileReport> {
    return this.exclusive(async () => {
      const cp = this.checkpoint();
      if (!cp) throw new ChainIntelError('invalid_input', 'indexer has no checkpoint yet');
      if (num(to) < num(from) || num(to) - num(from) > 5000n) throw new ChainIntelError('invalid_input', 'range must be 1..5001 heights');
      const upper = num(to) > num(cp.cursor) ? cp.cursor : to;
      const src = o.against ?? this.source;
      const level: Level = num(upper) <= num(cp.finalizedCursor) ? 'finalized' : 'confirmed';
      const canon = new Set(await src.listHeights(from, upper, level));
      const stored = new Map(this.store.scan<BlockRecord>('blocks', { from: pad(from), to: pad(num(upper) + 1n) }).map(([, r]) => [r.height, r]));
      const rep: ReconcileReport = { from, to: upper, checked: 0, missing: [], extra: [], hashMismatch: [], contentMismatch: [], repaired: 0, consistent: true };
      for (const h of canon) if (!stored.has(h)) rep.missing.push(h);
      for (const h of stored.keys()) if (!canon.has(h)) rep.extra.push(h);
      const bad = new Set<string>();
      for (const [h, r] of stored) {
        if (!canon.has(h)) continue;
        rep.checked++;
        const sb = await src.fetchBlock(h, level);
        if (!sb) { rep.extra.push(h); continue; }
        if (sb.hash !== r.hash) { rep.hashMismatch.push(h); bad.add(h); continue; }
        const d = this.derive(sb);
        const cur = { txs: this.store.scan('txs', { prefix: pad(h) + ':' }).length, transfers: this.store.scan('transfers', { prefix: pad(h) + ':' }).length, events: this.store.scan('events', { prefix: pad(h) + ':' }).length };
        const fresh = { txs: d.txs.length, transfers: d.transfers.length, events: d.events.length };
        if (cur.txs !== fresh.txs || cur.transfers !== fresh.transfers || cur.events !== fresh.events || r.txCount !== sb.txCount) { rep.contentMismatch.push({ height: h, stored: cur, fresh }); bad.add(h); }
      }
      rep.consistent = rep.missing.length + rep.extra.length + rep.hashMismatch.length + rep.contentMismatch.length === 0;
      if (o.repair && !rep.consistent) {
        const b = emptyBatch();
        for (const h of rep.extra) this.removeHeight(b, h);
        for (const h of [...rep.missing, ...bad]) {
          const sb = await this.source.fetchBlock(h, level);
          if (sb) { this.putBlock(b, sb, this.derive(sb)); rep.repaired++; }
        }
        rep.repaired += rep.extra.length;
        await this.store.commit(b);
      }
      await this.log(rep.consistent ? 'info' : 'warn', 'reconcile', { from, to: upper, checked: rep.checked, missing: rep.missing.length, extra: rep.extra.length, hashMismatch: rep.hashMismatch.length, contentMismatch: rep.contentMismatch.length, repaired: rep.repaired, againstOther: !!o.against });
      await this.recordRun({ mode: 'reconcile', startedAt: iso(this.clock.now()), from, to: upper, blocks: rep.checked, txs: 0, transfers: 0, events: 0, error: null, endpoint: null });
      return rep;
    });
  }

  /** Libera um indexador bloqueado (depois de corrigir a causa). Não pula nada: a altura problemática é tentada de novo. */
  resume(): Promise<void> {
    return this.exclusive(async () => {
      const cp = this.checkpoint();
      if (!cp || cp.status !== 'blocked') return;
      cp.status = 'running';
      cp.blockedReason = null;
      const b = emptyBatch();
      this.cpOp(b, cp);
      await this.store.commit(b);
      this.failures = 0;
      await this.log('info', 'resumed', {});
    });
  }

  // ───────────── laço contínuo ─────────────
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        try {
          const r = await this.runOnce();
          this.failures = 0;
          if (!r.worked || r.blocked) await this.clock.sleep(this.cfg.pollMs);
        } catch (e) {
          this.failures++;
          const msg = (isChainError(e) ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : 'error').slice(0, 300);
          this.lastError = { at: this.clock.now(), msg };
          if (this.failures <= 3 || this.failures % 20 === 0) await this.log('error', 'cycle-failed', { error: msg, consecutive: this.failures });
          await this.clock.sleep(Math.min(this.cfg.retry.maxMs, this.cfg.retry.baseMs * 2 ** Math.min(this.failures - 1, 10)));
        }
      }
    })();
  }
  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
    this.loop = null;
  }

  // ───────────── consulta de estado ─────────────
  status(): IndexerStatus {
    const cp = this.checkpoint();
    const eps = this.source.endpoints();
    const latest = this.heads ? num(this.heads.latest) : null;
    const cursorBlock = cp ? this.store.scan<BlockRecord>('blocks', { reverse: true, limit: 1, to: pad(num(cp.cursor) + 1n) })[0]?.[1] : undefined;
    const st: IndexerStatus = {
      network: this.source.network,
      state: cp?.status === 'blocked' ? 'blocked' : this.running ? 'running' : cp ? 'idle' : 'stopped',
      cursor: cp?.cursor ?? null, finalizedCursor: cp?.finalizedCursor ?? null,
      heads: this.heads ? { latest: this.heads.latest, finalized: this.heads.finalized, at: iso(this.heads.at) } : null,
      lagHeights: cp && latest !== null ? Number(latest - num(cp.cursor)) : null,
      finalizedLagHeights: cp && this.heads ? Number(num(this.heads.finalized) - num(cp.finalizedCursor)) : null,
      lagSeconds: cursorBlock?.time ? Math.max(0, Math.round(this.clock.now() / 1000 - cursorBlock.time)) : null,
      lastProgressAt: this.lastProgress === null ? null : iso(this.lastProgress),
      lastErrorAt: this.lastError ? iso(this.lastError.at) : null, lastError: this.lastError?.msg ?? null,
      consecutiveFailures: this.failures, blockedReason: cp?.blockedReason ?? null,
      endpoints: eps, healthyEndpoints: eps.filter((e) => e.state === 'healthy').length,
      counts: Object.fromEntries(['blocks', 'txs', 'transfers', 'events', 'tokenSeen', 'runs', 'log'].map((c) => [c, this.store.count(c)])),
      alerts: [],
    };
    st.alerts = evaluateAlerts(st, this.cfg, { now: this.clock.now(), lastProgress: this.lastProgress, recentReorg: this.recentReorg() });
    return st;
  }
  private recentReorg(): boolean {
    const l = this.store.scan<SyncLogEntry>('log', { reverse: true, limit: 50 }).find(([, e]) => e.kind === 'reorg');
    return !!l && this.clock.now() - Date.parse(l[1].ts) < 3_600_000;
  }
  history(limit = 50): SyncRun[] {
    return this.store.scan<SyncRun>('runs', { reverse: true, limit }).map(([, v]) => v);
  }
  syncLog(limit = 100): SyncLogEntry[] {
    return this.store.scan<SyncLogEntry>('log', { reverse: true, limit }).map(([, v]) => v);
  }
}
class ReorgAbort extends Error {}
