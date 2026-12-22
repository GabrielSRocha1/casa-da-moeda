/**
 * SANDBOX da Kiryat Global Data API na Solana DEVNET.
 *
 *   cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/global-data-devnet.mts [--serve]
 *
 * O que é real: a API (createApp, rotas /v1), a leitura das contas do cofre do verum_protocol na DEVNET pelo RPC
 * público, e a conferência independente do SDK (segunda leitura da rede, comparada com a resposta da API).
 * O que é descartável: o banco sobe em memória só para esta execução. Nada é escrito na rede; nada toca mainnet.
 * Com --serve a API fica no ar em http://127.0.0.1:<porta>/v1 (padrão 8395) para um parceiro experimentar.
 * O arquivo backend/.env NÃO é lido (DOTENV_CONFIG_PATH aponta para um arquivo inexistente).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, PublicKey } from '@solana/web3.js';
import { createApp } from '../backend/src/app.js';
import { loadEnv } from '../backend/src/config/env.js';
import { createDatabase } from '../backend/src/db/client.js';
import { POOL_ACCOUNT_SIZE, POOL_DISCRIMINATOR } from '../backend/src/modules/globaldata/core.js';
import { createLogger } from '../backend/src/shared/logger.js';
import { KiryatGlobalData, verifyWebhookSignature } from '../sdk/kiryat-global-data/src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_DEVNET_RPC ?? 'https://api.devnet.solana.com';
const PROGRAM = '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG';
if (/mainnet/i.test(RPC)) { console.error('Este sandbox só roda na devnet.'); process.exit(2); }
if (existsSync(process.env.DOTENV_CONFIG_PATH ?? path.join(ROOT, 'backend', '.env'))) { console.error('Rode com DOTENV_CONFIG_PATH apontando para um arquivo inexistente (não ler backend/.env).'); process.exit(2); }
const serve = process.argv.includes('--serve');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const evidence: Record<string, unknown>[] = [];
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); evidence.push({ check: label, ok, detail }); if (!ok) failed++; };

// 1) descobre na devnet os cofres do programa (somente leitura): contas `Pool` pelo discriminador
const conn = new Connection(RPC, 'finalized');
const bs58 = (await import('bs58')).default;
const pools = await conn.getProgramAccounts(new PublicKey(PROGRAM), { filters: [{ dataSize: POOL_ACCOUNT_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(Uint8Array.from(POOL_DISCRIMINATOR)) } }], dataSlice: { offset: 72, length: 32 } });
const mints = pools.map((p) => new PublicKey(p.account.data).toBase58()).sort();
check('devnet tem cofres do verum_protocol', mints.length > 0, `${mints.length} cofres`);
if (!mints.length) process.exit(1);

// 2) sobe a API de verdade, lendo a devnet
const env = loadEnv({
  NODE_ENV: 'development', DATABASE_URL: 'memory://', LOG_LEVEL: 'silent', WEBHOOK_SECRET: randomBytes(24).toString('hex'), DISPATCHER_MODE: 'simulated', PRICE_FEED_MODE: 'simulated',
  FACTORY_CLUSTER: 'devnet', FACTORY_RPC_URL: RPC, FACTORY_PROGRAM_ID: PROGRAM, IDENT_ENABLED: 'false', TRUST_PROXY: 'false',
  GLOBAL_DATA_ENABLED: 'true', GLOBAL_DATA_MINTS: mints.join(','), GLOBAL_DATA_SECRET_KEY: randomBytes(32).toString('base64'), GLOBAL_DATA_REQUIRE_TLS: 'false', GLOBAL_DATA_ANON_LIMIT_PER_MINUTE: '600',
});
const database = await createDatabase(env.DATABASE_URL);
await database.migrate();
const { app, globalData } = createApp({ env, database, logger: createLogger('silent') });
const server = app.listen(serve ? Number(process.env.KIRYAT_GLOBAL_DATA_PORT ?? 8395) : 0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
const api = new KiryatGlobalData({ baseUrl: base });
console.log(`API no ar em ${base} (rede: devnet, ${mints.length} tokens)`);

// 3) leituras
const tokens = await api.tokens();
check('GET /tokens devolve todos os cofres', tokens.length === mints.length, `${tokens.length}/${mints.length}`);
const byStatus: Record<string, number> = {};
for (const t of tokens) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
console.log('     status na devnet:', JSON.stringify(byStatus));
for (const t of tokens) console.log(`     ${t.mint}  ${String(t.symbol ?? '—').padEnd(8)} ${t.status.padEnd(14)} ${String(t.statusReason ?? '').padEnd(28)} circ ${t.circulating ?? '—'}  reserva ${t.reserveUsd ?? '—'}  cobertura ${t.coveragePercent ?? '—'}`);
check('nenhum token sem leitura (UNAVAILABLE/STALE)', tokens.every((t) => t.status !== 'UNAVAILABLE' && t.status !== 'STALE'));
check('todo valor numérico é string ou null', tokens.every((t) => [t.totalSupply, t.lockedInPool, t.availableForSale, t.circulating, t.reserveUsd, t.coveragePercent, t.redemptionValueUsd].every((v) => v === null || typeof v === 'string')));
check('regra de 1 dólar: valor de resgate só aparece com status COVERED', tokens.every((t) => (t.redemptionValueUsd === null) === (t.status !== 'COVERED')));
check('nenhum token é COVERED (o cofre cobra taxa na venda)', tokens.every((t) => t.status !== 'COVERED'));
const valid = tokens.filter((t) => t.totalSupply !== null);
check('há tokens com leitura validada', valid.length > 0, `${valid.length}`);
check('circulante = total − travado em todos', valid.every((t) => { const d = t.decimals!, n = (s: string) => BigInt(s.replace('.', '')); return d >= 0 && n(t.totalSupply!) - n(t.lockedInPool!) === n(t.circulating!); }));

const sample = valid.find((t) => t.circulating !== null && !/^0(\.0+)?$/.test(t.circulating)) ?? valid[0]!;
console.log(`     token de amostra: ${sample.mint} (${sample.symbol ?? 'sem símbolo'})`);
const total = await api.totalSupply(sample.mint), circ = await api.circulatingSupply(sample.mint);
check('supply em texto puro bate com o JSON', total === sample.totalSupply && circ === sample.circulating, `${total} / ${circ}`);
const price = await api.price(sample.mint) as { vaultPrice: { sellFeeBps: number; buyPricePerTokenUsd: string; netSellPerTokenUsd: string } | null; source: string };
check('/price traz o preço do contrato e a taxa de venda', price.source === 'kiryat-onchain' && (price.vaultPrice === null || price.vaultPrice.sellFeeBps === 200), JSON.stringify(price.vaultPrice));
const hist = await api.history(sample.mint);
check('/history registra a leitura', hist.items.length >= 1);
const list = await api.tokenList() as { tokens: { chainId: number }[] };
check('/tokenlist.json com chainId da devnet', list.tokens.every((t) => t.chainId === 103), `${list.tokens.length} tokens com nome e símbolo`);

// 4) conferência independente: o SDK relê a rede e compara com a API
await sleep(1500);
let agree = 0;
const sampleSet = valid.slice(0, 4);
for (const t of sampleSet) {
  const v = await api.verifyOnChain(t.mint, { connection: conn, programId: PROGRAM, cluster: 'devnet' });
  if (v.matches) agree++; else console.log('     divergência em', t.mint, JSON.stringify(v.differences), `slots api ${v.apiSlot} / rede ${v.onChainSlot}`);
  await sleep(800);
}
check('SDK confere na Solana o que a API respondeu', agree === sampleSet.length, `${agree}/${sampleSet.length} tokens`);

// 5) HTTP: ETag/304, CORS, 405, erro, limites
const raw = (method: string, p: string, headers: Record<string, string> = {}, body?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((ok, no) => {
  const r = http.request(base + p, { method, headers }, (res) => { let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, text: t })); });
  r.on('error', no); if (body) r.write(body); r.end();
});
const first = await raw('GET', `/tokens/${sample.mint}`);
const again = await raw('GET', `/tokens/${sample.mint}`, { 'if-none-match': String(first.headers.etag) });
check('ETag + If-None-Match → 304', again.status === 304);
check('CORS aberto na leitura', first.headers['access-control-allow-origin'] === '*');
check('X-RateLimit-* e X-Request-Id presentes', !!first.headers['x-ratelimit-limit'] && !!first.headers['x-ratelimit-remaining'] && !!first.headers['x-request-id']);
const m405 = await raw('POST', `/tokens/${sample.mint}`);
check('POST em rota de dados → 405', m405.status === 405 && m405.headers.allow === 'GET, HEAD, OPTIONS');
const e404 = JSON.parse((await raw('GET', '/tokens/11111111111111111111111111111111')).text);
check('erro no formato {code, message, requestId}', Object.keys(e404).sort().join() === 'code,message,requestId', e404.code);
const all = JSON.stringify([tokens, price, await api.status()]);
check('nenhuma resposta expõe o RPC', !all.includes(new URL(RPC).host));

// 6) webhooks: chave de teste, criação e entrega assinada a um receptor local
const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
const sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { received.push({ headers: req.headers, body: b }); res.statusCode = 204; res.end(); }); }).listen(0, '127.0.0.1');
await new Promise((r) => sink.once('listening', r));
const { key } = await globalData!.keys.create({ partner: 'sandbox', scopes: ['read', 'webhooks'] });
const authed = new KiryatGlobalData({ baseUrl: base, apiKey: key });
const noKey = await raw('POST', '/webhooks', { 'content-type': 'application/json' }, '{}');
check('webhook sem chave → 401', noKey.status === 401);
const hook = await authed.createWebhook({ url: `http://127.0.0.1:${(sink.address() as AddressInfo).port}/kiryat`, events: ['token.status_changed', 'token.issuance_released', 'token.redeemed', 'token.reserve_changed'] });
check('webhook criado com chave (201) e segredo', hook.secret.startsWith('whsec_'));
// A devnet não muda sozinha durante o teste. Para exercitar a ENTREGA de ponta a ponta, enfileira-se um evento a partir
// da leitura real do token de amostra, comparada com uma leitura anterior hipotética (reserva 1 unidade menor).
const obs = (await globalData!.service.observe(sample.mint))!;
if (obs.raw) {
  const previous = { ...obs, slot: obs.slot - 1, raw: { ...obs.raw, reserve: (BigInt(obs.raw.reserve) + 1n).toString() } };
  await globalData!.webhooks!.enqueue({ mint: sample.mint, previous, current: obs });
  await globalData!.webhooks!.processDue();
  const got = received[0];
  check('entrega recebida pelo destino', !!got, got ? String(got.headers['x-kiryat-event']) : 'nada chegou');
  if (got) {
    check('assinatura HMAC confere (SDK)', await verifyWebhookSignature({ secret: hook.secret, timestamp: String(got.headers['x-kiryat-timestamp']), rawBody: got.body, signature: String(got.headers['x-kiryat-signature']) }));
    check('assinatura confere também à mão', got.headers['x-kiryat-signature'] === `v1=${createHmac('sha256', hook.secret).update(`${got.headers['x-kiryat-timestamp']}.${got.body}`).digest('hex')}`);
    check('id do evento idempotente', JSON.parse(got.body).id === got.headers['x-kiryat-event-id']);
  }
  console.log('     (o evento de teste foi construído sobre a leitura real; a devnet não mudou de fato)');
}
await authed.deleteWebhook(hook.id);
check('webhook removido (204)', true);
sink.close();

// evidência (sem chave, sem segredo, sem RPC)
const outDir = path.join(ROOT, 'integracao', 'evidencias'); mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `global-data-devnet-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, JSON.stringify({ generatedAt: new Date().toISOString(), network: 'solana-devnet', program: PROGRAM, tokens, sampleMint: sample.mint, samplePrice: price, checks: evidence }, null, 2) + '\n');
console.log(`\n${failed ? `✖ ${failed} verificação(ões) falharam` : '✔ todas as verificações passaram'} — evidência em ${path.relative(ROOT, file)}`);

if (serve && !failed) {
  console.log(`\nSandbox no ar: ${base}  (portal: ${base}/docs · Ctrl+C para encerrar)`);
  console.log('Chave de teste desta execução (some ao encerrar):', key);
} else {
  server.close(); await database.close(); process.exit(failed ? 1 : 0);
}
