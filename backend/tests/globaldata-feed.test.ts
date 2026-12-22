import { readFileSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { deriveAddresses, type RawAccount } from '../src/modules/globaldata/core.js';
import {
  CONFIG_DISCRIMINATOR, FEED_DISCRIMINATOR, FEED_SIZE, INSTRUCTION_DISCRIMINATORS, KIRYAT_PRICE_DEVNET, PROGRAM_ERRORS, configAddress, decodeConfig, decodeFeed, effectiveFeedStatus, feedAddress,
  initializeConfigInstruction, isFeedStale, programErrorName, registerMintInstruction, updateInstruction,
} from '../src/modules/globaldata/feed.js';
import { PriceFeedService, type FeedChain } from '../src/modules/globaldata/price-feed.js';
import { createLogger } from '../src/shared/logger.js';
import { PROGRAM, USDC, chain, key } from './globaldata-fixtures.js';
import { buildTestApp } from './helpers.js';

const PRICE = KIRYAT_PRICE_DEVNET;
const idl = JSON.parse(readFileSync(new URL('../../kiryat-price/idl/kiryat_price.json', import.meta.url), 'utf8')) as {
  address: string; instructions: { name: string; discriminator: number[]; accounts: { name: string; writable?: boolean; signer?: boolean }[] }[]; accounts: { name: string; discriminator: number[] }[]; errors: { code: number; name: string }[];
};
const real = JSON.parse(readFileSync(new URL('./globaldata-feed-devnet.json', import.meta.url), 'utf8')) as { mint: string; feedAddress: string; feed: string; config: string };
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

/** Monta os bytes de um PriceFeed no layout do programa. */
function feedAccount(mint: string, f: { status?: number; reason?: number; active?: boolean; hasCoverage?: boolean; total?: bigint; locked?: bigint; reserve?: bigint; coverage?: bigint; redemption?: bigint; slot?: number; maxAge?: number; reserveMint?: string } = {}, owner = PRICE): RawAccount {
  const a = deriveAddresses(PROGRAM, mint), d = Buffer.alloc(FEED_SIZE);
  Buffer.from(FEED_DISCRIMINATOR).copy(d, 0);
  [mint, a.pool, a.tokenVault, a.quoteVault, f.reserveMint ?? USDC].forEach((k, i) => new PublicKey(k).toBuffer().copy(d, 8 + 32 * i));
  d[168] = 6; d[169] = 6; d[170] = f.status ?? 4; d[171] = f.reason ?? 3; d[172] = f.active === false ? 0 : 1; d[173] = f.hasCoverage === false ? 0 : 1;
  const total = f.total ?? 1_000_000_000n, locked = f.locked ?? 900_000_000n;
  [total, locked, locked, total - locked, f.reserve ?? 100_000_000n, f.coverage ?? 10_000n, f.redemption ?? 0n, BigInt(f.slot ?? 100), 1_797_000_000n, 1_796_000_000n, 3n, BigInt(f.maxAge ?? 300)].forEach((v, i) => u64(v).copy(d, 174 + 8 * i));
  return { owner, data: d };
}

describe('kiryat_price — leitura da PDA', () => {
  it('discriminadores, ordem das contas e erros batem com o IDL do programa', () => {
    expect(idl.address).toBe(PRICE);
    for (const ix of idl.instructions) expect(INSTRUCTION_DISCRIMINATORS[ix.name], ix.name).toEqual(ix.discriminator);
    expect(Object.keys(INSTRUCTION_DISCRIMINATORS).sort()).toEqual(idl.instructions.map((i) => i.name).sort());
    expect(idl.accounts.find((a) => a.name === 'PriceFeed')!.discriminator).toEqual(FEED_DISCRIMINATOR);
    expect(idl.accounts.find((a) => a.name === 'Config')!.discriminator).toEqual(CONFIG_DISCRIMINATOR);
    expect(idl.errors.map((e) => e.name)).toEqual([...PROGRAM_ERRORS]);
    expect(idl.errors[0]!.code).toBe(6000);
    const mint = key(), payer = key(), v = { mint, ...(({ pool, tokenVault, quoteVault }) => ({ pool, tokenVault, quoteVault }))(deriveAddresses(PROGRAM, mint)) };
    const shape = (name: string) => idl.instructions.find((i) => i.name === name)!.accounts.map((a) => [!!a.signer, !!a.writable]);
    expect(updateInstruction(PRICE, payer, v).keys.map((k) => [k.isSigner, k.isWritable])).toEqual(shape('update'));
    expect(registerMintInstruction(PRICE, payer, v).keys.map((k) => [k.isSigner, k.isWritable])).toEqual(shape('register_mint'));
    expect(initializeConfigInstruction(PRICE, payer, { authority: payer, vaultProgram: PROGRAM, usdMints: [USDC], maxAgeSlots: 300 }).keys.map((k) => [k.isSigner, k.isWritable])).toEqual(shape('initialize_config'));
    expect(updateInstruction(PRICE, payer, v).keys[2]!.pubkey.toBase58()).toBe(feedAddress(PRICE, mint));
    expect(updateInstruction(PRICE, payer, v).data.length).toBe(8); // nenhum número viaja na instrução
  });

  it('decodifica uma conta REAL capturada da devnet em 2026-12-22', () => {
    const f = decodeFeed(PRICE, real.feedAddress, { owner: PRICE, data: Buffer.from(real.feed, 'base64') })!;
    expect(f).toMatchObject({ mint: real.mint, status: 'UNVERIFIED', statusReason: 'RESERVE_NOT_OFFICIAL_USD', active: true, tokenDecimals: 6, coverageBps: null, redemptionValueUsdMicros: null, maxAgeSlots: 300 });
    expect([f.totalSupply, f.circulating, f.reserveUsd]).toEqual([1_000_000_000_000n, 48_000_000_000n, 0n]);
    expect(f.totalSupply - f.lockedInPool).toBe(f.circulating);
    expect(f.pool).toBe(deriveAddresses(PROGRAM, real.mint).pool);
    expect(f.slot).toBeGreaterThan(535_000_000);
    const c = decodeConfig(PRICE, { owner: PRICE, data: Buffer.from(real.config, 'base64') })!;
    expect(c).toMatchObject({ address: configAddress(PRICE), vaultProgram: PROGRAM, usdMints: [USDC], maxAgeSlots: 300, openUpdates: true, pendingAuthority: null, feedCount: 7n });
  });

  it('conta falsa não é aceita como feed', () => {
    const mint = key(), addr = feedAddress(PRICE, mint), good = feedAccount(mint);
    expect(decodeFeed(PRICE, addr, good)).not.toBeNull();
    expect(decodeFeed(PRICE, addr, feedAccount(mint, {}, key()))).toBeNull(); // outro programa dono
    expect(decodeFeed(PRICE, addr, feedAccount(key()))).toBeNull(); // dados de outro mint neste endereço
    expect(decodeFeed(PRICE, key(), good)).toBeNull(); // endereço que não é a PDA
    expect(decodeFeed(PRICE, addr, { owner: PRICE, data: good.data.subarray(0, 200) })).toBeNull();
    expect(decodeFeed(PRICE, addr, { owner: PRICE, data: Buffer.concat([Buffer.alloc(8), good.data.subarray(8)]) })).toBeNull();
    expect(decodeFeed(PRICE, addr, null)).toBeNull();
    expect(decodeConfig(PRICE, good)).toBeNull();
  });

  it('valor de resgate só vale com status COVERED', () => {
    const mint = key(), addr = feedAddress(PRICE, mint);
    expect(decodeFeed(PRICE, addr, feedAccount(mint, { status: 1, reason: 0, redemption: 1_000_000n }))!.redemptionValueUsdMicros).toBe(1_000_000n);
    for (const status of [0, 2, 3, 4]) expect(decodeFeed(PRICE, addr, feedAccount(mint, { status, redemption: 1_000_000n }))!.redemptionValueUsdMicros).toBeNull();
    expect(decodeFeed(PRICE, addr, feedAccount(mint, { status: 1, redemption: 0n }))!.redemptionValueUsdMicros).toBeNull();
    expect(decodeFeed(PRICE, addr, feedAccount(mint, { hasCoverage: false }))!.coverageBps).toBeNull();
  });

  it('dado vencido: passou da idade máxima do próprio feed', () => {
    const mint = key(), f = decodeFeed(PRICE, feedAddress(PRICE, mint), feedAccount(mint, { slot: 1000, maxAge: 300, status: 1, reason: 0, redemption: 1_000_000n }))!;
    expect(isFeedStale(f, 1300)).toBe(false);
    expect(isFeedStale(f, 1301)).toBe(true);
    expect(effectiveFeedStatus(f, 1300)).toBe('COVERED');
    expect(effectiveFeedStatus(f, 1301)).toBe('STALE');
  });

  it('nome do erro do programa a partir do log', () => {
    expect(programErrorName('failed: custom program error: 0x1770')).toBe('Unauthorized');
    expect(programErrorName('custom program error: 0x177d')).toBe('AccountMismatch');
    expect(programErrorName('{"InstructionError":[0,{"Custom":6005}]}')).toBe('AddressNotDerived');
    expect(programErrorName('outra coisa')).toBeNull();
  });

  it('feed.ts do SDK é cópia idêntica do servidor', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(read('../../sdk/kiryat-global-data/src/feed.ts')).toBe(read('../src/modules/globaldata/feed.ts'));
  });
});

// ───────────────────────── indexador / atualizador ─────────────────────────
class FakeFeedChain implements FeedChain {
  slot = 1000; down = false; sent: string[] = []; payer?: string; send?: FeedChain['send'];
  readonly accounts = new Map<string, RawAccount>();
  constructor(updater = true) {
    if (updater) { this.payer = key(); this.send = async (ix) => { this.sent.push(ix.keys[3]!.pubkey.toBase58()); return `sig${this.sent.length}`; }; }
  }
  /** Coloca um cofre (e, se pedido, o feed) na "rede". */
  put(mint: string, vault: Parameters<typeof chain>[1] = {}, feed?: Parameters<typeof feedAccount>[1] | null) {
    const a = deriveAddresses(PROGRAM, mint), r = chain(mint, vault);
    this.accounts.set(a.mint, r.mint!); this.accounts.set(a.pool, r.pool!); this.accounts.set(a.tokenVault, r.tokenVault!); this.accounts.set(a.quoteVault, r.quoteVault!);
    if (feed === null) this.accounts.delete(feedAddress(PRICE, mint)); else if (feed) this.accounts.set(feedAddress(PRICE, mint), feedAccount(mint, feed));
  }
  async read(addresses: string[]) { if (this.down) throw new Error('rpc fora https://rpc-secreto.example'); return { slot: this.slot, accounts: addresses.map((a) => this.accounts.get(a) ?? null) }; }
}
const service = (c: FeedChain, time = { now: 0 }) => new PriceFeedService(createLogger('silent'), { priceProgram: PRICE, vaultProgram: PROGRAM, cluster: 'devnet', chain: c, cacheMs: 0, clock: () => time.now });

describe('kiryat_price — indexador e atualizador', () => {
  it('mostra o feed e diz se ele bate com o cofre no mesmo slot', async () => {
    const c = new FakeFeedChain(), mint = key();
    c.put(mint, {}, { slot: 990 });
    const v = await service(c).view(mint);
    expect(v).toMatchObject({ registered: true, status: 'UNVERIFIED', statusReason: 'REDEMPTION_NOT_ONE_TO_ONE', totalSupply: '1000.000000', circulating: '100.000000', reserveUsd: '100.000000', coveragePercent: '100.00', redemptionValueUsd: null, slot: 990, ageSlots: 10, stale: false, inSyncWithVault: true, checkedAtSlot: 1000, feedAccount: feedAddress(PRICE, mint) });
    // houve uma compra depois da última atualização: o feed ficou para trás
    c.put(mint, { locked: 800_000_000n, reserve: 200_000_000n });
    expect((await service(c).view(mint)).inSyncWithVault).toBe(false);
    // a reserva foi drenada a zero: também é divergência
    c.put(mint, { reserve: 0n });
    expect((await service(c).view(mint)).inSyncWithVault).toBe(false);
  });

  it('mint sem feed registrado, feed vencido e feed COVERED', async () => {
    const c = new FakeFeedChain(), mint = key();
    c.put(mint);
    expect(await service(c).view(mint)).toMatchObject({ registered: false, status: null, totalSupply: null, redemptionValueUsd: null, inSyncWithVault: null });
    c.put(mint, {}, { slot: 600, maxAge: 300, status: 1, reason: 0, redemption: 1_000_000n });
    expect(await service(c).view(mint)).toMatchObject({ status: 'STALE', statusReason: 'DATA_OLDER_THAN_MAX_AGE', stale: true, redemptionValueUsd: null, ageSlots: 400 });
    c.put(mint, {}, { slot: 900, maxAge: 300, status: 1, reason: 0, redemption: 1_000_000n });
    expect(await service(c).view(mint)).toMatchObject({ status: 'COVERED', redemptionValueUsd: '1.00', stale: false });
    c.put(mint, {}, { slot: 990, status: 0, reason: 6, active: false, hasCoverage: false });
    expect(await service(c).view(mint)).toMatchObject({ status: 'UNAVAILABLE', statusReason: 'FEED_INACTIVE', totalSupply: null, coveragePercent: null, inSyncWithVault: null });
  });

  it('atualiza quando o cofre mudou ou o feed passou de metade da validade; senão não gasta taxa', async () => {
    const c = new FakeFeedChain(), time = { now: 0 }, s = service(c, time);
    const inSync = key(), changed = key(), aging = key(), missing = key(), inactive = key();
    c.put(inSync, {}, { slot: 990 });
    c.put(changed, { locked: 850_000_000n }, { slot: 990 });
    c.put(aging, {}, { slot: 840, maxAge: 300 }); // idade 160 > 150
    c.put(missing);
    c.put(inactive, {}, { slot: 990, status: 0, active: false });
    const r = await s.tick([inSync, changed, aging, missing, inactive]);
    expect(r.map((x) => x.action)).toEqual(['in_sync', 'updated', 'updated', 'not_registered', 'inactive']);
    expect(c.sent).toEqual([changed, aging]);
    // logo em seguida não reenvia (a transação anterior ainda está sendo finalizada)
    expect((await s.tick([changed])).map((x) => x.action)).toEqual(['waiting']);
    time.now += 31_000;
    expect((await s.tick([changed])).map((x) => x.action)).toEqual(['updated']);
  });

  it('sem carteira de taxa não envia nada; RPC fora vira erro sem derrubar o ciclo', async () => {
    const c = new FakeFeedChain(false), mint = key();
    c.put(mint, { locked: 1n }, { slot: 990 });
    const s = service(c);
    expect(s.canUpdate).toBe(false);
    expect((await s.tick([mint])).map((x) => x.action)).toEqual(['no_updater']);
    c.down = true;
    expect((await s.tick([mint, key()])).map((x) => x.action)).toEqual(['error', 'error']);
  });
});

describe('GET /v1/tokens/{mint}/feed', () => {
  const env = (mint: string, extra: Record<string, unknown> = {}) => ({ GLOBAL_DATA_ENABLED: 'true', GLOBAL_DATA_MINTS: mint, FACTORY_CLUSTER: 'devnet', FACTORY_PROGRAM_ID: PROGRAM, ...extra });
  const source = (mint: string) => ({ read: async () => chain(mint) });

  it('404 quando o programa não está configurado', async () => {
    const mint = key(), t = await buildTestApp(env(mint), { globalData: { source: source(mint), rateLimit: false } });
    const r = await request(t.app).get(`/v1/tokens/${mint}/feed`);
    expect([r.status, r.body.code]).toEqual([404, 'FEED_NOT_CONFIGURED']);
    expect(t.globalData!.priceFeed).toBeNull();
    await t.close();
  });

  it('devolve o feed on-chain; 503 sem vazar o RPC quando a rede cai', async () => {
    const mint = key(), c = new FakeFeedChain();
    c.put(mint, {}, { slot: 995 });
    const t = await buildTestApp(env(mint, { KIRYAT_PRICE_PROGRAM_ID: PRICE }), { globalData: { source: source(mint), feedChain: c, rateLimit: false } });
    const r = await request(t.app).get(`/v1/tokens/${mint}/feed`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mint, program: PRICE, registered: true, status: 'UNVERIFIED', circulating: '100.000000', coveragePercent: '100.00', redemptionValueUsd: null, inSyncWithVault: true, source: 'kiryat-price-onchain', network: 'solana-devnet' });
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect((await request(t.app).post(`/v1/tokens/${mint}/feed`)).status).toBe(405);
    c.down = true;
    await new Promise((x) => setTimeout(x, 10));
    const t2 = await buildTestApp(env(mint, { KIRYAT_PRICE_PROGRAM_ID: PRICE }), { globalData: { source: source(mint), feedChain: c, rateLimit: false } });
    const e = await request(t2.app).get(`/v1/tokens/${mint}/feed`);
    expect([e.status, e.body.code]).toEqual([503, 'DATA_UNAVAILABLE']);
    expect(JSON.stringify(e.body)).not.toContain('rpc-secreto');
    await t.close(); await t2.close();
  });
});
