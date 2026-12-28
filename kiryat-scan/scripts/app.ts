/**
 * Monta o Kiryat Scan a partir do ambiente. Usado pelo servidor residente (serve-scan.ts), pela função
 * serverless (api/index.mjs) e pela verificação ao vivo (smoke-live.ts) — os três sobem exatamente o mesmo app.
 *
 *   KIRYAT_NETWORKS       JSON: [{"networkId":"ethereum","endpoints":[{"url":"https://…","headers":{"x-api-key":"…"}}]}, …]
 *   KIRYAT_NETWORKS_FILE  caminho de um arquivo com o mesmo JSON (usado se KIRYAT_NETWORKS estiver vazio)
 *   KIRYAT_SCAN_RATE      requisições:segundos por IP (padrão 120:60)
 *   KIRYAT_SCAN_TRUST_PROXY=1   só atrás de proxy confiável (lê X-Forwarded-For a partir da direita)
 *   KIRYAT_SCAN_PROXY_HOPS      quantos proxies confiáveis há na frente (padrão 1)
 *   KIRYAT_SCAN_PUBLIC_URL      URL pública (aparece em /docs e no OpenAPI)
 *   KIRYAT_DATA_DIR       se existir <dir>/index, é usado como índice local da Solana (somente leitura)
 *   KIRYAT_TOKEN_LABELS   arquivo de rótulos do operador para a análise de tokens (opcional)
 *   KIRYAT_MARKET         binance,kraken,okx,jupiter,coingecko (opcional; só APIs públicas)
 *   KIRYAT_IDENT_URL, KIRYAT_IDENT_CLIENT_ID e KIRYAT_IDENT_CLIENT_KEY_FILE (ou KIRYAT_IDENT_CLIENT_KEY, PEM)
 *                         leitura autenticada do Kiryat Ident para /registry (opcional; as três juntas). Sem elas, a
 *                         identidade aparece como indisponível — nunca como "não verificada".
 *
 *   KIRYAT_REGISTRY_FILE  arquivo onde a sincronização de identidade guarda o que já conferiu (opcional; padrão
 *                         <KIRYAT_DATA_DIR>/registry/identified.json quando KIRYAT_DATA_DIR está definido; sem nenhum dos
 *                         dois, fica só em memória e é refeita a cada início)
 *   KIRYAT_REGISTRY_SYNC_SECONDS  intervalo da sincronização com o Kiryat Ident (padrão 300, mínimo 30)
 *   KIRYAT_LOGO_HOSTS     hosts (separados por vírgula) de onde o servidor pode baixar JSON de metadados e logo dos tokens.
 *                         Sem isto, nenhum arquivo externo é buscado e os tokens aparecem sem logo.
 *
 *   KIRYAT_INDEX_TOKENS   mints (separados por vírgula) que este servidor indexa transação a transação: holders, supply,
 *                         negociações, pools. Usa os endpoints da rede "solana" de KIRYAT_NETWORKS. Só o que está finalizado.
 *                         O índice fica em <KIRYAT_DATA_DIR>/token-index (sem KIRYAT_DATA_DIR, só em memória).
 *   KIRYAT_INDEX_POLL_SECONDS       intervalo entre ciclos do índice (padrão 30, mínimo 5)
 *   KIRYAT_INDEX_RECONCILE_MINUTES  intervalo da reconciliação com a rede (padrão 60; 0 desliga)
 *
 *   KIRYAT_POOLS          raydium,dexscreener,jupiter — liga a descoberta de pools AMM dos tokens registrados no Kiryat Ident.
 *                         As fontes só dão pistas; cada pool é conferido na rede (endpoints da rede "solana"). Só leitura.
 *   KIRYAT_POOL_TOKENS    mints extras a acompanhar (separados por vírgula), além dos registrados no Ident
 *   KIRYAT_POOL_SYNC_SECONDS  intervalo da descoberta (padrão 300, mínimo 60). Estado em <KIRYAT_DATA_DIR>/pools/pools.json
 *   KIRYAT_POOL_MAX_PER_TOKEN  teto de pools conferidos por token (padrão 25; os de maior liquidez informada primeiro)
 *   KIRYAT_GLOBAL_PRICE_PROGRAM  endereço do programa kiryat_price NESTA rede (opcional). Sem ele, a página Global Price mostra
 *                         só a leitura do cofre feita pelo Scan (o programa hoje existe apenas na devnet).
 *   KIRYAT_PRICE          jupiter,raydium,dexscreener,birdeye — liga o motor de preço (exige KIRYAT_POOLS). São os provedores
 *                         da cotação em dólar; o preço de mercado em si sai dos pools conferidos na rede.
 *   KIRYAT_BIRDEYE_KEY_FILE / KIRYAT_BIRDEYE_KEY  chave da Birdeye (só se "birdeye" estiver em KIRYAT_PRICE)
 *   KIRYAT_HELIUS_KEY_FILE / KIRYAT_HELIUS_KEY    chave da Helius: põe o RPC da Helius como primeiro endpoint da rede solana
 *                         (a chave vai em cabeçalho, nunca na URL); os endpoints de KIRYAT_NETWORKS ficam de reserva
 *   KIRYAT_JUPITER_KEY_FILE / KIRYAT_JUPITER_KEY  chave da Jupiter (opcional; sem ela vale o limite sem chave)
 *   KIRYAT_API_KEYS_FILE  JSON [{ "id", "sha256", "limit"?, "scopes"? }] — chaves de API opcionais (só o SHA-256 da chave é guardado).
 *                         A API pública não exige chave; o escopo "monitor" abre /api/v1/monitor/metrics
 *   KIRYAT_ACCESS_LOG     1 = uma linha de log por requisição à API (cliente em hash, sem query, sem chave)
 *   KIRYAT_PROVIDER_LOG   1 = uma linha de log por chamada a provedor externo (sem chave, sem query)
 *   KIRYAT_PRICE_MIN_LIQUIDITY_USD  liquidez mínima para um pool valer como referência de mercado (padrão 1000)
 *   KIRYAT_PRICE_SERVE_STALE_SECONDS  por quanto tempo o último relatório de preço é devolvido enquanto outro é
 *                         recalculado em segundo plano (padrão 240; 0 = sempre esperar o cálculo novo)
 *
 * Chaves de acesso vão em "headers" (nunca na URL). Nada aqui escreve na blockchain.
 * Sem redes configuradas o processo RECUSA subir: o Scan não tem dados embutidos nem de demonstração.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GlobalPrice } from '../src/price/global-price.ts';
import { PriceEngine, JupiterPriceSource, RaydiumPriceSource, DexScreenerPriceSource, BirdeyePriceSource, type UsdQuoteSource } from '../src/price/index.ts';
import { FilePoolStore, PoolDiscovery, PoolsView, RaydiumPoolSource, DexScreenerPoolSource, JupiterRouteSource, type PoolLeadSource } from '../src/pools/index.ts';
import { FileIndexStore, MemoryIndexStore, RpcManager, TokenFollower, TokenIndexQuery, FileRegistryStore, IdentReadClient, IndexQuery, RegistrySync, PortfolioService, enginePriceSource, RegistryView, ScanApp, ScanService, TokenIntelligence, createChainIntelligence, type AddressLabelEntry, type NetworkConfig, type ScanAppOptions } from '../src/index.ts';
import { BinanceSource, CoinGeckoSource, JupiterSource, KrakenSource, MarketHttp, MarketService, OkxSource, type ExchangeSource } from '../src/market/index.ts';
import { FetchTransport } from '../src/transport/http.ts';
import { ExternalProviders, JupiterTokenSource } from '../src/external/index.ts';
import { UniversalApi } from '../src/api/index.ts';
import { displayField } from '../src/registry/service.ts';
import type { ApiKeyConfig } from '../src/scan/server.ts';
import { MARKET_ENDPOINTS } from '../src/providers/modules/market-endpoints.ts';
import { allowlistedFiles, parseHosts } from './file-source.ts';
import { identSigner } from './ident-signer.ts';

type Env = Record<string, string | undefined>;

export function loadNetworks(env: Env): NetworkConfig[] {
  const raw = env.KIRYAT_NETWORKS?.trim() || (env.KIRYAT_NETWORKS_FILE ? readFileSync(env.KIRYAT_NETWORKS_FILE, 'utf8') : '');
  if (!raw) throw new Error('KIRYAT_NETWORKS (ou KIRYAT_NETWORKS_FILE) é obrigatório: informe ao menos 1 rede com endpoints reais');
  let networks: unknown;
  try { networks = JSON.parse(raw); } catch { throw new Error('KIRYAT_NETWORKS não é um JSON válido'); }
  if (!Array.isArray(networks) || networks.length === 0) throw new Error('KIRYAT_NETWORKS precisa ser uma lista com ao menos 1 rede');
  return networks as NetworkConfig[];
}

export interface BuiltScan { external: ExternalProviders; app: ScanApp; service: ScanService; portfolio: PortfolioService; market: MarketService | undefined; networks: NetworkConfig[]; /** Sincronização de identidade (só com o Kiryat Ident configurado). */ registrySync: RegistrySync | undefined; registrySyncSeconds: number; /** Índice por token (só com KIRYAT_INDEX_TOKENS). */ tokenFollower: TokenFollower | undefined; indexPollSeconds: number; indexReconcileMinutes: number; /** Descoberta de pools AMM (só com KIRYAT_POOLS). */ poolDiscovery: PoolDiscovery | undefined; poolSyncSeconds: number }

export function buildScan(env: Env, extra: Partial<ScanAppOptions> = {}): BuiltScan {
  const networks = loadNetworks(env);
  // Provedores externos: um adaptador por provedor (chave em cabeçalho, limite, cota, cache, disjuntor, log).
  const secret = (name: string): string => (env[`${name}_FILE`] ? readFileSync(env[`${name}_FILE`]!, 'utf8') : env[name] ?? '').trim();
  const keys = { helius: secret('KIRYAT_HELIUS_KEY'), jupiter: secret('KIRYAT_JUPITER_KEY'), birdeye: secret('KIRYAT_BIRDEYE_KEY') };
  const external = new ExternalProviders({
    transport: new FetchTransport(),
    keys: { ...(keys.helius ? { helius: keys.helius } : {}), ...(keys.jupiter ? { jupiter: keys.jupiter } : {}), ...(keys.birdeye ? { birdeye: keys.birdeye } : {}) },
    ...(env.KIRYAT_PROVIDER_LOG === '1' ? { log: (e) => console.log(JSON.stringify({ kind: 'external-provider', ...e })) } : {}),
  });
  if (keys.helius) {
    const s = networks.find((n) => n.networkId === 'solana');
    if (!s) throw new Error('KIRYAT_HELIUS_KEY exige a rede "solana" em KIRYAT_NETWORKS');
    const h = new URL(MARKET_ENDPOINTS.heliusMainnet).host;
    if (!s.endpoints.some((e) => new URL(e.url).host === h)) s.endpoints.unshift({ url: MARKET_ENDPOINTS.heliusMainnet, maxRequestsPerSecond: 8 });
  }
  const backend = createChainIntelligence({ networks, transport: external });

  const idxDir = join(env.KIRYAT_DATA_DIR ?? './kiryat-data', 'index');
  const local: Record<string, { query: IndexQuery }> = existsSync(idxDir) ? { solana: { query: new IndexQuery(new FileIndexStore(idxDir)) } } : {};

  const entries = env.KIRYAT_TOKEN_LABELS ? (JSON.parse(readFileSync(env.KIRYAT_TOKEN_LABELS, 'utf8')) as (AddressLabelEntry & { network: string })[]) : [];
  const labels = entries.length ? { id: 'operator-labels', list: (n: string): AddressLabelEntry[] => entries.filter((e) => e.network === n) } : undefined;
  const intel = new TokenIntelligence({ backend, localIndexes: local, ...(labels ? { labels } : {}) });
  // Só as redes configuradas aparecem (KIRYAT_SCAN_SHOW_ALL_NETWORKS=1 volta a listar o catálogo inteiro como desabilitado).
  // A ordem do KIRYAT_NETWORKS é a ordem de exibição: a primeira rede da lista é a padrão da interface.
  const service = new ScanService({ backend, localIndexes: local, intel, networkOrder: networks.map((n) => n.networkId), onlyConfigured: env.KIRYAT_SCAN_SHOW_ALL_NETWORKS !== '1' });

  let market: MarketService | undefined;
  if (env.KIRYAT_MARKET) {
    const on = new Set(env.KIRYAT_MARKET.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
    const http = new MarketHttp({ transport: external });
    const exchanges: ExchangeSource[] = [];
    if (on.has('binance')) exchanges.push(new BinanceSource({ http }));
    if (on.has('kraken')) exchanges.push(new KrakenSource({ http }));
    if (on.has('okx')) exchanges.push(new OkxSource({ http }));
    market = new MarketService({ exchanges, backend, ...(on.has('jupiter') ? { aggregator: new JupiterSource({ http }) } : {}), ...(on.has('coingecko') ? { reference: new CoinGeckoSource({ http }) } : {}) });
  }

  const identKey = env.KIRYAT_IDENT_CLIENT_KEY?.trim() || (env.KIRYAT_IDENT_CLIENT_KEY_FILE ? readFileSync(env.KIRYAT_IDENT_CLIENT_KEY_FILE, 'utf8') : '');
  const identSet = [env.KIRYAT_IDENT_URL, env.KIRYAT_IDENT_CLIENT_ID, identKey].filter(Boolean).length;
  if (identSet !== 0 && identSet !== 3) throw new Error('Kiryat Ident: informe KIRYAT_IDENT_URL, KIRYAT_IDENT_CLIENT_ID e a chave (KIRYAT_IDENT_CLIENT_KEY_FILE ou KIRYAT_IDENT_CLIENT_KEY) juntos, ou nenhum');
  // O token de acesso viaja no cabeçalho: fora da própria máquina, só por HTTPS.
  if (identSet === 3) {
    let u: URL;
    try { u = new URL(env.KIRYAT_IDENT_URL!); } catch { throw new Error('KIRYAT_IDENT_URL não é uma URL válida'); }
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('KIRYAT_IDENT_URL deve usar https (http só para 127.0.0.1/localhost)');
    if (u.username || u.password || u.search) throw new Error('KIRYAT_IDENT_URL não pode conter credenciais nem parâmetros');
  }
  const ident = identSet === 3 ? new IdentReadClient({ baseUrl: env.KIRYAT_IDENT_URL!, clientId: env.KIRYAT_IDENT_CLIENT_ID!, signer: identSigner(identKey) }) : undefined;
  // Sincronização de identidade: lê o registro do Ident e confere cada mint na rede antes de exibir. Só existe com o Ident configurado.
  const syncSeconds = Math.max(30, Number(env.KIRYAT_REGISTRY_SYNC_SECONDS ?? 300) || 300);
  const logoHosts = parseHosts(env.KIRYAT_LOGO_HOSTS);
  const registryFile = env.KIRYAT_REGISTRY_FILE?.trim() || (env.KIRYAT_DATA_DIR ? join(env.KIRYAT_DATA_DIR, 'registry', 'identified.json') : '');
  const registrySync = ident ? new RegistrySync({ ident, backend, ...(registryFile ? { store: new FileRegistryStore(registryFile) } : {}), ...(logoHosts.length ? { files: allowlistedFiles(logoHosts) } : {}) }) : undefined;
  const registry = new RegistryView({ service, backend, ...(ident ? { ident } : {}), ...(registrySync ? { sync: registrySync, syncMaxAgeMs: syncSeconds * 1000 } : {}) });

  // Índice por token: opcional, só leitura da rede, só transações finalizadas.
  const indexMints = (env.KIRYAT_INDEX_TOKENS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  let tokenFollower: TokenFollower | undefined;
  const poolSourceIds = (env.KIRYAT_POOLS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const sol = networks.find((n) => n.networkId === 'solana');
  if ((indexMints.length || poolSourceIds.length) && (!sol || !sol.endpoints?.length)) throw new Error('KIRYAT_INDEX_TOKENS e KIRYAT_POOLS exigem a rede "solana" com ao menos um endpoint em KIRYAT_NETWORKS');
  const rps = sol?.endpoints?.length ? Math.min(...sol.endpoints.map((e) => e.maxRequestsPerSecond ?? 10)) : 10;
  const solRpc = (): RpcManager => new RpcManager({ endpoints: sol!.endpoints.map((e, i) => ({ id: `solana-${i + 1}`, url: e.url, ...(e.headers ? { headers: e.headers } : {}) })), transport: external });
  if (indexMints.length) {
    const rpc = solRpc();
    const store = env.KIRYAT_DATA_DIR ? new FileIndexStore(join(env.KIRYAT_DATA_DIR, 'token-index')) : new MemoryIndexStore();
    tokenFollower = new TokenFollower({ rpc, store, network: 'solana', mints: indexMints, minIntervalMs: Math.ceil(1000 / Math.max(0.2, rps)) });
  }
  const indexPollSeconds = Math.max(5, Number(env.KIRYAT_INDEX_POLL_SECONDS ?? 30) || 30);
  const reconcileRaw = Number(env.KIRYAT_INDEX_RECONCILE_MINUTES ?? 60);
  const indexReconcileMinutes = Number.isFinite(reconcileRaw) && reconcileRaw >= 0 ? reconcileRaw : 60;

  // Pools AMM: fontes externas como pista + conferência on-chain. Opcional.
  let poolDiscovery: PoolDiscovery | undefined;
  if (poolSourceIds.length) {
    const t = external;
    const mk: Record<string, () => PoolLeadSource> = { raydium: () => new RaydiumPoolSource({ transport: t }), dexscreener: () => new DexScreenerPoolSource({ transport: t }), jupiter: () => new JupiterRouteSource({ transport: t }) };
    for (const id of poolSourceIds) if (!mk[id]) throw new Error(`KIRYAT_POOLS: fonte desconhecida "${id}" (use raydium, dexscreener, jupiter)`);
    poolDiscovery = new PoolDiscovery({
      rpc: solRpc(), sources: poolSourceIds.map((id) => mk[id]!()), minIntervalMs: Math.ceil(1000 / Math.max(0.2, rps)),
      extraMints: (env.KIRYAT_POOL_TOKENS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
      ...(env.KIRYAT_POOL_MAX_PER_TOKEN ? { maxPoolsPerToken: Number(env.KIRYAT_POOL_MAX_PER_TOKEN) || 25 } : {}),
      ...(registrySync ? { identity: registrySync } : {}),
      ...(env.KIRYAT_DATA_DIR ? { store: new FilePoolStore(join(env.KIRYAT_DATA_DIR, 'pools', 'pools.json')) } : {}),
    });
  }
  // Motor de preço: usa os pools conferidos; os provedores só dão a cotação em dólar e a comparação.
  let priceEngine: PriceEngine | undefined;
  const priceIds = (env.KIRYAT_PRICE ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (priceIds.length) {
    if (!poolDiscovery) throw new Error('KIRYAT_PRICE exige KIRYAT_POOLS (o preço de mercado sai dos pools conferidos na rede)');
    const t = external;
    const birdeyeKey = keys.birdeye;
    const mk: Record<string, () => UsdQuoteSource> = { jupiter: () => new JupiterPriceSource({ transport: t }), raydium: () => new RaydiumPriceSource({ transport: t }), dexscreener: () => new DexScreenerPriceSource({ transport: t }), birdeye: () => { if (!birdeyeKey) throw new Error('KIRYAT_PRICE inclui "birdeye" mas falta KIRYAT_BIRDEYE_KEY_FILE (ou KIRYAT_BIRDEYE_KEY)'); return new BirdeyePriceSource({ transport: t, authByTransport: true }); } };
    for (const id of priceIds) if (!mk[id]) throw new Error(`KIRYAT_PRICE: fonte desconhecida "${id}" (use jupiter, raydium, dexscreener, birdeye)`);
    const minLiq = Number(env.KIRYAT_PRICE_MIN_LIQUIDITY_USD);
    // Abaixo de maxQuoteAgeMs (5 min): um relatório devolvido nunca tem cotação mais velha do que o motor aceitaria.
    const staleRaw = env.KIRYAT_PRICE_SERVE_STALE_SECONDS, staleS = staleRaw === undefined || staleRaw.trim() === '' ? 240 : Number(staleRaw);
    if (!Number.isFinite(staleS) || staleS < 0 || staleS > 290) throw new Error('KIRYAT_PRICE_SERVE_STALE_SECONDS deve ficar entre 0 e 290');
    priceEngine = new PriceEngine({ discovery: poolDiscovery, sources: priceIds.map((id) => mk[id]!()), listing: new JupiterTokenSource({ transport: t }), config: { serveStaleMs: staleS * 1000, ...(Number.isFinite(minLiq) && minLiq > 0 ? { minLiquidityUsd: minLiq } : {}) } });
  }
  // Identidade de um mint pelo registro sincronizado do Ident (nome e símbolo já conferidos na rede). Usada pela API por token e pelo portfólio.
  const known = registrySync ? (mint: string) => { const a = registrySync.list({ network: 'solana' }).find((x) => x.mintAddress === mint); if (!a) return null; const n = displayField(a.onchain?.name, a.identity.name), s = displayField(a.onchain?.symbol, a.identity.symbol); return { name: n.value, symbol: s.value, origin: n.origin, identityStatus: a.status }; } : undefined;
  // Portfólio: com o motor de preço ligado, os tokens acompanhados ganham valor (preço de mercado quando disponível; senão o
  // preço de referência do cofre, marcado como referência). Sem o motor, só quantidades: nenhum valor em moeda é inventado.
  const portfolio = new PortfolioService({ backend, ...(known ? { known: (network: string, id: string) => (network === 'solana' ? known(id) : null) } : {}), ...(priceEngine && poolDiscovery ? { prices: enginePriceSource({ engine: priceEngine, tracked: () => poolDiscovery!.tracked() }) } : {}) });
  // API padronizada por token: fachada sobre identidade, preço, pools e índice.
  const universal = priceEngine && poolDiscovery ? new UniversalApi({
    price: priceEngine, discovery: poolDiscovery, external,
    ...(known ? { known } : {}),
    ...(tokenFollower ? { index: new TokenIndexQuery(tokenFollower.store), indexers: () => { const s = tokenFollower!.status(); return { finalizedSlot: s.finalizedSlot, lastError: s.lastError !== null, mints: s.mints.length }; } } : {}),
  }) : undefined;
  // Kiryat Global Price: leitura própria do cofre (e do feed, se o programa existir nesta rede). Usa os mesmos mints acompanhados.
  const globalPrice = poolDiscovery ? new GlobalPrice({ read: (m, p) => poolDiscovery!.read(m, p), vaultProgram: env.KIRYAT_VAULT_PROGRAM ?? 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn', tracked: () => poolDiscovery!.tracked(), ...(universal ? { reserveUsd: async (m: string) => { const v = (await universal!.reserves(m)).reserveValueUsd; return typeof v === 'string' ? v : null; } } : {}), ...(env.KIRYAT_GLOBAL_PRICE_PROGRAM ? { priceProgram: env.KIRYAT_GLOBAL_PRICE_PROGRAM } : {}) }) : undefined;
  let apiKeys: ApiKeyConfig[] = [];
  if (env.KIRYAT_API_KEYS_FILE) { const raw = JSON.parse(readFileSync(env.KIRYAT_API_KEYS_FILE, 'utf8')) as unknown; if (!Array.isArray(raw)) throw new Error('KIRYAT_API_KEYS_FILE precisa ser uma lista'); apiKeys = raw as ApiKeyConfig[]; }
  const poolSyncSeconds = Math.max(60, Number(env.KIRYAT_POOL_SYNC_SECONDS ?? 300) || 300);

  const [limit = '120', win = '60'] = (env.KIRYAT_SCAN_RATE ?? '120:60').split(':');
  const app = new ScanApp({
    service,
    portfolio,
    ...(market ? { market } : {}),
    registry,
    ...(poolDiscovery ? { pools: new PoolsView(poolDiscovery) } : {}),
    ...(priceEngine ? { price: priceEngine } : {}),
    external,
    ...(universal ? { universal } : {}),
    ...(globalPrice ? { globalPrice } : {}),
    ...(apiKeys.length ? { apiKeys } : {}),
    ...(env.KIRYAT_ACCESS_LOG === '1' ? { accessLog: (e) => console.log(JSON.stringify({ kind: 'api-access', ...e })) } : {}),
    ...(tokenFollower ? { tokenIndex: { query: new TokenIndexQuery(tokenFollower.store), follower: tokenFollower } } : {}),
    trustProxy: env.KIRYAT_SCAN_TRUST_PROXY === '1',
    proxyHops: Math.max(1, Number(env.KIRYAT_SCAN_PROXY_HOPS ?? 1) || 1),
    rateLimit: { limit: Number(limit) || 120, windowMs: (Number(win) || 60) * 1000 },
    ...(env.KIRYAT_SCAN_PUBLIC_URL ? { publicUrl: env.KIRYAT_SCAN_PUBLIC_URL.replace(/\/+$/, '') } : {}),
    ...extra,
  });
  return { app, service, portfolio, market, networks, registrySync, registrySyncSeconds: syncSeconds, tokenFollower, indexPollSeconds, indexReconcileMinutes, poolDiscovery, poolSyncSeconds, external };
}
