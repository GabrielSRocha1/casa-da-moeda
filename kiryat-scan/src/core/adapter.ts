import type {
  AssetQuery, Balance, Block, BlockRef, CapabilityMatrix, ChainEvent, Contract, EventQuery, FeeEstimate, NetworkDescriptor, Nft, Page, PageQuery, Token,
  Transaction, TransactionSummary, Transfer, TransferQuery, Verification, Wallet, Capability, Feature,
} from '../model/types.ts';
import { FEATURES } from '../model/types.ts';
import type { EndpointConfig, EndpointPool } from '../transport/http.ts';

export interface NetworkIdentityCheck {
  ok: boolean;
  expected: string | null;
  actual: string | null;
}

/**
 * Contrato que toda rede implementa. Métodos de recursos `unsupported` simplesmente não existem:
 * o serviço consulta `capabilities` ANTES de chamar e devolve `unsupported_feature` com o motivo.
 * Os endereços e hashes recebidos já estão normalizados pelo codec da família.
 */
export interface ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities: CapabilityMatrix;
  /** 'fixture' = testado só contra respostas simuladas; 'live' = comprovado contra nó real. */
  readonly verification: Verification;
  /** Avisos operacionais permanentes (ex.: API em descontinuação, identidade não verificável). */
  readonly notices?: readonly string[];
  verifyNetwork(): Promise<NetworkIdentityCheck>;
  getLatestBlockNumber(): Promise<string>;
  getBlock?(ref: BlockRef): Promise<Block>;
  getTransaction?(hash: string): Promise<Transaction>;
  getWallet?(address: string): Promise<Wallet>;
  getBalance?(address: string, asset?: AssetQuery): Promise<Balance>;
  getTokenBalances?(address: string, opts: PageQuery & { tokens?: string[] }): Promise<Page<Balance>>;
  getToken?(id: string): Promise<Token>;
  getContract?(address: string): Promise<Contract>;
  getTransfers?(q: TransferQuery): Promise<Page<Transfer>>;
  getNfts?(address: string, q: PageQuery): Promise<Page<Nft>>;
  getNft?(collection: string, tokenId: string): Promise<Nft>;
  getEvents?(q: EventQuery): Promise<Page<ChainEvent>>;
  getFees?(): Promise<FeeEstimate>;
  getHistory?(address: string, q: PageQuery): Promise<Page<TransactionSummary>>;
}

export interface AdapterContext {
  pool: EndpointPool;
  /** Opções específicas da família/rede fornecidas pelo operador. */
  options: Record<string, unknown>;
  now: () => number;
  /** Cria um pool extra (ex.: provedor de histórico/indexador) com o mesmo transporte e políticas. */
  makePool: (endpoints: EndpointConfig[]) => EndpointPool;
}
export type AdapterFactory = (descriptor: NetworkDescriptor, ctx: AdapterContext) => ChainAdapter;

export const U = (reason: string, requires?: string): Capability => ({ level: 'unsupported', reason, ...(requires ? { requires } : {}) });
export const P = (reason: string, requires?: string): Capability => ({ level: 'partial', reason, ...(requires ? { requires } : {}) });
export const S: Capability = { level: 'supported' };

/** Monta a matriz exigindo que todos os recursos sejam declarados explicitamente. */
export function matrix(m: Record<Feature, Capability>): CapabilityMatrix {
  for (const f of FEATURES) {
    const c = m[f];
    if (!c) throw new Error(`capability not declared: ${f}`);
    if (c.level !== 'supported' && !c.reason) throw new Error(`capability ${f} needs a reason`);
  }
  return m;
}

export const emptyPage = <T>(warnings: string[] = []): Page<T> => ({ items: [], nextCursor: null, warnings });
export const clampLimit = (n: number | undefined, def = 25, max = 100): number => Math.max(1, Math.min(n ?? def, max));

/** `monitoring` deriva das capacidades de transação (rastreio) e histórico (observação de endereço). */
export function monitoringFrom(tx: Capability, hist: Capability): Capability {
  const t = tx.level !== 'unsupported';
  const h = hist.level !== 'unsupported';
  if (t && h && tx.level === 'supported' && hist.level === 'supported') return S;
  if (t && h) return P('transaction tracking and address watching both work, with the restrictions of transaction/history');
  if (t) return P('transaction tracking only; address watching needs the history capability', hist.requires);
  if (h) return P('address watching only (by polling history); transaction tracking by hash is unavailable', tx.requires);
  return U('neither transaction lookup nor address history is available, so there is nothing to poll', tx.requires ?? hist.requires);
}
