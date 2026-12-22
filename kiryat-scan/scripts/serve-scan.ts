/**
 * Sobe o Kiryat Scan como processo residente (API pública + interface). Variáveis: ver scripts/app.ts.
 *   KIRYAT_SCAN_HOST=127.0.0.1   KIRYAT_SCAN_PORT=8080
 * Publique somente atrás de TLS (proxy reverso). Em serverless (Vercel) a entrada é api/index.mjs.
 */
import { buildScan } from './app.ts';

const { app, networks, registrySync, registrySyncSeconds, tokenFollower, indexPollSeconds, indexReconcileMinutes, poolDiscovery, poolSyncSeconds } = buildScan(process.env, { host: process.env.KIRYAT_SCAN_HOST ?? '127.0.0.1', port: Number(process.env.KIRYAT_SCAN_PORT ?? 8080) });
const { host, port } = await app.listen();
process.stdout.write(`Kiryat Scan em http://${host}:${port} (redes configuradas: ${networks.map((n) => n.networkId).join(', ')})\n`);
// Processo residente: mantém a identidade sincronizada em segundo plano. (Em serverless a sincronização ocorre sob demanda.)
if (registrySync) { registrySync.start(registrySyncSeconds * 1000); process.stdout.write(`Identidade: sincronizando com o Kiryat Ident a cada ${registrySyncSeconds} s\n`); }
let reconTimer: ReturnType<typeof setInterval> | undefined;
if (tokenFollower) {
  tokenFollower.start(indexPollSeconds * 1000);
  process.stdout.write(`Índice por token: ${tokenFollower.status().mints.length} mint(s), ciclo a cada ${indexPollSeconds} s (só transações finalizadas)\n`);
  if (indexReconcileMinutes > 0) {
    // a reconciliação compara o índice com uma leitura direta da rede; falha dela não derruba o servidor
    const f = tokenFollower;
    const all = async (): Promise<void> => { for (const m of f.status().mints) if (m.state === 'ok') await f.reconcile(m.mint).catch(() => undefined); };
    reconTimer = setInterval(() => { void all(); }, indexReconcileMinutes * 60_000);
    reconTimer.unref();
    setTimeout(() => { void all(); }, indexPollSeconds * 1000).unref(); // primeira conferência logo depois de subir
  }
}
if (poolDiscovery) { poolDiscovery.start(poolSyncSeconds * 1000); process.stdout.write(`Pools AMM: descoberta a cada ${poolSyncSeconds} s (fontes: ${poolDiscovery.status().sources.join(', ')}; cada pool é conferido na rede)\n`); }
const stop = async (): Promise<void> => { poolDiscovery?.stop(); if (reconTimer) clearInterval(reconTimer); await tokenFollower?.stop(); registrySync?.stop(); await app.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
