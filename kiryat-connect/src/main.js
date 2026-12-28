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
const data = createDataService({ onchain: createOnchainEngine({ rpc, program: cfg.program }), scan, ident: identData });
const app = createApp({ data, upstreams: [scan, identData].filter(Boolean), store, registry, rpc, cluster: cfg.cluster, program: cfg.program, scanUrl: cfg.scanUrl, identUrl: cfg.identUrl, maxAgeMs: cfg.scanSeconds * 3000 });

registry.start(cfg.scanSeconds * 1000);
const server = app.createServer();
server.listen(cfg.port, cfg.host, () => logger.info({ event: 'listening', host: cfg.host, port: cfg.port, cluster: cfg.cluster, persistent: !!cfg.dataFile, ident: !!ident }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { registry.stop(); server.close(() => process.exit(0)); });
