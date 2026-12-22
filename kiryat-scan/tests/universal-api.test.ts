/** Fase 12 — Kiryat Universal Token & Market API. Rede, pools e provedores simulados; nenhuma rede real. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PLATFORM, V4, addr, pk, rig, type Chain } from './pools-fixture.ts';
import { stub } from './scan-fixture.ts';
import { UniversalApi } from '../src/api/index.ts';
import type { TokenIndexQuery } from '../src/indexer/token-query.ts';
import { ChainIntelError } from '../src/model/errors.ts';
import { PoolsView } from '../src/pools/index.ts';
import { PriceEngine, type PriceConfig, type UsdQuote, type UsdQuoteSource } from '../src/price/index.ts';
import { RegistryView } from '../src/registry/service.ts';
import { ROUTES, ScanApp, ScanService, openApiSpec, type AccessLogEntry, type ScanAppOptions } from '../src/scan/index.ts';

class Quotes implements UsdQuoteSource {
  readonly id: string;
  prices = new Map<string, string>();
  fail = false;
  gate: Promise<void> | null = null;
  constructor(id: string) { this.id = id; }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    if (this.gate) await this.gate;
    if (this.fail) throw new ChainIntelError('upstream_unavailable', 'fora do ar', { retriable: true });
    const out = new Map<string, UsdQuote>();
    for (const m of mints) { const usd = this.prices.get(m); if (usd) out.set(m, { source: this.id, usd, at: now, basis: 'fetched', liquidityUsd: null }); }
    return out;
  }
}
/** Cofre da plataforma no formato da conta `Pool` do verum_protocol (1 unidade de cotação por token, fase 1). */
function vault(chain: Chain, mint: string, quoteMint: string, inventory: bigint, reserve: bigint) {
  const state = addr();
  const tokenVault = chain.token(mint, state, inventory), quoteVault = chain.token(quoteMint, state, reserve);
  const d = Buffer.alloc(387);
  Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]).copy(d, 0);
  pk(mint).copy(d, 72); pk(quoteMint).copy(d, 104); pk(tokenVault).copy(d, 136); pk(quoteVault).copy(d, 168);
  d[200] = 6; d[201] = 6;
  d.writeBigUInt64LE(1_000_000_000n, 202); d.writeBigUInt64LE(1_000_000_000n, 210); d.writeBigUInt64LE(1_000_000_000_000_000n, 218);
  d.writeUInt16LE(100, 290);
  chain.plain.set(state, { owner: PLATFORM, data: d });
  return { state };
}
const KEY = 'chave-de-monitor-de-teste', KEY2 = 'chave-comum-de-teste';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const STANDARD = ['network', 'mint', 'name', 'symbol', 'identityStatus', 'priceReferenceUsd', 'marketPriceUsd', 'reserveValueUsd', 'poolLiquidityUsd', 'circulatingSupply', 'totalSupply', 'volume24hUsd', 'priceSource', 'poolId', 'timestamp', 'dataConfidence', 'marketStatus'];

/**
 * Dois tokens acompanhados: KT (pool AMM token/SOL: 0,08 SOL × US$ 50 = US$ 4; sem cofre) e KV (cofre da plataforma
 * a 1 USDC, reserva de 20 USDC, 20 em circulação; sem pool).
 */
function setup(o: { config?: Partial<PriceConfig>; app?: Partial<ScanAppOptions>; pool?: [bigint, bigint]; index?: boolean } = {}) {
  const r = rig();
  const a = new Quotes('prov-a'), b = new Quotes('prov-b');
  const USDC = r.chain.mint(6, 10n ** 15n);
  for (const s of [a, b]) { s.prices.set(r.WS, '50'); s.prices.set(USDC, '0.9996'); }
  const [tk, sol] = o.pool ?? [500_000_000n, 40_000_000_000n];
  const p = r.chain.pool(V4, r.KT, r.WS, tk, sol); r.leads.lead(p.id, [r.KT, r.WS]);
  const KV = r.chain.mint(6, 1_000_000_000n);
  const v = vault(r.chain, KV, USDC, 980_000_000n, 20_000_000n);
  r.chain.token(KV, r.chain.wallet(), 20_000_000n);
  r.identity.push({ assetId: `solana:${KV}`, network: 'solana', mintAddress: KV, status: 'IDENTIFIED' });
  const e = new PriceEngine({ discovery: r.d, sources: [a, b], clock: r.clock, ...(o.config ? { config: o.config } : {}) });
  const fakeIndex = { followed: (m: string) => (m === r.KT ? { state: 'ok' } : null), holders: (_m: string, q: { limit?: number }) => ({ total: 2, supply: '1000', items: [{ owner: 'dono-1', raw: '600' }, { owner: 'dono-2', raw: '400' }].slice(0, q.limit ?? 25) }), transactions: () => ({ items: [{ signature: 'sig-1', success: true }], nextCursor: null }) } as unknown as TokenIndexQuery;
  const uni = new UniversalApi({
    price: e, discovery: r.d, now: r.clock.now, ...(o.index ? { index: fakeIndex } : {}),
    known: (m) => (m === KV ? { name: 'Moeda do Cofre', symbol: 'MDC', origin: 'onchain', identityStatus: 'IDENTIFIED' } : null),
  });
  const bk = stub().backend;
  const service = new ScanService({ backend: bk, cache: { fastMs: 0, slowMs: 0 } });
  const log: AccessLogEntry[] = [];
  const app = new ScanApp({ service, universal: uni, price: e, pools: new PoolsView(r.d), registry: new RegistryView({ service, backend: bk }), now: r.clock.now, accessLog: (x) => log.push(x), apiKeys: [{ id: 'monitor', sha256: sha(KEY), scopes: ['monitor'] }, { id: 'parceiro', sha256: sha(KEY2), limit: 500 }], ...(o.app ?? {}) });
  const call = (url: string, headers: Record<string, string> = {}, ip = '1.1.1.1', method = 'GET') => app.handle({ method, url, headers, ip });
  const get = async (path: string, headers: Record<string, string> = {}) => { const res = await call('/api/v1' + path, headers); return { res, body: res.body ? JSON.parse(res.body) : null, d: res.body ? JSON.parse(res.body).data : null }; };
  return { ...r, a, b, e, uni, app, call, get, log, KV, USDC, poolId: p.id, vaultState: v.state };
}

// ───────────── resposta padrão ─────────────
test('GET /tokens/{mint}: todos os campos do padrão; token com pool tem preço de mercado e NÃO tem referência nem reserva', async () => {
  const s = setup();
  const { res, d } = await s.get(`/tokens/${s.KT}`);
  assert.equal(res.status, 200);
  for (const f of STANDARD) assert.ok(f in d, f);
  assert.deepEqual(
    [d.network, d.mint, d.marketPriceUsd, d.priceReferenceUsd, d.reserveValueUsd, d.poolLiquidityUsd, d.circulatingSupply, d.totalSupply, d.volume24hUsd, d.priceSource, d.poolId, d.marketStatus, d.identityStatus, d.name],
    ['solana', s.KT, '4', null, null, '4000', '1000', '1000', null, 'onchain:Raydium AMM v4', s.poolId, 'PRICE_AVAILABLE', null, null]);
  assert.ok(['high', 'medium', 'low'].includes(d.dataConfidence));
  assert.ok(!Number.isNaN(Date.parse(d.timestamp)));
  assert.deepEqual([d.provenance.priceReference.reason, d.provenance.reserveValue.reason, d.provenance.volume24h.reason], ['NO_REFERENCE_POLICY_ONCHAIN', 'NO_VERIFIED_RESERVE_ONCHAIN', 'NO_VOLUME_REPORTED_BY_ANY_SOURCE']);
});

test('GET /tokens/{mint}: token do cofre tem referência e reserva; sem pool o preço de mercado é null (nunca 0 nem 1)', async () => {
  const s = setup();
  const { d } = await s.get(`/tokens/${s.KV}`);
  assert.deepEqual(
    [d.marketPriceUsd, d.marketStatus, d.dataConfidence, d.priceReferenceUsd, d.reserveValueUsd, d.poolLiquidityUsd, d.circulatingSupply, d.totalSupply, d.priceSource, d.name, d.symbol, d.identityStatus],
    [null, 'PRICE_UNAVAILABLE', 'none', '0.9996', '19.992', '0', '20', '1000', 'onchain:vault-policy', 'Moeda do Cofre', 'MDC', 'IDENTIFIED']);
  assert.notEqual(d.priceReferenceUsd, '1'); // 1 USDC por token × cotação real do USDC, não "US$ 1"
  assert.equal(d.provenance.name, 'onchain');
});

test('preço não confiável vem null no campo padrão; o valor observado fica à parte, com o motivo', async () => {
  const low = setup({ pool: [5_000_000n, 400_000_000n] }); // US$ 20 de cada lado
  const a = (await low.get(`/tokens/${low.KT}`)).d;
  assert.deepEqual([a.marketPriceUsd, a.marketStatus, a.dataConfidence, a.priceSource], [null, 'LOW_LIQUIDITY', 'none', null]);
  assert.deepEqual([a.provenance.marketPrice.unconfirmedUsd, a.provenance.marketPrice.unconfirmedBecause], ['4', 'LOW_LIQUIDITY']);

  const disp = setup();
  disp.b.prices.set(disp.WS, '58');
  const b = (await disp.get(`/tokens/${disp.KT}`)).d;
  assert.deepEqual([b.marketPriceUsd, b.marketStatus], [null, 'PRICE_DISPUTED']);

  const none = setup();
  none.a.fail = true; none.b.fail = true; // nenhum provedor cota o SOL: não há preço em dólar
  const c = (await none.get(`/tokens/${none.KT}`)).d;
  assert.deepEqual([c.marketPriceUsd, c.marketStatus, c.poolLiquidityUsd], [null, 'PRICE_UNAVAILABLE', null]);
  for (const d of [a, b, c]) for (const f of ['marketPriceUsd', 'priceReferenceUsd', 'reserveValueUsd']) assert.ok(d[f] === null || (Number(d[f]) > 0 && d[f] !== '1'), f);
});

test('volume 24h: só o que uma fonte declarou para um pool conferido, rotulado como de terceiro', async () => {
  const s = setup();
  s.leads.list[0]!.external.volume24hUsd = '1234.5';
  const d = (await s.get(`/tokens/${s.KT}`)).d;
  assert.equal(d.volume24hUsd, '1234.5');
  assert.deepEqual([d.provenance.volume24h.origin, d.provenance.volume24h.sources], ['third-party', ['fonte-a']]);
});

// ───────────── os demais endpoints ─────────────
test('GET /tokens: lista paginada no formato padrão, sem refazer a descoberta de pools', async () => {
  const s = setup();
  const first = (await s.get('/tokens')).d;
  assert.equal(first.total, 2);
  assert.ok(first.items.every((i: any) => i.marketStatus === 'PRICE_UNAVAILABLE' && i.marketPriceUsd === null && i.provenance.marketPrice.reason === 'NOT_COMPUTED_YET')); // ainda não examinados: nada inventado
  await s.get(`/tokens/${s.KT}`); await s.get(`/tokens/${s.KV}`);
  s.leads.fail = true; s.clock.advance(60 * 60_000); // se a lista refizesse a busca, falharia aqui
  const sorted = [s.KT, s.KV].sort();
  const p1 = (await s.get('/tokens?limit=1')).d;
  assert.deepEqual([p1.items.length, p1.items[0].mint, p1.nextCursor], [1, sorted[0], sorted[0]]);
  for (const f of STANDARD) assert.ok(f in p1.items[0], f);
  const p2 = (await s.get(`/tokens?limit=1&cursor=${p1.nextCursor}`)).d;
  assert.deepEqual([p2.items[0].mint, p2.nextCursor], [sorted[1], null]);
  const kv = (await s.get('/tokens')).d.items.find((i: any) => i.mint === s.KV);
  assert.deepEqual([kv.priceReferenceUsd, kv.marketPriceUsd, kv.name], ['0.9996', null, 'Moeda do Cofre']);
});

test('GET /tokens/{mint}/price: referência e mercado separados, cada um com fonte, método e confiabilidade', async () => {
  const s = setup();
  const kt = (await s.get(`/tokens/${s.KT}/price`)).d, kv = (await s.get(`/tokens/${s.KV}/price`)).d;
  assert.deepEqual([kt.marketPriceUsd, kt.priceReferenceUsd, kt.reference, kt.market.source, kt.market.pool], ['4', null, null, 'onchain:Raydium AMM v4', s.poolId]);
  assert.deepEqual([kv.marketPriceUsd, kv.market, kv.priceReferenceUsd, kv.reference.source, kv.reference.pool, kv.marketStatus], [null, null, '0.9996', 'onchain:vault-policy', s.vaultState, 'PRICE_UNAVAILABLE']);
  assert.ok(kt.usdQuotes.assets[0].quotes.every((q: any) => q.source && q.usd));
});

test('GET /tokens/{mint}/market, /liquidity, /reserves e /supply', async () => {
  const s = setup();
  const m = (await s.get(`/tokens/${s.KT}/market`)).d;
  assert.deepEqual([m.marketStatus, m.marketPriceUsd, m.spotUsd, m.twapUsd, m.poolsUsed, m.volume24hUsd, m.poolLiquidityUsd], ['PRICE_AVAILABLE', '4', '4', null, [s.poolId], null, '4000']);
  const l = (await s.get(`/tokens/${s.KT}/liquidity`)).d;
  assert.deepEqual([l.poolLiquidityUsd, l.liquidity.pools.length, l.liquidity.pools[0].poolId, l.liquidity.source], ['4000', 1, s.poolId, 'onchain:amm-pool-vaults']);
  const lv = (await s.get(`/tokens/${s.KV}/liquidity`)).d;
  assert.equal(lv.poolLiquidityUsd, '0'); // reserva do cofre não é liquidez
  const rv = (await s.get(`/tokens/${s.KV}/reserves`)).d;
  assert.deepEqual([rv.reserveValueUsd, rv.reserve.amount, rv.reserve.source, rv.priceReferenceUsd, rv.unavailableReason], ['19.992', '20', 'onchain:vault-quote-reserve', '0.9996', null]);
  const rt = (await s.get(`/tokens/${s.KT}/reserves`)).d;
  assert.deepEqual([rt.reserveValueUsd, rt.reserve, rt.unavailableReason], [null, null, 'NO_REFERENCE_POLICY_ONCHAIN']);
  const sp = (await s.get(`/tokens/${s.KV}/supply`)).d;
  assert.deepEqual([sp.circulatingSupply, sp.totalSupply, sp.supply.method], ['20', '1000', 'total_supply_minus_platform_vault_minus_burn_addresses']);
});

test('GET /tokens/{mint}/pools e GET /pools/{poolId}', async () => {
  const s = setup();
  const p = (await s.get(`/tokens/${s.KT}/pools`)).d;
  assert.deepEqual([p.status, p.pools.length, p.pools[0].poolId, p.pools[0].validation.origin], ['POOLS_FOUND', 1, s.poolId, 'onchain']);
  assert.equal((await s.get(`/tokens/${s.KV}/pools`)).d.status, 'POOL_NOT_FOUND');
  const one = await s.get(`/pools/${s.poolId}`);
  assert.deepEqual([one.res.status, one.d.poolId, one.d.token.mint], [200, s.poolId, s.KT]);
  assert.equal((await s.get(`/pools/${addr()}`)).res.status, 404);
  assert.equal((await s.get('/pools/nao-e-endereco')).res.status, 400);
});

test('GET /tokens/{mint}/holders e /transactions: do índice quando existe; sem índice, available=false e items=null', async () => {
  const off = setup();
  const h = (await off.get(`/tokens/${off.KT}/holders`)).d, t = (await off.get(`/tokens/${off.KT}/transactions`)).d;
  assert.deepEqual([h.available, h.reason, h.items, h.total], [false, 'TOKEN_NOT_INDEXED', null, null]);
  assert.deepEqual([t.available, t.reason, t.items], [false, 'TOKEN_NOT_INDEXED', null]);
  const on = setup({ index: true });
  const h2 = (await on.get(`/tokens/${on.KT}/holders?limit=1`)).d, t2 = (await on.get(`/tokens/${on.KT}/transactions`)).d;
  assert.deepEqual([h2.available, h2.total, h2.items.length, h2.items[0].owner], [true, 2, 1, 'dono-1']);
  assert.deepEqual([t2.available, t2.items[0].signature], [true, 'sig-1']);
  assert.equal((await on.get(`/tokens/${on.KV}/holders`)).d.available, false); // acompanhado, mas fora do índice
  assert.equal((await on.get(`/tokens/${on.KT}/holders?limit=0`)).res.status, 400);
  assert.equal((await on.get(`/tokens/${on.KT}/transactions?limit=500`)).res.status, 400);
});

test('GET /tokens/{mint}/identity: registro e leitura da rede separados; sem o módulo, not_configured', async () => {
  const s = setup();
  const { res, d } = await s.get(`/tokens/${s.KT}/identity`);
  assert.deepEqual([res.status, d.mintAddress, d.network, d.identity.state, d.asset], [200, s.KT, 'solana', 'unavailable', null]);
  const bare = new ScanApp({ service: new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } }), universal: s.uni });
  const r = await bare.handle({ method: 'GET', url: `/api/v1/tokens/${s.KT}/identity`, headers: {}, ip: '9.9.9.9' });
  assert.equal(JSON.parse(r.body).error.code, 'not_configured');
});

test('GET /network/health: nó, pools e provedores; nó fora do ar = unavailable; nada administrativo na resposta', async () => {
  const s = setup();
  const a = await s.get('/network/health');
  assert.deepEqual([a.res.status, a.d.network, a.d.rpc.state, a.d.status, a.d.pools.trackedTokens, a.d.index], [200, 'solana', 'ok', 'degraded', 2, null]); // degraded: nenhuma sincronização de pools rodou ainda
  assert.ok(Number(a.d.rpc.finalizedSlot) > 0);
  await s.d.syncAll();
  assert.equal((await s.get('/network/health')).d.status, 'ok');
  s.chain.down = true; s.clock.advance(60_000);
  const b = (await s.get('/network/health')).d;
  assert.deepEqual([b.status, b.rpc.state, b.rpc.finalizedSlot], ['unavailable', 'unavailable', null]);
  assert.ok(!/rpc-a\.test|https?:|sha256|api-key/i.test(a.res.body + JSON.stringify(b)));
});

// ───────────── validação de entrada ─────────────
test('validação: mint malformado = 400; mint não acompanhado = 404 e nenhuma consulta sai; parâmetros fora da faixa = 400', async () => {
  const s = setup();
  const SUBS = ['', '/identity', '/price', '/market', '/liquidity', '/reserves', '/supply', '/holders', '/transactions', '/pools'];
  for (const sub of SUBS) {
    const bad = await s.get(`/tokens/isto-nao-e-mint${sub}`);
    assert.deepEqual([bad.res.status, bad.body.error.code], [400, 'invalid_address'], sub);
  }
  const before = s.chain.calls.length, stranger = addr();
  for (const sub of SUBS) {
    const nf = await s.get(`/tokens/${stranger}${sub}`);
    assert.deepEqual([nf.res.status, nf.body.error.code], [404, 'not_found'], sub);
    assert.match(nf.body.error.message, /TOKEN_NOT_TRACKED/);
  }
  assert.equal(s.chain.calls.length, before); // mint de fora não gera chamada à rede
  for (const q of ['limit=0', 'limit=51', 'limit=abc', 'limit=-1', 'cursor=%3Cscript%3E', 'cursor=' + 'x'.repeat(60)]) assert.equal((await s.get(`/tokens?${q}`)).res.status, 400, q);
  assert.equal((await s.call(`/api/v1/tokens?x=${'a'.repeat(7000)}`)).status, 414);
  assert.equal((await s.call(`/api/v1/tokens/${s.KT}`, {}, '1.1.1.1', 'POST')).status, 405);
  assert.equal((await s.call(`/api/v1/tokens/${s.KT}`, {}, '1.1.1.1', 'DELETE')).status, 405);
  assert.equal((await s.call('/api/v2/tokens')).status, 404); // versão desconhecida
  assert.equal((await s.call('/api/v1/tokens/%E0%A4%A')).status, 400); // percent-encoding inválido
});

// ───────────── limite, cache, erros ─────────────
test('rate limiting: por cliente, com cabeçalhos; 429 traz Retry-After; outro cliente não é afetado', async () => {
  const s = setup({ app: { rateLimit: { limit: 3, windowMs: 60_000 } } });
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) codes.push((await s.call('/api/v1/tokens', {}, '5.5.5.5')).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  const blocked = await s.call('/api/v1/tokens', {}, '5.5.5.5');
  assert.deepEqual([blocked.headers['ratelimit-limit'], blocked.headers['ratelimit-remaining'], JSON.parse(blocked.body).error.code], ['3', '0', 'rate_limited']);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.equal((await s.call('/api/v1/tokens', {}, '6.6.6.6')).status, 200);
  s.clock.advance(61_000);
  assert.equal((await s.call('/api/v1/tokens', {}, '5.5.5.5')).status, 200); // a janela passou
});

test('proteção contra abuso: requisições simultâneas por cliente são limitadas', async () => {
  const s = setup({ app: { maxConcurrent: 2 } });
  let open!: () => void;
  s.a.gate = new Promise<void>((r) => { open = r; });
  const slow = [s.call(`/api/v1/tokens/${s.KT}`), s.call(`/api/v1/tokens/${s.KT}/price`)];
  await new Promise((r) => setImmediate(r));
  const third = await s.call(`/api/v1/tokens/${s.KT}/market`);
  assert.deepEqual([third.status, JSON.parse(third.body).error.code, third.headers['retry-after']], [429, 'rate_limited', '1']);
  assert.equal((await s.call('/api/v1/health', {}, '7.7.7.7')).status, 200); // outro cliente segue
  open(); s.a.gate = null;
  assert.deepEqual((await Promise.all(slow)).map((r) => r.status), [200, 200]);
  assert.equal((await s.call(`/api/v1/tokens/${s.KT}/market`)).status, 200); // liberou
});

test('cache: Cache-Control e ETag; If-None-Match devolve 304 sem corpo', async () => {
  const s = setup();
  const a = await s.call(`/api/v1/tokens/${s.KV}`);
  assert.match(a.headers['cache-control']!, /^public, max-age=\d+$/);
  assert.ok(a.headers.etag);
  const b = await s.call(`/api/v1/tokens/${s.KV}`, { 'if-none-match': a.headers.etag! });
  assert.deepEqual([b.status, b.body], [304, '']);
  assert.equal((await s.call('/api/v1/tokens/isto-nao-e-mint')).headers['cache-control'], 'no-store'); // erro não é guardado
});

test('tratamento de erros: formato único { error: { code, message } }, sem detalhe interno', async () => {
  const s = setup();
  for (const [url, status] of [['/api/v1/tokens/isto-nao-e-mint', 400], [`/api/v1/tokens/${addr()}`, 404], ['/api/v1/nao-existe', 404], ['/api/v1/monitor/metrics', 401]] as const) {
    const r = await s.call(url);
    const e = JSON.parse(r.body).error;
    assert.equal(r.status, status, url);
    assert.ok(typeof e.code === 'string' && typeof e.message === 'string' && !/\bat .*\.ts|stack|Error:/.test(r.body), url);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
  }
  // rede fora do ar não vira erro 500 nem preço inventado: o token responde com o que há, e o preço fica null
  const down = setup();
  down.chain.down = true;
  const r = await down.get(`/tokens/${down.KT}`);
  assert.deepEqual([r.res.status, r.d.marketPriceUsd, r.d.marketStatus], [200, null, 'PRICE_UNAVAILABLE']);
});

// ───────────── controle de acesso, monitoramento, logs ─────────────
test('controle de acesso: API pública sem chave; métricas só com chave de escopo monitor; chave errada é recusada', async () => {
  const s = setup();
  assert.equal((await s.call(`/api/v1/tokens/${s.KT}`)).status, 200); // público
  const M = '/api/v1/monitor/metrics';
  assert.equal((await s.call(M)).status, 401);
  assert.equal((await s.call(M, { 'x-api-key': KEY2 })).status, 403); // chave válida sem o escopo
  const ok = await s.call(M, { 'x-api-key': KEY });
  assert.deepEqual([ok.status, ok.headers['cache-control']], [200, 'no-store']);
  const wrong = await s.call(`/api/v1/tokens/${s.KT}`, { 'x-api-key': 'chave-que-nao-existe' });
  assert.deepEqual([wrong.status, JSON.parse(wrong.body).error.code], [401, 'unauthorized']); // chave errada não cai para o acesso anônimo
  assert.equal((await s.call(M, { 'x-api-key': 'x'.repeat(300) })).status, 401);
  assert.equal((await s.call(`/api/v1/tokens/${s.KT}`, { 'x-api-key': KEY2 })).headers['ratelimit-limit'], '500'); // limite próprio da chave
  // tentativa de adivinhar chave: bloqueada depois de poucas tentativas
  const codes: number[] = [];
  for (let i = 0; i < 14; i++) codes.push((await s.call(M, { 'x-api-key': `tentativa-${i}` }, '8.8.8.8')).status);
  assert.deepEqual([codes[0], codes.at(-1)], [401, 429]);
  assert.throws(() => new ScanApp({ service: new ScanService({ backend: stub().backend }), apiKeys: [{ id: 'x', sha256: 'chave-em-claro' }] }), /sha256/);
});

test('monitoramento e logs: métricas por rota e log por requisição, sem IP em claro, sem query e sem chave', async () => {
  const s = setup();
  await s.call(`/api/v1/tokens/${s.KT}?utm=segredo-na-query`, {}, '203.0.113.7');
  await s.call('/api/v1/tokens/isto-nao-e-mint', {}, '203.0.113.7');
  await s.call('/api/v1/nao-existe', {}, '203.0.113.7');
  const res = await s.call('/api/v1/monitor/metrics', { 'x-api-key': KEY }, '203.0.113.7');
  const m = JSON.parse(res.body).data;
  const route = (p: string) => m.routes.find((x: any) => x.route === p);
  assert.deepEqual([route('/tokens/{mint}').count, route('/tokens/{mint}').s2xx, route('/tokens/{mint}').s4xx, route('unmatched').s4xx], [2, 1, 1, 1]);
  assert.deepEqual([m.totals.requests, m.totals.s4xx], [3, 2]);
  assert.ok(typeof route('/tokens/{mint}').avgMs === 'number' && typeof m.uptimeSeconds === 'number');
  assert.equal(s.log.length, 4);
  assert.deepEqual(s.log.map((e) => [e.route, e.status, e.key]), [['/tokens/{mint}', 200, null], ['/tokens/{mint}', 400, null], ['unmatched', 404, null], ['/monitor/metrics', 200, 'monitor']]);
  const dump = JSON.stringify(s.log) + res.body;
  for (const secret of ['203.0.113.7', 'segredo-na-query', KEY, sha(KEY), s.KT + '?']) assert.ok(!dump.includes(secret), secret);
  assert.ok(s.log.every((e) => /^[0-9a-f]{12}$/.test(e.client) && /^[0-9a-f-]{36}$/.test(e.requestId)));
  assert.equal(new Set(s.log.map((e) => e.client)).size, 1); // mesmo cliente, mesmo rótulo
  assert.match((await s.call(`/api/v1/tokens/${s.KT}`)).headers['x-request-id']!, /^[0-9a-f-]{36}$/);
});

test('dados públicos não revelam nada administrativo: nenhuma resposta traz URL de nó, chave ou configuração de acesso', async () => {
  const s = setup({ index: true });
  await s.d.syncAll();
  const paths = ['/tokens', `/tokens/${s.KT}`, `/tokens/${s.KV}`, `/tokens/${s.KT}/identity`, `/tokens/${s.KT}/price`, `/tokens/${s.KT}/market`, `/tokens/${s.KT}/liquidity`, `/tokens/${s.KV}/reserves`, `/tokens/${s.KV}/supply`, `/tokens/${s.KT}/holders`, `/tokens/${s.KT}/transactions`, `/tokens/${s.KT}/pools`, `/pools/${s.poolId}`, '/network/health', '/openapi.json'];
  for (const p of paths) {
    const r = await s.call('/api/v1' + p);
    assert.equal(r.status, 200, p);
    assert.ok(!/rpc-a\.test|chave-de-|"sha256"|apiKeys|authorization/i.test(r.body), p);
    assert.ok(!r.body.includes(sha(KEY)), p);
  }
});

// ───────────── OpenAPI ─────────────
test('OpenAPI: todos os endpoints documentados, com o esquema da resposta padrão, a segurança e as versões', async () => {
  const s = setup();
  const spec = JSON.parse((await s.call('/api/v1/openapi.json')).body);
  const want = ['/tokens', '/tokens/{mint}', '/tokens/{mint}/identity', '/tokens/{mint}/price', '/tokens/{mint}/market', '/tokens/{mint}/liquidity', '/tokens/{mint}/reserves', '/tokens/{mint}/supply', '/tokens/{mint}/holders', '/tokens/{mint}/transactions', '/tokens/{mint}/pools', '/pools/{poolId}', '/network/health', '/monitor/metrics'];
  for (const p of want) { assert.ok(spec.paths[p]?.get?.summary, p); assert.ok(ROUTES.some((r) => r.pattern === p), p); }
  assert.deepEqual([spec.openapi, spec.info.version, spec.servers[0].url], ['3.1.0', '1', '/api/v1']);
  const ts = spec.components.schemas.TokenSummary;
  for (const f of STANDARD) { assert.ok(ts.properties[f], f); assert.ok(ts.required.includes(f), f); }
  for (const f of ['priceReferenceUsd', 'marketPriceUsd', 'reserveValueUsd', 'volume24hUsd']) assert.deepEqual(ts.properties[f].type, ['string', 'null'], f); // null é resposta válida
  assert.equal(spec.paths['/tokens/{mint}'].get.responses['200'].content['application/json'].schema.properties.data.$ref, '#/components/schemas/TokenSummary');
  assert.equal(spec.paths['/tokens'].get.responses['200'].content['application/json'].schema.properties.data.$ref, '#/components/schemas/TokenList');
  assert.deepEqual(spec.components.securitySchemes.ApiKey, { ...spec.components.securitySchemes.ApiKey, type: 'apiKey', in: 'header', name: 'x-api-key' });
  assert.deepEqual(spec.paths['/monitor/metrics'].get.security, [{ ApiKey: [] }]);
  assert.equal(spec.paths['/tokens/{mint}'].get.security, undefined);
  assert.ok(spec.paths['/tokens/{mint}'].get.parameters[0].required);
  assert.deepEqual(Object.keys(openApiSpec().paths as object).sort(), ROUTES.map((r) => r.pattern).sort());
  const docs = await s.call('/docs');
  assert.ok(docs.status === 200 && docs.body.includes('/tokens/{mint}/price'));
  // a resposta real obedece ao esquema: mesmas chaves obrigatórias, tipos string|null
  const d = (await s.get(`/tokens/${s.KT}`)).d;
  for (const f of ts.required) assert.ok(f in d, f);
  for (const f of ['priceReferenceUsd', 'marketPriceUsd', 'reserveValueUsd', 'poolLiquidityUsd', 'circulatingSupply', 'totalSupply', 'volume24hUsd']) assert.ok(d[f] === null || typeof d[f] === 'string', f);
  assert.ok(ts.properties.marketStatus.enum.includes(d.marketStatus) && ts.properties.dataConfidence.enum.includes(d.dataConfidence));
});

test('servidor sem o módulo ligado: as rotas respondem not_configured, sem erro interno', async () => {
  const app = new ScanApp({ service: new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } }) });
  for (const p of ['/tokens', `/tokens/${addr()}`, '/network/health']) {
    const r = await app.handle({ method: 'GET', url: '/api/v1' + p, headers: {}, ip: '1.1.1.1' });
    assert.equal(JSON.parse(r.body).error.code, 'not_configured', p);
  }
});

test('docs/openapi.json é a especificação que o servidor serve (rode scripts/export-openapi.ts ao mudar rotas)', () => {
  const file = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(openApiSpec())));
});
