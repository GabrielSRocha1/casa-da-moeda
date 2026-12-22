import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { seedNativeTokens } from './db/seed.js';
import { LivePriceFeed } from './modules/tokens/live-price-feed.js';
import { SimulatedPriceFeed } from './modules/tokens/price-feed.js';
import { createLogger } from './shared/logger.js';

/**
 * Ponto de entrada: carrega ambiente → conecta banco → aplica migrations → seed
 * → sobe HTTP → oráculo de preços → encerramento gracioso.
 */
async function bootstrap() {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);

  const database = await createDatabase(env.DATABASE_URL, { ssl: env.DATABASE_SSL });
  await database.migrate();
  const seeded = await seedNativeTokens(database.db);
  logger.info({ driver: database.driver, seeded }, 'Banco de dados pronto');

  const { app, registryOutbox, globalData } = createApp({ env, database, logger });
  const server = app.listen(env.PORT, () => {
    logger.info(`🚀 Casa da Moeda Master Digital API em http://localhost:${env.PORT}/api`);
  });

  // Preços reais (RPC/APIs públicas) por padrão; 'simulated' fica restrito a desenvolvimento.
  const priceFeed =
    env.PRICE_FEED_MODE === 'live' ? new LivePriceFeed(database.db, logger, env.FX_SPREAD_BPS) : new SimulatedPriceFeed(database.db, logger);
  if (env.PRICE_FEED_MODE === 'live' || env.NODE_ENV !== 'production') priceFeed.start(env.PRICE_FEED_INTERVAL_MS);

  // Registro de tokens no Kiryat Ident: reprocessa a fila (confirmações pendentes e reenvios). Só existe com IDENT_ENABLED=true.
  // Em ambiente serverless não há este laço: lá a fila anda pelo acompanhamento da página e por POST /api/factory/registry/process.
  let registryBusy = false;
  const registryTimer = registryOutbox
    ? setInterval(() => {
        if (registryBusy) return;
        registryBusy = true;
        registryOutbox
          .processDue()
          .catch((err) => logger.warn({ err: String(err?.message ?? err) }, 'Registro de tokens: falha ao processar a fila'))
          .finally(() => (registryBusy = false));
      }, 15_000)
    : null;
  registryTimer?.unref();

  // Kiryat Global Data: relê a rede e entrega webhooks em segundo plano. Em serverless isso anda a cada consulta.
  const globalDataTimer = globalData
    ? setInterval(() => {
        void Promise.all(globalData.service.tracked().map((m) => globalData.service.observe(m)))
          .then(() => globalData.webhooks?.processDue())
          .then(() => (globalData.priceFeed?.canUpdate ? globalData.priceFeed.tick(globalData.service.tracked()) : undefined))
          .catch((err) => logger.warn({ err: String(err?.message ?? err) }, 'Global Data: falha no ciclo em segundo plano'));
      }, env.GLOBAL_DATA_REFRESH_SECONDS * 1000)
    : null;
  globalDataTimer?.unref();

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Encerrando…');
    priceFeed.stop();
    if (registryTimer) clearInterval(registryTimer);
    if (globalDataTimer) clearInterval(globalDataTimer);
    server.close(async () => {
      await database.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('Falha ao iniciar a API:', err);
  process.exit(1);
});
