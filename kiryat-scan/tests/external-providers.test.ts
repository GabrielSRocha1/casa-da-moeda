/** Fase 11 — adaptadores dos provedores externos. Nenhuma rede real: transporte simulado e relógio de teste. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeTransport, type Req, type Reply } from './helpers.ts';
import { TestClock } from './indexer-fixture.ts';
import { V4, addr, rig } from './pools-fixture.ts';
import { ExternalAdapter, ExternalProviders, JupiterTokenSource, PROVIDER_FACTS, type AdapterLogEntry, type ExternalProviderId } from '../src/external/index.ts';
import { ChainIntelError, isChainError } from '../src/model/errors.ts';
import { DexScreenerPoolSource, RaydiumPoolSource } from '../src/pools/index.ts';
import { BirdeyePriceSource, DexScreenerPriceSource, JupiterPriceSource, PriceEngine, RaydiumPriceSource } from '../src/price/index.ts';
import { MARKET_ENDPOINTS } from '../src/providers/modules/market-endpoints.ts';
import { ScanApp, ScanService } from '../src/scan/index.ts';
import { stub } from './scan-fixture.ts';

const KEYS = { helius: 'CHAVE-HELIUS-TESTE', jupiter: 'CHAVE-JUPITER-TESTE', birdeye: 'CHAVE-BIRDEYE-TESTE' };
const SECRETS = Object.values(KEYS);
const rejects = async (p: Promise<unknown>, code: string): Promise<ChainIntelError> => {
  try { await p; } catch (e) { assert.ok(isChainError(e), String(e)); assert.equal((e as ChainIntelError).code, code); return e as ChainIntelError; }
  throw new Error(`esperava erro ${code}`);
};
const get = (url: string) => ({ method: 'GET' as const, url, headers: { accept: 'application/json' }, timeoutMs: 10_000, maxBytes: 1_000_000 });
/** Provedores com transporte simulado. `h` recebe o host e a requisição. */
function providers(h: (host: string, r: Req) => Reply, o: { keys?: Partial<typeof KEYS>; overrides?: ConstructorParameters<typeof ExternalProviders>[0]['overrides'] } = {}) {
  const clock = new TestClock(), tx = new FakeTransport((r) => h(r.url.host, r)), log: AdapterLogEntry[] = [];
  const ext = new ExternalProviders({ transport: tx, clock, keys: o.keys ?? KEYS, log: (e) => log.push(e), random: () => 0, ...(o.overrides ? { overrides: o.overrides } : {}) });
  return { ext, tx, clock, log };
}
const URLS: Record<ExternalProviderId, string> = {
  helius: MARKET_ENDPOINTS.heliusMainnet + '/', raydium: MARKET_ENDPOINTS.raydium + '/mint/price?mints=x', 'jupiter-tokens': MARKET_ENDPOINTS.jupiterTokens + '/search?query=x',
  'jupiter-price': MARKET_ENDPOINTS.jupiterPrice + '?ids=x', 'jupiter-swap': MARKET_ENDPOINTS.jupiter + '/quote?inputMint=x', birdeye: MARKET_ENDPOINTS.birdeye + '/defi/price?address=x', dexscreener: MARKET_ENDPOINTS.dexscreener + '/tokens/v1/solana/x',
};
const OK_BODY: Record<ExternalProviderId, unknown> = { helius: { jsonrpc: '2.0', result: 1, id: 1 }, raydium: { success: true, data: {} }, 'jupiter-tokens': [], 'jupiter-price': {}, 'jupiter-swap': {}, birdeye: { success: true, data: null }, dexscreener: [] };
const ALL = Object.keys(PROVIDER_FACTS) as ExternalProviderId[];
const req = (id: ExternalProviderId) => (id === 'helius' ? { ...get(URLS[id]), method: 'POST' as const, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }) } : get(URLS[id]));

// ───────────── um adaptador por provedor ─────────────
test('cada provedor tem o seu adaptador independente, escolhido pelo host; host desconhecido passa direto', async () => {
  const { ext, tx } = providers((host, r) => (host === 'outro.test' ? { json: { direto: true } } : { json: OK_BODY[ALL.find((id) => ext.adapterFor(r.url.toString())?.id === id)!] }));
  assert.deepEqual(ALL.map((id) => ext.get(id)?.id), ALL);
  assert.equal(new Set(ALL.map((id) => ext.get(id))).size, ALL.length);
  for (const id of ALL) { assert.equal(ext.adapterFor(URLS[id])?.id, id); assert.equal((await ext.send(req(id))).status, 200); }
  assert.equal(ext.adapterFor('https://outro.test/x'), undefined);
  assert.equal((await ext.send(get('https://outro.test/x'))).body, '{"direto":true}');
  assert.equal(tx.calls.at(-1)!.headers['x-api-key'], undefined); // nenhuma chave vaza para host de terceiro
  for (const id of ALL) assert.equal(ext.get(id)!.status().counters.ok, 1, id);
});

test('autenticação: chave só em cabeçalho, só para o host do próprio provedor; nunca em URL, log ou estado', async () => {
  const { ext, tx, log } = providers((_h, r) => ({ json: OK_BODY[ext.adapterFor(r.url.toString())!.id as ExternalProviderId] }));
  for (const id of ALL) await ext.send(req(id));
  const by = (h: string) => tx.calls.find((c) => c.url.host === h)!;
  assert.equal(by('mainnet.helius-rpc.com').headers['X-Api-Key'], KEYS.helius);
  assert.equal(by('public-api.birdeye.so').headers['X-API-KEY'], KEYS.birdeye);
  assert.equal(by('public-api.birdeye.so').headers['x-chain'], 'solana');
  assert.ok(tx.calls.filter((c) => c.url.host === 'api.jup.ag').every((c) => c.headers['x-api-key'] === KEYS.jupiter));
  for (const h of ['api-v3.raydium.io', 'api.dexscreener.com']) assert.ok(!Object.values(by(h).headers).some((v) => SECRETS.includes(v)), h);
  const exposed = JSON.stringify([tx.calls.map((c) => c.url.toString()), log, ext.status(), ALL.map((id) => ext.get(id)!.recentLog())]);
  for (const s of SECRETS) assert.ok(!exposed.includes(s));
  assert.ok(log.every((e) => !e.path.includes('?')));
  assert.throws(() => new ExternalAdapter({ id: 'x', name: 'x', transport: tx, auth: { header: 'k', value: '' } }), /chave/);
});

test('sem chave: Helius e Birdeye não são ligados (e isso aparece); Jupiter funciona sem chave, com limite menor', async () => {
  const { ext, tx } = providers(() => ({ json: {} }), { keys: {} });
  assert.deepEqual([ext.has('helius'), ext.has('birdeye'), ext.has('jupiter-price'), ext.has('raydium')], [false, false, true, true]);
  assert.deepEqual(ext.status().notConfigured.map((x) => [x.id, x.reason]), [['helius', 'API_KEY_NOT_CONFIGURED'], ['birdeye', 'API_KEY_NOT_CONFIGURED']]);
  await ext.send(get(URLS['jupiter-price']));
  assert.equal(tx.calls[0]!.headers['x-api-key'], undefined);
  assert.equal(ext.get('jupiter-price')!.status().auth, 'none');
  assert.ok(ext.get('jupiter-price')!.status().limits.requestsPerSecond <= 0.5);
});

// ───────────── os cenários pedidos, por provedor ─────────────
for (const id of ALL) {
  test(`${id} — API disponível: responde, conta, registra log e serve do cache sem nova chamada`, async () => {
    const { ext, tx, log } = providers(() => ({ json: OK_BODY[id] }));
    const a = ext.get(id)!;
    assert.equal((await ext.send(req(id))).status, 200);
    await ext.send(req(id));
    const cached = id !== 'helius'; // leitura da rede não é guardada: o saldo tem de ser o do momento
    assert.equal(tx.calls.length, cached ? 1 : 2);
    assert.deepEqual([a.status().health, a.status().counters.cached], ['ok', cached ? 1 : 0]);
    assert.deepEqual(log.map((e) => e.outcome), cached ? ['ok', 'cached'] : ['ok', 'ok']);
    assert.ok(log.every((e) => e.provider === id && typeof e.ms === 'number' && e.at.endsWith('Z')));
  });

  test(`${id} — API indisponível: repete um número limitado de vezes, depois abre o disjuntor e para de chamar`, async () => {
    const { ext, tx, clock } = providers(() => ({ status: 503, json: {} }));
    const a = ext.get(id)!, tries = a.status().limits.retries + 1;
    assert.equal((await ext.send(req(id))).status, 503);
    assert.equal(tx.calls.length, tries);
    for (let i = 0; i < 8 && a.status().breaker !== 'open'; i++) await ext.send(req(id));
    assert.deepEqual([a.status().breaker, a.status().health], ['open', 'down']);
    const n = tx.calls.length;
    await rejects(ext.send(req(id)), 'upstream_unavailable');
    assert.equal(tx.calls.length, n); // disjuntor aberto: nenhuma chamada sai
    clock.advance(31_000);
    assert.equal(a.status().breaker, 'half-open');
  });

  test(`${id} — falha de rede/timeout: repete e devolve o erro; nunca serve resposta velha no lugar`, async () => {
    let up = true;
    const { ext, clock } = providers(() => { if (!up) throw new ChainIntelError('timeout', 'upstream timeout', { retriable: true }); return { json: OK_BODY[id] }; });
    await ext.send(req(id));
    up = false; clock.advance(10 * 60_000); // o cache venceu
    await rejects(ext.send(req(id)), 'timeout');
    assert.equal(ext.get(id)!.status().counters.unavailable, ext.get(id)!.status().limits.retries + 1);
  });

  test(`${id} — limite excedido (429): respeita Retry-After curto, não insiste com espera longa`, async () => {
    let n = 0;
    const short = providers(() => (++n === 1 ? { status: 429, json: {}, headers: { 'retry-after': '2' } } : { json: OK_BODY[id] }));
    const t0 = short.clock.now();
    assert.equal((await short.ext.send(req(id))).status, 200);
    assert.ok(short.clock.now() - t0 >= 2000);
    assert.deepEqual([short.ext.get(id)!.status().counters.rateLimited, short.ext.get(id)!.status().counters.retries], [1, 1]);

    const long = providers(() => ({ status: 429, json: {}, headers: { 'retry-after': '600' } }));
    assert.equal((await long.ext.send(req(id))).status, 429);
    assert.equal(long.tx.calls.length, 1);
    assert.deepEqual([long.ext.get(id)!.status().health, long.ext.get(id)!.status().breaker], ['rate_limited', 'closed']); // limite não é "fora do ar"
  });

  test(`${id} — dados incompletos/fora do formato: contados como inválidos e fora do cache`, async () => {
    const wrong: Record<ExternalProviderId, Reply> = { helius: { json: { result: 1 } }, raydium: { json: { data: {} } }, 'jupiter-tokens': { json: { erro: 1 } }, 'jupiter-price': { json: [] }, 'jupiter-swap': { text: '<html>' }, birdeye: { json: { data: {} } }, dexscreener: { text: 'oops' } };
    const { ext, tx, log } = providers(() => wrong[id]);
    await ext.send(req(id)); await ext.send(req(id));
    assert.equal(tx.calls.length, 2);
    assert.deepEqual([ext.get(id)!.status().counters.invalidData, ext.get(id)!.status().health], [2, 'degraded']);
    assert.ok(log.every((e) => e.outcome === 'invalid_json'));
  });
}

for (const id of ['helius', 'jupiter-price', 'jupiter-tokens', 'birdeye'] as const) {
  test(`${id} — chave inválida (401): não repete, para de chamar por um tempo e não afeta os outros provedores`, async () => {
    const { ext, tx, clock } = providers((_h, r) => (ext.adapterFor(r.url.toString())!.id === id ? { status: 401, json: { message: 'Unauthorized' } } : { json: OK_BODY.dexscreener }));
    assert.equal((await ext.send(req(id))).status, 401);
    assert.equal(tx.calls.length, 1);
    const e = await rejects(ext.send(req(id)), 'upstream_error');
    assert.equal((e.details as any).reason, 'auth_invalid');
    assert.equal(tx.calls.length, 1); // não insiste com a chave recusada
    assert.deepEqual([ext.get(id)!.status().health, ext.get(id)!.status().counters.authErrors], ['auth_invalid', 1]);
    assert.equal((await ext.send(get(URLS.dexscreener))).status, 200);
    assert.equal(ext.get('dexscreener')!.status().health, 'ok');
    clock.advance(11 * 60_000);
    assert.equal((await ext.send(req(id))).status, 401); // depois do intervalo, confere de novo
  });
}

// ───────────── limite de taxa, cota do plano ─────────────
test('limite de taxa local: as chamadas são espaçadas conforme o plano; Jupiter Token e Price dividem o mesmo balde', async () => {
  const { ext, clock } = providers(() => ({ json: {} }), { keys: {} });
  const t0 = clock.now();
  for (let i = 0; i < 4; i++) await ext.send(get(`${MARKET_ENDPOINTS.jupiterPrice}?ids=${i}`));
  const spent = clock.now() - t0;
  assert.ok(spent >= 4000, `4 chamadas a ≤0,5/s levam ≥ 4 s (levou ${spent} ms)`);
  // o balde é da organização: uma chamada à Token API logo depois também espera
  const t1 = clock.now();
  await ext.send(get(`${MARKET_ENDPOINTS.jupiterTokens}/search?query=a`));
  assert.ok(clock.now() - t1 >= 1500);
  // DexScreener tem o seu próprio balde: não espera nada
  const t2 = clock.now();
  await ext.send(get(URLS.dexscreener));
  assert.equal(clock.now() - t2, 0);
});

test('cota do plano: Birdeye gasta 3 CU por chamada e para sozinho ao esgotar; Helius cobra 10 por getProgramAccounts', async () => {
  const { ext, tx } = providers((h) => (h === 'public-api.birdeye.so' ? { json: { success: true, data: { value: 1 } } } : { json: { jsonrpc: '2.0', result: [], id: 1 } }), { overrides: { birdeye: { quota: { unit: 'cu', limit: 7, period: 'month', softPct: 80 }, cacheTtlMs: 0, rateLimit: { requestsPerSecond: 100, burst: 100, maxWaitMs: 1 } } } });
  await ext.send(get(URLS.birdeye)); await ext.send(get(URLS.birdeye));
  assert.equal(ext.get('birdeye')!.status().quota!.used, 6);
  const e = await rejects(ext.send(get(URLS.birdeye)), 'rate_limited');
  assert.equal((e.details as any).reason, 'quota_exhausted');
  assert.equal(tx.calls.length, 2); // a terceira não saiu: não gera cobrança
  assert.equal(ext.get('birdeye')!.status().health, 'rate_limited');
  assert.deepEqual([PROVIDER_FACTS.birdeye.plans[0]!.usdPerMonth, ext.get('helius')!.status().quota!.limit], [0, 1_000_000]);
  const rpc = (method: string) => ({ ...get(URLS.helius), method: 'POST' as const, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });
  await ext.send(rpc('getBalance')); await ext.send(rpc('getProgramAccounts'));
  assert.equal(ext.get('helius')!.status().quota!.used, 11);
});

// ───────────── fontes reais passando pelos adaptadores ─────────────
test('fontes de cotação pelos adaptadores: token que o provedor não cobre fica sem valor (nada é inventado)', async () => {
  const A = addr(), B = addr(), now = 1_700_000_000_000;
  const { ext } = providers((h, r) => {
    if (h === 'api.jup.ag') return { json: { [A]: { usdPrice: 57.2, liquidity: 10 } } };                  // B omitido: sem preço confiável
    if (h === 'api-v3.raydium.io') return { json: { success: true, data: { [A]: '57.3', [B]: null } } };  // null = Raydium não conhece
    if (h === 'api.dexscreener.com') return { json: [] };                                                 // nenhum par
    if (h === 'public-api.birdeye.so') return { json: { success: true, data: r.url.searchParams.get('address') === A ? { value: 57.25, updateUnixTime: 1_699_999_990 } : null } };
    return undefined;
  });
  const out = await Promise.all([new JupiterPriceSource({ transport: ext }), new RaydiumPriceSource({ transport: ext }), new DexScreenerPriceSource({ transport: ext }), new BirdeyePriceSource({ transport: ext, authByTransport: true })].map((s) => s.quote([A, B], now)));
  assert.deepEqual(out.map((m) => [...m.keys()]), [[A], [A], [], [A]]);
  assert.ok(out.every((m) => !m.has(B)));
  assert.deepEqual([out[0]!.get(A)!.source, out[1]!.get(A)!.source, out[3]!.get(A)!.source], ['jupiter', 'raydium', 'birdeye']); // origem registrada em cada cotação
});

test('pool não encontrada: Raydium e DexScreener respondem vazio e isso não é erro nem derruba o adaptador', async () => {
  const M = addr();
  const { ext } = providers((h) => (h === 'api-v3.raydium.io' ? { json: { id: 'x', success: true, data: { count: 0, data: [], hasNextPage: false } } } : h === 'api.dexscreener.com' ? { json: [] } : undefined));
  assert.deepEqual(await new RaydiumPoolSource({ transport: ext }).find(M), []);
  assert.deepEqual(await new DexScreenerPoolSource({ transport: ext }).find(M), []);
  assert.deepEqual([ext.get('raydium')!.status().health, ext.get('dexscreener')!.status().health], ['ok', 'ok']);
});

test('Jupiter Token API: ficha validada; mint desconhecido = known:false; entrada de outro mint ou sem decimais é recusada', async () => {
  const M = addr(), now = 1_700_000_000_000;
  const full = { id: M, name: 'Moeda', symbol: 'MDA', decimals: 6, isVerified: false, tags: ['community', 7], organicScoreLabel: 'low', holderCount: 377, usdPrice: 0.0028, liquidity: 1429.5, firstPool: { id: 'pool1' }, audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: 41.5 } };
  const src = (json: unknown) => new JupiterTokenSource({ transport: providers(() => ({ json })).ext });
  const ok = await src([{ id: addr(), name: 'homônimo', decimals: 6 }, full]).get(M, now);
  assert.deepEqual([ok.known, ok.symbol, ok.decimals, ok.isVerified, ok.tags, ok.holderCount, ok.usdPrice, ok.liquidityUsd, ok.firstPool, ok.audit!.topHoldersPercentage], [true, 'MDA', 6, false, ['community'], 377, '0.0028', '1429.5', 'pool1', 41.5]);
  assert.equal((await src([]).get(M, now)).known, false);
  assert.equal((await src([{ id: addr(), name: 'outro', decimals: 6 }]).get(M, now)).known, false); // busca por nome não vale como o mint
  await rejects(src([{ id: M, name: 'x' }]).get(M, now), 'data_inconsistent');
  await rejects(src({ error: 'x' }).get(M, now), 'upstream_error');
  await rejects(src([]).get('não é mint', now), 'invalid_input');
  const partial = await src([{ id: M, decimals: 9, holderCount: -1, usdPrice: 'abc', audit: { topHoldersPercentage: 900 } }]).get(M, now);
  assert.deepEqual([partial.known, partial.name, partial.holderCount, partial.usdPrice, partial.audit!.topHoldersPercentage], [true, null, null, null, null]); // campo inválido vira ausente
});

// ───────────── fallback no motor de preço ─────────────
function engine(h: (host: string, r: Req, ws: string, kt: string) => Reply, sourceIds = ['jupiter', 'raydium', 'dexscreener', 'birdeye']) {
  const r = rig();
  const tx = new FakeTransport((q) => h(q.url.host, q, r.WS, r.KT));
  const ext = new ExternalProviders({ transport: tx, clock: r.clock, keys: KEYS, random: () => 0, overrides: Object.fromEntries(ALL.map((id) => [id, { rateLimit: { requestsPerSecond: 1000, burst: 1000, maxWaitMs: 1 }, retry: { max: 0, baseMs: 1, maxMs: 1 } }])) });
  const mk: Record<string, () => any> = { jupiter: () => new JupiterPriceSource({ transport: ext }), raydium: () => new RaydiumPriceSource({ transport: ext }), dexscreener: () => new DexScreenerPriceSource({ transport: ext }), birdeye: () => new BirdeyePriceSource({ transport: ext, authByTransport: true }) };
  const e = new PriceEngine({ discovery: r.d, sources: sourceIds.map((id) => mk[id]!()), clock: r.clock, listing: new JupiterTokenSource({ transport: ext }) });
  /** Pool token/SOL: 0,08 SOL por token. */
  const pool = () => { const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 40_000_000_000n); r.leads.lead(p.id, [r.KT, r.WS]); return p; };
  return { ...r, tx, ext, e, pool };
}
/** Todos os provedores cotando SOL a `sol`; nenhum conhece o token do teste. */
const quoting = (sol: Partial<Record<'jupiter' | 'raydium' | 'dexscreener' | 'birdeye', number>>) => (h: string, r: Req, ws: string): Reply => {
  if (h === 'api.jup.ag' && r.path.startsWith('/tokens/')) return { json: [] };
  if (h === 'api.jup.ag') return { json: sol.jupiter ? { [ws]: { usdPrice: sol.jupiter } } : {} };
  if (h === 'api-v3.raydium.io') return { json: { success: true, data: sol.raydium ? { [ws]: String(sol.raydium) } : {} } };
  if (h === 'api.dexscreener.com') return { json: sol.dexscreener ? [{ chainId: 'solana', pairAddress: 'p', baseToken: { address: ws }, quoteToken: { address: 'q' }, priceUsd: String(sol.dexscreener), liquidity: { usd: 5e6 } }] : [] };
  if (h === 'public-api.birdeye.so') return { json: { success: true, data: r.url.searchParams.get('address') === ws && sol.birdeye ? { value: sol.birdeye, updateUnixTime: 1_700_000_000 } : null } };
  return undefined;
};

test('fallback: Birdeye fora do ar (ou com chave recusada) não derruba o preço; os outros provedores seguem e a causa fica registrada', async () => {
  for (const birdeye of [{ status: 503, json: {} }, { status: 401, json: { success: false, message: 'Unauthorized' } }, { status: 429, json: { success: false, message: 'Too many requests' }, headers: { 'retry-after': '900' } }] as Reply[]) {
    const base = quoting({ jupiter: 50, raydium: 50.1, dexscreener: 49.9 });
    const g = engine((h, r, ws) => (h === 'public-api.birdeye.so' ? birdeye : base(h, r, ws)));
    g.pool();
    const d = await g.e.report(g.KT) as any;
    assert.deepEqual([d.state, d.marketPrice.usd], ['PRICE_AVAILABLE', '4']);
    const by = Object.fromEntries(d.usdQuotes.sources.map((s: any) => [s.id, s]));
    assert.deepEqual([by.jupiter.state, by.raydium.state, by.dexscreener.state, by.birdeye.state], ['ok', 'ok', 'ok', 'error']);
    assert.match(by.birdeye.error, birdeye!.status === 401 ? /refused the API key/ : birdeye!.status === 429 ? /rate_limited/ : /upstream_unavailable/);
    assert.deepEqual(d.usdQuotes.assets[0].quotes.map((q: any) => q.source).sort(), ['dexscreener', 'jupiter', 'raydium']); // origem de cada cotação
    assert.ok(!JSON.stringify(d).includes(KEYS.birdeye));
  }
});

test('Jupiter sem preço para o ativo: nenhum valor é posto no lugar; os demais provedores respondem por si', async () => {
  const g = engine(quoting({ raydium: 50, dexscreener: 50 }));
  g.pool();
  const d = await g.e.report(g.KT) as any;
  const jup = d.usdQuotes.sources.find((s: any) => s.id === 'jupiter');
  assert.deepEqual([jup.state, jup.quoted], ['ok', 0]); // respondeu, mas sem preço: não é erro e não vira número
  assert.ok(!d.usdQuotes.assets[0].quotes.some((q: any) => q.source === 'jupiter'));
  assert.equal(d.marketPrice.usd, '4');
  // só a Jupiter ligada e ela sem preço: não há cotação em dólar → preço indisponível, nunca um palpite
  const solo = engine(quoting({}), ['jupiter']);
  solo.pool();
  const s = await solo.e.report(solo.KT) as any;
  assert.deepEqual([s.state, s.marketPrice], ['PRICE_UNAVAILABLE', null]);
});

test('preço divergente entre provedores: o preço fica em disputa e cada valor aparece com a sua origem', async () => {
  const g = engine(quoting({ jupiter: 50, raydium: 50, dexscreener: 50, birdeye: 58 }));
  g.pool();
  const d = await g.e.report(g.KT) as any;
  assert.equal(d.state, 'PRICE_DISPUTED');
  assert.ok(d.marketPrice.flags.some((f: any) => f.code === 'USD_QUOTE_SOURCES_DIVERGE'));
  assert.deepEqual(Object.fromEntries(d.usdQuotes.assets[0].quotes.map((q: any) => [q.source, q.usd])), { jupiter: '50', raydium: '50', dexscreener: '50', birdeye: '58' });
});

test('todos os provedores fora do ar: sem cotação em dólar não há preço; a ficha externa também falha sem derrubar o relatório', async () => {
  const g = engine(() => ({ status: 503, json: {} }));
  g.pool();
  const d = await g.e.report(g.KT) as any;
  assert.deepEqual([d.state, d.marketPrice], ['PRICE_UNAVAILABLE', null]);
  assert.ok(d.usdQuotes.sources.every((s: any) => s.state === 'error'));
  assert.deepEqual([d.externalListing.state, d.externalListing.source], ['error', 'jupiter-tokens']);
});

test('ficha externa (Jupiter Token API) entra no relatório como informação declarada, sem tocar no preço', async () => {
  const base = quoting({ jupiter: 50, raydium: 50 });
  const g = engine((h, r, ws, kt) => (h === 'api.jup.ag' && r.path.startsWith('/tokens/') ? { json: [{ id: kt, name: 'Moeda', symbol: 'MDA', decimals: 6, isVerified: true, usdPrice: 999, holderCount: 12 }] } : base(h, r, ws)));
  g.pool();
  const d = await g.e.report(g.KT) as any;
  assert.deepEqual([d.externalListing.state, d.externalListing.known, d.externalListing.isVerified, d.externalListing.usdPrice, d.externalListing.source], ['ok', true, true, '999', 'jupiter-tokens']);
  assert.equal(d.marketPrice.usd, '4'); // o "preço" que o provedor declara não entra no cálculo
  assert.equal(g.e.info().listingSource, 'jupiter-tokens');
  assert.deepEqual(d.attribution, ['Powered by Jupiter']); // crédito exigido pela licença da Jupiter
});

// ───────────── API ─────────────
test('API: /providers/external mostra saúde, limites, cota e planos de cada provedor, sem nenhuma chave', async () => {
  const { ext } = providers((_h, r) => ({ json: OK_BODY[ext.adapterFor(r.url.toString())!.id as ExternalProviderId] }));
  await ext.send(get(URLS.raydium));
  const svc = new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } });
  const app = new ScanApp({ service: svc, external: ext });
  const res = await app.handle({ method: 'GET', url: '/api/v1/providers/external', headers: {}, ip: '1.1.1.1' });
  const d = JSON.parse(res.body).data;
  assert.equal(res.status, 200);
  assert.deepEqual(d.providers.map((p: any) => p.id).sort(), [...ALL].sort());
  const ray = d.providers.find((p: any) => p.id === 'raydium'), bird = d.providers.find((p: any) => p.id === 'birdeye');
  assert.deepEqual([ray.health, ray.counters.ok, ray.auth, bird.auth, bird.quota.limit, bird.facts.plans[0].name], ['ok', 1, 'none', 'key-configured', 30_000, 'Standard']);
  assert.deepEqual(d.attribution, ['Powered by Jupiter']);
  for (const s of SECRETS) assert.ok(!res.body.includes(s));
  const off = await new ScanApp({ service: svc }).handle({ method: 'GET', url: '/api/v1/providers/external', headers: {}, ip: '1.1.1.1' });
  assert.equal(JSON.parse(off.body).error.code, 'not_configured');
});
