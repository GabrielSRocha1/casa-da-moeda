// Uma varredura avulsa, sem subir servidor e sem gravar nada: mostra o que o registro acharia agora.
//   KIRYAT_CONNECT_CLUSTER=mainnet-beta KIRYAT_CONNECT_RPC_URLS=https://api.mainnet-beta.solana.com node scripts/discover.js
import { loadConfig } from '../src/config.js';
import { createRpc } from '../src/solana/rpc.js';
import { createStore } from '../src/registry/store.js';
import { createIdentClient } from '../src/registry/identity.js';
import { createRegistryService } from '../src/registry/service.js';
import { createApp } from '../src/api/server.js';

const cfg = loadConfig();
const rpc = createRpc({ endpoints: cfg.endpoints });
const genesis = await rpc.genesisHash();
if (genesis !== cfg.genesis) { console.error(`O RPC não é da rede ${cfg.cluster}.`); process.exit(2); }
const store = createStore();
const registry = createRegistryService({ rpc, store, ident: cfg.identUrl ? createIdentClient({ baseUrl: cfg.identUrl }) : null, program: cfg.program, cluster: cfg.cluster });
const result = await registry.cycle();
console.log('varredura:', JSON.stringify(result));
const app = createApp({ store, registry, rpc, cluster: cfg.cluster, program: cfg.program, scanUrl: cfg.scanUrl, identUrl: cfg.identUrl });
const get = (p) => app.route('GET', new URL(p, 'http://local'));
for (const t of (await get('/v1/registry')).body.data.tokens) {
  console.log(`${t.mint}  ${t.symbol.value ?? '?'}  ${t.emissionPath}  ${t.standard}  verificação=${t.verification}  reserva=${t.reserve.asset ?? t.reserve.mint}  preço de emissão=${t.issuancePrice.value}  taxa compra/venda=${t.terms.buyFeeBps}/${t.terms.sellFeeBps}`);
}
console.log('rejeitados:', JSON.stringify(store.lastScan().rejectedDetail));
if (process.argv.includes('--csv')) process.stdout.write((await get('/v1/registry.csv')).text);
if (result.error) process.exit(1);
