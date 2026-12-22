import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import type { Logger } from '../../shared/logger.js';
import type { Router } from 'express';
import { parseMfaKey } from '../auth/totp.js';
import { PartnerKeys, Webhooks, type WebhookSender } from './partners.js';
import { globalDataRouter } from './routes.js';
import { PriceFeedService, RpcFeedChain, type FeedChain } from './price-feed.js';
import { GlobalDataService, RpcChainSource, type ChainSource } from './service.js';

export interface GlobalDataModule { router: Router; service: GlobalDataService; keys: PartnerKeys; webhooks: Webhooks | null; priceFeed: PriceFeedService | null }
export interface GlobalDataDeps { source?: ChainSource; /** Rede usada pelo leitor/atualizador do feed on-chain (kiryat_price). */ feedChain?: FeedChain; webhookSender?: WebhookSender; clock?: () => number; rateLimit?: boolean; resolve?: (host: string) => Promise<string[]>; /** false = a fila de webhooks só anda quando chamada (testes). */ autoDeliver?: boolean }

/** Monta a Kiryat Global Data API. null quando GLOBAL_DATA_ENABLED=false (padrão): nenhuma rota é criada. */
export function buildGlobalData(env: Env, db: Database, logger: Logger, programId: string, deps: GlobalDataDeps = {}): GlobalDataModule | null {
  if (!env.GLOBAL_DATA_ENABLED) return null;
  const keys = new PartnerKeys(db);
  const webhooks = env.GLOBAL_DATA_SECRET_KEY
    ? new Webhooks(db, logger, { secretKey: parseMfaKey(env.GLOBAL_DATA_SECRET_KEY), allowLocal: !env.HARDENED, ...(deps.webhookSender ? { sender: deps.webhookSender } : {}), ...(deps.resolve ? { resolve: deps.resolve } : {}) })
    : null;
  const service = new GlobalDataService(db, logger, {
    programId, cluster: env.FACTORY_CLUSTER, mints: env.GLOBAL_DATA_MINTS, logos: env.GLOBAL_DATA_LOGOS, usdMints: env.GLOBAL_DATA_USD_MINTS,
    maxAgeMs: env.GLOBAL_DATA_MAX_AGE_SECONDS * 1000, refreshMs: env.GLOBAL_DATA_REFRESH_SECONDS * 1000,
    source: deps.source ?? new RpcChainSource(env.GLOBAL_DATA_RPC_URL ?? env.FACTORY_RPC_URL),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(webhooks ? { onChange: async (c) => { await webhooks.enqueue(c); } } : {}),
  });
  const rpc = env.GLOBAL_DATA_RPC_URL ?? env.FACTORY_RPC_URL;
  const priceFeed = env.KIRYAT_PRICE_PROGRAM_ID
    ? new PriceFeedService(logger, { priceProgram: env.KIRYAT_PRICE_PROGRAM_ID, vaultProgram: programId, cluster: env.FACTORY_CLUSTER, usdMints: env.GLOBAL_DATA_USD_MINTS, chain: deps.feedChain ?? new RpcFeedChain(rpc, env.KIRYAT_PRICE_UPDATER_SECRET_KEY), ...(deps.clock ? { clock: deps.clock } : {}) })
    : null;
  const router = globalDataRouter({
    service, keys, webhooks, priceFeed, logger, requireTls: env.GLOBAL_DATA_REQUIRE_TLS ?? env.HARDENED, anonLimitPerMinute: env.GLOBAL_DATA_ANON_LIMIT_PER_MINUTE,
    publicUrl: env.GLOBAL_DATA_PUBLIC_URL ?? '', cluster: env.FACTORY_CLUSTER, programId, identityUrl: env.KIRYAT_IDENTITY_URL,
    ...(deps.rateLimit === false ? { rateLimit: false } : {}), ...(deps.autoDeliver === false ? { autoDeliver: false } : {}), ...(deps.clock ? { clock: deps.clock } : {}),
  });
  logger.info({ tokens: env.GLOBAL_DATA_MINTS.length, webhooks: !!webhooks }, 'Kiryat Global Data API ativa em /v1');
  return { router, service, keys, webhooks, priceFeed };
}
