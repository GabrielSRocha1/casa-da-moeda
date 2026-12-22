import { ChainIntelError, isChainError } from '../model/errors.ts';
import type {
  AddressInfo, AssetQuery, Balance, Block, BlockRef, CapabilityMatrix, ChainEvent, Contract, EventQuery, FeeEstimate, Feature, NetworkDescriptor, Nft, Page, PageQuery, Token,
  Transaction, TransactionSummary, Transfer, TransferQuery, Verification, Wallet,
} from '../model/types.ts';
import { EndpointPool, FetchTransport, RpcError, type EndpointConfig, type PoolOptions, type Transport } from '../transport/http.ts';
import type { ChainAdapter } from './adapter.ts';
import type { NetworkRegistry } from './registry.ts';
import { TransactionMonitor, type AddressWatch, type WaitOptions, type WaitResult, type WatchOptions, type TxUpdate } from './monitor.ts';

export interface NetworkConfig {
  networkId: string;
  endpoints: EndpointConfig[];
  /** Opções da família/rede (ex.: bitcoin.backend, evm.maxLogRange, cardano.projectId via header). */
  options?: Record<string, unknown>;
  /** Substitui a identidade esperada do descritor (ex.: hash de gênese da TRON informado pelo operador). */
  expectedIdentity?: { kind: string; value: string };
  /** Só para ambientes de teste/desenvolvimento: dispensa a conferência de identidade. */
  skipIdentityCheck?: boolean;
}

export interface ServiceOptions {
  registry: NetworkRegistry;
  networks: NetworkConfig[];
  transport?: Transport;
  pool?: PoolOptions;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type NetworkStatus = 'ready' | 'unverified' | 'identity-unchecked' | 'identity-mismatch' | 'not-configured';
export interface NetworkInfo {
  descriptor: NetworkDescriptor;
  configured: boolean;
  status: NetworkStatus;
  verification: Verification | null;
  capabilities: CapabilityMatrix | null;
  notices: readonly string[];
}

interface Entry {
  adapter: ChainAdapter;
  state: 'unverified' | 'ok' | 'unchecked' | 'mismatch';
  mismatch?: { expected: string | null; actual: string | null };
}

const NUM = /^\d{1,30}$/;

/** Garante que o adaptador implementa o método (defesa em profundidade além da matriz de capacidades). */
function need<K extends keyof ChainAdapter>(a: ChainAdapter, k: K): NonNullable<ChainAdapter[K]> {
  const f = a[k];
  if (typeof f !== 'function') throw new ChainIntelError('unsupported_feature', `${a.descriptor.networkId} does not implement ${String(k)}`, { network: a.descriptor.networkId });
  return (f as (...x: unknown[]) => unknown).bind(a) as NonNullable<ChainAdapter[K]>;
}

/** Fachada única: valida/normaliza entradas, confere capacidades e identidade da rede, e traduz erros. */
export class ChainIntelligence {
  private readonly registry: NetworkRegistry;
  private readonly entries = new Map<string, Entry>();
  private readonly monitor: TransactionMonitor;
  private readonly now: () => number;

  constructor(opts: ServiceOptions) {
    this.registry = opts.registry;
    this.now = opts.now ?? Date.now;
    const transport = opts.transport ?? new FetchTransport();
    for (const cfg of opts.networks) {
      if (this.entries.has(cfg.networkId)) throw new ChainIntelError('invalid_input', `duplicate network config: ${cfg.networkId}`);
      const base = this.registry.descriptor(cfg.networkId);
      const descriptor: NetworkDescriptor = cfg.expectedIdentity ? { ...base, identity: { ...cfg.expectedIdentity } } : base;
      const fam = this.registry.family(descriptor.family);
      const pool = new EndpointPool(cfg.endpoints, transport, { ...(opts.pool ?? {}), now: this.now, ...(opts.sleep ? { sleep: opts.sleep } : {}) });
      const makePool = (eps: EndpointConfig[]): EndpointPool => new EndpointPool(eps, transport, { ...(opts.pool ?? {}), now: this.now, ...(opts.sleep ? { sleep: opts.sleep } : {}) });
      const adapter = fam.factory(descriptor, { pool, options: cfg.options ?? {}, now: this.now, makePool });
      const state: Entry['state'] = cfg.skipIdentityCheck ? 'unchecked' : descriptor.identity ? 'unverified' : 'unchecked';
      this.entries.set(cfg.networkId, { adapter, state });
    }
    this.monitor = new TransactionMonitor(this, { now: this.now, sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))) });
  }

  // ───────────── descoberta ─────────────
  listNetworks(): NetworkInfo[] {
    return this.registry.descriptors().map((descriptor) => {
      const e = this.entries.get(descriptor.networkId);
      if (!e) return { descriptor, configured: false, status: 'not-configured', verification: null, capabilities: null, notices: [] };
      const status: NetworkStatus = e.state === 'ok' ? 'ready' : e.state === 'mismatch' ? 'identity-mismatch' : e.state === 'unchecked' ? 'identity-unchecked' : 'unverified';
      return { descriptor: e.adapter.descriptor, configured: true, status, verification: e.adapter.verification, capabilities: e.adapter.capabilities, notices: [...(e.adapter.notices ?? []), ...(e.adapter.descriptor.identity === null ? ['network identity cannot be verified: no expected identity is known for this network (set expectedIdentity to enable the check)'] : [])] };
    });
  }
  getCapabilities(networkId: string): CapabilityMatrix {
    return this.entry(networkId).adapter.capabilities;
  }
  /** Quais redes registradas aceitam este texto como endereço (útil quando a rede não é informada). */
  detectAddress(input: string): { networkId: string; address: AddressInfo }[] {
    const out: { networkId: string; address: AddressInfo }[] = [];
    for (const d of this.registry.descriptors()) {
      try {
        out.push({ networkId: d.networkId, address: this.registry.family(d.family).codec.address(input, d) });
      } catch {
        /* não é endereço desta rede */
      }
    }
    return out;
  }
  normalizeAddress(networkId: string, input: string): AddressInfo {
    const d = this.registry.descriptor(networkId);
    return this.registry.family(d.family).codec.address(this.str(input, 'address', 512), d);
  }
  /** Verifica a identidade de todas as redes configuradas (chainId, gênese…). Nunca lança: devolve o resultado por rede. */
  async verifyAll(): Promise<Record<string, NetworkStatus | 'error'>> {
    const out: Record<string, NetworkStatus | 'error'> = {};
    for (const id of this.entries.keys()) {
      try {
        await this.ensure(id);
      } catch {
        /* estado registrado abaixo */
      }
      const e = this.entries.get(id)!;
      out[id] = e.state === 'ok' ? 'ready' : e.state === 'mismatch' ? 'identity-mismatch' : e.state === 'unchecked' ? 'identity-unchecked' : 'unverified';
    }
    return out;
  }

  // ───────────── consultas ─────────────
  getBlock(networkId: string, ref: BlockRef | string = 'latest'): Promise<Block> {
    return this.run(networkId, 'block', async (a, d) => {
      let r: BlockRef;
      if (ref === 'latest' || ref === 'finalized') r = ref;
      else if (typeof ref === 'string') r = NUM.test(ref) ? { number: ref } : { hash: ref.trim() };
      else if ('number' in ref) r = { number: this.num(ref.number, 'block number') };
      else r = { hash: this.str(ref.hash, 'block hash', 200) };
      return need(a, 'getBlock')(r);
    });
  }
  getTransaction(networkId: string, hash: string): Promise<Transaction> {
    return this.run(networkId, 'transaction', (a, d, c) => need(a, 'getTransaction')(c.txHash(this.str(hash, 'hash', 200), d)));
  }
  getWallet(networkId: string, address: string): Promise<Wallet> {
    return this.run(networkId, 'wallet', (a, d, c) => need(a, 'getWallet')(c.address(this.str(address, 'address', 512), d).canonical));
  }
  getBalance(networkId: string, address: string, asset: AssetQuery = {}): Promise<Balance> {
    return this.run(networkId, asset.token ? 'tokenBalances' : 'balance', (a, d, c) => {
      const addr = c.address(this.str(address, 'address', 512), d).canonical;
      const q: AssetQuery = asset.token ? { token: c.tokenId(asset.token, d) } : {};
      return need(a, 'getBalance')(addr, q);
    });
  }
  getTokenBalances(networkId: string, address: string, opts: PageQuery & { tokens?: string[] } = {}): Promise<Page<Balance>> {
    return this.run(networkId, 'tokenBalances', (a, d, c) => {
      const addr = c.address(this.str(address, 'address', 512), d).canonical;
      const tokens = opts.tokens?.map((t) => c.tokenId(t, d));
      if (tokens && tokens.length > 50) throw new ChainIntelError('invalid_input', 'at most 50 tokens per request');
      return need(a, 'getTokenBalances')(addr, { ...this.page(opts), ...(tokens ? { tokens } : {}) });
    });
  }
  getToken(networkId: string, id: string): Promise<Token> {
    return this.run(networkId, 'token', (a, d, c) => need(a, 'getToken')(c.tokenId(this.str(id, 'token', 400), d)));
  }
  getContract(networkId: string, address: string): Promise<Contract> {
    return this.run(networkId, 'contract', (a, d, c) => need(a, 'getContract')(c.address(this.str(address, 'address', 512), d).canonical));
  }
  getTransfers(networkId: string, q: TransferQuery): Promise<Page<Transfer>> {
    return this.run(networkId, 'transfers', (a, d, c) => {
      const n: TransferQuery = { ...this.page(q) };
      if (q.txHash !== undefined) n.txHash = c.txHash(this.str(q.txHash, 'txHash', 200), d);
      if (q.address !== undefined) n.address = c.address(this.str(q.address, 'address', 512), d).canonical;
      if (q.asset !== undefined) n.asset = c.tokenId(q.asset, d);
      for (const k of ['fromBlock', 'toBlock', 'blockNumber'] as const) if (q[k] !== undefined) n[k] = this.num(q[k]!, k);
      if (!n.txHash && !n.address && !n.blockNumber && !n.asset) throw new ChainIntelError('invalid_input', 'provide txHash, address, asset or blockNumber');
      return need(a, 'getTransfers')(n);
    });
  }
  getNfts(networkId: string, address: string, q: PageQuery = {}): Promise<Page<Nft>> {
    return this.run(networkId, 'nft', (a, d, c) => need(a, 'getNfts')(c.address(this.str(address, 'address', 512), d).canonical, this.page(q)));
  }
  getNft(networkId: string, collection: string, tokenId: string): Promise<Nft> {
    return this.run(networkId, 'nft', (a, d, c) => {
      const col = this.str(collection, 'collection', 400);
      let norm: string;
      try {
        norm = c.address(col, d).canonical; // coleção = contrato/endereço quando a família tem isso
      } catch {
        try {
          norm = c.tokenId(col, d);
        } catch {
          if (!/^[\w:.\-]{1,200}$/.test(col)) throw new ChainIntelError('invalid_input', 'invalid collection');
          norm = col; // coleção opaca (ex.: Emissor:Taxon no XRPL)
        }
      }
      return need(a, 'getNft')(norm, this.str(tokenId, 'tokenId', 100));
    });
  }
  getEvents(networkId: string, q: EventQuery): Promise<Page<ChainEvent>> {
    return this.run(networkId, 'events', (a, d, c) => {
      const n: EventQuery = { ...this.page(q), ...(q.native ? { native: q.native } : {}) };
      if (q.txHash !== undefined) n.txHash = c.txHash(this.str(q.txHash, 'txHash', 200), d);
      if (q.emitter !== undefined) n.emitter = c.address(this.str(q.emitter, 'emitter', 512), d).canonical;
      for (const k of ['fromBlock', 'toBlock', 'blockNumber'] as const) if (q[k] !== undefined) n[k] = this.num(q[k]!, k);
      if (!n.txHash && !n.emitter && !n.blockNumber && !n.fromBlock) throw new ChainIntelError('invalid_input', 'provide txHash, emitter, blockNumber or fromBlock');
      return need(a, 'getEvents')(n);
    });
  }
  getFees(networkId: string): Promise<FeeEstimate> {
    return this.run(networkId, 'fees', (a) => need(a, 'getFees')());
  }
  getHistory(networkId: string, address: string, q: PageQuery = {}): Promise<Page<TransactionSummary>> {
    return this.run(networkId, 'history', (a, d, c) => need(a, 'getHistory')(c.address(this.str(address, 'address', 512), d).canonical, this.page(q)));
  }

  // ───────────── monitoramento ─────────────
  /** Acompanha uma transação até confirmar/finalizar (detecta reorg). */
  async waitForTransaction(networkId: string, hash: string, opts: WaitOptions = {}): Promise<WaitResult> {
    this.cap(networkId, 'monitoring');
    return this.monitor.waitForTransaction(networkId, hash, opts);
  }
  /** Observa atividade nova de um endereço por polling do histórico (sem reenviar o passado). */
  watchAddress(networkId: string, address: string, onActivity: (items: TransactionSummary[]) => void, opts: WatchOptions = {}): AddressWatch {
    this.cap(networkId, 'monitoring');
    return this.monitor.watchAddress(networkId, address, onActivity, opts);
  }
  /** @internal usado pelo monitor */
  async latestBlockNumber(networkId: string): Promise<string> {
    const e = await this.ensure(networkId);
    return this.guard(networkId, () => e.adapter.getLatestBlockNumber());
  }
  /** @internal */
  descriptorOf(networkId: string): NetworkDescriptor {
    return this.entry(networkId).adapter.descriptor;
  }
  static asUpdate(u: TxUpdate): TxUpdate {
    return u;
  }

  // ───────────── internos ─────────────
  private entry(networkId: string): Entry {
    this.registry.descriptor(networkId); // not_found se a rede nem existe
    const e = this.entries.get(networkId);
    if (!e) throw new ChainIntelError('not_configured', `network "${networkId}" is registered but has no configured endpoint`, { network: networkId });
    return e;
  }
  private cap(networkId: string, feature: Feature): void {
    const c = this.entry(networkId).adapter.capabilities[feature];
    if (c.level === 'unsupported') {
      throw new ChainIntelError('unsupported_feature', `${networkId} does not support "${feature}": ${c.reason ?? 'unsupported'}${c.requires ? ` (requires: ${c.requires})` : ''}`, {
        network: networkId, feature, retriable: false, details: { reason: c.reason ?? null, requires: c.requires ?? null },
      });
    }
  }
  private async ensure(networkId: string): Promise<Entry> {
    const e = this.entry(networkId);
    if (e.state === 'ok' || e.state === 'unchecked') return e;
    if (e.state === 'mismatch') throw this.mismatchError(networkId, e);
    const r = await this.guard(networkId, () => e.adapter.verifyNetwork());
    if (!r.ok) {
      e.state = 'mismatch';
      e.mismatch = { expected: r.expected, actual: r.actual };
      throw this.mismatchError(networkId, e);
    }
    e.state = 'ok';
    return e;
  }
  private mismatchError(networkId: string, e: Entry): ChainIntelError {
    return new ChainIntelError('network_mismatch', `endpoint for "${networkId}" is not that network (expected ${e.mismatch?.expected ?? '?'}, got ${e.mismatch?.actual ?? '?'}); refusing to serve data`, {
      network: networkId, retriable: false, details: { expected: e.mismatch?.expected ?? null, actual: e.mismatch?.actual ?? null },
    });
  }
  /** Permite reavaliar após corrigir o endpoint. */
  resetVerification(networkId: string): void {
    const e = this.entry(networkId);
    if (e.state === 'mismatch' || e.state === 'ok') e.state = e.adapter.descriptor.identity ? 'unverified' : 'unchecked';
    delete e.mismatch;
  }

  private async run<T>(networkId: string, feature: Feature, fn: (a: ChainAdapter, d: NetworkDescriptor, codec: import('./codecs.ts').FamilyCodec) => Promise<T>): Promise<T> {
    this.cap(networkId, feature);
    const e = await this.ensure(networkId);
    const d = e.adapter.descriptor;
    const codec = this.registry.family(d.family).codec;
    return this.guard(networkId, () => fn(e.adapter, d, codec), feature);
  }
  private async guard<T>(networkId: string, fn: () => Promise<T>, feature?: Feature): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isChainError(e)) {
        if (e.network === undefined || (feature && e.feature === undefined)) {
          throw new ChainIntelError(e.code, e.message, { network: networkId, ...(feature ? { feature } : {}), retriable: e.retriable, ...(e.details ? { details: e.details } : {}) });
        }
        throw e;
      }
      if (e instanceof RpcError && (e.rpcCode === -32005 || /rate.?limit|too many requests|limit exceeded/i.test(e.message))) {
        // EIP-1474 -32005 e mensagens equivalentes: limite do provedor, vale tentar de novo depois.
        throw new ChainIntelError('rate_limited', `node error: ${e.message}`, { network: networkId, ...(feature ? { feature } : {}), retriable: true, details: { rpcCode: e.rpcCode } });
      }
      if (e instanceof RpcError) throw new ChainIntelError('upstream_error', `node error: ${e.message}`, { network: networkId, ...(feature ? { feature } : {}), retriable: false, details: { rpcCode: e.rpcCode } });
      // Falha ao interpretar dados externos: não vaza detalhes internos, mas é identificável.
      throw new ChainIntelError('data_inconsistent', 'unexpected upstream data shape', { network: networkId, ...(feature ? { feature } : {}), retriable: false });
    }
  }
  private str(v: unknown, what: string, max: number): string {
    if (typeof v !== 'string' || v.trim().length === 0 || v.length > max) throw new ChainIntelError('invalid_input', `invalid ${what}`);
    return v;
  }
  private num(v: unknown, what: string): string {
    if (typeof v !== 'string' || !NUM.test(v)) throw new ChainIntelError('invalid_input', `${what} must be a decimal string`);
    return v.replace(/^0+(?=\d)/, '');
  }
  private page<T extends PageQuery>(q: T): { cursor?: string; limit?: number } {
    const out: { cursor?: string; limit?: number } = {};
    if (q.cursor !== undefined) out.cursor = this.str(q.cursor, 'cursor', 1000);
    if (q.limit !== undefined) {
      if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 200) throw new ChainIntelError('invalid_input', 'limit must be 1..200');
      out.limit = q.limit;
    }
    return out;
  }
}
