// Kiryat Global Connect — processo do serviço. Só leitura.
import { loadConfig } from './config.js';
import { createRpc } from './solana/rpc.js';
import { createStore } from './registry/store.js';
import { createIdentClient } from './registry/identity.js';
import { createRegistryService } from './registry/service.js';
import { createApp } from './api/server.js';
import { createOnchainEngine } from './engines/onchain.js';
import { createDataService } from './engines/data.js';
import { createUpstream } from './sources/upstream.js';
import { createHistory } from './engines/history.js';
import { loadApiKeys } from './api/limits.js';
import { createMonitor } from './monitor/alerts.js';
import { createMetrics } from './monitor/metrics.js';
import { loadIntegrations } from './monitor/integrations.js';
import { createAdminApp } from './admin/server.js';

const log = (level) => (o) => console.log(JSON.stringify({ level, time: new Date().toISOString(), ...o }));
const logger = { info: log('info'), warn: log('warn') };

const cfg = loadConfig();
const rpc = createRpc({ endpoints: cfg.endpoints });
// Recusa subir apontando para a rede errada: o registro de uma rede nunca pode ser servido como se fosse da outra.
const genesis = await rpc.genesisHash().catch(() => null);
if (genesis && genesis !== cfg.genesis) { logger.warn({ event: 'wrong_cluster', expected: cfg.cluster }); process.exit(2); }
if (!genesis) logger.warn({ event: 'rpc_unreachable_at_start' });

const store = createStore({ file: cfg.dataFile });
const ident = cfg.identUrl ? createIdentClient({ baseUrl: cfg.identUrl }) : null;
const registry = createRegistryService({ rpc, store, ident, program: cfg.program, cluster: cfg.cluster, logger });
// Scan e Ident só conhecem a mainnet: em outra rede os campos que vêm deles ficam indisponíveis
const mainnet = cfg.cluster === 'mainnet-beta';
const scan = mainnet && cfg.scanUrl ? createUpstream({ name: 'scan', baseUrl: cfg.scanUrl }) : null;
const identData = mainnet && cfg.identUrl ? createUpstream({ name: 'ident', baseUrl: cfg.identUrl, ttlMs: 60_000 }) : null;
const onchain = createOnchainEngine({ rpc, program: cfg.program });
const history = createHistory({ file: cfg.historyFile });
const data = createDataService({ onchain, scan, ident: identData, history });
const apiKeys = cfg.apiKeysFile ? loadApiKeys(cfg.apiKeysFile) : [];
const metrics = createMetrics();
const upstreams = [scan, identData].filter(Boolean);
const monitor = createMonitor({ store, onchain, registry, upstreams, file: cfg.alertsFile, logger, maxAgeMs: cfg.scanSeconds * 3000 });
const app = createApp({
  metrics, data, upstreams, store, registry, rpc, cluster: cfg.cluster, program: cfg.program, scanUrl: cfg.scanUrl, identUrl: cfg.identUrl,
  maxAgeMs: cfg.scanSeconds * 3000, anonymousLimit: cfg.anonymousLimit, keyLimit: cfg.keyLimit, apiKeys, trustProxy: cfg.trustProxy, serverUrl: cfg.publicUrl,
  log: (e) => { if (e.status >= 400 && e.status !== 404) logger.info(e); },
});

// a cada ciclo: atualiza o registro e guarda um ponto de histórico de cada token lido com sucesso
// e avalia os alertas sobre o estado que acabou de ser lido
const tick = async () => { await registry.cycle(); await history.sample(store, onchain).catch(() => logger.warn({ event: 'history_sample_failed' })); await monitor.evaluate(); };
void tick();
const timer = setInterval(() => void tick(), cfg.scanSeconds * 1000);
const server = app.createServer();
server.listen(cfg.port, cfg.host, () => logger.info({ event: 'listening', host: cfg.host, port: cfg.port, cluster: cfg.cluster, persistent: !!cfg.dataFile, history: !!cfg.historyFile, ident: !!ident, partnerKeys: apiKeys.length, trustProxy: cfg.trustProxy }));
// Área administrativa: servidor separado, sempre em 127.0.0.1 (fora do proxy público). Só liga com chaves configuradas.
let adminServer = null;
if (cfg.adminPort) {
  const integrations = cfg.integrationsFile ? loadIntegrations(cfg.integrationsFile) : [];
  const admin = createAdminApp({
    keys: loadApiKeys(cfg.adminKeysFile), monitor, metrics, store, registry, rpc, upstreams, integrations, integrationsConfigured: !!cfg.integrationsFile,
    cluster: cfg.cluster, program: cfg.program, log: (e) => logger.info(e),
  });
  adminServer = admin.createServer();
  adminServer.listen(cfg.adminPort, '127.0.0.1', () => logger.info({ event: 'admin_listening', host: '127.0.0.1', port: cfg.adminPort }));
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearInterval(timer); adminServer?.close(); server.close(() => process.exit(0)); });
