import type { Clock } from '../providers/resilience.ts';

/** Estado de finalidade de um bloco indexado. Transações "pendentes" (mempool) NÃO são indexadas: ver docs/INDEXER.md. */
export type IndexFinality = 'confirmed' | 'finalized';
export type Level = IndexFinality;

export interface BlockRecord {
  network: string;
  /** Altura/slot em decimal. */
  height: string;
  hash: string;
  parentHeight: string | null;
  parentHash: string | null;
  /** Unix seconds (do bloco), se informado. */
  time: number | null;
  /** Total de transações no bloco segundo a cadeia (usado na reconciliação). */
  txCount: number;
  /** Quantas foram gravadas (escopo "watchlist" grava só as relevantes). */
  indexedTxCount: number;
  indexedAt: string;
  /** Id do endpoint que serviu o bloco. */
  source: string;
}
export interface TxRecord {
  network: string;
  signature: string;
  height: string;
  index: number;
  success: boolean;
  err: string | null;
  fee: string;
  signers: string[];
  programs: string[];
  time: number | null;
}
export type TransferKind = 'native' | 'spl-transfer' | 'spl-mint' | 'spl-burn';
export interface TransferRecord {
  id: string;
  network: string;
  height: string;
  signature: string;
  /** Índice da instrução de topo e, se interna, da instrução interna. */
  ix: number;
  inner: number | null;
  kind: TransferKind;
  from: string | null;
  to: string | null;
  fromOwner: string | null;
  toOwner: string | null;
  mint: string | null;
  /** Quantidade bruta (inteiro em texto, sem perda). */
  amount: string;
  decimals: number | null;
  program: string;
  time: number | null;
}
export interface TokenSeenRecord {
  network: string;
  mint: string;
  decimals: number | null;
  program: string | null;
  height: string;
}
export interface EventRecord {
  id: string;
  network: string;
  height: string;
  signature: string;
  program: string;
  logIndex: number;
  kind: 'anchor-data' | 'log';
  /** base64 (anchor-data) ou texto (log). */
  data: string;
  /** Primeiros 8 bytes em hex (discriminador Anchor), se anchor-data. */
  discriminator: string | null;
  truncated: boolean;
  time: number | null;
}

export interface Derived {
  txs: TxRecord[];
  transfers: TransferRecord[];
  tokens: TokenSeenRecord[];
  events: EventRecord[];
  /** (conta, assinatura) para consulta de histórico por conta. */
  accountLinks: { account: string; signature: string }[];
}

export interface Scope {
  /** all: grava todas as transações; watchlist: só as que tocam contas/programas/mints listados. */
  mode: 'all' | 'watchlist';
  accounts: string[];
  programs: string[];
  mints: string[];
  /** Também grava linhas "Program log:" como eventos (muito volume). */
  textLogs: boolean;
}
export const DEFAULT_SCOPE: Scope = { mode: 'all', accounts: [], programs: [], mints: [], textLogs: false };

export interface SourceBlock {
  height: string;
  hash: string;
  parentHeight: string | null;
  parentHash: string | null;
  time: number | null;
  txCount: number;
  /** Carga bruta da cadeia, entregue ao `derive` (não é gravada). */
  payload: unknown;
  /** Endpoint que serviu. */
  source: string;
}

/**
 * Contrato que cada rede implementa para ser indexada pelo mesmo motor. O motor não conhece nada de Solana:
 * futuras redes (EVM, Bitcoin, TRON…) só precisam implementar esta interface.
 */
export interface ChainSource {
  readonly network: string;
  readonly model: {
    /** "slot-with-skips": alturas podem não ter bloco (Solana). "contiguous": toda altura tem bloco. */
    heights: 'slot-with-skips' | 'contiguous';
    /** Quantas alturas antes da cabeça confirmada o motor espera para avançar sobre alturas vazias. */
    skipMargin: number;
    /** A rede expõe transações pendentes (mempool)? Se não, "pendente" não existe no índice. */
    pendingVisible: boolean;
  };
  heads(): Promise<{ latest: string; finalized: string }>;
  /** Alturas que têm bloco em [from, to] (inclusivo) no nível pedido, em ordem crescente. */
  listHeights(from: string, to: string, level: Level): Promise<string[]>;
  /** null = a altura não tem bloco (ex.: slot pulado). */
  fetchBlock(height: string, level: Level, o?: { crossCheck?: boolean }): Promise<SourceBlock | null>;
  /** Pura e determinística: mesmo bloco ⇒ mesmos registros. Lança se não conseguir interpretar (nunca descarta em silêncio). */
  derive(block: SourceBlock, scope: Scope): Derived;
  endpoints(): EndpointHealth[];
}

export type EndpointState = 'healthy' | 'degraded' | 'lagging' | 'down' | 'disabled';
export interface EndpointHealth {
  id: string;
  origin: string;
  role: 'primary' | 'secondary' | 'archive';
  enabled: boolean;
  state: EndpointState;
  /** Última altura reportada pelo nó. */
  height: number | null;
  lagSlots: number | null;
  latencyMs: number | null;
  successRatePct: number | null;
  consecutiveFailures: number;
  lastOkAt: string | null;
  lastError: string | null;
  downUntil: string | null;
}

// ───────────── armazenamento ─────────────
export interface BatchOp { c: string; k: string; v?: unknown }
export interface Batch { puts: { c: string; k: string; v: unknown }[]; dels: { c: string; k: string }[] }
export interface ScanOptions { prefix?: string; from?: string; to?: string; limit?: number; reverse?: boolean }
export interface IndexStore {
  /** Aplica TODAS as operações ou nenhuma, e só retorna depois de durável. */
  commit(b: Batch): Promise<void>;
  get<T = unknown>(c: string, k: string): T | undefined;
  scan<T = unknown>(c: string, o?: ScanOptions): [string, T][];
  count(c: string): number;
  close(): Promise<void>;
}
export const emptyBatch = (): Batch => ({ puts: [], dels: [] });

export interface Checkpoint {
  /** Maior altura totalmente processada (alturas vazias abaixo dela já foram confirmadas como puladas). */
  cursor: string;
  /** Tudo ≤ finalizedCursor está finalizado e verificado. */
  finalizedCursor: string;
  /** Primeira altura do índice. */
  startHeight: string;
  status: 'running' | 'blocked';
  blockedReason: string | null;
  updatedAt: string;
}

export interface SyncRun {
  id: string;
  mode: 'tail' | 'backfill' | 'finalize' | 'reprocess' | 'reconcile' | 'recovery';
  startedAt: string;
  endedAt: string;
  from: string | null;
  to: string | null;
  blocks: number;
  txs: number;
  transfers: number;
  events: number;
  error: string | null;
  endpoint: string | null;
}
export interface SyncLogEntry {
  id: string;
  ts: string;
  level: 'info' | 'warn' | 'error';
  kind: string;
  detail: Record<string, unknown>;
}

export interface IndexerConfig {
  start: { kind: 'height'; height: string } | { kind: 'latest'; back: number };
  scope: Scope;
  /** Quantas alturas por ciclo. */
  batchSpan: number;
  /** Buscas simultâneas (a gravação é sempre em ordem). */
  concurrency: number;
  /** Blocos por gravação atômica. */
  batchBlocks: number;
  pollMs: number;
  /** Janela máxima da passada de finalização por ciclo. */
  finalizeSpan: number;
  crossCheck: 'off' | 'finalized' | 'all';
  /** Alertas de atraso (em alturas, medido contra a cabeça confirmada). */
  lagWarn: number;
  lagCritical: number;
  /** Sem progresso por este tempo, havendo atraso, = parado. */
  stallMs: number;
  /** Mínimo de endpoints saudáveis para considerar a redundância íntegra. */
  minHealthyEndpoints: number;
  retry: { baseMs: number; maxMs: number };
  /** Máximo de execuções guardadas no histórico. */
  historyKeep: number;
}
export const DEFAULT_INDEXER_CONFIG: IndexerConfig = {
  start: { kind: 'latest', back: 0 }, scope: DEFAULT_SCOPE, batchSpan: 200, concurrency: 8, batchBlocks: 20, pollMs: 1000, finalizeSpan: 1000,
  crossCheck: 'off', lagWarn: 100, lagCritical: 1000, stallMs: 120_000, minHealthyEndpoints: 2, retry: { baseMs: 500, maxMs: 30_000 }, historyKeep: 1000,
};
export type { Clock };
