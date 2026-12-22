/**
 * Sobe o Kiryat Scan como processo residente (API pública + interface). Variáveis: ver scripts/app.ts.
 *   KIRYAT_SCAN_HOST=127.0.0.1   KIRYAT_SCAN_PORT=8080
 * Publique somente atrás de TLS (proxy reverso). Em serverless (Vercel) a entrada é api/index.mjs.
 */
import { buildScan } from './app.ts';

const { app, networks, registrySync, registrySyncSeconds } = buildScan(process.env, { host: process.env.KIRYAT_SCAN_HOST ?? '127.0.0.1', port: Number(process.env.KIRYAT_SCAN_PORT ?? 8080) });
const { host, port } = await app.listen();
process.stdout.write(`Kiryat Scan em http://${host}:${port} (redes configuradas: ${networks.map((n) => n.networkId).join(', ')})\n`);
// Processo residente: mantém a identidade sincronizada em segundo plano. (Em serverless a sincronização ocorre sob demanda.)
if (registrySync) { registrySync.start(registrySyncSeconds * 1000); process.stdout.write(`Identidade: sincronizando com o Kiryat Ident a cada ${registrySyncSeconds} s\n`); }
const stop = async (): Promise<void> => { registrySync?.stop(); await app.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
