import { ADAPTER_FACTORIES } from './adapters/index.ts';
import { ChainIntelligence, type ServiceOptions } from './core/service.ts';
import { createRegistry, type NetworkRegistry } from './core/registry.ts';

export { ChainIntelligence } from './core/service.ts';
export type { NetworkConfig, NetworkInfo, NetworkStatus, ServiceOptions } from './core/service.ts';
export { NetworkRegistry, createRegistry } from './core/registry.ts';
export type { FamilyDefinition } from './core/registry.ts';
export { DEFAULT_NETWORKS } from './networks/catalog.ts';
export { DEFAULT_CODECS } from './core/codecs.ts';
export type { FamilyCodec } from './core/codecs.ts';
export type { ChainAdapter, AdapterContext, AdapterFactory } from './core/adapter.ts';
export { U, P, S, matrix, monitoringFrom } from './core/adapter.ts';
export { ADAPTER_FACTORIES } from './adapters/index.ts';
export { ChainIntelError, isChainError } from './model/errors.ts';
export type { ChainErrorCode } from './model/errors.ts';
export { FEATURES } from './model/types.ts';
export * from './model/types.ts';
export { amountFromRaw, amountFromDecimal, formatUnits, parseUnits } from './model/amount.ts';
export type { Amount } from './model/amount.ts';
export type { Transport, HttpRequest, HttpResponse, EndpointConfig } from './transport/http.ts';
export { FetchTransport } from './transport/http.ts';
export { TransactionMonitor } from './core/monitor.ts';
export type { TxUpdate, WaitOptions, WaitResult, WatchOptions, AddressWatch } from './core/monitor.ts';

/** Registro com as 17 redes prioritárias e os adaptadores das 11 famílias. */
export function createDefaultRegistry(): NetworkRegistry {
  return createRegistry(ADAPTER_FACTORIES);
}

/** Atalho: serviço com o registro padrão (ou o informado). */
export function createChainIntelligence(opts: Omit<ServiceOptions, 'registry'> & { registry?: NetworkRegistry }): ChainIntelligence {
  return new ChainIntelligence({ ...opts, registry: opts.registry ?? createDefaultRegistry() });
}

// Este pacote é o recorte do @kiryat/chain-intel usado pelo Kiryat Scan: somente leitura.
// Ficaram de fora (não fazem parte do Scan): camada de provedores/Admin, Casa da Moeda (mint), Pool, Vault, Reserve e conexão de carteiras no servidor.

// ── Índice local (opcional; somente leitura no Scan) ──
export * from './indexer/index.ts';

// ── Kiryat Scan ──
export * from './scan/index.ts';

// ── Token Intelligence ──
export * from './token/index.ts';

// ── Carteiras e Portfólio (endereços públicos) ──
export * from './portfolio/index.ts';

// ── Market Intelligence (APIs públicas) ──
export * from './market/index.ts';

// Kiryat Universal Token Registry: leitura autenticada do Kiryat Ident + status de indexação do Scan.
export * from './registry/index.ts';

// ── Pools AMM (descoberta + conferência on-chain) ──
export * from './pools/index.ts';

// ── Motor de preço (referência, mercado, reservas, liquidez, circulação) ──
export * from './price/index.ts';
export * from './external/index.ts';
export * from './api/index.ts';
