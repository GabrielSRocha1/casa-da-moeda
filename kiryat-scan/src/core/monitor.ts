import { ChainIntelError, isChainError } from '../model/errors.ts';
import type { Finality, Transaction, TransactionSummary } from '../model/types.ts';
import type { ChainIntelligence } from './service.ts';

export type TxUpdate =
  | { type: 'pending'; transaction: Transaction | null }
  | { type: 'included'; transaction: Transaction; confirmations: number | null }
  | { type: 'confirmed'; transaction: Transaction; confirmations: number | null }
  | { type: 'finalized'; transaction: Transaction; confirmations: number | null }
  | { type: 'failed'; transaction: Transaction }
  | { type: 'reorged'; previousBlockHash: string | null; transaction: Transaction | null };

export interface WaitOptions {
  /** Confirmações alvo. Padrão: recomendado pela rede (ou 1). Ignorado se a rede reporta finalização explícita. */
  confirmations?: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  onUpdate?: (u: TxUpdate) => void;
  signal?: AbortSignal;
}
export interface WaitResult {
  transaction: Transaction;
  confirmations: number | null;
  updates: number;
}
export interface WatchOptions {
  pollIntervalMs?: number;
  onError?: (e: unknown) => void;
}
export interface AddressWatch {
  stop(): void;
}

interface Deps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export class TransactionMonitor {
  private readonly svc: ChainIntelligence;
  private readonly d: Deps;
  constructor(svc: ChainIntelligence, d: Deps) {
    this.svc = svc;
    this.d = d;
  }

  async waitForTransaction(networkId: string, hash: string, o: WaitOptions): Promise<WaitResult> {
    const desc = this.svc.descriptorOf(networkId);
    const target = o.confirmations ?? desc.finality.recommendedConfirmations ?? 1;
    if (!Number.isInteger(target) || target < 1 || target > 10_000) throw new ChainIntelError('invalid_input', 'confirmations must be 1..10000');
    const timeoutMs = o.timeoutMs ?? 10 * 60_000;
    const poll = Math.max(10, o.pollIntervalMs ?? 3_000);
    const deadline = this.d.now() + timeoutMs;
    let seenBlockHash: string | null | undefined;
    let last: Transaction | null = null;
    let updates = 0;
    const emit = (u: TxUpdate): void => {
      updates++;
      o.onUpdate?.(u);
    };
    let lastKind = '';
    const once = (kind: string, u: TxUpdate): void => {
      if (kind !== lastKind) {
        lastKind = kind;
        emit(u);
      }
    };

    for (;;) {
      if (o.signal?.aborted) throw new ChainIntelError('timeout', 'monitoring aborted', { network: networkId, retriable: false });
      let tx: Transaction | null = null;
      try {
        tx = await this.svc.getTransaction(networkId, hash);
      } catch (e) {
        if (isChainError(e) && e.code === 'not_found') tx = null;
        else if (isChainError(e) && e.retriable) tx = last; // falha transitória: mantém o último estado e tenta de novo
        else throw e;
      }
      if (tx) {
        if (seenBlockHash !== undefined && seenBlockHash !== null && tx.block?.hash !== seenBlockHash) {
          emit({ type: 'reorged', previousBlockHash: seenBlockHash, transaction: tx.block ? tx : null });
          lastKind = '';
        }
        seenBlockHash = tx.block?.hash ?? null;
        last = tx;
        if (tx.status === 'failed' && tx.block) {
          emit({ type: 'failed', transaction: tx });
          return { transaction: tx, confirmations: await this.confirmations(networkId, tx), updates };
        }
        if (tx.block) {
          const conf = await this.confirmations(networkId, tx);
          const finalized = (tx.finality as Finality) === 'finalized';
          if (finalized && (o.confirmations === undefined || conf === null || conf >= target)) {
            emit({ type: 'finalized', transaction: tx, confirmations: conf });
            return { transaction: tx, confirmations: conf, updates };
          }
          if (conf !== null && conf >= target) {
            emit({ type: 'confirmed', transaction: tx, confirmations: conf });
            return { transaction: tx, confirmations: conf, updates };
          }
          once('included', { type: 'included', transaction: tx, confirmations: conf });
        } else once('pending', { type: 'pending', transaction: tx });
      } else if (last) {
        // existia e sumiu: reorg/descarte
        emit({ type: 'reorged', previousBlockHash: seenBlockHash ?? null, transaction: null });
        last = null;
        seenBlockHash = undefined;
        lastKind = '';
      } else once('pending', { type: 'pending', transaction: null });

      if (this.d.now() + poll > deadline) throw new ChainIntelError('timeout', 'timed out waiting for the transaction', { network: networkId, retriable: true, details: { lastStatus: last?.status ?? null, hash } });
      await this.d.sleep(poll);
    }
  }

  private async confirmations(networkId: string, tx: Transaction): Promise<number | null> {
    const n = tx.block?.number;
    if (!n || !/^\d+$/.test(n)) return null;
    try {
      const head = BigInt(await this.svc.latestBlockNumber(networkId));
      const c = head - BigInt(n) + 1n;
      return c < 0n ? 0 : Number(c);
    } catch {
      return null;
    }
  }

  watchAddress(networkId: string, address: string, onActivity: (items: TransactionSummary[]) => void, o: WatchOptions): AddressWatch {
    const poll = Math.max(10, o.pollIntervalMs ?? 10_000);
    let stopped = false;
    const seen = new Set<string>();
    let primed = false;
    const loop = async (): Promise<void> => {
      while (!stopped) {
        try {
          const page = await this.svc.getHistory(networkId, address, { limit: 50 });
          const fresh = page.items.filter((i) => !seen.has(i.hash));
          for (const i of page.items) seen.add(i.hash);
          if (primed && fresh.length > 0 && !stopped) onActivity(fresh.reverse());
          primed = true;
        } catch (e) {
          o.onError?.(e);
        }
        if (stopped) break;
        await this.d.sleep(poll);
      }
    };
    void loop();
    return { stop: () => void (stopped = true) };
  }
}
