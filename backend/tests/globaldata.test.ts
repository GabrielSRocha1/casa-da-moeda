import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { gdApiKeys, gdWebhookDeliveries, gdWebhooks } from '../src/db/globaldata-schema.js';
import { POOL_ACCOUNT_SIZE, TOKEN_PROGRAM, compute, deriveAddresses, percent, units, type ChainRead } from '../src/modules/globaldata/core.js';
import { buildOpenApi } from '../src/modules/globaldata/openapi.js';
import { signPayload } from '../src/modules/globaldata/partners.js';
import type { ChainSource } from '../src/modules/globaldata/service.js';
import { PROGRAM, USDC, chain, key, metadataAccount, poolAccount, tokenAccount } from './globaldata-fixtures.js';
import { buildTestApp } from './helpers.js';

const opts = { cluster: 'devnet' };

// ───────────────────────── núcleo: cálculo e validação ─────────────────────────
describe('Global Data — cálculo a partir das contas on-chain', () => {
  const mint = key();

  it('deriva supply, travado, circulante, reserva e cobertura das contas', () => {
    const c = compute(PROGRAM, mint, chain(mint), opts);
    expect(c.raw).toEqual({ totalSupply: 1_000_000_000n, lockedInPool: 900_000_000n, availableForSale: 900_000_000n, circulating: 100_000_000n, reserve: 100_000_000n });
    expect(c.coverageBps).toBe(10_000n);
    expect(c.name).toBe('Token Teste');
    expect(c.symbol).toBe('TST');
    expect(c.reserveAsset).toBe('USDC');
    expect(c.proofAccounts).toEqual({ ...deriveAddresses(PROGRAM, mint), reserveMint: USDC });
  });

  it('com a taxa de venda do cofre (2%), cobertura de 100% NÃO vira COVERED: resgate não é 1:1', () => {
    const c = compute(PROGRAM, mint, chain(mint), opts);
    expect(c.status).toBe('UNVERIFIED');
    expect(c.statusReason).toBe('REDEMPTION_NOT_ONE_TO_ONE');
    expect(c.redemptionOneToOne).toBe(false);
  });

  it('COVERED só com cobertura ≥ 100%, sem taxa de venda, na fase de preço fixo de 1 dólar', () => {
    expect(compute(PROGRAM, mint, chain(mint), { ...opts, sellFeeBps: 0 }).status).toBe('COVERED');
    // fase 2 (preço = reserva ÷ circulante): não é resgate fixo de 1 dólar
    expect(compute(PROGRAM, mint, chain(mint, { completed: true }), { ...opts, sellFeeBps: 0 }).statusReason).toBe('REDEMPTION_NOT_ONE_TO_ONE');
    // preço inicial diferente de 1 dólar
    expect(compute(PROGRAM, mint, chain(mint, { initialPrice: 500_000n * 1_000_000_000n }), { ...opts, sellFeeBps: 0 }).statusReason).toBe('REDEMPTION_NOT_ONE_TO_ONE');
  });

  it('cobertura abaixo de 100% é UNDERCOVERED, e a porcentagem arredonda para BAIXO', () => {
    const c = compute(PROGRAM, mint, chain(mint, { reserve: 99_999_999n }), { ...opts, sellFeeBps: 0 });
    expect(c.status).toBe('UNDERCOVERED');
    expect(c.coverageBps).toBe(9_999n); // 99,999999% → 99,99, nunca 100,00
    expect(percent(c.coverageBps!)).toBe('99.99');
  });

  it('circulante zero é NO_CIRCULATION, sem cobertura calculada', () => {
    const c = compute(PROGRAM, mint, chain(mint, { locked: 1_000_000_000n, reserve: 0n }), opts);
    expect(c.status).toBe('NO_CIRCULATION');
    expect(c.coverageBps).toBeNull();
  });

  it('cofre congelado ou pausado: nada disponível para venda', () => {
    expect(compute(PROGRAM, mint, chain(mint, { frozen: true }), opts).raw!.availableForSale).toBe(0n);
    expect(compute(PROGRAM, mint, chain(mint, { paused: true }), opts).raw!.availableForSale).toBe(0n);
    expect(compute(PROGRAM, mint, chain(mint, { frozen: true }), opts).raw!.lockedInPool).toBe(900_000_000n);
  });

  it('reserva que não é USDC/USDT oficial não conta como dólar', () => {
    const c = compute(PROGRAM, mint, chain(mint, { quoteMint: key() }), opts);
    expect(c.status).toBe('UNVERIFIED');
    expect(c.statusReason).toBe('RESERVE_NOT_OFFICIAL_USD');
    expect(c.raw!.reserve).toBe(0n);
    expect(c.reserveAsset).toBeNull();
    // o dólar de teste da devnet não vale em mainnet
    expect(compute(PROGRAM, mint, chain(mint), { cluster: 'mainnet' }).statusReason).toBe('RESERVE_NOT_OFFICIAL_USD');
  });

  it('conta falsa: cofre de outro programa, de outro mint, ou conta de tokens que o cofre não controla', () => {
    const a = deriveAddresses(PROGRAM, mint), good = chain(mint);
    const f = { quoteMint: USDC, quoteDecimals: 6, decimals: 6, initialPrice: 1n, completed: false, paused: false };
    expect(compute(PROGRAM, mint, { ...good, pool: poolAccount(mint, f, a, key()) }, opts).statusReason).toBe('VAULT_WRONG_OWNER');
    expect(compute(PROGRAM, mint, { ...good, pool: poolAccount(key(), f, a) }, opts).statusReason).toBe('VAULT_MINT_MISMATCH');
    expect(compute(PROGRAM, mint, { ...good, pool: poolAccount(mint, f, { ...a, tokenVault: key() }) }, opts).statusReason).toBe('VAULT_ACCOUNTS_NOT_PDA');
    expect(compute(PROGRAM, mint, { ...good, pool: { owner: PROGRAM, data: Buffer.alloc(POOL_ACCOUNT_SIZE) } }, opts).statusReason).toBe('VAULT_BAD_LAYOUT');
    expect(compute(PROGRAM, mint, { ...good, tokenVault: tokenAccount(mint, key(), 900_000_000n) }, opts).statusReason).toBe('TOKEN_VAULT_INVALID');
    expect(compute(PROGRAM, mint, { ...good, tokenVault: tokenAccount(key(), a.pool, 900_000_000n) }, opts).statusReason).toBe('TOKEN_VAULT_INVALID');
    expect(compute(PROGRAM, mint, { ...good, tokenVault: tokenAccount(mint, a.pool, 900_000_000n, 1, key()) }, opts).statusReason).toBe('TOKEN_VAULT_INVALID');
    expect(compute(PROGRAM, mint, { ...good, quoteVault: tokenAccount(USDC, key(), 5n) }, opts).statusReason).toBe('RESERVE_VAULT_INVALID');
    expect(compute(PROGRAM, mint, { ...good, tokenVault: tokenAccount(mint, a.pool, 2_000_000_000n) }, opts).statusReason).toBe('SUPPLY_INCONSISTENT');
    for (const r of ['mint', 'pool', 'tokenVault', 'quoteVault'] as const) {
      const c = compute(PROGRAM, mint, { ...good, [r]: null }, opts);
      expect(c.status).toBe('UNVERIFIED');
      expect(c.raw).toBeNull();
    }
    expect(compute(PROGRAM, mint, { ...good, mint: { owner: key(), data: good.mint!.data } }, opts).statusReason).toBe('MINT_NOT_A_TOKEN');
  });

  it('metadados falsos (outro programa ou outro mint) são ignorados, sem derrubar os números', () => {
    const good = chain(mint);
    for (const metadata of [{ owner: key(), data: good.metadata!.data }, metadataAccount(key(), 'Falso', 'FAKE'), null]) {
      const c = compute(PROGRAM, mint, { ...good, metadata }, opts);
      expect(c.name).toBeNull();
      expect(c.raw!.circulating).toBe(100_000_000n);
    }
  });

  it('inteiros grandes viram decimal exato, sem float', () => {
    expect(units(18_000_000_000_000_000_001n, 6)).toBe('18000000000000.000001');
    expect(units(5n, 0)).toBe('5');
    expect(units(1n, 9)).toBe('0.000000001');
  });
});

// ───────────────────────── API HTTP ─────────────────────────
class FakeChain implements ChainSource {
  down = false; calls = 0;
  readonly reads = new Map<string, ChainRead>();
  async read(a: { mint: string }): Promise<ChainRead> {
    this.calls++;
    if (this.down) throw new Error('rpc fora https://rpc-secreto.example/?api-key=SEGREDO');
    const r = this.reads.get(a.mint);
    if (!r) throw new Error('sem leitura');
    return r;
  }
}
const SECRET_KEY = randomBytes(32).toString('base64');
async function setup(env: Record<string, unknown> = {}, o: { rateLimit?: boolean } = {}) {
  const mintA = key(), mintB = key();
  const src = new FakeChain();
  src.reads.set(mintA, chain(mintA, { name: 'Alfa', symbol: 'ALF' }));
  src.reads.set(mintB, chain(mintB, { name: 'Beta', symbol: 'BET', reserve: 40_000_000n }));
  const time = { now: Date.parse('2026-12-22T12:00:00Z') };
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const hook = { status: 200 };
  const t = await buildTestApp(
    { GLOBAL_DATA_ENABLED: 'true', GLOBAL_DATA_MINTS: `${mintA},${mintB}`, FACTORY_CLUSTER: 'devnet', FACTORY_PROGRAM_ID: PROGRAM, GLOBAL_DATA_SECRET_KEY: SECRET_KEY, GLOBAL_DATA_LOGOS: `${mintA}=https://cdn.example.org/a.png`, GLOBAL_DATA_PUBLIC_URL: 'https://api.example.org', TRUST_PROXY: 'true', ...env },
    { globalData: { source: src, clock: () => time.now, rateLimit: o.rateLimit ?? false, autoDeliver: false, resolve: async () => ['93.184.216.34'], webhookSender: async (url, init) => { sent.push({ url, headers: init.headers, body: init.body }); return { status: hook.status }; } } },
  );
  const gd = t.globalData!;
  return { ...t, gd, src, time, sent, hook, mintA, mintB, api: request(t.app) };
}

describe('Global Data API — leituras', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { s = await setup(); });
  afterAll(async () => { await s.close(); });

  it('desligada por padrão: /v1 não existe', async () => {
    const off = await buildTestApp();
    expect(off.globalData).toBeNull();
    expect((await request(off.app).get('/v1/tokens')).status).toBe(404);
    await off.close();
  });

  it('GET /tokens/{mint}: todos os campos do contrato, valores como string', async () => {
    const r = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/json/);
    expect(r.body).toEqual({
      mint: s.mintA, symbol: 'ALF', name: 'Alfa', logo: 'https://cdn.example.org/a.png', decimals: 6, redemptionValueUsd: null, totalSupply: '1000.000000', lockedInPool: '900.000000',
      availableForSale: '900.000000', circulating: '100.000000', reserveUsd: '100.000000', coveragePercent: '100.00', status: 'UNVERIFIED', statusReason: 'REDEMPTION_NOT_ONE_TO_ONE',
      slot: 100, updatedAt: '2026-12-22T12:00:00.000Z', proofAccounts: { ...deriveAddresses(PROGRAM, s.mintA), reserveMint: USDC },
    });
    for (const k of ['totalSupply', 'lockedInPool', 'availableForSale', 'circulating', 'reserveUsd', 'coveragePercent']) expect(typeof r.body[k]).toBe('string');
  });

  it('cobertura abaixo de 100%: UNDERCOVERED e sem valor de resgate', async () => {
    const r = await s.api.get(`/v1/tokens/${s.mintB}`);
    expect(r.body).toMatchObject({ status: 'UNDERCOVERED', coveragePercent: '40.00', redemptionValueUsd: null, reserveUsd: '40.000000' });
  });

  it('GET /tokens lista os acompanhados; /tokenlist.json no formato de lista', async () => {
    const r = await s.api.get('/v1/tokens');
    expect(r.body.count).toBe(2);
    expect(r.body.tokens.map((t: { mint: string }) => t.mint)).toEqual([s.mintA, s.mintB]);
    const l = await s.api.get('/v1/tokenlist.json');
    expect(l.body.tokens[0]).toEqual({ chainId: 103, address: s.mintA, symbol: 'ALF', name: 'Alfa', decimals: 6, logoURI: 'https://cdn.example.org/a.png' });
    expect(l.body.tokens[1].logoURI).toBeUndefined();
  });

  it('/price mostra o preço do contrato separado do valor de resgate; /supply, /reserves, /identity', async () => {
    const p = (await s.api.get(`/v1/tokens/${s.mintA}/price`)).body;
    expect(p.redemptionValueUsd).toBeNull();
    expect(p.source).toBe('kiryat-onchain');
    expect(p.vaultPrice).toMatchObject({ basis: 'contract_policy_onchain', phase: 1, buyPricePerTokenUsd: '1.000000000000000', sellFeeBps: 200, netSellPerTokenUsd: '0.980000000000000' });
    const sup = (await s.api.get(`/v1/tokens/${s.mintA}/supply`)).body;
    expect(sup.raw).toEqual({ totalSupply: '1000000000', lockedInPool: '900000000', availableForSale: '900000000', circulating: '100000000' });
    const res = (await s.api.get(`/v1/tokens/${s.mintA}/reserves`)).body;
    expect(res).toMatchObject({ reserveUsd: '100.000000', reserveAsset: 'USDC', reserveMint: USDC, scope: 'onchain_only', bankBalance: null });
    const id = (await s.api.get(`/v1/tokens/${s.mintA}/identity`)).body;
    expect(id).toMatchObject({ name: 'Alfa', symbol: 'ALF', tokenProgram: TOKEN_PROGRAM, mintAuthority: null, platformProgram: PROGRAM, network: 'solana-devnet' });
    expect(id.onchainChecks.every((c: { ok: boolean }) => c.ok)).toBe(true);
  });

  it('supply em texto puro', async () => {
    const t = await s.api.get(`/v1/supply/${s.mintA}/total`);
    expect(t.status).toBe(200);
    expect(t.headers['content-type']).toMatch(/^text\/plain/);
    expect(t.text).toBe('1000.000000');
    expect((await s.api.get(`/v1/supply/${s.mintA}/circulating`)).text).toBe('100.000000');
  });

  it('ETag e 304; Cache-Control; X-Request-Id', async () => {
    const r = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(r.headers.etag).toMatch(/^".+"$/);
    expect(r.headers['cache-control']).toBe('public, max-age=10');
    expect(r.headers['x-request-id']).toBeTruthy();
    const again = await s.api.get(`/v1/tokens/${s.mintA}`).set('If-None-Match', r.headers.etag!);
    expect(again.status).toBe(304);
    expect(again.text).toBe('');
    const head = await s.api.head(`/v1/tokens/${s.mintA}`);
    expect(head.status).toBe(200);
    expect(head.headers.etag).toBe(r.headers.etag);
  });

  it('erros no formato {code, message, requestId}: 400, 404, 405', async () => {
    const bad = await s.api.get('/v1/tokens/nao-e-um-mint');
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body).sort()).toEqual(['code', 'message', 'requestId']);
    expect(bad.body.code).toBe('INVALID_MINT');
    expect(bad.body.requestId).toBe(bad.headers['x-request-id']);
    expect((await s.api.get(`/v1/tokens/${key()}`)).body.code).toBe('TOKEN_NOT_FOUND');
    expect((await s.api.get('/v1/nada')).body.code).toBe('NOT_FOUND');
    const m = await s.api.post(`/v1/tokens/${s.mintA}`).send({});
    expect(m.status).toBe(405);
    expect(m.headers.allow).toBe('GET, HEAD, OPTIONS');
    expect(m.body.code).toBe('METHOD_NOT_ALLOWED');
    expect((await s.api.delete('/v1/tokens')).status).toBe(405);
    expect((await s.api.put(`/v1/supply/${s.mintA}/total`)).status).toBe(405);
    expect((await s.api.get('/v1/webhooks')).status).toBe(405);
    expect((await s.api.get(`/v1/tokens/${s.mintA}/history?limit=0`)).body.code).toBe('INVALID_LIMIT');
    expect((await s.api.get(`/v1/tokens/${s.mintA}/history?before=ontem`)).body.code).toBe('INVALID_BEFORE');
  });

  it('CORS aberto só nas leituras públicas', async () => {
    const r = await s.api.get('/v1/tokens').set('Origin', 'https://carteira.example');
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    const pre = await s.api.options(`/v1/tokens/${s.mintA}`).set('Origin', 'https://carteira.example').set('Access-Control-Request-Method', 'GET');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-methods']).toBe('GET, HEAD, OPTIONS');
    const w = await s.api.options('/v1/webhooks').set('Origin', 'https://carteira.example').set('Access-Control-Request-Method', 'POST');
    expect(w.headers['access-control-allow-origin']).toBeUndefined();
    expect(w.headers['access-control-allow-methods']).toBeUndefined();
    const post = await s.api.post('/v1/webhooks').set('Origin', 'https://carteira.example').send({});
    expect(post.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('/health, /status, /openapi.json e /docs', async () => {
    expect((await s.api.get('/v1/health')).body).toEqual({ status: 'ok' });
    const st = await s.api.get('/v1/status');
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ status: 'ok', network: 'solana-devnet', chain: { reachable: true }, maxAgeSeconds: 120 });
    const o = await s.api.get('/v1/openapi.json');
    expect(o.body.openapi).toBe('3.1.0');
    expect(o.body.servers[0].url).toBe('https://api.example.org/v1');
    const d = await s.api.get('/v1/docs');
    expect(d.headers['content-type']).toMatch(/text\/html/);
    expect(d.text).toContain('Kiryat Global Data API');
    expect(d.text).not.toMatch(/<script/i);
  });

  it('o OpenAPI descreve todas as rotas servidas, e toda $ref existe', () => {
    const doc = buildOpenApi({ publicUrl: '' }) as { paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    expect(Object.keys(doc.paths).sort()).toEqual(['/health', '/status', '/supply/{mint}/circulating', '/supply/{mint}/total', '/tokenlist.json', '/tokens', '/tokens/{mint}', '/tokens/{mint}/feed', '/tokens/{mint}/history', '/tokens/{mint}/identity', '/tokens/{mint}/price', '/tokens/{mint}/reserves', '/tokens/{mint}/supply', '/webhooks', '/webhooks/{id}']);
    const refs = [...JSON.stringify(doc).matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(10);
    for (const r of refs) expect(doc.components.schemas[r], r).toBeDefined();
  });

  it('docs/kiryat-global-data.openapi.json é o mesmo documento que a API serve', () => {
    const file = JSON.parse(readFileSync(new URL('../../docs/kiryat-global-data.openapi.json', import.meta.url), 'utf8'));
    expect(file).toEqual(JSON.parse(JSON.stringify(buildOpenApi({ publicUrl: '' }))));
  });

  it('a resposta de /tokens/{mint} tem exatamente os campos obrigatórios do esquema Token', async () => {
    const doc = buildOpenApi({ publicUrl: '' }) as { components: { schemas: { Token: { required: string[] } } } };
    const r = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(Object.keys(r.body).sort()).toEqual([...doc.components.schemas.Token.required].sort());
  });
});

describe('Global Data API — dado vencido e RPC fora', () => {
  it('RPC fora desde o início: UNAVAILABLE, sem números, texto puro 503, e nada do RPC vaza', async () => {
    const s = await setup();
    s.src.down = true;
    const r = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'UNAVAILABLE', totalSupply: null, circulating: null, reserveUsd: null, redemptionValueUsd: null, slot: null, updatedAt: null });
    const t = await s.api.get(`/v1/supply/${s.mintA}/total`);
    expect(t.status).toBe(503);
    expect(t.body.code).toBe('DATA_UNAVAILABLE');
    expect(t.headers['retry-after']).toBe('30');
    const st = await s.api.get('/v1/status');
    expect(st.status).toBe(503);
    expect(st.body).toMatchObject({ status: 'unavailable', chain: { reachable: false } });
    expect(JSON.stringify([r.body, t.body, st.body])).not.toMatch(/rpc-secreto|SEGREDO|api-key/);
    await s.close();
  });

  it('RPC cai depois de uma leitura: o dado envelhece e vira STALE, nunca servido como atual', async () => {
    const s = await setup();
    expect((await s.api.get(`/v1/tokens/${s.mintA}`)).body.status).toBe('UNVERIFIED');
    s.src.down = true;
    s.time.now += 60_000; // dentro da idade máxima: a última leitura ainda vale
    const fresh = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(fresh.body).toMatchObject({ status: 'UNVERIFIED', updatedAt: '2026-12-22T12:00:00.000Z' });
    s.time.now += 61_000; // 121 s > 120 s
    const stale = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(stale.body).toMatchObject({ status: 'STALE', statusReason: 'DATA_OLDER_THAN_MAX_AGE', redemptionValueUsd: null, updatedAt: '2026-12-22T12:00:00.000Z', totalSupply: '1000.000000' });
    expect((await s.api.get(`/v1/supply/${s.mintA}/circulating`)).status).toBe(503);
    expect((await s.api.get(`/v1/tokens/${s.mintA}/price`)).body.vaultPrice).toBeNull();
    expect((await s.api.get('/v1/status')).body.tokens[0]).toMatchObject({ status: 'STALE', ageSeconds: 121 });
    // a rede volta: o dado volta a ser atual
    s.src.down = false;
    s.src.reads.set(s.mintA, chain(s.mintA, { name: 'Alfa', symbol: 'ALF' }, 300));
    expect((await s.api.get(`/v1/tokens/${s.mintA}`)).body.status).toBe('STALE'); // após uma falha, espera o intervalo antes de reler
    s.time.now += 16_000;
    expect((await s.api.get(`/v1/tokens/${s.mintA}`)).body).toMatchObject({ status: 'UNVERIFIED', slot: 300 });
    await s.close();
  });

  it('nó atrasado não substitui uma leitura mais nova; releitura respeita o intervalo', async () => {
    const s = await setup();
    await s.api.get(`/v1/tokens/${s.mintA}`);
    const calls = s.src.calls;
    await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(s.src.calls).toBe(calls); // dentro de 15 s não relê
    s.src.reads.set(s.mintA, chain(s.mintA, { locked: 1n }, 50)); // slot 50 < 100
    s.time.now += 16_000;
    expect((await s.api.get(`/v1/tokens/${s.mintA}`)).body).toMatchObject({ slot: 100, lockedInPool: '900.000000' });
    expect(s.src.calls).toBe(calls + 1);
    await s.close();
  });

  it('conta falsa na rede: UNVERIFIED sem números; histórico registra as mudanças', async () => {
    const s = await setup();
    await s.api.get(`/v1/tokens/${s.mintA}`);
    const good = chain(s.mintA, {}, 200);
    s.src.reads.set(s.mintA, { ...good, tokenVault: tokenAccount(s.mintA, key(), 1n) });
    s.time.now += 16_000;
    const r = await s.api.get(`/v1/tokens/${s.mintA}`);
    expect(r.body).toMatchObject({ status: 'UNVERIFIED', statusReason: 'TOKEN_VAULT_INVALID', totalSupply: null, circulating: null, reserveUsd: null });
    expect((await s.api.get(`/v1/supply/${s.mintA}/total`)).status).toBe(503);
    const h = (await s.api.get(`/v1/tokens/${s.mintA}/history`)).body;
    expect(h.items.map((i: { slot: number; status: string }) => [i.slot, i.status])).toEqual([[200, 'UNVERIFIED'], [100, 'UNVERIFIED']]);
    expect(h.items[1]).toMatchObject({ circulating: '100.000000', reserveUsd: '100.000000', coveragePercent: '100.00' });
    const page = (await s.api.get(`/v1/tokens/${s.mintA}/history?limit=1`)).body;
    expect(page.count).toBe(1);
    const next = (await s.api.get(`/v1/tokens/${s.mintA}/history?limit=1&before=${encodeURIComponent(page.nextBefore)}`)).body;
    expect(next.items[0].slot).toBe(100);
    await s.close();
  });
});

describe('Global Data API — TLS', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { s = await setup({ GLOBAL_DATA_REQUIRE_TLS: 'true' }); });
  afterAll(async () => { await s.close(); });

  it('HTTP sem TLS: 308 para https em GET/HEAD públicos', async () => {
    const r = await s.api.get(`/v1/tokens/${s.mintA}?x=1`).set('Host', 'api.example.org');
    expect(r.status).toBe(308);
    expect(r.headers.location).toBe(`https://api.example.org/v1/tokens/${s.mintA}?x=1`);
    expect((await s.api.head('/v1/tokens').set('Host', 'api.example.org')).status).toBe(308);
  });

  it('HTTP sem TLS com chave: recusa (não redireciona) e não valida a chave', async () => {
    const r = await s.api.get('/v1/tokens').set('Authorization', 'Bearer kgd_qualquer');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('TLS_REQUIRED');
    expect(r.headers.location).toBeUndefined();
    expect((await s.api.post('/v1/webhooks').send({})).status).toBe(403);
  });

  it('com TLS (proxy confiável): responde e envia HSTS', async () => {
    const r = await s.api.get('/v1/tokens').set('X-Forwarded-Proto', 'https');
    expect(r.status).toBe(200);
    expect(r.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
  });

  it('em produção o TLS não pode ser desligado', () => {
    const base = { GLOBAL_DATA_ENABLED: 'true', NODE_ENV: 'test', DATABASE_URL: 'memory://', VERCEL_ENV: undefined };
    expect(() => loadEnv({ ...base, GLOBAL_DATA_REQUIRE_TLS: 'false' })).not.toThrow();
    process.env.VERCEL_ENV = 'production';
    try { expect(() => loadEnv({ ...base, VERCEL_ENV: 'production', GLOBAL_DATA_REQUIRE_TLS: 'false' })).toThrow(); } finally { delete process.env.VERCEL_ENV; }
    expect(() => loadEnv({ ...base, FACTORY_CLUSTER: 'mainnet', GLOBAL_DATA_USD_MINTS: `${key()}:USDC` })).toThrow();
    expect(() => loadEnv({ ...base, GLOBAL_DATA_MINTS: 'abc' })).toThrow();
    expect(() => loadEnv({ ...base, GLOBAL_DATA_SECRET_KEY: 'curta' })).toThrow();
  });
});

describe('Global Data API — chaves, escopos e limites', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { s = await setup({ GLOBAL_DATA_ANON_LIMIT_PER_MINUTE: '3' }, { rateLimit: true }); });
  afterAll(async () => { await s.close(); });

  it('a chave nunca é guardada: só o hash', async () => {
    const { id, key: k } = await s.gd.keys.create({ partner: 'Carteira X', scopes: ['read'] });
    expect(k).toMatch(/^kgd_[A-Za-z0-9_-]{43}$/);
    const [row] = await s.database.db.select().from(gdApiKeys).where(eq(gdApiKeys.id, id));
    expect(JSON.stringify(row)).not.toContain(k);
    expect(JSON.stringify(row)).not.toContain(k.slice(4));
    expect(row!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(await s.gd.keys.list())).not.toContain(row!.keyHash);
  });

  it('limite anônimo por IP: cabeçalhos X-RateLimit-*, 429 e Retry-After; a janela reinicia', async () => {
    s.time.now += 61_000;
    const a = await s.api.get('/v1/health');
    expect(a.headers['x-ratelimit-limit']).toBe('3');
    expect(a.headers['x-ratelimit-remaining']).toBe('2');
    expect(a.headers['x-ratelimit-reset']).toBe('60');
    await s.api.get('/v1/health'); await s.api.get('/v1/health');
    const over = await s.api.get('/v1/health');
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('RATE_LIMITED');
    expect(over.headers['retry-after']).toBe('60');
    expect(over.headers['x-ratelimit-remaining']).toBe('0');
    s.time.now += 60_000;
    expect((await s.api.get('/v1/health')).status).toBe(200);
  });

  it('limite próprio por chave, independente do IP e das outras chaves', async () => {
    s.time.now += 61_000;
    const a = await s.gd.keys.create({ partner: 'A', scopes: ['read'], limitPerMinute: 2 });
    const b = await s.gd.keys.create({ partner: 'B', scopes: ['read'], limitPerMinute: 5 });
    const get = (k: string) => s.api.get('/v1/health').set('Authorization', `Bearer ${k}`);
    expect((await get(a.key)).headers['x-ratelimit-limit']).toBe('2');
    expect((await get(a.key)).status).toBe(200);
    expect((await get(a.key)).status).toBe(429);
    expect((await get(b.key)).status).toBe(200);
    expect((await s.api.get('/v1/health')).status).toBe(200); // anônimo não foi consumido pelas chaves
  });

  it('chave inválida, malformada ou revogada: 401; tentativas inválidas têm limite por IP', async () => {
    s.time.now += 61_000;
    const { id, key: k } = await s.gd.keys.create({ partner: 'C', scopes: ['read'] });
    expect((await s.api.get('/v1/tokens').set('Authorization', `Bearer ${k}`)).status).toBe(200);
    expect(await s.gd.keys.revoke(id)).toBe(true);
    const revoked = await s.api.get('/v1/tokens').set('Authorization', `Bearer ${k}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe('INVALID_API_KEY');
    expect(revoked.headers['www-authenticate']).toBe('Bearer');
    expect((await s.api.get('/v1/tokens').set('Authorization', 'Basic abc')).status).toBe(401);
    expect((await s.api.get('/v1/tokens').set('Authorization', `Bearer kgd_${'A'.repeat(43)}`)).status).toBe(401);
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await s.api.get('/v1/tokens').set('Authorization', 'Bearer errada')).status;
    expect(last).toBe(429);
  });

  it('webhooks exigem chave com o escopo certo', async () => {
    s.time.now += 61_000;
    const body = { url: 'https://parceiro.example/hook', events: ['token.status_changed'] };
    const none = await s.api.post('/v1/webhooks').send(body);
    expect(none.status).toBe(401);
    expect(none.body.code).toBe('API_KEY_REQUIRED');
    const ro = await s.gd.keys.create({ partner: 'Só leitura', scopes: ['read'] });
    const r = await s.api.post('/v1/webhooks').set('Authorization', `Bearer ${ro.key}`).send(body);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('INSUFFICIENT_SCOPE');
    expect((await s.api.delete(`/v1/webhooks/${ro.id}`).set('Authorization', `Bearer ${ro.key}`)).status).toBe(403);
  });
});

describe('Global Data API — webhooks', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  let k: string, keyId: string;
  const auth = () => ({ Authorization: `Bearer ${k}` });
  beforeAll(async () => {
    s = await setup();
    ({ key: k, id: keyId } = await s.gd.keys.create({ partner: 'Corretora', scopes: ['read', 'webhooks'] }));
  });
  afterAll(async () => { await s.close(); });

  it('cria (201) devolvendo o segredo uma vez; no banco ele fica cifrado', async () => {
    const r = await s.api.post('/v1/webhooks').set(auth()).send({ url: 'https://parceiro.example/hook', events: ['token.status_changed', 'token.issuance_released', 'token.redeemed', 'token.reserve_changed'] });
    expect(r.status).toBe(201);
    expect(r.body.secret).toMatch(/^whsec_/);
    expect(r.headers['cache-control']).toBe('no-store');
    const [row] = await s.database.db.select().from(gdWebhooks).where(eq(gdWebhooks.id, r.body.id));
    expect(row!.keyId).toBe(keyId);
    expect(JSON.stringify(row)).not.toContain(r.body.secret);
  });

  it('recusa url insegura, privada ou com credenciais, eventos desconhecidos e corpo inválido', async () => {
    const post = (b: unknown) => s.api.post('/v1/webhooks').set(auth()).send(b as object);
    const ev = ['token.status_changed'];
    for (const url of ['http://parceiro.example/h', 'https://user:senha@parceiro.example/h', 'https://10.0.0.5/h', 'https://169.254.169.254/latest', 'https://[fd00::1]/h', 'ftp://x.example', 'nada', 42]) {
      const r = await post({ url, events: ev });
      expect([url, r.status, r.body.code]).toEqual([url, 400, 'INVALID_URL']);
    }
    expect((await post({ url: 'https://parceiro.example/h', events: ['token.inventado'] })).body.code).toBe('INVALID_EVENTS');
    expect((await post({ url: 'https://parceiro.example/h', events: [] })).body.code).toBe('INVALID_EVENTS');
    const raw = await s.api.post('/v1/webhooks').set(auth()).set('Content-Type', 'application/json').send('{quebrado');
    expect([raw.status, raw.body.code]).toEqual([400, 'INVALID_JSON']);
    const text = await s.api.post('/v1/webhooks').set(auth()).set('Content-Type', 'text/plain').send('{"url":"https://parceiro.example/h","events":["token.redeemed"]}');
    expect(text.body.code).toBe('INVALID_CONTENT_TYPE');
  });

  it('host que resolve para endereço privado é recusado', async () => {
    const p = await setup();
    const priv = await buildTestApp(
      { GLOBAL_DATA_ENABLED: 'true', GLOBAL_DATA_MINTS: p.mintA, FACTORY_CLUSTER: 'devnet', GLOBAL_DATA_SECRET_KEY: SECRET_KEY },
      { globalData: { source: p.src, rateLimit: false, resolve: async () => ['93.184.216.34', '192.168.1.10'] } },
    );
    const kk = await priv.globalData!.keys.create({ partner: 'P', scopes: ['webhooks'] });
    const r = await request(priv.app).post('/v1/webhooks').set('Authorization', `Bearer ${kk.key}`).send({ url: 'https://interno.example/h', events: ['token.redeemed'] });
    expect([r.status, r.body.code]).toEqual([400, 'INVALID_URL']);
    await priv.close(); await p.close();
  });

  it('mudança on-chain gera eventos assinados (HMAC + timestamp), com id idempotente', async () => {
    const created = await s.api.post('/v1/webhooks').set(auth()).send({ url: 'https://parceiro.example/assinado', events: ['token.redeemed', 'token.reserve_changed'] });
    await s.api.get(`/v1/tokens/${s.mintA}`); // primeira leitura: não é mudança
    await s.gd.webhooks!.processDue();
    expect(s.sent).toHaveLength(0);
    // alguém vendeu 10 tokens de volta ao cofre: circulante cai, reserva cai
    s.src.reads.set(s.mintA, chain(s.mintA, { name: 'Alfa', symbol: 'ALF', locked: 910_000_000n, reserve: 90_200_000n }, 150));
    s.time.now += 16_000;
    await s.api.get(`/v1/tokens/${s.mintA}`);
    await s.gd.webhooks!.processDue();
    const mine = s.sent.filter((x) => x.url === 'https://parceiro.example/assinado');
    expect(mine.map((x) => x.headers['x-kiryat-event']).sort()).toEqual(['token.redeemed', 'token.reserve_changed']);
    const m = mine.find((x) => x.headers['x-kiryat-event'] === 'token.redeemed')!;
    const body = JSON.parse(m.body);
    expect(body).toMatchObject({ id: `token.redeemed:${s.mintA}:150`, type: 'token.redeemed', data: { mint: s.mintA, current: { circulating: '90.000000', reserveUsd: '90.200000', slot: 150 }, previous: { circulating: '100.000000', slot: 100 } } });
    expect(m.headers['x-kiryat-event-id']).toBe(body.id);
    const ts = m.headers['x-kiryat-timestamp']!;
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(30);
    expect(m.headers['x-kiryat-signature']).toBe(`v1=${createHmac('sha256', created.body.secret).update(`${ts}.${m.body}`).digest('hex')}`);
    expect(m.headers['x-kiryat-signature']).toBe(signPayload(created.body.secret, Number(ts), m.body));
    // o webhook que assina os 4 eventos recebeu os mesmos 2 (status não mudou; emissão não houve)
    expect(s.sent.filter((x) => x.url === 'https://parceiro.example/hook').map((x) => x.headers['x-kiryat-event']).sort()).toEqual(['token.redeemed', 'token.reserve_changed']);
  });

  it('idempotência: o mesmo evento não entra duas vezes na fila nem é reentregue', async () => {
    const before = s.sent.length;
    const obs = (await s.gd.service.observe(s.mintA))!;
    const prev = { ...obs, slot: 100, raw: { ...obs.raw!, circulating: '100000000', reserve: '100000000' } };
    expect(await s.gd.webhooks!.enqueue({ mint: s.mintA, previous: prev, current: obs })).toBe(0);
    await s.gd.webhooks!.processDue();
    expect(s.sent.length).toBe(before);
  });

  it('emissão liberada e mudança de status viram eventos', async () => {
    s.sent.length = 0;
    // compras: circulante sobe; reserva fica abaixo → UNDERCOVERED
    s.src.reads.set(s.mintA, chain(s.mintA, { name: 'Alfa', symbol: 'ALF', locked: 700_000_000n, reserve: 200_000_000n }, 180));
    s.time.now += 16_000;
    expect((await s.api.get(`/v1/tokens/${s.mintA}`)).body.status).toBe('UNDERCOVERED');
    await s.gd.webhooks!.processDue();
    expect(s.sent.filter((x) => x.url === 'https://parceiro.example/hook').map((x) => x.headers['x-kiryat-event']).sort()).toEqual(['token.issuance_released', 'token.reserve_changed', 'token.status_changed']);
  });

  it('falha na entrega: nova tentativa com espera; esgotou, vira dead', async () => {
    const f = await setup();
    const kk = await f.gd.keys.create({ partner: 'F', scopes: ['webhooks'] });
    const w = await request(f.app).post('/v1/webhooks').set('Authorization', `Bearer ${kk.key}`).send({ url: 'https://parceiro.example/falha', events: ['token.reserve_changed'] });
    await f.api.get(`/v1/tokens/${f.mintA}`);
    f.src.reads.set(f.mintA, chain(f.mintA, { reserve: 120_000_000n }, 130));
    f.time.now += 16_000;
    await f.api.get(`/v1/tokens/${f.mintA}`);
    f.hook.status = 500;
    expect(await f.gd.webhooks!.processDue()).toEqual({ delivered: 0, failed: 1 });
    const row = async () => (await f.database.db.select().from(gdWebhookDeliveries).where(eq(gdWebhookDeliveries.webhookId, w.body.id)))[0]!;
    let d = await row();
    expect(d).toMatchObject({ status: 'pending', attempts: 1, lastError: 'http_500' });
    expect(d.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(await f.gd.webhooks!.processDue()).toEqual({ delivered: 0, failed: 0 }); // ainda não venceu
    // vence a espera e o destino volta
    await f.database.db.update(gdWebhookDeliveries).set({ nextAttemptAt: new Date(0) }).where(eq(gdWebhookDeliveries.id, d.id));
    f.hook.status = 204;
    expect(await f.gd.webhooks!.processDue()).toEqual({ delivered: 1, failed: 0 });
    d = await row();
    expect(d).toMatchObject({ status: 'delivered', attempts: 2, lastError: null });
    expect(f.sent.filter((x) => x.url.endsWith('/falha'))).toHaveLength(2);
    expect(f.sent[0]!.headers['x-kiryat-event-id']).toBe(f.sent[1]!.headers['x-kiryat-event-id']); // mesmo id nas tentativas
    // esgotar: 8 tentativas
    f.src.reads.set(f.mintA, chain(f.mintA, { reserve: 130_000_000n }, 140));
    f.time.now += 16_000;
    await f.api.get(`/v1/tokens/${f.mintA}`);
    f.hook.status = 503;
    for (let i = 0; i < 8; i++) {
      await f.gd.webhooks!.processDue();
      await f.database.db.update(gdWebhookDeliveries).set({ nextAttemptAt: new Date(0) }).where(eq(gdWebhookDeliveries.status, 'pending'));
    }
    const all = await f.database.db.select().from(gdWebhookDeliveries).where(eq(gdWebhookDeliveries.webhookId, w.body.id));
    expect(all.find((x) => x.eventId.endsWith(':140'))).toMatchObject({ status: 'dead', attempts: 8 });
    await f.close();
  });

  it('DELETE remove só o webhook da própria chave (204), e ele para de receber', async () => {
    const mine = await s.api.post('/v1/webhooks').set(auth()).send({ url: 'https://parceiro.example/remover', events: ['token.reserve_changed'] });
    const other = await s.gd.keys.create({ partner: 'Outro', scopes: ['webhooks'] });
    expect((await s.api.delete(`/v1/webhooks/${mine.body.id}`).set('Authorization', `Bearer ${other.key}`)).status).toBe(404);
    expect((await s.api.delete('/v1/webhooks/nao-e-uuid').set(auth())).status).toBe(404);
    const del = await s.api.delete(`/v1/webhooks/${mine.body.id}`).set(auth());
    expect(del.status).toBe(204);
    expect((await s.api.delete(`/v1/webhooks/${mine.body.id}`).set(auth())).status).toBe(404);
    s.sent.length = 0;
    s.src.reads.set(s.mintA, chain(s.mintA, { name: 'Alfa', symbol: 'ALF', locked: 700_000_000n, reserve: 250_000_000n }, 220));
    s.time.now += 16_000;
    await s.api.get(`/v1/tokens/${s.mintA}`);
    await s.gd.webhooks!.processDue();
    expect(s.sent.some((x) => x.url.endsWith('/remover'))).toBe(false);
    expect(s.sent.some((x) => x.url.endsWith('/hook'))).toBe(true);
  });

  it('sem GLOBAL_DATA_SECRET_KEY os webhooks ficam desligados (503), e as leituras seguem', async () => {
    const n = await setup({ GLOBAL_DATA_SECRET_KEY: undefined });
    const kk = await n.gd.keys.create({ partner: 'N', scopes: ['webhooks'] });
    const r = await n.api.post('/v1/webhooks').set('Authorization', `Bearer ${kk.key}`).send({ url: 'https://parceiro.example/h', events: ['token.redeemed'] });
    expect([r.status, r.body.code]).toEqual([503, 'WEBHOOKS_NOT_CONFIGURED']);
    expect((await n.api.get('/v1/tokens')).status).toBe(200);
    await n.close();
  });
});

describe('Global Data API — carga e isolamento', () => {
  it('o núcleo do SDK é cópia idêntica do núcleo do servidor (a conferência independente usa a MESMA conta)', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(read('../../sdk/kiryat-global-data/src/core.ts')).toBe(read('../src/modules/globaldata/core.ts'));
  });

  it('500 leituras disparadas juntas (64 conexões): todas respondem e a rede é lida uma vez por token', async () => {
    const s = await setup();
    const t0 = Date.now();
    const server = s.app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // 500 requisições disparadas de uma vez, sobre 64 conexões abertas ao mesmo tempo (o Windows recusa centenas de conexões novas no mesmo instante)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
    const rs = await Promise.all(Array.from({ length: 500 }, (_, i) => new Promise<number>((ok, no) => { http.get(base + (i % 2 ? `/v1/tokens/${s.mintA}` : `/v1/supply/${s.mintB}/circulating`), { agent }, (r) => { r.resume(); r.on('end', () => ok(r.statusCode ?? 0)); }).on('error', no); })));
    agent.destroy();
    await new Promise((r) => server.close(r));
    expect(rs.filter((c) => c === 200)).toHaveLength(500);
    expect(s.src.calls).toBe(2);
    expect(Date.now() - t0).toBeLessThan(20_000);
    await s.close();
  });

  it('não toca nas rotas existentes: /api segue com seus cabeçalhos e formato de erro', async () => {
    const s = await setup();
    const r = await s.api.get('/api/rota-que-nao-existe');
    expect(r.status).toBe(404);
    expect(r.body.error).toBeDefined();
    expect((await s.api.get('/health')).status).toBe(200);
    await s.close();
  });
});
