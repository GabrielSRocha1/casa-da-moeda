import { ChainIntelError } from '../model/errors.ts';
import type { ScanBackend, ScanService, Section } from '../scan/index.ts';
import { IdentUnavailable, type IdentReadClient } from './ident-client.ts';
import { ASSET_SCHEMA, KUTR_CLUSTER, assetIdOf, isKutrNetwork, type AssetRecord, type KutrNetwork } from './kutr.ts';
import { SCAN_STATUSES, STATUS_INFO, VERIFICATION_DISCLAIMER, type IdentifiedAsset, type RegistrySync, type ScanStatus } from './sync.ts';

export type IndexingState = 'indexed' | 'live' | 'not_found' | 'unavailable' | 'unsupported_network';
export interface IndexingStatus {
  state: IndexingState;
  source: 'kiryat-scan';
  /** Como o Scan enxerga este ativo: índice local próprio, leitura ao vivo da rede, ou nada. */
  mode: 'local_index' | 'live_rpc' | null;
  token: { name: string | null; symbol: string | null; decimals: number | null; standard: string } | null;
  localIndex: { firstSeenHeight: string; lastSeenHeight: string; blocksSeen: number } | null;
  reason?: string;
  checkedAt: string;
}
export interface RegistryAssetView {
  schema: string;
  assetId: string;
  network: KutrNetwork;
  cluster: string;
  mintAddress: string;
  /** Identidade vinda do Kiryat Ident. `unavailable` não significa "não verificado": significa que não há resposta para mostrar. */
  identity: Section<AssetRecord>;
  indexing: IndexingStatus;
  /** Registro canônico com a indexação preenchida pelo Scan; `null` quando não há identidade registrada (ou o Ident não respondeu). */
  asset: AssetRecord | null;
  /**
   * Status do ativo no Scan. `null` quando não há o que afirmar (sem identidade sincronizada E o Scan não lê o ativo na rede).
   * INDEXED = o Scan lê o ativo, sem identidade registrada. Os demais vêm da sincronização com o Kiryat Ident.
   */
  status: ScanStatus | null;
  statusMeaning: string | null;
  /** Ativo sincronizado do Ident e validado na rede pelo Scan (dados on-chain e de identidade em campos separados). */
  identified: IdentifiedAsset | null;
  disclaimer: string;
}
export interface IdentifiedSummary { assetId: string; network: string; mintAddress: string; status: ScanStatus; reasons: string[]; name: { value: string | null; origin: 'onchain' | 'kiryat-ident' | null }; symbol: { value: string | null; origin: 'onchain' | 'kiryat-ident' | null }; issuer: { name: string | null; verification: string } | null; logo: string | null; validation: string; stale: boolean; lastSyncedAt: string }
/** Nome/símbolo de exibição: vale o que está NA REDE; o do Ident só aparece quando a rede não tem, e rotulado como tal. */
export const displayField = (onchain: string | null | undefined, ident: string | null): { value: string | null; origin: 'onchain' | 'kiryat-ident' | null } => (onchain ? { value: onchain, origin: 'onchain' } : ident ? { value: ident, origin: 'kiryat-ident' } : { value: null, origin: null });
export const summarize = (a: IdentifiedAsset): IdentifiedSummary => ({ assetId: a.assetId, network: a.network, mintAddress: a.mintAddress, status: a.status, reasons: a.reasons, name: displayField(a.onchain?.name, a.identity.name), symbol: displayField(a.onchain?.symbol, a.identity.symbol), issuer: a.identity.issuer ? { name: a.identity.issuer.name, verification: a.identity.issuer.verification } : null, logo: a.logo.state === 'ok' ? a.logo.path : null, validation: a.validation.state, stale: a.onchainStale, lastSyncedAt: a.lastSyncedAt });
export interface RegistryViewOptions { service: ScanService; backend: Pick<ScanBackend, 'normalizeAddress' | 'listNetworks'>; ident?: IdentReadClient; sync?: RegistrySync; /** Idade máxima da sincronização antes de a listagem disparar outra (padrão 5 min). */ syncMaxAgeMs?: number; now?: () => number }

/**
 * Visão do registro no Scan. Junta duas coisas que nunca se misturam:
 *   - identidade → lida do Kiryat Ident (autenticado, somente leitura);
 *   - indexação  → o que o PRÓPRIO Scan consegue ler deste ativo agora.
 * Um ativo pode existir na rede sem identidade registrada, e pode ter identidade registrada numa rede que este Scan não lê.
 */
export class RegistryView {
  private readonly o: RegistryViewOptions;
  constructor(o: RegistryViewOptions) { this.o = o; }

  get identityConfigured(): boolean { return !!this.o.ident; }

  async asset(network: string, mint: string): Promise<RegistryAssetView> {
    if (!isKutrNetwork(network)) throw new ChainIntelError('invalid_input', 'unknown registry network (use solana or solana-devnet)');
    // O formato do mint é o mesmo nas duas redes Solana; valida-se com o codec da família.
    const mintAddress = this.o.backend.normalizeAddress('solana', mint).canonical;
    const assetId = assetIdOf(network, mintAddress);
    const [identity, indexing, identified] = await Promise.all([this.identity(network, mintAddress), this.indexing(network, mintAddress), this.o.sync ? this.o.sync.refreshAsset(network, mintAddress).catch(() => this.o.sync!.get(assetId)) : Promise.resolve(null)]);
    const status: ScanStatus | null = identified ? identified.status : indexing.state === 'indexed' || indexing.state === 'live' ? 'INDEXED' : null;
    const record = identity.state === 'ok' ? identity.data : null;
    const asset = record ? { ...record, status: { ...record.status, indexing: { state: indexing.state, source: indexing.source, mode: indexing.mode, checkedAt: indexing.checkedAt } } } : null;
    return { schema: ASSET_SCHEMA, assetId, network, cluster: KUTR_CLUSTER[network], mintAddress, identity, indexing, asset, status, statusMeaning: status ? STATUS_INFO[status].meaning : null, identified, disclaimer: VERIFICATION_DISCLAIMER };
  }

  private sync(): RegistrySync {
    if (!this.o.sync) throw new ChainIntelError('not_configured', 'identity synchronization is not enabled on this server');
    return this.o.sync;
  }
  /** Ativos identificados (sincronizados do Ident e validados na rede). Dispara uma sincronização se a última estiver velha. */
  async identified(f: { status?: string; network?: string; limit?: number; cursor?: string } = {}): Promise<{ items: IdentifiedSummary[]; nextCursor: string | null; total: number; statuses: typeof STATUS_INFO; sync: ReturnType<RegistryView['syncStatus']>; disclaimer: string }> {
    const s = this.sync();
    if (f.status && !(SCAN_STATUSES as readonly string[]).includes(f.status)) throw new ChainIntelError('invalid_input', `unknown status (use ${SCAN_STATUSES.join(', ')})`);
    if (f.network && !isKutrNetwork(f.network)) throw new ChainIntelError('invalid_input', 'unknown registry network (use solana or solana-devnet)');
    await s.ensureFresh(this.o.syncMaxAgeMs ?? 300_000).catch(() => undefined);
    const all = s.list({ ...(f.status ? { status: f.status } : {}), ...(f.network ? { network: f.network } : {}) });
    const rest = f.cursor ? all.filter((a) => a.assetId > f.cursor!) : all;
    const page = rest.slice(0, Math.min(50, Math.max(1, f.limit ?? 25)));
    return { items: page.map(summarize), nextCursor: rest.length > page.length ? page[page.length - 1]!.assetId : null, total: all.length, statuses: STATUS_INFO, sync: this.syncStatus(), disclaimer: VERIFICATION_DISCLAIMER };
  }
  /** Imagem validada do ativo, servida pelo próprio Scan (nunca um endereço externo). */
  logo(network: string, mint: string): { contentType: string; bytes: Uint8Array; sha256: string } {
    if (!isKutrNetwork(network)) throw new ChainIntelError('invalid_input', 'unknown registry network (use solana or solana-devnet)');
    const l = this.sync().logo(assetIdOf(network, this.o.backend.normalizeAddress('solana', mint).canonical));
    if (!l) throw new ChainIntelError('not_found', 'no validated logo for this asset');
    return l;
  }
  /** Histórico de alterações de um ativo sincronizado (mais recente primeiro). */
  history(network: string, mint: string): { assetId: string; status: ScanStatus; history: IdentifiedAsset['history'] } {
    if (!isKutrNetwork(network)) throw new ChainIntelError('invalid_input', 'unknown registry network (use solana or solana-devnet)');
    const assetId = assetIdOf(network, this.o.backend.normalizeAddress('solana', mint).canonical);
    const a = this.sync().get(assetId);
    if (!a) throw new ChainIntelError('not_found', 'no synchronized identity for this asset');
    return { assetId, status: a.status, history: [...a.history].reverse() };
  }
  syncStatus(): { source: RegistrySync['source']; lastRun: RegistrySync['lastRun']; counts: Record<string, number> } {
    const s = this.sync();
    const counts: Record<string, number> = {};
    for (const a of s.list()) counts[a.status] = (counts[a.status] ?? 0) + 1;
    return { source: s.source, lastRun: s.lastRun, counts };
  }

  private async identity(network: KutrNetwork, mintAddress: string): Promise<Section<AssetRecord>> {
    if (!this.o.ident) return { state: 'unavailable', data: null, reason: 'identity service not configured on this server', requires: 'Kiryat Ident service credential', source: 'kiryat-ident' };
    try {
      const rec = await this.o.ident.getAsset(network, mintAddress);
      return rec ? { state: 'ok', data: rec, source: 'kiryat-ident' } : { state: 'unavailable', data: null, reason: 'not_registered: no identity registered for this asset', source: 'kiryat-ident' };
    } catch (e) {
      const code = e instanceof IdentUnavailable ? e.code : 'ident_error';
      return { state: 'error', data: null, reason: `${code}: identity could not be read right now`, source: 'kiryat-ident' };
    }
  }

  private async indexing(network: KutrNetwork, mintAddress: string): Promise<IndexingStatus> {
    const checkedAt = new Date((this.o.now ?? Date.now)()).toISOString();
    const base = { source: 'kiryat-scan' as const, token: null, localIndex: null, checkedAt };
    const configured = this.o.backend.listNetworks().some((n) => n.descriptor.networkId === network && n.configured);
    if (!configured) return { ...base, state: 'unsupported_network', mode: null, reason: `this Scan instance does not read the network "${network}"` };
    try {
      const t = await this.o.service.token(network, mintAddress);
      const tok = t.token.data;
      const seen = t.seenByIndex.state === 'ok' ? t.seenByIndex.data : null;
      return { ...base, state: seen ? 'indexed' : 'live', mode: seen ? 'local_index' : 'live_rpc', token: tok ? { name: tok.name, symbol: tok.symbol, decimals: tok.decimals, standard: tok.standard } : null, localIndex: seen };
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return { ...base, state: 'not_found', mode: null, reason: 'no token found at this address on the network' };
      return { ...base, state: 'unavailable', mode: null, reason: e instanceof ChainIntelError ? e.code : 'read_failed' };
    }
  }
}
