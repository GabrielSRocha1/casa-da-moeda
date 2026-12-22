import { ChainIntelError } from '../model/errors.ts';
import type { ScanBackend, ScanService, Section } from '../scan/index.ts';
import { IdentUnavailable, type IdentReadClient } from './ident-client.ts';
import { ASSET_SCHEMA, KUTR_CLUSTER, assetIdOf, isKutrNetwork, type AssetRecord, type KutrNetwork } from './kutr.ts';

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
}
export interface RegistryViewOptions { service: ScanService; backend: Pick<ScanBackend, 'normalizeAddress' | 'listNetworks'>; ident?: IdentReadClient; now?: () => number }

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
    const [identity, indexing] = await Promise.all([this.identity(network, mintAddress), this.indexing(network, mintAddress)]);
    const record = identity.state === 'ok' ? identity.data : null;
    const asset = record ? { ...record, status: { ...record.status, indexing: { state: indexing.state, source: indexing.source, mode: indexing.mode, checkedAt: indexing.checkedAt } } } : null;
    return { schema: ASSET_SCHEMA, assetId, network, cluster: KUTR_CLUSTER[network], mintAddress, identity, indexing, asset };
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
