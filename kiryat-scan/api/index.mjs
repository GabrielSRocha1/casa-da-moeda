// Função serverless (Vercel) do Kiryat Scan: embrulha o MESMO app do servidor residente (scripts/serve-scan.ts).
// Tudo — interface, /docs e /api/v1 — é atendido por ScanApp.handle. Somente leitura (GET/HEAD/OPTIONS).
//
// Redes: KIRYAT_NETWORKS (JSON, variável Sensitive no painel — pode levar chaves em "headers").
// Sem ela, usa config/networks.public.json: nós PÚBLICOS reais e sem chave (limites de taxa baixos; ver README.md).
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScan } from '../dist/scripts/app.js';

const here = dirname(fileURLToPath(import.meta.url));
let built;

function scan() {
  if (built) return built;
  const env = { ...process.env };
  if (!env.KIRYAT_NETWORKS?.trim() && !env.KIRYAT_NETWORKS_FILE) {
    const fallback = resolve(here, '../config/networks.public.json');
    if (existsSync(fallback)) env.KIRYAT_NETWORKS_FILE = fallback;
  }
  if (!env.KIRYAT_SCAN_PUBLIC_URL && env.VERCEL_PROJECT_PRODUCTION_URL) env.KIRYAT_SCAN_PUBLIC_URL = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  built = buildScan(env).app;
  return built;
}

// Na Vercel o IP do cliente vem em x-real-ip (definido pela plataforma; o cliente não consegue forjar).
// Fora dela (teste local da função), cai no IP do socket.
const clientIp = (req) => String(req.headers['x-real-ip'] ?? '').trim() || req.socket?.remoteAddress || 'unknown';

export default async function handler(req, res) {
  let out;
  try {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
    out = await scan().handle({ method: req.method ?? 'GET', url: req.url ?? '/', headers, ip: clientIp(req) });
  } catch (err) {
    // Falha de configuração (ex.: KIRYAT_NETWORKS inválido): não derruba a instância nem vaza detalhes ao visitante.
    built = undefined;
    console.error('Kiryat Scan: falha ao iniciar', err instanceof Error ? err.message : err);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ error: { code: 'internal_error', message: 'service is not configured', retriable: false } }));
    return;
  }
  res.writeHead(out.status, out.headers);
  res.end(req.method === 'HEAD' ? undefined : (out.bytes ? Buffer.from(out.bytes) : out.body));
}
