import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { economics, percent } from '../src/engines/economics.js';
import { createOnchainEngine } from '../src/engines/onchain.js';
import { createDataService } from '../src/engines/data.js';
import { createUpstream } from '../src/sources/upstream.js';
import { createStore } from '../src/registry/store.js';
import { createRegistryService } from '../src/registry/service.js';
import { createApp } from '../src/api/server.js';
import { UPGRADEABLE_LOADER, decodeMintExtensions } from '../src/solana/layouts.js';
import { addressToBytes, maskAddress } from '../src/solana/keys.js';
import { PROGRAM, addr, fakeRpc, issuerPoolToken, mintAccount, tokenAccount, vaultToken } from './fixtures.js';

const E9 = 1_000_000_000n;
const put64 = (d, o, v) => { for (let i = 0; i < 8; i++) d[o + i] = Number((BigInt(v) >> BigInt(8 * i)) & 0xffn); };

test('contas do contrato: cofre na fase 1 usa o preço fixo e desconta 2% na venda', () => {
  // números reais do USDV na mainnet em 2026-12-28
  const e = economics({ path: 'vault', tokenDecimals: 6, initialPrice: 1_000_000n * E9, mintingCompleted: false, supply: 18_000_000_000_000_000_000n, locked: 17_999_999_999_998_040_000n, reserve: 1_960_000n });
  assert.equal(e.circulating, 1_960_000n); assert.equal(e.priceScaled, 1_000_000n * E9); assert.equal(e.priceBasis, 'fixed_issuance_price');
  assert.equal(e.netRedemptionScaled, 980_000n * E9); assert.equal(e.sellFeeBps, 200);
  assert.equal(e.requiredReserve, 1_960_000n); assert.equal(percent(e.coverageBps), '100.00'); assert.equal(e.buybackCapacity, 1_960_000n);
});

test('contas do contrato: cofre na fase 2 usa reserva ÷ circulante, arredondando para baixo', () => {
  const base = { path: 'vault', tokenDecimals: 6, initialPrice: 1_000_000n * E9, mintingCompleted: true, supply: 3_000_000n, locked: 0n };
  const e = economics({ ...base, reserve: 10_000_000n }); // 10 de reserva para 3 tokens
  assert.equal(e.priceScaled, (10_000_000n * 1_000_000n * E9) / 3_000_000n); // 3,333333333… cortado
  assert.equal(e.priceBasis, 'reserve_over_circulating');
  assert.equal(percent(e.coverageBps), '100.00', 'o arredondamento nunca mostra mais reserva necessária do que existe');
  // sem reserva ou sem circulante o contrato volta ao preço inicial
  assert.equal(economics({ ...base, reserve: 0n }).priceScaled, 1_000_000n * E9);
  assert.equal(economics({ ...base, locked: 3_000_000n, reserve: 5n }).coverageBps, null);
});

test('contas do contrato: cobertura abaixo de 100% aparece como é', () => {
  const e = economics({ path: 'vault', tokenDecimals: 6, initialPrice: 1_000_000n * E9, mintingCompleted: false, supply: 100_000_000n, locked: 0n, reserve: 37_500_000n });
  assert.equal(percent(e.coverageBps), '37.50'); assert.equal(e.buybackCapacity, 37_500_000n);
  assert.throws(() => economics({ path: 'vault', tokenDecimals: 6, initialPrice: 1n, supply: 1n, locked: 2n, reserve: 0n }), (x) => x.code === 'INCONSISTENT_STATE');
});

test('contas do contrato: emissor + pool usa a contabilidade do contrato e não cobra taxa na venda', () => {
  const e = economics({ path: 'issuer_pool', tokenDecimals: 6, initialPrice: 1_000_000n, supply: 0n, locked: 0n, reserve: 250_000_000n, circulatingAccounted: 100_000_000n, reserveAccounted: 250_000_000n });
  assert.equal(e.priceScaled, 2_500_000n * E9); assert.equal(e.netRedemptionScaled, e.priceScaled); assert.equal(e.sellFeeBps, 0);
  assert.equal(percent(e.coverageBps), '100.00');
  // alguém depositou direto na conta de reserva: o preço segue a contabilidade, a cobertura mostra o saldo real
  const donated = economics({ path: 'issuer_pool', tokenDecimals: 6, initialPrice: 1_000_000n, supply: 0n, locked: 0n, reserve: 300_000_000n, circulatingAccounted: 100_000_000n, reserveAccounted: 250_000_000n });
  assert.equal(donated.priceScaled, 2_500_000n * E9); assert.equal(percent(donated.coverageBps), '120.00');
  assert.equal(economics({ path: 'issuer_pool', tokenDecimals: 6, initialPrice: 7n, supply: 0n, locked: 0n, reserve: 0n, circulatingAccounted: 0n, reserveAccounted: 0n }).priceScaled, 7n * E9);
});

test('extensões Token-2022: lidas da lista do mint; mint clássico não tem; lista corrompida não é adivinhada', () => {
  assert.deepEqual(decodeMintExtensions(new Uint8Array(82)), []);
  const d = new Uint8Array(166 + 4 + 32 + 4 + 64 + 4);
  d[165] = 1;
  d[166] = 12; d[168] = 32; d.set(addressToBytes(addr('delegado')), 170);      // permanent_delegate
  d[202] = 14; d[204] = 64; d.set(addressToBytes(addr('hook')), 206 + 32);      // transfer_hook sem autoridade
  d[270] = 0xe7; d[271] = 0x03;                                                 // tipo desconhecido (999), tamanho 0
  const ext = decodeMintExtensions(d);
  assert.deepEqual(ext.map((e) => e.name), ['permanent_delegate', 'transfer_hook', 'unknown_999']);
  assert.equal(ext[0].delegate, addr('delegado')); assert.equal(ext[1].authority, null); assert.equal(ext[1].hookProgram, addr('hook'));
  const broken = d.slice(0, 190); assert.equal(decodeMintExtensions(broken), null);
  const notMint = d.slice(); notMint[165] = 2; assert.equal(decodeMintExtensions(notMint), null);
});

/** Registro pronto com um token e um relógio controlado. */
async function world(tokens, { ttlMs = 15_000, staleMs = 60_000 } = {}) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const clock = () => new Date(t);
  const accounts = Object.assign({}, ...tokens.map((x) => x.accounts));
  const rpc = fakeRpc(accounts), store = createStore({ clock });
  const registry = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', clock });
  await registry.cycle();
  const onchain = createOnchainEngine({ rpc, program: PROGRAM, ttlMs, staleMs, clock });
  return { rpc, store, registry, onchain, clock, accounts, advance: (ms) => { t += ms; } };
}

test('leitura da rede: guarda por pouco tempo, envelhece com aviso e depois some', async () => {
  const v = vaultToken('e1'), w = await world([v]);
  const rec = w.store.get(v.mint), before = w.rpc.state.calls;
  const a = await w.onchain.read(rec);
  assert.equal(a.state, 'ok'); assert.equal(a.snapshot.circulating, 100_000_000n); assert.equal(a.snapshot.reserve, 100_000_000n); assert.equal(a.snapshot.phase, 1);
  await w.onchain.read(rec); await w.onchain.read(rec);
  assert.equal(w.rpc.state.calls, before + 1, 'dentro da validade não há nova chamada de rede');
  w.rpc.state.fail = true; w.advance(20_000);
  const old = await w.onchain.read(rec);
  assert.equal(old.state, 'stale'); assert.equal(old.reason, 'RPC_UNAVAILABLE'); assert.equal(old.snapshot.reserve, 100_000_000n);
  w.advance(60_000);
  const gone = await w.onchain.read(rec);
  assert.equal(gone.state, 'unavailable'); assert.equal(gone.snapshot, null);
});

test('leitura da rede: estado incoerente não vira dado antigo, vira indisponível', async () => {
  const cases = {
    RESERVE_ACCOUNT_INVALID: (v, acc) => { acc[v.reserveVault] = tokenAccount({ mint: addr('outra'), authority: v.pool, amount: 9n }); },
    LOCKED_ACCOUNT_INVALID: (v, acc) => { acc[v.lockedTokenVault] = tokenAccount({ mint: v.mint, authority: addr('ladrão'), amount: 9n }); },
    POOL_ACCOUNT_INVALID: (v, acc) => { acc[v.pool] = { ...acc[v.pool], owner: addr('outro-programa') }; },
    POOL_STATE_CHANGED: (v, acc) => { const d = acc[v.pool].data.slice(); d.set(addressToBytes(addr('nova-reserva')), 168); acc[v.pool] = { ...acc[v.pool], data: d }; },
    MINT_ACCOUNT_INVALID: (v, acc) => { acc[v.mint] = mintAccount({ initialized: false }); },
    INCONSISTENT_STATE: (v, acc) => { acc[v.mint] = mintAccount({ supply: 1n }); },
  };
  for (const [code, edit] of Object.entries(cases)) {
    const v = vaultToken('e2:' + code), w = await world([v]);
    const rec = w.store.get(v.mint);
    assert.equal((await w.onchain.read(rec)).state, 'ok', code);
    edit(v, w.accounts); w.advance(20_000);
    const r = await w.onchain.read(rec);
    assert.equal(r.state, 'unavailable', code); assert.equal(r.reason, code); assert.equal(r.snapshot, null, code);
  }
});

test('leitura da rede: caminho emissor + pool compara a contabilidade do contrato com os saldos', async () => {
  const p = issuerPoolToken('e3'), w = await world([p]);
  const pool = w.accounts[p.pool].data;
  put64(pool, 178, 400_000_000n); put64(pool, 186, 400_000_000n); put64(pool, 194, 7n); // circulante, reserva e taxas contabilizados
  const s = (await w.onchain.read(w.store.get(p.mint))).snapshot;
  assert.equal(s.circulating, 400_000_000n); assert.equal(s.sellFeeBps, 0); assert.equal(s.buyFeeBps, 100);
  assert.equal(s.accounted.fees, 7n);
  assert.equal(s.supplyConsistent, false, 'supply 1000 ≠ estoque 1000 + circulante 400: a divergência é mostrada');
  assert.equal(s.coverageBps, 0n, 'a conta de reserva está vazia: cobertura zero, apesar da contabilidade');
});

test('programa: quem pode atualizar é lido da conta de dados do programa', async () => {
  const v = vaultToken('e4'), w = await world([v]);
  assert.equal((await w.onchain.programInfo()).state, 'unavailable');
  const dataAddr = addr('programdata'), authority = addr('upgrade');
  const prog = new Uint8Array(36); prog[0] = 2; prog.set(addressToBytes(dataAddr), 4);
  const pd = new Uint8Array(45); pd[0] = 3; put64(pd, 4, 123n); pd[12] = 1; pd.set(addressToBytes(authority), 13);
  w.accounts[PROGRAM] = { owner: UPGRADEABLE_LOADER, data: prog }; w.accounts[dataAddr] = { owner: UPGRADEABLE_LOADER, data: pd };
  assert.deepEqual(await w.onchain.programInfo(), { state: 'ok', upgradeable: true, upgradeAuthority: authority, lastDeploySlot: '123' });
  const frozen = createOnchainEngine({ rpc: w.rpc, program: PROGRAM });
  pd[12] = 0;
  assert.equal((await frozen.programInfo()).upgradeable, false);
});

test('fonte interna: só GET, guarda, envelhece, some; 404 é resposta; lixo e redirecionamento não passam', async () => {
  let t = 0, mode = 'ok';
  const seen = [];
  const up = createUpstream({
    name: 'scan', baseUrl: 'https://scan.exemplo.test', ttlMs: 10, staleMs: 100, clock: () => new Date(t),
    fetch: async (url, init) => {
      seen.push({ url: String(url), ...init });
      if (mode === 'down') throw new Error('rede');
      if (mode === 'html') return { status: 200, text: async () => '<html>' };
      if (mode === 'big') return { status: 200, text: async () => '"' + 'a'.repeat(3_000_000) + '"' };
      if (mode === '500') return { status: 500, text: async () => '{}' };
      if (mode === '404') return { status: 404, text: async () => '{"error":"x"}' };
      return { status: 200, text: async () => '{"data":{"v":"1"}}' };
    },
  });
  const a = await up.get('/api/v1/x');
  assert.equal(a.state, 'ok'); assert.deepEqual(a.body, { data: { v: '1' } });
  assert.equal(seen[0].method, 'GET'); assert.equal(seen[0].redirect, 'error'); assert.equal(seen[0].body, undefined); assert.equal(seen[0].url, 'https://scan.exemplo.test/api/v1/x');
  await up.get('/api/v1/x'); assert.equal(seen.length, 1, 'dentro da validade não repete a chamada');
  for (const bad of ['down', 'html', 'big', '500']) { mode = bad; t += 20; const r = await up.get('/api/v1/x'); assert.equal(r.state, 'stale', bad); assert.deepEqual(r.body, { data: { v: '1' } }); }
  t += 200; assert.equal((await up.get('/api/v1/x')).state, 'unavailable');
  mode = '404'; const nf = await up.get('/api/v1/y'); assert.equal(nf.state, 'ok'); assert.equal(nf.status, 404);
  assert.throws(() => createUpstream({ name: 'scan', baseUrl: 'http://scan.exemplo.test' }), /https/);
  assert.throws(() => createUpstream({ name: 'scan', baseUrl: 'https://u:p@scan.exemplo.test' }), /credenciais/);
});

/** API completa com Scan e Ident de mentira. `scanBody`/`identBody`: (rota) → corpo, ou null para "fora do ar". */
async function api(token, { scanBody = () => ({ data: {} }), identBody = () => ({}) } = {}) {
  const w = await world([token]);
  const source = (name, body) => createUpstream({
    name, baseUrl: `https://${name}.exemplo.test`, ttlMs: 0, staleMs: 0,
    fetch: async (url) => { const b = body(new URL(url).pathname); if (b === null) throw new Error('fora'); return { status: 200, text: async () => JSON.stringify(b) }; },
  });
  const data = createDataService({ onchain: w.onchain, scan: source('scan', scanBody), ident: source('ident', identBody) });
  const app = createApp({ data, store: w.store, registry: w.registry, rpc: w.rpc, cluster: 'mainnet-beta', program: PROGRAM, clock: w.clock });
  const server = app.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/v1/tokens/`;
  const call = async (path, init) => { const res = await fetch(base + path, init); return { res, body: await res.json() }; };
  return { ...w, call, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}
const IDENT_PRICE = { nominalValue: { value: '1', currency: 'USD', declaredAt: '2026-12-25T00:00:00Z' }, redemptionValue: { value: '0.98', currency: 'USD', conditions: 'Recompra com taxa de 2%.' } };

test('API de preço: valor declarado sai sempre com resgate, preço do contrato e cobertura', async () => {
  const v = vaultToken('p1');
  const s = await api(v, {
    identBody: (p) => (p.endsWith('/price') ? IDENT_PRICE : {}),
    scanBody: () => ({ data: { priceSource: 'onchain:vault-policy', priceReferenceUsd: '0.9998', marketPriceUsd: null, marketStatus: 'PRICE_UNAVAILABLE', statusReasons: ['POOL_NOT_FOUND'], reference: { method: 'm' } } }),
  });
  try {
    const { res, body } = await s.call(v.mint + '/price');
    assert.equal(res.status, 200);
    const d = body.data;
    assert.deepEqual([d.issuerReferencePrice.value, d.issuerReferencePrice.origin, d.issuerReferencePrice.type], ['1', 'declared', 'issuer_reference_price']);
    assert.deepEqual([d.netRedemptionValue.contract.value, d.netRedemptionValue.contract.sellFeeBps, d.netRedemptionValue.contract.origin], ['0.98', 200, 'computed']);
    assert.equal(d.netRedemptionValue.declared.value, '0.98');
    assert.deepEqual([d.vaultPrice.value, d.vaultPrice.unit, d.vaultPrice.origin, d.vaultPrice.usd.value], ['1', 'USDC', 'onchain', '0.9998']);
    assert.equal(d.coverage.percent, '100.00'); assert.equal(d.reserveAsset, 'USDC');
    assert.equal(d.marketPrice.value, null, 'sem pool conferido não há preço de mercado');
    assert.deepEqual(body.meta.unavailable.map((u) => u.field + ':' + u.reason), ['marketPrice:POOL_NOT_FOUND', 'backingRatioDeclared:NOT_DECLARED']);
    assert.deepEqual(body.meta.sources.map((x) => x.id + ':' + x.state).sort(), ['kiryat-ident:ok', 'kiryat-scan:ok', 'solana-rpc:ok']);
    assert.equal(body.token.emissionPath, 'vault'); assert.equal(body.meta.stale, false);
  } finally { await s.close(); }
});

test('API de preço: sem a rede nada é publicado, nem o valor declarado', async () => {
  const v = vaultToken('p2');
  const s = await api(v, { identBody: () => IDENT_PRICE });
  try {
    s.rpc.state.fail = true;
    const { res, body } = await s.call(v.mint + '/price');
    assert.equal(res.status, 503); assert.equal(body.error.code, 'ONCHAIN_UNAVAILABLE'); assert.equal(body.data, undefined);
    assert.doesNotMatch(JSON.stringify(body), /issuerReferencePrice|"1"/);
    for (const r of ['supply', 'circulation', 'reserves', 'liquidity', 'security', 'authorities']) assert.equal((await s.call(`${v.mint}/${r}`)).res.status, 503, r);
  } finally { await s.close(); }
});

test('API de preço: Ident e Scan fora do ar deixam os campos deles vazios, com o motivo', async () => {
  const v = vaultToken('p3');
  const s = await api(v, { identBody: () => null, scanBody: () => null });
  try {
    const { res, body } = await s.call(v.mint + '/price');
    assert.equal(res.status, 200);
    assert.equal(body.data.issuerReferencePrice.value, null, 'o serviço não assume 1,00 por conta própria');
    assert.equal(body.data.vaultPrice.value, '1'); assert.equal(body.data.vaultPrice.usd, null); assert.equal(body.data.netRedemptionValue.declared, null);
    assert.deepEqual(body.meta.unavailable.map((u) => u.reason), ['IDENT_UNAVAILABLE', 'SCAN_UNAVAILABLE', 'SCAN_UNAVAILABLE', 'NOT_DECLARED']);
    assert.ok(body.meta.sources.filter((x) => x.state === 'unavailable').length === 2);
  } finally { await s.close(); }
});

test('API: valor malformado vindo de outra fonte nunca é repassado', async () => {
  const v = vaultToken('p4');
  const junk = ['1e9', 5, '<script>', '1,5', '', null, { a: 1 }, '0x10', ' 1'];
  for (const bad of junk) {
    const s = await api(v, {
      identBody: () => ({ nominalValue: { value: bad, currency: 'USD' }, redemptionValue: { value: bad }, status: bad, report: bad }),
      scanBody: () => ({ data: { priceSource: 'onchain:vault-policy', priceReferenceUsd: bad, marketPriceUsd: bad, volume24hUsd: bad, reserveValueUsd: bad, poolLiquidityUsd: bad, supply: { raw: bad, components: { totalSupplyRaw: bad } } } }),
    });
    try {
      const label = JSON.stringify(bad);
      const p = (await s.call(v.mint + '/price')).body.data;
      assert.deepEqual([p.issuerReferencePrice.value, p.netRedemptionValue.declared, p.vaultPrice.usd, p.marketPrice.value], [null, null, null, null], label);
      assert.equal((await s.call(v.mint + '/volume')).body.data.volume24hUsd, null, label);
      assert.equal((await s.call(v.mint + '/reserves')).body.data.reserve.usd, null, label);
      assert.equal((await s.call(v.mint + '/supply')).body.data.crossCheck, null, label);
      assert.equal((await s.call(v.mint + '/liquidity')).body.data.trading.poolLiquidityUsd, null, label);
    } finally { await s.close(); }
  }
});

test('API de supply e reservas: números da rede, conferidos com o Scan', async () => {
  const v = vaultToken('p5');
  let scanCirc = '100000000';
  const s = await api(v, {
    scanBody: (p) => (p.endsWith('/supply') ? { data: { supply: { raw: scanCirc, components: { totalSupplyRaw: '1000000000' } } } } : { data: { reserveValueUsd: '100' } }),
    identBody: () => ({ status: 'no_published_report', message: 'Nenhum relatório.', report: null }),
  });
  try {
    const sup = (await s.call(v.mint + '/supply')).body.data;
    assert.deepEqual([sup.totalSupply.amount, sup.lockedInVault.amount, sup.circulating.amount, sup.supplyFixed], ['1000', '900', '100', true]);
    assert.equal(sup.crossCheck.matches, true);
    scanCirc = '99'; assert.equal((await s.call(v.mint + '/supply')).body.data.crossCheck.matches, false, 'divergência com o Scan aparece, não é escondida');
    assert.deepEqual(Object.keys((await s.call(v.mint + '/circulation')).body.data), ['circulating', 'decimals', 'limitations']);
    const r = (await s.call(v.mint + '/reserves')).body.data;
    assert.deepEqual([r.reserve.amount, r.reserve.asset, r.reserve.origin, r.reserve.usd.value, r.reserve.account], ['100', 'USDC', 'onchain', '100', v.reserveVault]);
    assert.deepEqual([r.proofOfReserves.status, r.proofOfReserves.published], ['no_published_report', false]);
    const por = (await s.call(v.mint + '/proof-of-reserves')).body.data;
    assert.deepEqual([por.status, por.report], ['no_published_report', null]);
    // reserva cai pela metade na rede: a cobertura acompanha na leitura seguinte
    s.accounts[v.reserveVault] = tokenAccount({ mint: s.store.get(v.mint).contracts.reserveMint, authority: v.pool, amount: 50_000_000n });
    s.advance(20_000);
    const low = (await s.call(v.mint + '/reserves')).body.data;
    assert.deepEqual([low.reserve.amount, low.coverage.percent, low.coverage.required.amount], ['50', '50.00', '100']);
    assert.equal((await s.call(v.mint + '/liquidity')).body.data.issuance.sellBack.capacityTokens.amount, '50');
  } finally { await s.close(); }
});

test('API de mercado: volume, transações e atividade só com dado observado', async () => {
  const v = vaultToken('p6');
  let live = false;
  const s = await api(v, {
    scanBody: (p) => {
      if (p.endsWith('/transactions')) return { data: live ? { available: true, items: [{ signature: 's1' }] } : { available: false, reason: 'TOKEN_NOT_INDEXED', items: null } };
      if (p.endsWith('/pools')) return { data: { status: 'POOL_NOT_FOUND', pools: [], rejected: [] } };
      return { data: live ? { marketStatus: 'PRICE_AVAILABLE', marketPriceUsd: '1.01', volume24hUsd: '2500.5', poolLiquidityUsd: '9000' } : { marketStatus: 'PRICE_UNAVAILABLE', marketPriceUsd: null, volume24hUsd: null, statusReasons: ['POOL_NOT_FOUND'], provenance: { volume24h: { reason: 'NO_VOLUME_REPORTED_BY_ANY_SOURCE' } } } };
    },
  });
  try {
    const vol = await s.call(v.mint + '/volume');
    assert.equal(vol.body.data.volume24hUsd, null); assert.deepEqual(vol.body.meta.unavailable, [{ field: 'volume24hUsd', reason: 'NO_VOLUME_REPORTED_BY_ANY_SOURCE' }]);
    const tx = await s.call(v.mint + '/transactions');
    assert.deepEqual([tx.body.data.available, tx.body.data.items], [false, null]); assert.equal(tx.body.meta.unavailable[0].reason, 'TOKEN_NOT_INDEXED');
    assert.deepEqual((await s.call(v.mint + '/market-activity')).body.meta.unavailable.map((u) => u.field), ['marketPriceUsd', 'volume24hUsd', 'trades']);
    const pools = (await s.call(v.mint + '/pools')).body.data;
    assert.equal(pools.issuance[0].pool, v.pool); assert.equal(pools.trading.status, 'POOL_NOT_FOUND');
    live = true;
    assert.deepEqual([(await s.call(v.mint + '/volume')).body.data.volume24hUsd, (await s.call(v.mint + '/transactions')).body.data.items.length], ['2500.5', 1]);
    const act = (await s.call(v.mint + '/market-activity')).body;
    assert.deepEqual([act.data.marketPriceUsd, act.data.volume24hUsd, act.data.trades.available, act.meta.unavailable.length], ['1.01', '2500.5', true, 0]);
  } finally { await s.close(); }
});

test('API de segurança: autoridades e regras como estão na rede, nos dois caminhos', async () => {
  const v = vaultToken('p7');
  const s = await api(v);
  try {
    s.accounts[v.mint] = mintAccount({ mintAuthority: addr('emite'), freezeAuthority: addr('congela') });
    const sec = (await s.call(v.mint + '/security')).body;
    assert.deepEqual([sec.data.token.supplyFixed, sec.data.token.canFreezeAccounts, sec.data.authorities.mint, sec.data.authorities.freeze], [false, true, addr('emite'), addr('congela')]);
    assert.deepEqual([sec.data.rules.buyFeeBps, sec.data.rules.sellFeeBps, sec.data.rules.sellPausable], [200, 200, false]);
    assert.equal(sec.data.contract.upgradeable, null, 'sem ler a conta do programa não se afirma nada sobre atualização');
    assert.ok(sec.meta.unavailable.some((u) => u.field === 'contract.upgradeable'));
    assert.equal(sec.data.score, undefined, 'não há nota de risco');
    const au = (await s.call(v.mint + '/authorities')).body.data;
    assert.deepEqual([au.mint, au.pool, au.programUpgradeable], [addr('emite'), { hasAdmin: true, admin: maskAddress(addr('vault-authority')), adminTransferPending: false }, null]);
  } finally { await s.close(); }
  const p = issuerPoolToken('p8'), s2 = await api(p);
  try {
    const sec = (await s2.call(p.mint + '/security')).body.data;
    assert.deepEqual(sec.authorities.pool, { hasPauseAuthority: true, pauseAuthority: maskAddress(addr('pause-authority')), hasFeeAuthority: true, feeAuthority: maskAddress(addr('fee-authority')), feeAuthorityTransferPending: false });
    assert.deepEqual([sec.token.standard, sec.rules.buyFeeBps, sec.rules.sellFeeBps, sec.authorities.pool.pause], ['token-2022', 100, 0, undefined]);
    const liq = (await s2.call(p.mint + '/liquidity')).body.data.issuance;
    assert.deepEqual([liq.model, liq.buy.feeBps, liq.sellBack.feeBps], ['issuer_pool', 100, 0]);
  } finally { await s2.close(); }
});

test('API de dados: mint desconhecido não gera chamada de rede; escrita é recusada', async () => {
  const v = vaultToken('p9');
  const s = await api(v);
  try {
    const before = s.rpc.state.calls;
    for (const r of ['price', 'supply', 'reserves', 'security']) assert.equal((await s.call(`${addr('desconhecido')}/${r}`)).res.status, 404, r);
    assert.equal((await s.call('nao-e-mint/price')).res.status, 400);
    assert.equal(s.rpc.state.calls, before, 'nenhuma leitura de rede para token fora do registro');
    assert.equal((await s.call(v.mint + '/inexistente')).res.status, 404);
    assert.equal((await s.call(v.mint + '/constructor')).res.status, 404);
    for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await s.call(v.mint + '/price', { method })).res.status, 405, method);
  } finally { await s.close(); }
});

test('API: carteira administradora só aparece mascarada (6 caracteres do meio); o endereço completo em nenhuma rota', async () => {
  const dataAddr = addr('programdata-oculto'), upgrade = addr('carteira-de-atualizacao');
  for (const tok of [vaultToken('h1'), issuerPoolToken('h2')]) {
    const s = await api(tok);
    try {
      const prog = new Uint8Array(36); prog[0] = 2; prog.set(addressToBytes(dataAddr), 4);
      const pd = new Uint8Array(45); pd[0] = 3; pd[12] = 1; pd.set(addressToBytes(upgrade), 13);
      s.accounts[PROGRAM] = { owner: UPGRADEABLE_LOADER, data: prog }; s.accounts[dataAddr] = { owner: UPGRADEABLE_LOADER, data: pd };
      const hidden = [upgrade, addr('vault-authority'), addr('pause-authority'), addr('fee-authority')];
      const base = (p) => fetch(`http://127.0.0.1:${s.port}${p}`).then((r) => r.text());
      const texts = [];
      for (const r of ['', '/contracts', '/price', '/supply', '/circulation', '/reserves', '/proof-of-reserves', '/liquidity', '/pools', '/volume', '/transactions', '/market-activity', '/security', '/authorities']) texts.push(await base(`/v1/tokens/${tok.mint}${r}`));
      for (const p of ['/v1/tokens', '/v1/registry', '/v1/registry.csv', '/v1/system/status']) texts.push(await base(p));
      for (const h of hidden) assert.ok(texts.every((t) => !t.includes(h)), 'endereço administrador vazou');
      const sec = (await s.call(tok.mint + '/security')).body.data;
      assert.equal(sec.contract.upgradeable, true, 'o fato de o programa ser atualizável continua publicado');
      assert.equal(sec.contract.upgradeAuthority, maskAddress(upgrade));
      assert.match(sec.contract.upgradeAuthority, /^\*\*\*[1-9A-HJ-NP-Za-km-z]{6}\*\*\*$/);
      assert.ok(!upgrade.startsWith(sec.contract.upgradeAuthority.slice(3, 9)) && !upgrade.endsWith(sec.contract.upgradeAuthority.slice(3, 9)), 'nem o começo nem o fim');
      assert.equal(Object.values(sec.authorities.pool).some((v) => v === true), true);
      assert.equal((await s.call(tok.mint + '/authorities')).body.data.programUpgradeable, true);
    } finally { await s.close(); }
  }
});
