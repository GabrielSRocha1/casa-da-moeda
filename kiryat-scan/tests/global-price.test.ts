import test from 'node:test';
import assert from 'node:assert/strict';
import { GlobalPrice } from '../src/price/global-price.ts';
import { ScanApp } from '../src/scan/server.ts';
import { ScanService } from '../src/scan/service.ts';
import { findProgramAddress } from '../src/util/solana-pda.ts';
import { USDC_MINT } from '../src/pools/sources.ts';
import { PLATFORM, addr, pk, rig } from './pools-fixture.ts';
import { stub } from './scan-fixture.ts';

const PRICE = addr();
const pda = (seeds: (string | Buffer)[], program: string): string => findProgramAddress(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s)), program)!.address;

/** Cofre nos endereços derivados do mint, como o contrato cria. */
function setup(o: { supply?: bigint; locked?: bigint; reserve?: bigint; quote?: string; feeBps?: number; paused?: boolean; owner?: string; feed?: { locked?: bigint; slot?: number; status?: number; reason?: number; redemption?: bigint; owner?: string; mint?: string } | false; priceProgram?: boolean } = {}) {
  const r = rig();
  const supply = o.supply ?? 1_000_000_000n, locked = o.locked ?? 900_000_000n, reserve = o.reserve ?? 100_000_000n;
  const mint = r.chain.mint(6, supply), quote = o.quote ?? USDC_MINT;
  if (!r.chain.mints.has(quote)) r.chain.mint(6, 10n ** 15n, quote);
  const pool = pda(['mf_pool', pk(mint)], PLATFORM), tv = pda(['token_vault', pk(pool)], PLATFORM), qv = pda(['quote_vault', pk(pool)], PLATFORM);
  r.chain.tokens.set(tv, { mint, owner: pool, amount: locked });
  r.chain.tokens.set(qv, { mint: quote, owner: pool, amount: reserve });
  const d = Buffer.alloc(387);
  Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]).copy(d, 0);
  pk(mint).copy(d, 72); pk(quote).copy(d, 104); pk(tv).copy(d, 136); pk(qv).copy(d, 168);
  d[200] = 6; d[201] = 6; d.writeBigUInt64LE(1_000_000_000_000_000n, 218); d.writeUInt16LE(o.feeBps ?? 100, 290); d[335] = o.paused ? 1 : 0;
  r.chain.plain.set(pool, { owner: o.owner ?? PLATFORM, data: d });
  const feedAddr = pda(['feed', pk(mint)], PRICE);
  if (o.feed) {
    const f = Buffer.alloc(303), fl = o.feed.locked ?? locked;
    Buffer.from([189, 103, 252, 23, 152, 35, 243, 156]).copy(f, 0);
    pk(o.feed.mint ?? mint).copy(f, 8); f[168] = 6; f[169] = 6; f[170] = o.feed.status ?? 4; f[171] = o.feed.reason ?? 3; f[172] = 1; f[173] = 1;
    [supply, fl, fl, supply - fl, reserve, 10_000n, o.feed.redemption ?? 0n, BigInt(o.feed.slot ?? 8990), 1_797_000_000n, 1_796_000_000n, 1n, 300n].forEach((v, i) => f.writeBigUInt64LE(v, 174 + 8 * i));
    r.chain.plain.set(feedAddr, { owner: o.feed.owner ?? PRICE, data: f });
  }
  const tracked = [mint];
  const gp = new GlobalPrice({ read: (m, p) => r.d.read(m, p), vaultProgram: PLATFORM, tracked: () => tracked, ...(o.priceProgram === false ? {} : { priceProgram: PRICE }) });
  return { ...r, gp, mint, pool, tv, qv, feedAddr, tracked };
}

test('Global Price: cobertura de 100% com taxa de venda → sem valor de resgate (UNVERIFIED), tudo num pedido só', async () => {
  const s = setup();
  s.chain.calls.length = 0;
  const g = await s.gp.report(s.mint);
  assert.deepEqual(s.chain.calls, ['getMultipleAccounts']);
  assert.deepEqual({ ...g, accounts: undefined, notice: undefined }, {
    network: 'solana', mint: s.mint, source: 'kiryat-scan-onchain', hasVault: true, status: 'UNVERIFIED', statusReason: 'REDEMPTION_NOT_ONE_TO_ONE', decimals: 6,
    totalSupply: '1000.000000', lockedInPool: '900.000000', availableForSale: '900.000000', circulating: '100.000000', reserveAmount: '100.000000', reserveUsd: null, reserveAsset: 'USDC', coveragePercent: '100.00',
    redemptionValueUsd: null, sellFeeBps: 200, slot: 9000, accounts: undefined, feed: null, feedProgramConfigured: true, notice: undefined,
  });
  assert.deepEqual(g.accounts, { mint: s.mint, vault: s.pool, lockedTokens: s.tv, reserve: s.qv, reserveMint: USDC_MINT, vaultProgram: PLATFORM, feed: s.feedAddr });
});

test('Global Price: abaixo de 100% (sem arredondar para cima), zero circulante, reserva não oficial, cofre pausado', async () => {
  let g = await (async (s) => s.gp.report(s.mint))(setup({ reserve: 99_999_999n }));
  assert.deepEqual([g.status, g.statusReason, g.coveragePercent, g.redemptionValueUsd], ['UNDERCOVERED', 'COVERAGE_BELOW_100', '99.99', null]);
  g = await (async (s) => s.gp.report(s.mint))(setup({ locked: 1_000_000_000n, reserve: 0n }));
  assert.deepEqual([g.status, g.circulating, g.coveragePercent, g.redemptionValueUsd], ['NO_CIRCULATION', '0.000000', null, null]);
  g = await (async (s) => s.gp.report(s.mint))(setup({ quote: addr() }));
  assert.deepEqual([g.status, g.statusReason, g.reserveAmount, g.reserveUsd, g.coveragePercent, g.circulating], ['UNVERIFIED', 'RESERVE_NOT_OFFICIAL_USD', null, null, null, '100.000000']);
  g = await (async (s) => s.gp.report(s.mint))(setup({ paused: true }));
  assert.deepEqual([g.availableForSale, g.lockedInPool], ['0.000000', '900.000000']);
});

test('Global Price: conta falsa no lugar do cofre não é aceita', async () => {
  let s = setup({ owner: addr() });
  let g = await s.gp.report(s.mint);
  assert.deepEqual([g.hasVault, g.statusReason, g.circulating, g.reserveAmount, g.reserveUsd], [false, 'VAULT_WRONG_OWNER', null, null, null]);
  s = setup(); s.chain.tokens.get(s.qv)!.owner = addr(); // reserva controlada por outra conta
  assert.equal((await s.gp.report(s.mint)).statusReason, 'RESERVE_VAULT_INVALID');
  s = setup(); s.chain.tokens.get(s.tv)!.mint = s.KT; // conta de tokens de outro mint
  assert.equal((await s.gp.report(s.mint)).statusReason, 'TOKEN_VAULT_INVALID');
  s = setup(); pk(addr()).copy(s.chain.plain.get(s.pool)!.data, 168); // cofre apontando para outra conta de reserva
  assert.equal((await s.gp.report(s.mint)).statusReason, 'VAULT_ACCOUNTS_NOT_PDA');
  s = setup(); s.chain.plain.delete(s.pool);
  g = await s.gp.report(s.mint);
  assert.deepEqual([g.hasVault, g.statusReason, g.totalSupply, g.circulating], [false, 'NO_VAULT_FOR_THIS_MINT', '1000.000000', null]);
});

test('Global Price: feed on-chain ao lado da leitura — igual, divergente, vencido e falso', async () => {
  let s = setup({ feed: {} });
  let f = (await s.gp.report(s.mint)).feed!;
  assert.deepEqual([f.account, f.status, f.statusReason, f.circulating, f.reserveAmount, f.coveragePercent, f.redemptionValueUsd, f.slot, f.ageSlots, f.matchesScanReading], [s.feedAddr, 'UNVERIFIED', 'REDEMPTION_NOT_ONE_TO_ONE', '100.000000', '100.000000', '100.00', null, 8990, 10, true]);
  s = setup({ feed: { locked: 950_000_000n } }); // feed parado antes de uma venda
  assert.equal((await s.gp.report(s.mint)).feed!.matchesScanReading, false);
  s = setup({ feed: { slot: 8000, status: 1, reason: 0, redemption: 1_000_000n } });
  f = (await s.gp.report(s.mint)).feed!;
  assert.deepEqual([f.status, f.statusReason, f.redemptionValueUsd], ['STALE', 'DATA_OLDER_THAN_MAX_AGE', null]);
  s = setup({ feed: { status: 1, reason: 0, redemption: 1_000_000n } });
  assert.deepEqual([(await s.gp.report(s.mint)).feed!.status, (await s.gp.report(s.mint)).feed!.redemptionValueUsd], ['COVERED', '1.00']);
  assert.equal((await s.gp.report(s.mint)).status, 'UNVERIFIED'); // a leitura do Scan não herda o status do feed
  s = setup({ feed: { owner: addr() } }); // conta de outro programa no endereço do feed
  assert.equal((await s.gp.report(s.mint)).feed, null);
  s = setup({ feed: { mint: addr() } });
  assert.equal((await s.gp.report(s.mint)).feed, null);
  s = setup({ feed: {}, priceProgram: false }); // programa não configurado: a conta do feed nem é pedida
  const g = await s.gp.report(s.mint);
  assert.deepEqual([g.feed, g.feedProgramConfigured, g.accounts.feed], [null, false, null]);
});

test('Global Price: mint não acompanhado não gera consulta; RPC fora vira erro; rota da API', async () => {
  const s = setup();
  s.chain.calls.length = 0;
  await assert.rejects(s.gp.report(addr()), /TOKEN_NOT_TRACKED/);
  await assert.rejects(s.gp.report('abc'), /mint must be/);
  assert.equal(s.chain.calls.length, 0);

  const service = new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } });
  const app = new ScanApp({ service, globalPrice: s.gp, now: s.clock.now });
  const get = async (p: string, method = 'GET') => { const res = await app.handle({ method, url: '/api/v1' + p, headers: {}, ip: '1.1.1.1' }); return { res, body: res.body ? JSON.parse(res.body) : null }; };
  const ok = await get(`/tokens/${s.mint}/global-price`);
  assert.equal(ok.res.status, 200);
  assert.deepEqual([ok.body.data.status, ok.body.data.circulating, ok.body.data.coveragePercent, ok.body.data.redemptionValueUsd], ['UNVERIFIED', '100.000000', '100.00', null]);
  assert.equal((await get(`/tokens/${addr()}/global-price`)).res.status, 404);
  assert.equal((await get(`/tokens/${s.mint}/global-price`, 'POST')).res.status, 405);
  const off = new ScanApp({ service, now: s.clock.now });
  assert.equal(JSON.parse((await off.handle({ method: 'GET', url: `/api/v1/tokens/${s.mint}/global-price`, headers: {}, ip: '1.1.1.1' })).body!).error.code, 'not_configured');
  s.chain.down = true;
  const down = await get(`/tokens/${s.mint}/global-price?x=1`);
  assert.ok(down.res.status >= 500);
  assert.ok(!down.res.body!.includes('rpc-a.test'));
});

test('Global Price: reserva em dólar só pela cotação do ativo de reserva; sem cotação fica null', async () => {
  const s = setup();
  const build = (reserveUsd?: (m: string) => Promise<string | null>) => new GlobalPrice({ read: (m, p) => s.d.read(m, p), vaultProgram: PLATFORM, tracked: () => s.tracked, ...(reserveUsd ? { reserveUsd } : {}) });
  // USDC cotado a 0,9999: o saldo continua 100 USDC, o valor em dólar acompanha a cotação
  let g = await build(async () => '99.99').report(s.mint);
  assert.deepEqual([g.reserveAmount, g.reserveAsset, g.reserveUsd, g.coveragePercent], ['100.000000', 'USDC', '99.99', '100.00']);
  g = await build().report(s.mint);
  assert.deepEqual([g.reserveAmount, g.reserveUsd], ['100.000000', null]);
  g = await build(async () => null).report(s.mint);
  assert.equal(g.reserveUsd, null);
  g = await build(async () => { throw new Error('cotação fora do ar'); }).report(s.mint);
  assert.deepEqual([g.reserveAmount, g.reserveUsd, g.status], ['100.000000', null, 'UNVERIFIED']);
  g = await build(async () => 'NaN').report(s.mint);
  assert.equal(g.reserveUsd, null);
});
