import { ChainIntelError, isChainError } from '../model/errors.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { amountFromRaw } from '../model/amount.ts';
import type { ChainIntelligence, NetworkInfo } from '../core/service.ts';
import type { Balance, Block, ChainEvent, Contract, Feature, Finality, Nft, Page, Token, Transaction, TransactionSummary, Transfer, Wallet } from '../model/types.ts';
import type { Indexer } from '../indexer/engine.ts';
import type { IndexQuery } from '../indexer/query.ts';
import type { BlockRecord, EventRecord, TransferRecord, TxRecord } from '../indexer/types.ts';
import { STANDARD_ABIS } from './standards.ts';
import { TokenIntelligence } from '../token/service.ts';
import { compareTokens, parseItems } from '../token/compare.ts';
import type { Comparison, TokenProfile } from '../token/types.ts';
import type {
  BlockPage, BlockSummary, ContractPage, ContractVerificationSource, FinalityInfo, HomeData, Interpretation, NetworkCard, PriceSource, QueryKind, SearchResponse, Section, TokenDirectory, TokenMatch, TxPage, TxSummaryLite, VerifiedContract,
} from './types.ts';

export type ScanBackend = Pick<ChainIntelligence, 'listNetworks' | 'detectAddress' | 'normalizeAddress' | 'getBlock' | 'getTransaction' | 'getWallet' | 'getBalance' | 'getTokenBalances' | 'getToken' | 'getContract' | 'getTransfers' | 'getNfts' | 'getEvents' | 'getFees' | 'getHistory'>;
export interface LocalIndex { query: IndexQuery; indexer?: Indexer }
export interface ScanServiceOptions {
  backend: ScanBackend;
  /** Índices próprios por rede (hoje: Solana, do PROMPT 06). */
  localIndexes?: Record<string, LocalIndex>;
  /** Análise de tokens (PROMPT 08). Sem isto, uma instância padrão é criada, sem fontes de terceiros. */
  intel?: TokenIntelligence;
  tokens?: TokenDirectory;
  verification?: ContractVerificationSource;
  prices?: PriceSource;
  now?: () => number;
  /** TTLs de cache em ms. */
  cache?: { fastMs?: number; slowMs?: number; max?: number };
  /** Máx. de redes consultadas por busca para confirmar existência. */
  maxProbe?: number;
  probeTimeoutMs?: number;
  homeBlocks?: number;
  homeTxDetails?: number;
  /** Ordem de exibição das redes (ids). As listadas vêm primeiro, nessa ordem; a primeira habilitada é a rede padrão da interface. */
  networkOrder?: string[];
  /** true = a interface e a busca só enxergam as redes configuradas (as demais do catálogo não aparecem nem como desabilitadas). */
  onlyConfigured?: boolean;
}

/** Resposta jsonParsed de getAccountInfo cuja conta é um mint dos programas de token (dado lido da rede, não inferido do formato). */
function isSolanaMintAccount(native: unknown): boolean {
  const v = (native as { value?: { owner?: unknown; data?: { program?: unknown; parsed?: { type?: unknown } } } } | null)?.value;
  const program = v?.data?.program;
  return v?.data?.parsed?.type === 'mint' && (program === 'spl-token' || program === 'spl-token-2022');
}

const NET_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const HEX64 = /^(0x)?[0-9a-fA-F]{64}$/;
const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const DIGITS = /^\d{1,30}$/;
const enc = encodeURIComponent;
const HEX_TX_FAMILIES = new Set(['evm', 'tron', 'bitcoin', 'xrpl', 'stellar', 'ton', 'cardano', 'aptos', 'polkadot']);

const ts = (sec: number | null) => (sec === null ? null : { unixMs: sec * 1000, iso: new Date(sec * 1000).toISOString() });

export class ScanService {
  readonly o: ScanServiceOptions;
  private readonly backend: ScanBackend;
  private readonly local: Record<string, LocalIndex>;
  private readonly cache: TtlCache;
  private readonly intel: TokenIntelligence;
  private readonly now: () => number;
  private readonly fast: number;
  private readonly slow: number;

  constructor(o: ScanServiceOptions) {
    this.o = o;
    this.backend = o.backend;
    this.local = o.localIndexes ?? {};
    this.now = o.now ?? Date.now;
    this.fast = o.cache?.fastMs ?? 4000;
    this.slow = o.cache?.slowMs ?? 60_000;
    this.cache = new TtlCache(this.now, o.cache?.max ?? 2000);
    this.intel = o.intel ?? new TokenIntelligence({ backend: o.backend, localIndexes: this.local, now: this.now });
  }

  /** Perfil completo de um token, com a origem de cada dado (on-chain, terceiros, estimado, indisponível). */
  tokenIntelligence(network: string, id: string, o: { priceDays?: number; holdersLimit?: number } = {}): Promise<TokenProfile> {
    this.net(network);
    return this.intel.profile(network, id, o);
  }
  /** Comparação lado a lado de 2 a 5 tokens (`rede:id,rede:id`). Não ordena nem classifica. */
  compareTokens(items: string): Promise<Comparison> {
    return compareTokens(this.intel, parseItems(items), this.now);
  }

  // ───────────── utilidades ─────────────
  net(network: string): NetworkInfo {
    if (typeof network !== 'string' || !NET_RE.test(network)) throw new ChainIntelError('invalid_input', 'invalid network id');
    const info = this.backend.listNetworks().find((n) => n.descriptor.networkId === network);
    if (!info) throw new ChainIntelError('not_found', `unknown network: ${network}`);
    if (!info.configured) throw new ChainIntelError('not_configured', `network ${network} is not enabled in this instance`, { network });
    return info;
  }
  private fail(e: unknown, source: string): Section<never> {
    if (isChainError(e)) {
      if (e.code === 'unsupported_feature') return { state: 'unsupported', data: null, reason: e.message, source: null };
      if (e.code === 'not_found') return { state: 'unavailable', data: null, reason: e.message, source };
      return { state: 'error', data: null, reason: `${e.code}: ${e.message}`.slice(0, 300), source, retriable: e.retriable };
    }
    return { state: 'error', data: null, reason: 'internal error', source, retriable: false };
  }
  /** Executa uma consulta respeitando a matriz de capacidades e convertendo falhas em estado de seção. */
  private async sec<T>(info: NetworkInfo, feature: Feature | null, source: string, fn: () => Promise<T>, warn: (d: T) => string[] = () => []): Promise<Section<T>> {
    const warnings: string[] = [];
    const cap = feature && info.capabilities ? info.capabilities[feature] : null;
    if (cap?.level === 'unsupported') return { state: 'unsupported', data: null, reason: cap.reason ?? 'not supported by this network adapter', ...(cap.requires ? { requires: cap.requires } : {}), source: null };
    if (cap?.level === 'partial') warnings.push(cap.reason ?? 'partial support');
    try {
      const data = await fn();
      warnings.push(...warn(data));
      return { state: warnings.length ? 'partial' : 'ok', data, source, ...(warnings.length ? { warnings } : {}) };
    } catch (e) {
      return this.fail(e, source);
    }
  }
  private pageSec<T>(info: NetworkInfo, feature: Feature, fn: () => Promise<Page<T>>): Promise<Section<Page<T>>> {
    return this.sec(info, feature, 'rpc', fn, (p) => p.warnings);
  }
  private loc(network: string): LocalIndex | null {
    return this.local[network] ?? null;
  }
  private latestNumber(info: NetworkInfo): Promise<string | null> {
    return this.cache.get(`latest|${info.descriptor.networkId}`, this.fast, async () => (await this.backend.getBlock(info.descriptor.networkId, 'latest')).number);
  }

  // ───────────── redes ─────────────
  /** Redes visíveis ao público: o catálogo inteiro, ou só as configuradas quando onlyConfigured. */
  private catalog(): NetworkInfo[] {
    const all = this.backend.listNetworks();
    return this.o.onlyConfigured ? all.filter((n) => n.configured) : all;
  }
  networks(): NetworkCard[] {
    const order = this.o.networkOrder ?? [];
    const rank = (id: string): number => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
    const list = this.catalog();
    // ordenação estável: as redes fora de networkOrder mantêm a ordem do catálogo
    return list.map((n, i) => ({ n, i })).sort((a, b) => rank(a.n.descriptor.networkId) - rank(b.n.descriptor.networkId) || a.i - b.i).map(({ n }) => ({
      networkId: n.descriptor.networkId, name: n.descriptor.name, blockchain: n.descriptor.blockchain, family: n.descriptor.family, environment: n.descriptor.environment,
      nativeSymbol: n.descriptor.nativeAsset.symbol, configured: n.configured, status: n.status, verification: n.verification, finalityModel: n.descriptor.finality.model,
      localIndex: n.descriptor.networkId in this.local,
      features: n.capabilities ? Object.fromEntries(Object.entries(n.capabilities).map(([k, v]) => [k, v.level])) : null,
      notices: [...n.notices],
    }));
  }

  // ───────────── busca universal ─────────────
  async search(raw: string, o: { network?: string | undefined; resolve?: boolean | undefined } = {}): Promise<SearchResponse> {
    const q = (raw ?? '').trim();
    if (q.length === 0 || q.length > 256) throw new ChainIntelError('invalid_input', 'query must have 1 to 256 characters');
    if (/[\u0000-\u001f]/.test(q)) throw new ChainIntelError('invalid_input', 'query contains control characters');
    const all = this.catalog();
    const configured = all.filter((n) => n.configured);
    const scope = o.network ? [this.net(o.network)] : configured;
    const notes: string[] = [];
    const out: Interpretation[] = [];
    const add = (n: NetworkInfo, kind: QueryKind, value: string, confidence: Interpretation['confidence'], note?: string): void => {
      const id = n.descriptor.networkId;
      const path = kind === 'transaction' ? 'tx' : kind;
      out.push({ kind, network: id, networkName: n.descriptor.name, value, href: `/n/${id}/${path}/${enc(value)}`, confidence, exists: null, ...(note ? { note } : {}) });
    };
    const isHex64 = HEX64.test(q);
    if (DIGITS.test(q)) for (const n of scope) add(n, 'block', q, scope.length === 1 ? 'exact' : 'candidate', 'block number / height / slot');
    if (isHex64) {
      for (const n of scope) if (HEX_TX_FAMILIES.has(n.descriptor.family)) { add(n, 'transaction', q, 'candidate'); add(n, 'block', q, 'candidate', 'block hash'); }
    } else if (B58.test(q) && q.length >= 86 && q.length <= 88) {
      for (const n of scope) if (n.descriptor.family === 'solana') add(n, 'transaction', q, 'exact', 'Solana signature');
    } else if (B58.test(q) && q.length >= 43 && q.length <= 44 && !DIGITS.test(q)) {
      for (const n of scope) if (n.descriptor.family === 'sui') add(n, 'transaction', q, 'candidate', 'Sui digest');
    }
    if (!DIGITS.test(q)) {
      const det = this.backend.detectAddress(q);
      const ok = new Set(scope.map((n) => n.descriptor.networkId));
      let hidden = 0;
      for (const d of det) {
        if (!ok.has(d.networkId)) { if (!o.network) hidden++; continue; }
        const n = scope.find((x) => x.descriptor.networkId === d.networkId)!;
        add(n, 'address', d.address.canonical, det.filter((x) => ok.has(x.networkId)).length === 1 ? 'exact' : 'candidate', `format: ${d.address.format}`);
      }
      if (hidden) notes.push(`${hidden} network(s) accept this format but are not enabled in this instance.`);
    }
    // sondagem de existência (limitada e com tempo máximo)
    if (o.resolve && out.length) {
      const order = [...out].sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'exact' ? -1 : 1));
      const probe = order.slice(0, this.o.maxProbe ?? 6);
      await Promise.all(probe.map((it) => this.probe(it)));
      if (order.length > probe.length) notes.push(`Existence was checked on ${probe.length} of ${order.length} candidates; narrow the search by choosing a network.`);
    } else if (out.length) notes.push('Existence was not verified on-chain (resolve is off).');
    out.sort((a, b) => (a.exists === b.exists ? 0 : a.exists === true ? -1 : b.exists === true ? 1 : a.exists === null ? -1 : 1));
    // tokens e redes por texto
    const tokens = DIGITS.test(q) || isHex64 ? [] : await this.searchTokens(q, o.network);
    const lower = q.toLowerCase();
    const networks = q.length >= 2 ? all.filter((n) => n.descriptor.networkId.includes(lower) || n.descriptor.name.toLowerCase().includes(lower)).map((n) => ({ networkId: n.descriptor.networkId, name: n.descriptor.name, href: `/n/${n.descriptor.networkId}` })) : [];
    if (!this.o.tokens && tokens.length === 0 && /^[\p{L}\p{N} ._-]{2,40}$/u.test(q) && !out.length) notes.push('Token search covers native assets and the directory configured by the operator; no token directory is configured, so tokens can only be found by contract/mint address.');
    return { query: q, interpretations: out.slice(0, 40), tokens, networks, notes };
  }
  private async probe(it: Interpretation): Promise<void> {
    const timeout = this.o.probeTimeoutMs ?? 6000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), timeout); });
    try {
      const work = (async (): Promise<void> => {
        if (it.kind === 'transaction') { await this.backend.getTransaction(it.network, it.value); it.exists = true; }
        else if (it.kind === 'block') { await this.backend.getBlock(it.network, DIGITS.test(it.value) ? { number: it.value } : { hash: it.value }); it.exists = true; }
        else {
          const w = await this.backend.getWallet(it.network, it.value);
          if (w.isContract) { it.kind = 'contract'; it.href = `/n/${it.network}/contract/${enc(it.value)}`; }
          // Solana: a conta consultada É um mint (SPL Token ou Token-2022) → a busca leva à página do token, não à de endereço.
          else if (isSolanaMintAccount(w.native)) { it.kind = 'token'; it.href = `/n/${it.network}/token/${enc(it.value)}`; it.note = 'token mint'; }
          it.exists = w.exists === null ? (w.isContract ? true : null) : w.exists;
          if (it.exists === null) it.note = `${it.note ?? ''}${it.note ? ' · ' : ''}valid address; this network does not distinguish unused from non-existent accounts`;
        }
      })();
      const r = await Promise.race([work.then(() => 'ok' as const), limit]);
      if (r === 'timeout') { it.note = 'check timed out'; work.catch(() => undefined); }
    } catch (e) {
      if (isChainError(e) && e.code === 'not_found') it.exists = false;
      else it.note = `could not verify (${isChainError(e) ? e.code : 'error'})`;
    } finally {
      clearTimeout(timer);
    }
  }
  private async searchTokens(q: string, network?: string): Promise<TokenMatch[]> {
    const out: TokenMatch[] = [];
    const lower = q.toLowerCase();
    for (const n of this.catalog()) {
      if (network && n.descriptor.networkId !== network) continue;
      const a = n.descriptor.nativeAsset;
      if (a.symbol.toLowerCase() === lower || a.name.toLowerCase().includes(lower) && lower.length >= 3) out.push({ network: n.descriptor.networkId, networkName: n.descriptor.name, id: 'native', symbol: a.symbol, name: a.name, decimals: a.decimals, origin: 'native', href: `/n/${n.descriptor.networkId}` });
    }
    if (this.o.tokens) {
      try {
        const names = new Map(this.backend.listNetworks().map((n) => [n.descriptor.networkId, n.descriptor.name]));
        for (const t of (await this.o.tokens.search(q, network)).slice(0, 30)) if (names.has(t.network)) out.push({ network: t.network, networkName: names.get(t.network)!, id: t.id, symbol: t.symbol, name: t.name, decimals: t.decimals, origin: 'directory', href: `/n/${t.network}/token/${enc(t.id)}` });
      } catch { /* diretório indisponível: a busca segue sem ele */ }
    }
    for (const [id, l] of Object.entries(this.local)) {
      if ((network && id !== network) || !B58.test(q) || q.length < 32) continue;
      const t = l.query.getToken(q);
      if (t) out.push({ network: id, networkName: this.backend.listNetworks().find((n) => n.descriptor.networkId === id)?.descriptor.name ?? id, id: q, symbol: null, name: null, decimals: t.decimals, origin: 'index', href: `/n/${id}/token/${enc(q)}` });
    }
    return out.slice(0, 40);
  }

  // ───────────── finalização ─────────────
  private async finalityInfo(info: NetworkInfo, state: Finality, blockNumber: string | null, localFinality?: Finality | null): Promise<FinalityInfo> {
    const d = info.descriptor;
    let confirmations: number | null = null;
    let latest: string | null = null;
    let basis = `state reported by the ${localFinality ? 'Kiryat index' : 'network adapter'}`;
    if (d.finality.model === 'probabilistic' && blockNumber && DIGITS.test(blockNumber)) {
      try {
        latest = await this.latestNumber(info);
        if (latest && DIGITS.test(latest) && BigInt(latest) >= BigInt(blockNumber)) { confirmations = Number(BigInt(latest) - BigInt(blockNumber) + 1n); basis = 'confirmations = latest block − transaction block + 1 (probabilistic finality)'; }
      } catch { /* confirmações ficam desconhecidas */ }
    }
    return { state: localFinality ?? state, model: d.finality.model, confirmations, recommended: d.finality.recommendedConfirmations, latestBlock: latest, basis };
  }

  // ───────────── mapeamento do índice local ─────────────
  private txFromLocal(info: NetworkInfo, l: LocalIndex, r: TxRecord, fin: Finality): Transaction {
    const blk = l.query.getBlock(r.height);
    return { network: info.descriptor.networkId, hash: r.signature, status: r.success ? 'success' : 'failed', nativeStatus: r.err, finality: fin, block: { number: r.height, hash: blk?.hash ?? null }, index: r.index, timestamp: ts(r.time), from: r.signers[0] ?? null, to: null, value: null, fee: amountFromRaw(r.fee, info.descriptor.nativeAsset.decimals), kind: 'solana-transaction', native: { source: 'kiryat-index', signers: r.signers, programs: r.programs } };
  }
  private transferFromLocal(info: NetworkInfo, t: TransferRecord): Transfer {
    const native = t.kind === 'native';
    const dec = native ? info.descriptor.nativeAsset.decimals : t.decimals;
    return { network: t.network, txHash: t.signature, index: `${t.ix}.${t.inner ?? '-'}`, kind: 'transfer', from: t.fromOwner ?? t.from, to: t.toOwner ?? t.to, asset: native ? { kind: 'native', id: null, symbol: info.descriptor.nativeAsset.symbol, decimals: dec, standard: null } : { kind: 'token', id: t.mint, symbol: null, decimals: dec, standard: t.program }, amount: amountFromRaw(t.amount, dec), block: { number: t.height, hash: null }, timestamp: ts(t.time), native: { source: 'kiryat-index', kind: t.kind } };
  }
  private eventFromLocal(e: EventRecord): ChainEvent {
    return { network: e.network, txHash: e.signature, index: String(e.logIndex), emitter: e.program, name: null, fields: { kind: e.kind, discriminator: e.discriminator, truncated: e.truncated, data: e.data }, block: { number: e.height, hash: null }, timestamp: ts(e.time), native: { source: 'kiryat-index' } };
  }
  private blockFromLocal(info: NetworkInfo, l: LocalIndex, b: BlockRecord & { finality: 'confirmed' | 'finalized' }): Block {
    const txs = l.query.blockTransactions(b.height);
    return { network: info.descriptor.networkId, number: b.height, hash: b.hash, parentHash: b.parentHash, timestamp: ts(b.time), transactionCount: b.txCount, transactionHashes: txs.map((t) => t.signature), finality: b.finality, native: { source: 'kiryat-index', indexedTransactions: b.indexedTxCount } };
  }

  // ───────────── home ─────────────
  async home(network?: string): Promise<HomeData> {
    const networks = this.networks();
    const base: HomeData = {
      networks, selected: network ?? null,
      blocks: { state: 'unavailable', data: null, reason: 'select a network', source: null },
      transactions: { state: 'unavailable', data: null, reason: 'select a network', source: null },
      activity: { state: 'unavailable', data: null, reason: 'select a network', source: null },
      services: { state: 'unavailable', data: null, reason: 'select a network', source: null },
    };
    if (!network) return base;
    const info = this.net(network);
    const l = this.loc(network);
    const nBlocks = this.o.homeBlocks ?? 8;
    // blocos
    const sampled: Block[] = [];
    let blocks: Section<BlockSummary[]>;
    if (l && l.query.coverage()) {
      const recs = l.query.latestBlocks(nBlocks);
      sampled.push(...recs.map((b) => this.blockFromLocal(info, l, b)));
      blocks = { state: recs.length ? 'ok' : 'unavailable', data: recs.length ? sampled.map(summarize) : null, source: 'kiryat-index', ...(recs.length ? {} : { reason: 'index is empty' }) };
    } else {
      blocks = await this.sec(info, 'block', 'rpc', async () => {
        const head = await this.cache.get(`headblock|${network}`, this.fast, () => this.backend.getBlock(network, 'latest'));
        const list: Block[] = [head];
        if (head.number && DIGITS.test(head.number)) {
          const n = BigInt(head.number);
          const rest = await Promise.allSettled(Array.from({ length: nBlocks - 1 }, (_, i) => (n - BigInt(i + 1) < 0n ? Promise.reject(new Error('x')) : this.cache.get(`block|${network}|${n - BigInt(i + 1)}`, this.slow, () => this.backend.getBlock(network, { number: String(n - BigInt(i + 1)) })))));
          for (const r of rest) if (r.status === 'fulfilled') list.push(r.value);
        }
        sampled.push(...list);
        return list.map(summarize);
      }, (d) => (d.length < nBlocks ? [`only ${d.length} of the last ${nBlocks} blocks could be loaded`] : []));
    }
    // transações
    let transactions: Section<TxSummaryLite[]>;
    if (l && l.query.coverage()) {
      const recs = l.query.latestTransactions(10);
      transactions = { state: recs.length ? 'ok' : 'unavailable', data: recs.length ? recs.map(({ tx, finality }) => ({ hash: tx.signature, status: tx.success ? 'success' : 'failed', block: tx.height, time: ts(tx.time)?.iso ?? null, from: tx.signers[0] ?? null, to: null, fee: amountFromRaw(tx.fee, info.descriptor.nativeAsset.decimals).value, finality })) : null, source: 'kiryat-index', ...(recs.length ? {} : { reason: 'index is empty' }) };
    } else {
      const head = sampled.find((b) => b.transactionHashes && b.transactionHashes.length) ?? null;
      if (!head || !head.transactionHashes) transactions = { state: 'unavailable', data: null, reason: sampled.length ? 'the sampled blocks did not expose transaction hashes' : 'no block available', source: 'rpc' };
      else {
        const hashes = head.transactionHashes.slice(0, this.o.homeTxDetails ?? 6);
        const res = await Promise.allSettled(hashes.map((h) => this.cache.get(`tx|${network}|${h}`, this.slow, () => this.backend.getTransaction(network, h))));
        const items: TxSummaryLite[] = res.flatMap((r, i) => (r.status === 'fulfilled' ? [txLite(r.value)] : [{ hash: hashes[i]!, status: 'unknown', block: head.number, time: head.timestamp?.iso ?? null, from: null, to: null, fee: null, finality: null }]));
        transactions = { state: 'partial', data: items, source: 'rpc', warnings: [`transactions of block ${head.number} only (the node does not provide a global recent-transaction list)`] };
      }
    }
    // atividade
    const times = sampled.filter((b) => b.timestamp && b.number && DIGITS.test(b.number)).sort((a, b) => Number(BigInt(b.number!) - BigInt(a.number!)));
    let activity: HomeData['activity'];
    if (times.length >= 2) {
      const newest = times[0]!, oldest = times.at(-1)!;
      const span = (newest.timestamp!.unixMs - oldest.timestamp!.unixMs) / 1000;
      const heights = Number(BigInt(newest.number!) - BigInt(oldest.number!));
      const txs = times.slice(0, -1).reduce((s, b) => s + (b.transactionCount ?? 0), 0);
      const fees = await this.sec(info, 'fees', 'rpc', () => this.cache.get(`fees|${network}`, this.slow, () => this.backend.getFees(network)));
      activity = { state: 'partial', source: l ? 'kiryat-index' : 'rpc', warnings: [`estimates from the last ${times.length} blocks, not network-wide statistics`], data: { sampleBlocks: times.length, avgBlockTimeSeconds: span > 0 && heights > 0 ? round(span / heights) : null, avgTxPerBlock: round(txs / (times.length - 1)), estimatedTps: span > 0 ? round(txs / span) : null, latestBlock: newest.number, fee: (fees.data?.tiers ?? []).map((t) => ({ label: t.label, value: t.price.value, unit: t.unit })), basis: `${times.length} latest blocks` } };
    } else activity = { state: 'unavailable', data: null, reason: 'not enough blocks with timestamps to compute activity', source: null };
    // serviços
    const ix = l?.indexer?.status();
    const services: HomeData['services'] = { state: 'ok', source: 'kiryat-scan', data: { networkStatus: info.status, verification: info.verification, indexer: ix ? { state: ix.state, lagHeights: ix.lagHeights, finalizedLagHeights: ix.finalizedLagHeights, alerts: ix.alerts.map((a) => a.code), healthyEndpoints: ix.healthyEndpoints } : null, sections: Object.fromEntries(Object.entries(info.capabilities ?? {}).map(([k, v]) => [k, v.level])) },
      ...(info.verification === 'fixture' ? { warnings: ['this network adapter has only been tested against simulated responses (fixture), not a live node'] } : {}) };
    if (info.verification === 'fixture') services.state = 'partial';
    return { ...base, blocks, transactions, activity, services };
  }

  // ───────────── transação ─────────────
  async transaction(network: string, hash: string): Promise<TxPage> {
    const info = this.net(network);
    const l = this.loc(network);
    const h = String(hash ?? '').trim();
    if (!h || h.length > 200) throw new ChainIntelError('invalid_input', 'invalid transaction hash', { network });
    let tx: Transaction | null = null;
    let localFin: Finality | null = null;
    let src = 'rpc';
    let rpcErr: unknown = null;
    try {
      tx = await this.cache.get(`tx|${network}|${h}`, this.slow, () => this.backend.getTransaction(network, h));
    } catch (e) {
      if (isChainError(e) && (e.code === 'invalid_hash')) throw e;
      rpcErr = e;
    }
    const lr = l?.query.getTransaction(h) ?? null;
    if (lr) localFin = lr.finality;
    if (!tx && lr) { tx = this.txFromLocal(info, l!, lr.tx, lr.finality); src = 'kiryat-index'; }
    if (!tx) throw rpcErr ?? new ChainIntelError('not_found', 'transaction not found', { network });
    const fin = await this.finalityInfo(info, tx.finality, tx.block?.number ?? null, localFin);
    const txSec: Section<Transaction> = { state: src === 'rpc' ? 'ok' : 'partial', data: tx, source: src, ...(src !== 'rpc' ? { warnings: ['RPC did not return this transaction; showing data from the Kiryat index (value and recipient are not available in this view)'] } : {}) };
    let transfers: Section<Transfer[]>;
    if (lr && l) transfers = { state: 'ok', data: lr.transfers.map((t) => this.transferFromLocal(info, t)), source: 'kiryat-index' };
    else {
      const s = await this.pageSec(info, 'transfers', () => this.backend.getTransfers(network, { txHash: tx!.hash, limit: 100 }));
      transfers = { ...s, data: s.data?.items ?? null };
    }
    let events: Section<ChainEvent[]>;
    if (lr && l) events = { state: lr.events.length ? 'ok' : 'ok', data: lr.events.map((e) => this.eventFromLocal(e)), source: 'kiryat-index', ...(lr.events.some((e) => e.truncated) ? { warnings: ['some event payloads were truncated by the indexer'] } : {}) };
    else {
      const s = await this.pageSec(info, 'events', () => this.backend.getEvents(network, { txHash: tx!.hash, limit: 100 }));
      events = { ...s, data: s.data?.items ?? null };
    }
    return { network, hash: tx.hash, tx: txSec, finality: fin, transfers, events };
  }

  // ───────────── bloco ─────────────
  async block(network: string, ref: string, q: { cursor?: string | undefined; limit?: number | undefined } = {}): Promise<BlockPage> {
    const info = this.net(network);
    const l = this.loc(network);
    const r = String(ref ?? '').trim();
    if (!r || r.length > 200) throw new ChainIntelError('invalid_input', 'invalid block reference', { network });
    let b: Block | null = null;
    let src = 'rpc';
    let err: unknown = null;
    try { b = await this.cache.get(`block|${network}|${r}`, r === 'latest' || r === 'finalized' ? this.fast : this.slow, () => this.backend.getBlock(network, r)); } catch (e) { err = e; }
    if (!b && l && DIGITS.test(r)) { const rec = l.query.getBlock(r); if (rec) { b = this.blockFromLocal(info, l, rec); src = 'kiryat-index'; } }
    if (!b) throw err ?? new ChainIntelError('not_found', 'block not found', { network });
    const blockSec: Section<Block> = { state: src === 'rpc' ? 'ok' : 'partial', data: { ...b, transactionHashes: null }, source: src, ...(src !== 'rpc' ? { warnings: ['block served from the Kiryat index because RPC did not return it'] } : {}) };
    const limit = Math.max(1, Math.min(q.limit ?? 25, 100));
    const off = q.cursor && DIGITS.test(q.cursor) ? Number(q.cursor) : 0;
    const hashes = b.transactionHashes;
    const txs: BlockPage['transactions'] = hashes
      ? { state: b.transactionCount !== null && hashes.length < b.transactionCount ? 'partial' : 'ok', data: { hashes: hashes.slice(off, off + limit), total: hashes.length }, source: src, ...(b.transactionCount !== null && hashes.length < b.transactionCount ? { warnings: [`only ${hashes.length} of ${b.transactionCount} transactions are listed`] } : {}) }
      : { state: 'unavailable', data: null, reason: 'the adapter did not return the transaction list for this block', source: src };
    const fin = await this.finalityInfo(info, b.finality, b.number, src === 'kiryat-index' ? b.finality : null);
    const n = b.number && DIGITS.test(b.number) ? BigInt(b.number) : null;
    const prod = producerOf(info.descriptor.family, b.native);
    return {
      network, block: blockSec,
      producer: prod ? { state: 'ok', data: prod, source: src } : { state: 'unavailable', data: null, reason: `block producer is not exposed in the ${info.descriptor.family} block data used by this adapter`, source: null },
      networkSpecific: specific(b.native, src),
      finality: fin, transactions: txs,
      previous: n !== null && n > 0n ? String(n - 1n) : null, next: n !== null ? String(n + 1n) : null,
    };
  }

  // ───────────── carteira ─────────────
  async address(network: string, address: string): Promise<{ network: string; address: string; wallet: Section<Wallet>; tokens: Section<Page<Balance>>; distribution: Section<Distribution> }> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    const wallet = await this.cache.get(`wallet|${network}|${canon}`, this.fast, () => this.backend.getWallet(network, canon));
    const tokens = await this.pageSec(info, 'tokenBalances', () => this.backend.getTokenBalances(network, canon, { limit: 100 }));
    const distribution = await this.distribution(info, wallet, tokens.data?.items ?? [], tokens.state);
    return { network, address: canon, wallet: { state: 'ok', data: wallet, source: 'rpc' }, tokens, distribution };
  }
  private async distribution(info: NetworkInfo, w: Wallet, tokens: Balance[], tokenState: string): Promise<Section<Distribution>> {
    const items: Distribution['items'] = [];
    if (w.nativeBalance) items.push({ asset: { kind: 'native', id: null, symbol: info.descriptor.nativeAsset.symbol, decimals: info.descriptor.nativeAsset.decimals, standard: null }, amount: w.nativeBalance.value, usd: null, sharePct: null });
    for (const t of tokens) items.push({ asset: t.asset, amount: t.amount.value, usd: null, sharePct: null });
    const composition = { native: w.nativeBalance ? 1 : 0, tokens: tokens.length };
    const warnings: string[] = [];
    if (tokenState === 'unsupported' || tokenState === 'error') warnings.push('token balances were not available: the distribution may be missing assets');
    const p = this.o.prices;
    if (!p) return { state: 'partial', source: null, reason: 'no price source is configured: amounts of different assets cannot be compared, so shares by value are not computed', requires: 'configure a PriceSource', data: { valuation: 'unavailable', totalUsd: null, items, composition }, warnings };
    let total = 0;
    let missing = 0;
    for (const it of items) {
      const pr = await p.usd(info.descriptor.networkId, it.asset.id).catch(() => null);
      const n = Number.parseFloat(it.amount);
      if (!pr || !Number.isFinite(n)) { missing++; continue; }
      it.usd = (n * Number.parseFloat(pr.usd)).toFixed(2);
      total += Number(it.usd);
    }
    if (total > 0) for (const it of items) if (it.usd) it.sharePct = round((Number(it.usd) / total) * 100);
    items.sort((a, b) => Number(b.usd ?? -1) - Number(a.usd ?? -1));
    if (missing) warnings.push(`${missing} asset(s) have no price and are excluded from the total`);
    warnings.push(`estimate using prices from ${p.id}; not a quote`);
    return { state: 'partial', source: p.id, data: { valuation: 'priced', totalUsd: total.toFixed(2), items, composition }, warnings };
  }
  async history(network: string, address: string, q: { cursor?: string | undefined; limit?: number | undefined; status?: string | undefined; from?: string | undefined; to?: string | undefined; fromBlock?: string | undefined; toBlock?: string | undefined }): Promise<Section<Page<TransactionSummary>>> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    const l = this.loc(network);
    const limit = Math.max(1, Math.min(q.limit ?? 25, 100));
    let sec = await this.pageSec(info, 'history', () => this.backend.getHistory(network, canon, { cursor: q.cursor, limit }));
    if ((sec.state === 'unsupported' || sec.state === 'error') && l?.query.coverage()) {
      const cov = l.query.coverage()!;
      const rows = l.query.getAccountHistory(canon, { limit, ...(q.cursor ? { beforeHeight: q.cursor } : {}) });
      const items: TransactionSummary[] = rows.map(({ tx }) => ({ network, hash: tx.signature, status: tx.success ? 'success' : 'failed', block: { number: tx.height, hash: null }, timestamp: ts(tx.time), cursor: tx.height, native: { source: 'kiryat-index' } }));
      sec = { state: 'partial', source: 'kiryat-index', data: { items, nextCursor: items.length === limit ? items.at(-1)!.block!.number : null, warnings: [] }, warnings: [`history is limited to what the Kiryat index covers (from block ${cov.startHeight})`, ...(sec.state === 'error' ? [`RPC history failed: ${sec.reason}`] : [])] };
    }
    if (sec.data) {
      const f = filterHistory(sec.data.items, q);
      if (f.applied) sec = { ...sec, state: 'partial', data: { ...sec.data, items: f.items }, warnings: [...(sec.warnings ?? []), 'filters apply to the loaded page; use "next page" to keep searching'] };
    }
    return sec;
  }
  async nfts(network: string, address: string, q: { cursor?: string | undefined; limit?: number | undefined }): Promise<Section<Page<Nft>>> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    return this.pageSec(info, 'nft', () => this.backend.getNfts(network, canon, { cursor: q.cursor, limit: q.limit }));
  }
  async addressTransfers(network: string, address: string, q: { cursor?: string | undefined; limit?: number | undefined; asset?: string | undefined; fromBlock?: string | undefined; toBlock?: string | undefined; direction?: string | undefined }): Promise<Section<Page<Transfer>>> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    const l = this.loc(network);
    let sec = await this.pageSec(info, 'transfers', () => this.backend.getTransfers(network, { address: canon, limit: q.limit, cursor: q.cursor, ...(q.asset ? { asset: q.asset } : {}), ...(q.fromBlock ? { fromBlock: q.fromBlock } : {}), ...(q.toBlock ? { toBlock: q.toBlock } : {}) }));
    if ((sec.state === 'unsupported' || sec.state === 'error') && l?.query.coverage() && q.fromBlock && q.toBlock) {
      const rows = l.query.getTransfers({ from: q.fromBlock, to: q.toBlock, account: canon, ...(q.asset ? { mint: q.asset } : {}), limit: Math.min(q.limit ?? 50, 100) }).map((t) => this.transferFromLocal(info, t));
      sec = { state: 'partial', source: 'kiryat-index', data: { items: rows, nextCursor: null, warnings: [] }, warnings: ['served from the Kiryat index for the requested block range only'] };
    }
    if (sec.data && (q.direction === 'in' || q.direction === 'out')) {
      const items = sec.data.items.filter((t) => (q.direction === 'in' ? t.to === canon : t.from === canon));
      sec = { ...sec, state: 'partial', data: { ...sec.data, items }, warnings: [...(sec.warnings ?? []), 'direction filter applies to the loaded page'] };
    }
    return sec;
  }
  /** Atividade do mesmo endereço em outras redes (consulta limitada e opcional). */
  async activity(address: string): Promise<{ address: string; networks: { network: string; name: string; state: string; exists: boolean | null; isContract: boolean | null; nativeBalance: string | null; symbol: string; sequence: string | null; reason?: string }[]; skipped: string[] }> {
    const q = String(address ?? '').trim();
    if (!q || q.length > 512) throw new ChainIntelError('invalid_input', 'invalid address');
    const det = this.backend.detectAddress(q);
    const cfg = new Map(this.backend.listNetworks().filter((n) => n.configured).map((n) => [n.descriptor.networkId, n]));
    const targets = det.filter((d) => cfg.has(d.networkId));
    const max = (this.o.maxProbe ?? 6) * 2;
    const run = targets.slice(0, max);
    const rows = await Promise.all(run.map(async (d) => {
      const n = cfg.get(d.networkId)!;
      try {
        const w = await this.backend.getWallet(d.networkId, d.address.canonical);
        return { network: d.networkId, name: n.descriptor.name, state: 'ok', exists: w.exists, isContract: w.isContract, nativeBalance: w.nativeBalance?.value ?? null, symbol: n.descriptor.nativeAsset.symbol, sequence: w.sequence };
      } catch (e) {
        const s = this.fail(e, 'rpc');
        return { network: d.networkId, name: n.descriptor.name, state: s.state, exists: null, isContract: null, nativeBalance: null, symbol: n.descriptor.nativeAsset.symbol, sequence: null, ...(s.reason ? { reason: s.reason } : {}) };
      }
    }));
    return { address: q, networks: rows, skipped: [...targets.slice(max).map((t) => t.networkId), ...(det.length > targets.length ? [`${det.length - targets.length} matching network(s) not enabled`] : [])] };
  }

  // ───────────── contrato / token ─────────────
  async contract(network: string, address: string): Promise<ContractPage> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    const c = await this.cache.get(`contract|${network}|${canon}`, this.slow, () => this.backend.getContract(network, canon));
    const contract: Section<Contract> = { state: c.isContract ? 'ok' : 'partial', data: stripBytecode(c), source: 'rpc', ...(c.isContract ? {} : { warnings: ['this address has no deployed code on the network'] }) };
    let verification: Section<VerifiedContract>;
    const vs = this.o.verification;
    if (!vs) verification = { state: 'unverified', data: null, reason: 'source code was not verified: no verification source is configured in this instance', requires: 'configure a ContractVerificationSource (e.g. Sourcify)', source: null };
    else {
      try {
        const v = await this.cache.get(`verif|${network}|${canon}`, this.slow, () => vs.get(network, canon));
        verification = v ? { state: 'ok', data: v, source: vs.id } : { state: 'unverified', data: null, reason: `no verified source found at ${vs.id}`, source: vs.id };
      } catch (e) { verification = { ...this.fail(e, vs.id), state: 'error' }; }
    }
    let abi: ContractPage['abi'];
    if (verification.data?.abi) abi = { state: 'ok', data: { origin: 'verified-source', standard: null, abi: verification.data.abi }, source: verification.source };
    else {
      const std = c.standards.find((s) => s in STANDARD_ABIS) ?? null;
      abi = std ? { state: 'partial', data: { origin: 'detected-standard', standard: std, abi: STANDARD_ABIS[std]! }, source: 'standard-interface', warnings: [`this is the public ${std.toUpperCase()} standard interface, inferred from on-chain probing; the contract's own ABI is not verified and may have more functions`] } : { state: 'unavailable', data: null, reason: c.isContract ? 'no verified ABI and no known standard interface was detected' : 'not a contract', source: null };
    }
    const events = await this.pageSec(info, 'events', () => this.backend.getEvents(network, { emitter: canon, limit: 25 }));
    const transactions = await this.pageSec(info, 'history', () => this.backend.getHistory(network, canon, { limit: 25 }));
    const tokenish = c.standards.some((s) => ['erc20', 'erc721', 'erc1155'].includes(s));
    const tokens: Section<Token> | Section<unknown> = tokenish ? await this.sec(info, 'token', 'rpc', () => this.backend.getToken(network, canon)) : { state: 'unavailable', data: null, reason: 'no token standard was detected for this contract', source: null };
    return { network, address: canon, contract, verification, abi, events: { ...events, data: events.data?.items ?? null }, transactions, tokens };
  }
  async contractEvents(network: string, address: string, q: { cursor?: string | undefined; limit?: number | undefined; fromBlock?: string | undefined; toBlock?: string | undefined }): Promise<Section<Page<ChainEvent>>> {
    const info = this.net(network);
    const canon = this.backend.normalizeAddress(network, address).canonical;
    return this.pageSec(info, 'events', () => this.backend.getEvents(network, { emitter: canon, limit: q.limit, cursor: q.cursor, ...(q.fromBlock ? { fromBlock: q.fromBlock } : {}), ...(q.toBlock ? { toBlock: q.toBlock } : {}) }));
  }
  async token(network: string, id: string): Promise<{ network: string; id: string; token: Section<Token>; transfers: Section<Page<Transfer>>; holders: Section<never>; seenByIndex: Section<{ firstSeenHeight: string; lastSeenHeight: string; blocksSeen: number }> }> {
    const info = this.net(network);
    const t = await this.cache.get(`token|${network}|${id}`, this.slow, () => this.backend.getToken(network, id));
    let transfers = await this.pageSec(info, 'transfers', () => this.backend.getTransfers(network, { asset: t.id, limit: 25 }));
    // Nem toda rede lista transferências só pelo token (sem endereço): isso é limite do adaptador, não uma falha da consulta.
    if (transfers.state === 'error' && transfers.reason?.startsWith('invalid_input')) transfers = { state: 'unsupported', data: null, reason: 'this network adapter cannot list transfers by token alone', requires: 'an address filter (see the address page) or a token indexer', source: null };
    const seen = this.loc(network)?.query.getToken(t.id) ?? null;
    return {
      network, id: t.id, token: { state: 'ok', data: t, source: 'rpc' }, transfers,
      holders: { state: 'unavailable', data: null, reason: 'holder lists require a full-chain indexer; this instance only indexes what it was configured to follow', requires: 'full token indexer', source: null },
      seenByIndex: seen ? { state: 'ok', data: { firstSeenHeight: seen.firstSeenHeight, lastSeenHeight: seen.lastSeenHeight, blocksSeen: seen.blocksSeen }, source: 'kiryat-index' } : { state: 'unavailable', data: null, reason: 'not seen by the Kiryat index', source: null },
    };
  }
}

export interface Distribution {
  valuation: 'priced' | 'unavailable';
  totalUsd: string | null;
  items: { asset: import('../model/types.ts').AssetRef; amount: string; usd: string | null; sharePct: number | null }[];
  composition: { native: number; tokens: number };
}
/** O bytecode completo é só para a análise de permissões; não vai nas páginas de contrato. */
function stripBytecode(c: Contract): Contract {
  const n = c.native as Record<string, unknown> | null;
  if (!n || typeof n !== 'object' || !('bytecode' in n)) return c;
  const { bytecode: _b, ...rest } = n;
  return { ...c, native: rest };
}
const round = (n: number): number => Math.round(n * 100) / 100;
const summarize = (b: Block): BlockSummary => ({ number: b.number, hash: b.hash, time: b.timestamp?.iso ?? null, txCount: b.transactionCount, finality: b.finality });
const txLite = (t: Transaction): TxSummaryLite => ({ hash: t.hash, status: t.status, block: t.block?.number ?? null, time: t.timestamp?.iso ?? null, from: t.from, to: t.to, fee: t.fee?.value ?? null, finality: t.finality });
function producerOf(family: string, native: unknown): { address: string; role: string } | null {
  const o = native as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  if (family === 'evm' && typeof o.miner === 'string') return { address: o.miner, role: 'block beneficiary (coinbase/miner) as reported by the node' };
  if (family === 'tron') {
    const w = (o.block_header as any)?.raw_data?.witness_address;
    if (typeof w === 'string') return { address: w, role: 'witness (super representative) as reported by the node' };
  }
  return null;
}
function specific(native: unknown, src: string): Section<Record<string, string | number | boolean | null>> {
  const o = native as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return { state: 'unavailable', data: null, reason: 'the adapter did not provide network-specific block data', source: null };
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(o).slice(0, 40)) {
    if (v === null || typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (typeof v === 'string') out[k] = v.length > 200 ? `${v.slice(0, 200)}…` : v;
    else if (v && typeof (v as { toJSON?: unknown }).toJSON === 'function') out[k] = String((v as { toJSON(): unknown }).toJSON()).slice(0, 200);
  }
  return Object.keys(out).length ? { state: 'ok', data: out, source: src, warnings: ['raw fields as returned by the network (not interpreted)'] } : { state: 'unavailable', data: null, reason: 'no scalar network-specific fields', source: null };
}
function filterHistory(items: TransactionSummary[], q: { status?: string | undefined; from?: string | undefined; to?: string | undefined; fromBlock?: string | undefined; toBlock?: string | undefined }): { items: TransactionSummary[]; applied: boolean } {
  const from = q.from ? Date.parse(q.from) : NaN;
  const to = q.to ? Date.parse(q.to) : NaN;
  const applied = !!q.status || !Number.isNaN(from) || !Number.isNaN(to) || !!q.fromBlock || !!q.toBlock;
  if (!applied) return { items, applied: false };
  return {
    applied: true,
    items: items.filter((t) => {
      if (q.status && t.status !== q.status) return false;
      if (!Number.isNaN(from) && (!t.timestamp || t.timestamp.unixMs < from)) return false;
      if (!Number.isNaN(to) && (!t.timestamp || t.timestamp.unixMs > to + 86_399_999)) return false;
      const n = t.block?.number;
      if (q.fromBlock && (!n || !DIGITS.test(n) || BigInt(n) < BigInt(q.fromBlock))) return false;
      if (q.toBlock && (!n || !DIGITS.test(n) || BigInt(n) > BigInt(q.toBlock))) return false;
      return true;
    }),
  };
}
