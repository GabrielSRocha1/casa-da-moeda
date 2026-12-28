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
const app = createApp({
  data, upstreams: [scan, identData].filter(Boolean), store, registry, rpc, cluster: cfg.cluster, program: cfg.program, scanUrl: cfg.scanUrl, identUrl: cfg.identUrl,
  maxAgeMs: cfg.scanSeconds * 3000, anonymousLimit: cfg.anonymousLimit, keyLimit: cfg.keyLimit, apiKeys, trustProxy: cfg.trustProxy, serverUrl: cfg.publicUrl,
  log: (e) => { if (e.status >= 400 && e.status !== 404) logger.info(e); },
});

// a cada ciclo: atualiza o registro e guarda um ponto de histórico de cada token lido com sucesso
const tick = async () => { await registry.cycle(); await history.sample(store, onchain).catch(() => logger.warn({ event: 'history_sample_failed' })); };
void tick();
const timer = setInterval(() => void tick(), cfg.scanSeconds * 1000);
const server = app.createServer();
server.listen(cfg.port, cfg.host, () => logger.info({ event: 'listening', host: cfg.host, port: cfg.port, cluster: cfg.cluster, persistent: !!cfg.dataFile, history: !!cfg.historyFile, ident: !!ident, partnerKeys: apiKeys.length, trustProxy: cfg.trustProxy }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearInterval(timer); server.close(() => process.exit(0)); });
