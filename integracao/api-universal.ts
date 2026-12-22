/**
 * ENSAIO AO VIVO da Fase 12 — Kiryat Universal Token & Market API, com a Solana de verdade (mainnet, somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/api-universal.ts
 *
 * O servidor é montado como em produção (mesmo buildScan) e todos os endpoints são chamados por HTTP.
 * A chave de API usada aqui é gerada na hora, só para este processo; nada é gravado.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildScan } from '../kiryat-scan/scripts/app.ts';

const BDC = 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9';  // com pool na Raydium, sem cofre
const TRC = 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK';  // com cofre da plataforma, sem pool
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'; // não acompanhado
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8196);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };
const STANDARD = ['network', 'mint', 'name', 'symbol', 'identityStatus', 'priceReferenceUsd', 'marketPriceUsd', 'reserveValueUsd', 'poolLiquidityUsd', 'circulatingSupply', 'totalSupply', 'volume24hUsd', 'priceSource', 'poolId', 'timestamp', 'dataConfidence', 'marketStatus'];

const key = randomBytes(24).toString('hex');
const dir = mkdtempSync(join(tmpdir(), 'kiryat-api-'));
writeFileSync(join(dir, 'keys.json'), JSON.stringify([{ id: 'ensaio', sha256: createHash('sha256').update(key).digest('hex'), scopes: ['monitor'] }]));

const built = buildScan({
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 1.5 }] }]),
  KIRYAT_POOLS: 'raydium,dexscreener,jupiter', KIRYAT_POOL_TOKENS: `${BDC},${TRC}`, KIRYAT_POOL_MAX_PER_TOKEN: '3',
  KIRYAT_PRICE: 'jupiter,raydium,dexscreener', KIRYAT_API_KEYS_FILE: join(dir, 'keys.json'),
}, { host: '127.0.0.1', port: PORT });
await built.app.listen();
const get = async (p: string, headers: Record<string, string> = {}) => { const r = await fetch(BASE + p, { headers }); const j = (await r.json().catch(() => null)) as any; return { status: r.status, d: j?.data, err: j?.error, headers: r.headers, raw: JSON.stringify(j) }; };
const all: string[] = [];

try {
  console.log('1) Resposta padrão');
  const a = await get(`/tokens/${BDC}`); all.push(a.raw);
  check('GET /tokens/{mint} — todos os campos do padrão', a.status === 200 && STANDARD.every((f) => f in a.d));
  console.log(`     ${STANDARD.map((f) => `${f}=${a.d[f]}`).join(' · ')}`);
  check('token com pool: preço de mercado preenchido; sem cofre, referência e reserva null', a.d.marketStatus === 'PRICE_AVAILABLE' ? Number(a.d.marketPriceUsd) > 0 && a.d.priceReferenceUsd === null && a.d.reserveValueUsd === null : a.d.marketPriceUsd === null, `${a.d.marketStatus} · mercado US$ ${a.d.marketPriceUsd}`);
  const b = await get(`/tokens/${TRC}`); all.push(b.raw);
  console.log(`     ${STANDARD.map((f) => `${f}=${b.d[f]}`).join(' · ')}`);
  check('token do cofre: referência e reserva preenchidas; sem pool, preço de mercado null (não 0, não 1)', b.d.marketPriceUsd === null && b.d.marketStatus === 'PRICE_UNAVAILABLE' && Number(b.d.priceReferenceUsd) > 0 && b.d.priceReferenceUsd !== '1' && Number(b.d.reserveValueUsd) > 0 && b.d.poolLiquidityUsd === '0', `referência US$ ${b.d.priceReferenceUsd} · reserva US$ ${b.d.reserveValueUsd} · liquidez US$ ${b.d.poolLiquidityUsd}`);

  console.log('\n2) Demais endpoints');
  const list = await get('/tokens'); all.push(list.raw);
  check('GET /tokens', list.status === 200 && list.d.total === 2 && list.d.items.every((i: any) => STANDARD.every((f) => f in i)), `${list.d.total} tokens`);
  const id = await get(`/tokens/${BDC}/identity`); all.push(id.raw);
  check('GET /tokens/{mint}/identity', id.status === 200 && id.d.mintAddress === BDC, `identidade: ${id.d.identity.state} (${id.d.identity.reason ?? 'ok'}) · indexação: ${id.d.indexing.state}`);
  const pr = await get(`/tokens/${TRC}/price`); all.push(pr.raw);
  check('GET /tokens/{mint}/price', pr.status === 200 && pr.d.reference?.source === 'onchain:vault-policy' && pr.d.market === null, `referência ${pr.d.reference?.method}`);
  const mk = await get(`/tokens/${BDC}/market`); all.push(mk.raw);
  check('GET /tokens/{mint}/market', mk.status === 200 && typeof mk.d.marketStatus === 'string', `${mk.d.marketStatus} · à vista US$ ${mk.d.spotUsd} · volume 24h ${mk.d.volume24hUsd === null ? 'null' : 'US$ ' + mk.d.volume24hUsd} · comparação: ${mk.d.externalComparison.map((e: any) => `${e.source} ${e.divergencePct}%`).join(', ') || '—'}`);
  const lq = await get(`/tokens/${BDC}/liquidity`); all.push(lq.raw);
  check('GET /tokens/{mint}/liquidity', lq.status === 200 && lq.d.liquidity.pools.length >= 1, `US$ ${lq.d.poolLiquidityUsd} em ${lq.d.liquidity.pools.length} pool(s)`);
  const rs = await get(`/tokens/${TRC}/reserves`); all.push(rs.raw);
  check('GET /tokens/{mint}/reserves', rs.status === 200 && Number(rs.d.reserve.raw) > 0, `${rs.d.reserve.amount} do ativo de cotação = US$ ${rs.d.reserveValueUsd}`);
  const rs2 = await get(`/tokens/${BDC}/reserves`);
  check('token sem cofre: reservas null com o motivo', rs2.d.reserveValueUsd === null && !!rs2.d.unavailableReason, rs2.d.unavailableReason);
  const sp = await get(`/tokens/${TRC}/supply`); all.push(sp.raw);
  check('GET /tokens/{mint}/supply', sp.status === 200 && !!sp.d.totalSupply, `circulação ${sp.d.circulatingSupply} de ${sp.d.totalSupply}`);
  const hd = await get(`/tokens/${BDC}/holders`); all.push(hd.raw);
  check('GET /tokens/{mint}/holders', hd.status === 200 && (hd.d.available ? Array.isArray(hd.d.items) : hd.d.items === null), hd.d.available ? `${hd.d.total} holders` : `não indexado neste servidor (${hd.d.reason}): items=null`);
  const tx = await get(`/tokens/${BDC}/transactions`); all.push(tx.raw);
  check('GET /tokens/{mint}/transactions', tx.status === 200 && (tx.d.available ? Array.isArray(tx.d.items) : tx.d.items === null), tx.d.available ? `${tx.d.items.length} transações` : `não indexado neste servidor (${tx.d.reason}): items=null`);
  const pl = await get(`/tokens/${BDC}/pools`); all.push(pl.raw);
  check('GET /tokens/{mint}/pools', pl.status === 200 && pl.d.pools.length >= 1, `${pl.d.status} · ${pl.d.pools.map((p: any) => p.protocol).join(', ')}`);
  const one = await get(`/pools/${pl.d.pools[0].poolId}`); all.push(one.raw);
  check('GET /pools/{poolId}', one.status === 200 && one.d.token.mint === BDC, `${one.d.protocol} · ${one.d.reserves.token.amount} tokens × ${one.d.reserves.counter.amount} do outro ativo`);
  const nh = await get('/network/health'); all.push(nh.raw);
  check('GET /network/health', nh.status === 200 && nh.d.rpc.state === 'ok', `${nh.d.status} · slot finalizado ${nh.d.rpc.finalizedSlot} · provedores: ${nh.d.providers.map((p: any) => `${p.id}=${p.health}`).join(' ')}`);

  console.log('\n3) Validação, acesso, cache, monitoramento');
  const before = built.external.status().providers.reduce((s, p) => s + p.counters.requests, 0);
  const nt = await get(`/tokens/${USDC}`);
  check('mint não acompanhado: 404 e nenhuma consulta externa', nt.status === 404 && /TOKEN_NOT_TRACKED/.test(nt.err.message) && built.external.status().providers.reduce((s, p) => s + p.counters.requests, 0) === before);
  check('mint malformado: 400', (await get('/tokens/abc')).status === 400);
  check('parâmetro fora da faixa: 400', (await get('/tokens?limit=999')).status === 400);
  check('método de escrita: 405', (await fetch(`${BASE}/tokens/${BDC}`, { method: 'POST' })).status === 405);
  check('métricas sem chave: 401', (await get('/monitor/metrics')).status === 401);
  check('chave desconhecida: 401', (await get(`/tokens/${BDC}`, { 'x-api-key': 'nao-existe' })).status === 401);
  const mt = await get('/monitor/metrics', { 'x-api-key': key });
  check('métricas com chave de escopo monitor', mt.status === 200 && mt.d.totals.requests > 15, `${mt.d.totals.requests} requisições · 2xx ${mt.d.totals.s2xx} · 4xx ${mt.d.totals.s4xx} · 5xx ${mt.d.totals.s5xx} · mais lenta: ${mt.d.routes.slice().sort((x: any, y: any) => y.maxMs - x.maxMs)[0].route} ${mt.d.routes.slice().sort((x: any, y: any) => y.maxMs - x.maxMs)[0].maxMs} ms`);
  check('nenhum erro 5xx no ensaio', mt.d.totals.s5xx === 0);
  const c1 = await fetch(`${BASE}/tokens/${TRC}/supply`), c2 = await fetch(`${BASE}/tokens/${TRC}/supply`, { headers: { 'if-none-match': c1.headers.get('etag') ?? '' } });
  check('cache: Cache-Control, ETag e 304', /max-age=\d+/.test(c1.headers.get('cache-control') ?? '') && c2.status === 304, c1.headers.get('cache-control') ?? '');
  check('cabeçalhos de limite e identificador da requisição', !!a.headers.get('ratelimit-limit') && !!a.headers.get('x-request-id'), `limite ${a.headers.get('ratelimit-limit')}/janela`);
  const spec = await (await fetch(`${BASE}/openapi.json`)).json() as any;
  check('OpenAPI servida em /api/v1/openapi.json e /docs', spec.openapi === '3.1.0' && !!spec.paths['/tokens/{mint}'] && (await fetch(`http://127.0.0.1:${PORT}/docs`)).status === 200, `${Object.keys(spec.paths).length} caminhos`);
  const dump = all.join('\n');
  check('nenhuma resposta pública traz URL de nó, chave ou dado administrativo', !dump.includes(new URL(RPC).host) && !dump.includes(key) && !/"sha256"|x-api-key|apiKeys/i.test(dump));
} finally {
  built.poolDiscovery?.stop();
  await built.app.close?.();
}
console.log(`\n${failed === 0 ? 'TUDO CONFERIDO' : failed + ' FALHA(S)'}`);
process.exit(failed === 0 ? 0 : 1);
