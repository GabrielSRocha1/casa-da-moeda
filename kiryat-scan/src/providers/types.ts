import type { ChainAdapter, AdapterContext } from '../core/adapter.ts';
import type { EndpointConfig } from '../transport/http.ts';
import type { Feature, NetworkDescriptor } from '../model/types.ts';

/** Confirmação da rota/formato na documentação oficial consultada na avaliação (não é teste funcional). */
export type DocsStatus = 'confirmed' | 'unconfirmed';
export type CostUnit = 'credits' | 'cu' | 'points' | 'requests' | 'none';

export interface CoverageEntry {
  networkId: string;
  feature: Feature;
  docs: DocsStatus;
  note?: string;
  /** Custo estimado por chamada na unidade do fornecedor (0 = desconhecido/sem custo). */
  cost: { perCall: number; perItem?: number; basis: 'documented' | 'estimated' | 'unknown' };
}

/** Itens obrigatórios da avaliação prévia à ativação (PROMPT 05). */
export const EVAL_ITEMS = ['docs', 'coverage', 'history', 'costs', 'license', 'quotas', 'sla'] as const;
export type EvalItem = (typeof EVAL_ITEMS)[number];
export interface EvalEntry {
  status: 'verified' | 'partial' | 'unknown' | 'not-applicable';
  note: string;
  sources: string[];
}
export interface Evaluation {
  /** Preenchidos só por uma pessoa responsável; o semente do módulo vem sempre com null. */
  reviewedAt: string | null;
  reviewedBy: string | null;
  items: Record<EvalItem, EvalEntry>;
  /** Itens 'unknown' que o responsável aceitou explicitamente como risco. */
  acceptedRisks: EvalItem[];
}

export interface ProviderBuildContext extends AdapterContext {}

/** Módulo de um fornecedor: conhece a API, a cobertura candidata e como autenticar. NÃO guarda credenciais. */
export interface ProviderModule {
  readonly id: string;
  readonly name: string;
  readonly kind: 'rpc' | 'indexer';
  readonly docsUrl: string;
  readonly costUnit: CostUnit;
  /** URL base padrão (o operador pode sobrescrever, ex.: região). */
  readonly defaultBaseUrl: string | null;
  /** O fornecedor exige credencial? */
  readonly requiresSecret: boolean;
  /** Cabeçalhos de autenticação a partir do segredo (resolvido só no backend, em memória). */
  authHeaders(secret: string | undefined): Record<string, string>;
  /** Cobertura CANDIDATA (o que o adaptador sabe tentar). Só roteia depois de teste funcional. */
  coverage(): CoverageEntry[];
  /** Avaliação semente com o que foi apurado na documentação, sem assinatura de revisão. */
  evaluationSeed(): Evaluation;
  /** Endpoints para uma rede (indexadores: um só; RPC: os do operador). */
  endpoints(networkId: string, o: { baseUrl?: string | undefined; rpcEndpoints?: Record<string, string[]> | undefined; secret?: string | undefined }): EndpointConfig[];
  build(d: NetworkDescriptor, ctx: ProviderBuildContext): ChainAdapter | null;
}

export type SmokeRecord = { passedAt: string; latencyMs: number; checks: string[]; vectorHash: string };

export interface ProviderInstanceConfig {
  id: string;
  module: string;
  label?: string;
  enabled: boolean;
  baseUrl?: string;
  /** Referência no cofre de segredos. O valor NUNCA aparece na configuração. */
  secretRef?: string;
  /** Somente módulo RPC: endpoints por rede (sem credenciais na URL). */
  rpcEndpoints?: Record<string, string[]>;
  networks?: string[];
  options?: Record<string, Record<string, unknown>>;
  rateLimit: { requestsPerSecond: number; burst: number; maxWaitMs: number };
  quota: { unit: CostUnit; limit: number; period: 'day' | 'month'; softPct: number } | null;
  timeoutMs: number;
  retry: { max: number; baseMs: number; maxMs: number };
  breaker: { failureThreshold: number; windowMs: number; openMs: number; halfOpenProbes: number };
  evaluation: Evaluation;
  /** `${networkId}:${feature}` → teste funcional aprovado. */
  smoke: Record<string, SmokeRecord>;
}

export interface RouteRule {
  networkId: string;
  /** '*' = todas as funcionalidades da rede. */
  feature: Feature | '*';
  primary: string;
  fallbacks: string[];
}

export interface HubConfig {
  version: number;
  /** strict: só roteia (rede, funcionalidade) com teste funcional aprovado. permissive: roteia sem teste, marcando a origem como não verificada. */
  mode: 'strict' | 'permissive';
  providers: ProviderInstanceConfig[];
  routes: RouteRule[];
  cache: { enabled: boolean; maxEntries: number; staleIfErrorMs: number; ttlMs: Partial<Record<Feature, number>>; finalizedTtlMs: number };
  /** Consulta um segundo provedor e compara campos-chave (custa quota). */
  crossCheck: { enabled: boolean; features: Feature[] };
  /** Idade máxima de um teste funcional para ainda valer (ms). */
  smokeMaxAgeMs: number;
}

export interface Provenance {
  provider: string;
  module: string;
  networkId: string;
  feature: Feature;
  fetchedAt: string;
  latencyMs: number | null;
  attempts: number;
  fromCache: boolean;
  cachedAt?: string;
  /** Resposta antiga servida porque todos os provedores falharam. */
  stale: boolean;
  /** 'smoke-passed' = rota com teste funcional válido; 'unverified' = modo permissivo sem teste. */
  verification: 'smoke-passed' | 'unverified';
  docs: DocsStatus;
  /** Provedores tentados antes deste e por que falharam/foram pulados. */
  fallbackFrom: { provider: string; reason: string }[];
  warnings: string[];
  crossCheck?: { provider: string; agreed: boolean; differences: string[] };
}
export interface Sourced<T> {
  data: T;
  source: Provenance;
}
