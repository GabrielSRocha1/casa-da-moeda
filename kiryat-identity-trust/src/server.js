#!/usr/bin/env node
// Servidor de produção/staging. Toda configuração vem do ambiente; nenhum segredo é logado.
import fs from 'node:fs';
import { createScanPoolFeed } from './integrations/scan-pools.js';
import { createScanVaultFeed } from './integrations/scan-vault.js';
import { kiryatScanSource } from './integrations/scan-price.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from './core/store.js';
import { Ed25519Signer } from './core/crypto.js';
import { createKiryat } from './index.js';
import { createApp } from './api/app.js';
import { createChainReaders } from './chain/readers.js';
import { FileCdnStorage, KuboIpfsStorage, HttpPutStorage } from './storage.js';
import { geckoTerminalSource, dexScreenerSource, coinGeckoSource } from './price.js';

const env = process.env;
const prod = env.NODE_ENV === 'production';

function loadSigner() {
  const f = env.KIRYAT_SIGNING_KEY_FILE;
  if (!f) return null;
  const st = fs.statSync(f);
  if (prod && process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new Error(`Permissões inseguras em ${f}: use chmod 600.`);
  return new Ed25519Signer({ privateKeyPem: fs.readFileSync(f, 'utf8') });
}

/** Autenticação servidor-servidor: só liga com a chave dedicada E a URL pública. Sem as duas, /oauth/token responde 503. */
function loadServiceAuth() {
  const f = env.KIRYAT_SERVICE_JWT_KEY_FILE; const issuer = env.KIRYAT_PUBLIC_URL;
  if (!f && !issuer) return {};
  if (!f || !issuer) throw new Error('Autenticação de serviço exige KIRYAT_SERVICE_JWT_KEY_FILE e KIRYAT_PUBLIC_URL juntos.');
  if (prod && !/^https:\/\//i.test(issuer)) throw new Error('KIRYAT_PUBLIC_URL deve ser https em produção.');
  if (env.KIRYAT_SIGNING_KEY_FILE && path.resolve(f) === path.resolve(env.KIRYAT_SIGNING_KEY_FILE)) throw new Error('KIRYAT_SERVICE_JWT_KEY_FILE deve ser uma chave diferente da de manifestos.');
  const st = fs.statSync(f);
  if (prod && process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new Error(`Permissões inseguras em ${f}: use chmod 600.`);
  return { signingKeyPem: fs.readFileSync(f, 'utf8'), issuer };
}

function positiveHours(name) {
  const n = Number(env[name]);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} deve ser um número positivo.`);
  return n * 3600_000;
}

/** Duração da sessão do painel (padrão do AuthService: 8 h de inatividade, 8 h no total). */
function sessionConfig() {
  const out = {};
  for (const [name, key, unitMs] of [['KIRYAT_SESSION_IDLE_MINUTES', 'sessionIdleMs', 60_000], ['KIRYAT_SESSION_MAX_HOURS', 'sessionMaxMs', 3600_000]]) {
    if (env[name] == null || env[name] === '') continue;
    const n = Number(env[name]);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} deve ser um número positivo.`);
    out[key] = n * unitMs;
  }
  return out;
}

function rpcUrls() {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    const m = /^KIRYAT_RPC_([A-Z0-9_]+)$/.exec(k);
    if (m && v) out[m[1].toLowerCase().replace(/_/g, '-')] = v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

export function buildFromEnv() {
  if (prod && !env.KIRYAT_DATA_KEY) throw new Error('KIRYAT_DATA_KEY (32 bytes hex) é obrigatório em produção.');
  const storages = [];
  if (env.KIRYAT_STORAGE_CDN_DIR && env.KIRYAT_STORAGE_CDN_BASE_URL) storages.push(new FileCdnStorage({ dir: env.KIRYAT_STORAGE_CDN_DIR, baseUrl: env.KIRYAT_STORAGE_CDN_BASE_URL, name: 'cdn' }));
  if (env.KIRYAT_IPFS_API) storages.push(new KuboIpfsStorage({ apiUrl: env.KIRYAT_IPFS_API, gatewayUrl: env.KIRYAT_IPFS_GATEWAY, headers: env.KIRYAT_IPFS_AUTH ? { authorization: env.KIRYAT_IPFS_AUTH } : {} }));
  if (env.KIRYAT_HTTP_PUT_URL && env.KIRYAT_HTTP_PUBLIC_URL) storages.push(new HttpPutStorage({ putBaseUrl: env.KIRYAT_HTTP_PUT_URL, publicBaseUrl: env.KIRYAT_HTTP_PUBLIC_URL, headers: env.KIRYAT_HTTP_PUT_AUTH ? { authorization: env.KIRYAT_HTTP_PUT_AUTH } : {}, name: 'http' }));
  const wanted = (env.KIRYAT_PRICE_SOURCES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const priceSources = wanted.map((s) => ({ geckoterminal: geckoTerminalSource, dexscreener: dexScreenerSource, coingecko: () => coinGeckoSource({ apiKey: env.KIRYAT_COINGECKO_KEY, pro: env.KIRYAT_COINGECKO_PRO === '1' }), 'kiryat-scan': () => (env.KIRYAT_SCAN_URL ? kiryatScanSource({ baseUrl: env.KIRYAT_SCAN_URL }) : null) }[s]?.())).filter(Boolean);
  const k = createKiryat({
    store: new Store({ file: env.KIRYAT_DATA_FILE ?? null }),
    signer: loadSigner(), storages, priceSources, dataKey: env.KIRYAT_DATA_KEY ?? null,
    chainReaders: createChainReaders({ rpcUrls: rpcUrls(), dasUrl: env.KIRYAT_SOLANA_DAS_URL ?? null }),
    minRedundancy: Number(env.KIRYAT_MIN_REDUNDANCY ?? 2),
    serviceAuth: loadServiceAuth(),
    authConfig: sessionConfig(),
    ...(env.KIRYAT_CIRCULATING_MAX_AGE_HOURS ? { circulatingMaxAgeMs: positiveHours('KIRYAT_CIRCULATING_MAX_AGE_HOURS') } : {}),
    ...(env.KIRYAT_SCAN_URL ? { poolFeed: createScanPoolFeed({ baseUrl: env.KIRYAT_SCAN_URL }), vaultFeed: createScanVaultFeed({ baseUrl: env.KIRYAT_SCAN_URL }) } : {}),
  });
  return { k, app: createApp(k, { trustProxy: env.KIRYAT_TRUST_PROXY === '1', proxyHops: Number(env.KIRYAT_PROXY_HOPS ?? 1), requireTls: prod ? env.KIRYAT_REQUIRE_TLS !== '0' : env.KIRYAT_REQUIRE_TLS === '1' }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { k, app } = buildFromEnv();
  const port = Number(env.PORT ?? 8787); const host = env.HOST ?? '127.0.0.1';
  app.createServer().listen(port, host, () => {
    console.log(`Kiryat Identity & Trust em http://${host}:${port}  (painel: /admin, OpenAPI: /api/v1/openapi.json)`);
    console.log(`assinatura: ${k.signer ? k.signer.keyId : 'NÃO CONFIGURADA'} | armazenamentos: ${k.storages.length} | fontes de preço: ${k.price.sources.length}`);
    console.log(`autenticação de serviço (OAuth): ${k.serviceAuth.enabled ? 'ligada — emissor ' + k.serviceAuth.issuer : 'DESLIGADA (defina KIRYAT_SERVICE_JWT_KEY_FILE e KIRYAT_PUBLIC_URL)'}`);
    if (!env.KIRYAT_DATA_FILE) console.warn('AVISO: sem KIRYAT_DATA_FILE — os dados ficam SÓ EM MEMÓRIA e se perdem ao reiniciar.');
    if (!k.signer) console.warn('AVISO: sem KIRYAT_SIGNING_KEY_FILE — manifestos e relatórios assinados ficam indisponíveis.');
  });
}
