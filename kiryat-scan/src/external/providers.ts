import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import { RateLimiter, realClock, type Clock, type QuotaStore } from '../providers/resilience.ts';
import type { HttpRequest, HttpResponse, Transport } from '../transport/http.ts';
import { ExternalAdapter, type AdapterLogEntry, type AdapterStatus, type ExternalAdapterOptions } from './adapter.ts';

export type ExternalProviderId = 'helius' | 'raydium' | 'jupiter-tokens' | 'jupiter-price' | 'jupiter-swap' | 'birdeye' | 'dexscreener';
export interface PlanFacts { name: string; usdPerMonth: number | null; limits: string }
/** Fatos lidos na documentação oficial de cada provedor (data em `checkedAt`). Limites não publicados ficam `null`. */
export interface ProviderFacts {
  id: ExternalProviderId; name: string; checkedAt: string; apiVersion: string;
  auth: { header: string | null; required: boolean };
  /** O que este sistema usa do provedor. */
  usedFor: string;
  plans: PlanFacts[];
  /** Restrições de uso que o operador precisa avaliar antes de exibir os dados a terceiros. */
  terms: string;
  attribution: string | null;
}
const isObj = (x: unknown): boolean => x !== null && typeof x === 'object' && !Array.isArray(x);
const has = (x: unknown, k: string): boolean => isObj(x) && k in (x as object);
const host = (u: string): string => new URL(u).host;

export const PROVIDER_FACTS: Record<ExternalProviderId, ProviderFacts> = {
  helius: {
    id: 'helius', name: 'Helius RPC', checkedAt: '2026-12-22', apiVersion: 'JSON-RPC 2.0 (sem versão no caminho)', auth: { header: 'X-Api-Key', required: true },
    usedFor: 'leituras da rede Solana (saldos, contas, transações)',
    plans: [
      { name: 'Free', usdPerMonth: 0, limits: '1M créditos/mês · 10 req/s RPC · 5 req/s getProgramAccounts' },
      { name: 'Developer', usdPerMonth: 49, limits: '10M créditos/mês · 50 req/s' },
      { name: 'Business', usdPerMonth: 499, limits: '100M créditos/mês · 200 req/s' },
      { name: 'Professional', usdPerMonth: 999, limits: '200M créditos/mês · 500 req/s' },
    ],
    terms: 'Uso para fins do próprio negócio; proibido revender ou fornecer o serviço a terceiros; chave confidencial.', attribution: null,
  },
  raydium: {
    id: 'raydium', name: 'Raydium API V3', checkedAt: '2026-12-22', apiVersion: 'v3', auth: { header: null, required: false },
    usedFor: 'pistas de pools por mint e cotação em dólar por mint',
    plans: [{ name: 'Público', usdPerMonth: 0, limits: 'sem chave; limite progressivo por IP (número não publicado); respostas em cache de 5 a 60 s' }],
    terms: 'A documentação não publica termos comerciais, atribuição nem SLA. Dados podem estar minutos atrasados.', attribution: null,
  },
  'jupiter-tokens': {
    id: 'jupiter-tokens', name: 'Jupiter Token API', checkedAt: '2026-12-22', apiVersion: 'v2', auth: { header: 'x-api-key', required: false },
    usedFor: 'ficha do token no Jupiter (verificação, holders, auditoria) como informação declarada pelo provedor',
    plans: [
      { name: 'Sem chave', usdPerMonth: 0, limits: '0,5 req/s (30/min), balde único com Price e Swap' },
      { name: 'Free', usdPerMonth: 0, limits: '1 req/s (60/min)' },
      { name: 'Developer', usdPerMonth: 25, limits: '10 req/s · 25M créditos/mês' },
      { name: 'Launch', usdPerMonth: 100, limits: '50 req/s · 100M créditos/mês' },
      { name: 'Pro', usdPerMonth: 500, limits: '150 req/s · 500M créditos/mês' },
    ],
    terms: 'Licença para desenvolvimento interno; proibido vender, compartilhar ou sublicenciar o conteúdo obtido pela API (§3.2(d)).', attribution: 'Powered by Jupiter',
  },
  'jupiter-price': {
    id: 'jupiter-price', name: 'Jupiter Price API', checkedAt: '2026-12-22', apiVersion: 'v3', auth: { header: 'x-api-key', required: false },
    usedFor: 'cotação em dólar por mint (até 50 por chamada); token sem preço confiável é omitido da resposta',
    plans: [{ name: 'mesmos planos da Jupiter Token API', usdPerMonth: null, limits: 'balde único por organização, compartilhado' }],
    terms: 'Mesma licença da Jupiter Token API.', attribution: 'Powered by Jupiter',
  },
  'jupiter-swap': {
    id: 'jupiter-swap', name: 'Jupiter Swap API (só cotação de rota)', checkedAt: '2026-12-22', apiVersion: 'v1 (a documentação atual descreve a v2)', auth: { header: 'x-api-key', required: false },
    usedFor: 'pista de pools: por quais pools passa uma rota de troca. Nenhuma troca é montada ou enviada',
    plans: [{ name: 'mesmos planos da Jupiter Token API', usdPerMonth: null, limits: 'balde próprio no host' }],
    terms: 'Mesma licença da Jupiter Token API.', attribution: 'Powered by Jupiter',
  },
  birdeye: {
    id: 'birdeye', name: 'Birdeye Data Services', checkedAt: '2026-12-22', apiVersion: '/defi (sem versão)', auth: { header: 'X-API-KEY', required: true },
    usedFor: 'cotação em dólar por mint (/defi/price, 3 CU por chamada)',
    plans: [
      { name: 'Standard', usdPerMonth: 0, limits: '30.000 CU/mês · 1 req/s · sem endpoints em lote' },
      { name: 'Lite', usdPerMonth: 39, limits: '2,5M CU/mês · 15 req/s' },
      { name: 'Starter', usdPerMonth: 99, limits: '8M CU/mês · 15 req/s' },
      { name: 'Premium', usdPerMonth: 199, limits: '20M CU/mês · 50 req/s' },
      { name: 'Business', usdPerMonth: 499, limits: '60M CU/mês · 100 req/s' },
    ],
    terms: 'Termos restritivos: proíbem armazenar, reproduzir ou fornecer os dados a terceiros sem consentimento escrito (10.2.1, 10.2.3). Exibir cotações da Birdeye ao público exige essa autorização.', attribution: null,
  },
  dexscreener: {
    id: 'dexscreener', name: 'DexScreener API', checkedAt: '2026-12-22', apiVersion: 'v1 (tokens, token-pairs) e latest/dex', auth: { header: null, required: false },
    usedFor: 'pistas de pools por mint e cotação em dólar (par de maior liquidez)',
    plans: [{ name: 'Gratuito', usdPerMonth: 0, limits: '300 req/min nos endpoints de pares e tokens; até 30 endereços por chamada' }, { name: 'Pago', usdPerMonth: null, limits: 'preço não publicado (informado na contratação)' }],
    terms: 'Uso comercial permitido; proibido revender ou disponibilizar a API a terceiros e criar produto concorrente.', attribution: null,
  },
};

export interface ExternalProvidersOptions {
  transport: Transport;
  clock?: Clock;
  /** Chaves do operador, por provedor. Lidas de variável de ambiente ou arquivo; nunca vão para URL, log ou resposta. */
  keys?: { helius?: string; jupiter?: string; birdeye?: string };
  quotaStore?: QuotaStore;
  log?: (e: AdapterLogEntry) => void;
  /** Ajustes por provedor (ex.: limites de um plano pago). */
  overrides?: Partial<Record<ExternalProviderId, Partial<ExternalAdapterOptions>>>;
  random?: () => number;
}
interface Route { host: string; prefix: string; adapter: ExternalAdapter }

/**
 * Os provedores externos, cada um com o seu adaptador independente. Funciona como `Transport`: escolhe o adaptador pelo
 * host (e caminho) da requisição. Host que não é de nenhum provedor segue direto, sem alteração.
 * Os limites padrão são os do plano gratuito de cada documentação oficial, com folga.
 */
export class ExternalProviders implements Transport {
  private readonly routes: Route[] = [];
  private readonly adapters = new Map<ExternalProviderId, ExternalAdapter>();
  private readonly raw: Transport;

  constructor(o: ExternalProvidersOptions) {
    this.raw = o.transport;
    const clock = o.clock ?? realClock;
    const k = o.keys ?? {};
    const base = { transport: o.transport, clock, ...(o.log ? { log: o.log } : {}), ...(o.quotaStore ? { quotaStore: o.quotaStore } : {}), ...(o.random ? { random: o.random } : {}) };
    const add = (id: ExternalProviderId, url: string, prefix: string, opt: Omit<ExternalAdapterOptions, 'id' | 'name' | 'transport'>): void => {
      const a = new ExternalAdapter({ ...base, id, name: PROVIDER_FACTS[id].name, ...opt, ...(o.overrides?.[id] ?? {}) });
      this.adapters.set(id, a); this.routes.push({ host: host(url), prefix, adapter: a });
    };
    // Jupiter: Token e Price dividem um único balde por organização (0,5 req/s sem chave; 1 req/s com chave gratuita).
    const jupLimiter = new RateLimiter({ requestsPerSecond: k.jupiter ? 0.9 : 0.45, burst: 2, maxWaitMs: 20_000 }, clock);
    const jupAuth = k.jupiter ? { auth: { header: 'x-api-key', value: k.jupiter } } : {};

    if (k.helius) add('helius', MARKET_ENDPOINTS.heliusMainnet, '/', {
      auth: { header: 'X-Api-Key', value: k.helius }, timeoutMs: 15_000, retry: { max: 1, baseMs: 1_000, maxMs: 8_000 }, cacheTtlMs: 0,
      rateLimit: { requestsPerSecond: 8, burst: 8, maxWaitMs: 20_000 }, quota: { unit: 'credits', limit: 1_000_000, period: 'month', softPct: 80 },
      cost: (r) => (/"method"\s*:\s*"getProgramAccounts"/.test(r.body ?? '') ? 10 : /"method"\s*:\s*"(getAsset|searchAssets|getAssetsBy)/.test(r.body ?? '') ? 10 : 1),
      validate: (_p, j) => Array.isArray(j) || has(j, 'jsonrpc'),
    });
    add('raydium', MARKET_ENDPOINTS.raydium, '/', {
      rateLimit: { requestsPerSecond: 2, burst: 4, maxWaitMs: 15_000 }, cacheTtlMs: 60_000, cacheTtlFor: (p) => (p.startsWith('/mint/price') ? 5_000 : undefined),
      validate: (_p, j) => has(j, 'success'),
    });
    add('jupiter-tokens', MARKET_ENDPOINTS.jupiterTokens, '/tokens/', { ...jupAuth, limiter: jupLimiter, rateLimit: { requestsPerSecond: k.jupiter ? 0.9 : 0.45, burst: 2, maxWaitMs: 20_000 }, cacheTtlMs: 5 * 60_000, validate: (_p, j) => Array.isArray(j) });
    add('jupiter-price', MARKET_ENDPOINTS.jupiterPrice, '/price/', { ...jupAuth, limiter: jupLimiter, rateLimit: { requestsPerSecond: k.jupiter ? 0.9 : 0.45, burst: 2, maxWaitMs: 20_000 }, cacheTtlMs: 10_000, validate: (_p, j) => isObj(j) });
    add('jupiter-swap', MARKET_ENDPOINTS.jupiter, '/swap/', { ...jupAuth, rateLimit: { requestsPerSecond: 1, burst: 2, maxWaitMs: 20_000 }, cacheTtlMs: 30_000, validate: (_p, j) => isObj(j) });
    if (k.birdeye) add('birdeye', MARKET_ENDPOINTS.birdeye, '/', {
      auth: { header: 'X-API-KEY', value: k.birdeye }, headers: { 'x-chain': 'solana' }, rateLimit: { requestsPerSecond: 0.9, burst: 1, maxWaitMs: 20_000 }, cacheTtlMs: 30_000,
      quota: { unit: 'cu', limit: 30_000, period: 'month', softPct: 80 }, cost: () => 3, validate: (_p, j) => has(j, 'success'),
    });
    add('dexscreener', MARKET_ENDPOINTS.dexscreener, '/', { rateLimit: { requestsPerSecond: 4, burst: 8, maxWaitMs: 15_000 }, cacheTtlMs: 10_000, validate: (_p, j) => Array.isArray(j) || isObj(j) });
  }

  get(id: ExternalProviderId): ExternalAdapter | undefined { return this.adapters.get(id); }
  has(id: ExternalProviderId): boolean { return this.adapters.has(id); }
  /** O adaptador que atende esta URL, se ela for de um provedor conhecido. */
  adapterFor(url: string): ExternalAdapter | undefined {
    const u = new URL(url);
    return this.routes.find((r) => r.host === u.host && u.pathname.startsWith(r.prefix))?.adapter;
  }
  send(req: HttpRequest): Promise<HttpResponse> { return (this.adapterFor(req.url) ?? this.raw).send(req); }

  /** Estado de cada provedor. Sem chaves, sem cabeçalhos, sem URLs com parâmetros. */
  status(): { providers: (AdapterStatus & { facts: ProviderFacts })[]; notConfigured: { id: ExternalProviderId; name: string; reason: string }[]; attribution: string[] } {
    const providers = [...this.adapters.entries()].map(([id, a]) => ({ ...a.status(), facts: PROVIDER_FACTS[id] }));
    const notConfigured = (Object.keys(PROVIDER_FACTS) as ExternalProviderId[]).filter((id) => !this.adapters.has(id)).map((id) => ({ id, name: PROVIDER_FACTS[id].name, reason: 'API_KEY_NOT_CONFIGURED' }));
    return { providers, notConfigured, attribution: [...new Set(providers.map((p) => p.facts.attribution).filter((x): x is string => !!x))] };
  }
}
