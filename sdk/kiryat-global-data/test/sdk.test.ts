import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROGRAM, chain, key } from '../../../backend/tests/globaldata-fixtures.js';
import { buildTestApp } from '../../../backend/tests/helpers.js';
import { readFileSync } from 'node:fs';
import { KIRYAT_PRICE_DEVNET, KiryatApiError, KiryatGlobalData, compare, compute, readPriceFeed, verifyWebhookSignature, type Token } from '../src/index.js';

/** O SDK fala com a API de verdade (app Express em porta local), não com respostas escritas à mão. */
describe('SDK @kiryat/global-data contra a API', () => {
  const mint = key();
  const reads = new Map([[mint, chain(mint, { name: 'Alfa', symbol: 'ALF' })]]);
  let t: Awaited<ReturnType<typeof buildTestApp>>, server: Server, api: KiryatGlobalData, base: string;
  beforeAll(async () => {
    t = await buildTestApp(
      { GLOBAL_DATA_ENABLED: 'true', GLOBAL_DATA_MINTS: mint, FACTORY_CLUSTER: 'devnet', FACTORY_PROGRAM_ID: PROGRAM, GLOBAL_DATA_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') },
      { globalData: { source: { read: async (a) => { const r = reads.get(a.mint); if (!r) throw new Error('fora'); return r; } }, rateLimit: false, autoDeliver: false, resolve: async () => ['93.184.216.34'], webhookSender: async () => ({ status: 200 }) } },
    );
    server = t.app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    api = new KiryatGlobalData({ baseUrl: base });
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); await t.close(); });

  it('lê token, lista, supply em texto, histórico e situação', async () => {
    const tk = await api.token(mint);
    expect(tk).toMatchObject({ mint, symbol: 'ALF', circulating: '100.000000', reserveUsd: '100.000000', status: 'UNVERIFIED', redemptionValueUsd: null });
    expect((await api.tokens()).map((x) => x.mint)).toEqual([mint]);
    expect(await api.totalSupply(mint)).toBe('1000.000000');
    expect(await api.circulatingSupply(mint)).toBe('100.000000');
    expect((await api.history(mint, { limit: 5 })).items).toHaveLength(1);
    expect((await api.status()).status).toBe('ok');
    expect(((await api.price(mint)).vaultPrice as { sellFeeBps: number }).sellFeeBps).toBe(200);
  });

  it('erros viram KiryatApiError com code e requestId', async () => {
    const e = await api.token(key()).catch((x) => x);
    expect(e).toBeInstanceOf(KiryatApiError);
    expect(e).toMatchObject({ status: 404, code: 'TOKEN_NOT_FOUND' });
    expect(e.requestId).toBeTruthy();
    await expect(api.token('invalido')).rejects.toThrow('mint inválido');
    await expect(api.createWebhook({ url: 'https://x.example/h', events: ['token.redeemed'] })).rejects.toThrow('exige apiKey');
  });

  it('recusa baseUrl sem https fora de localhost', () => {
    expect(() => new KiryatGlobalData({ baseUrl: 'http://api.example.org/v1' })).toThrow('https');
    expect(() => new KiryatGlobalData({ baseUrl: 'https://api.example.org/v1' })).not.toThrow();
  });

  it('cria e remove webhook com chave; a assinatura confere com verifyWebhookSignature', async () => {
    const k = await t.globalData!.keys.create({ partner: 'SDK', scopes: ['webhooks'] });
    const authed = new KiryatGlobalData({ baseUrl: base, apiKey: k.key });
    const w = await authed.createWebhook({ url: 'https://parceiro.example/h', events: ['token.reserve_changed'] });
    expect(w.secret).toMatch(/^whsec_/);
    const rawBody = JSON.stringify({ id: 'x', type: 'token.reserve_changed' }), now = Date.now(), ts = Math.floor(now / 1000);
    const signature = `v1=${createHmac('sha256', w.secret).update(`${ts}.${rawBody}`).digest('hex')}`;
    expect(await verifyWebhookSignature({ secret: w.secret, timestamp: ts, rawBody, signature, now })).toBe(true);
    expect(await verifyWebhookSignature({ secret: w.secret, timestamp: ts, rawBody: rawBody + ' ', signature, now })).toBe(false); // corpo alterado
    expect(await verifyWebhookSignature({ secret: 'whsec_outro', timestamp: ts, rawBody, signature, now })).toBe(false); // segredo errado
    expect(await verifyWebhookSignature({ secret: w.secret, timestamp: ts, rawBody, signature, now: now + 301_000 })).toBe(false); // repetição tardia
    expect(await verifyWebhookSignature({ secret: w.secret, timestamp: 'abc', rawBody, signature, now })).toBe(false);
    await authed.deleteWebhook(w.id);
    await expect(authed.deleteWebhook(w.id)).rejects.toMatchObject({ status: 404 });
  });

  it('conferência on-chain: bate quando a API diz o que a rede diz', async () => {
    const read = reads.get(mint)!;
    const v = compare(await api.token(mint), read.slot, compute(PROGRAM, mint, read, { cluster: 'devnet' }));
    expect(v.matches).toBe(true);
    expect(v.differences).toEqual([]);
    expect(v.onChain).toMatchObject({ circulating: '100.000000', reserveUsd: '100.000000', coveragePercent: '100.00', status: 'UNVERIFIED' });
  });

  it('conferência on-chain: aponta API que mente (supply, reserva, valor de resgate, contas de prova)', async () => {
    const read = reads.get(mint)!, c = compute(PROGRAM, mint, read, { cluster: 'devnet' });
    const honest = await api.token(mint);
    const lie: Token = { ...honest, reserveUsd: '999.000000', circulating: '1.000000', status: 'COVERED', redemptionValueUsd: '1.00', proofAccounts: { ...honest.proofAccounts, quoteVault: key() } };
    const v = compare(lie, read.slot, c);
    expect(v.matches).toBe(false);
    expect(v.differences.map((d) => d.field).sort()).toEqual(['circulating', 'proofAccounts.quoteVault', 'redemptionValueUsd', 'reserveUsd', 'status']);
    // rede mudou depois da leitura da API (ex.: reserva drenada): a divergência aparece
    const drained = chain(mint, { name: 'Alfa', symbol: 'ALF', reserve: 1n }, 999);
    expect(compare(honest, 999, compute(PROGRAM, mint, drained, { cluster: 'devnet' })).differences.map((d) => d.field)).toEqual(['reserveUsd', 'coveragePercent', 'status']);
  });

  it('readPriceFeed lê a PDA direto da Solana (conta REAL capturada da devnet) e marca STALE quando vence', async () => {
    const { PublicKey } = await import('@solana/web3.js');
    const real = JSON.parse(readFileSync(new URL('../../../backend/tests/globaldata-feed-devnet.json', import.meta.url), 'utf8')) as { mint: string; feedAddress: string; feed: string };
    const asked: string[] = [];
    const conn = (slot: number, present = true, owner = KIRYAT_PRICE_DEVNET) => ({ getAccountInfoAndContext: async (k: InstanceType<typeof PublicKey>) => { asked.push(k.toBase58()); return { context: { slot }, value: present ? { owner: new PublicKey(owner), data: Buffer.from(real.feed, 'base64'), lamports: 1, executable: false } : null }; } }) as never;
    const feedSlot = Number(Buffer.from(real.feed, 'base64').readBigUInt64LE(230));
    const r = await readPriceFeed(real.mint, { connection: conn(feedSlot + 10), priceProgramId: KIRYAT_PRICE_DEVNET });
    expect(asked).toEqual([real.feedAddress]);
    expect(r).toMatchObject({ address: real.feedAddress, status: 'UNVERIFIED', totalSupply: '1000000.000000', circulating: '48000.000000', reserveUsd: null, coveragePercent: null, redemptionValueUsd: null });
    expect((await readPriceFeed(real.mint, { connection: conn(feedSlot + 301), priceProgramId: KIRYAT_PRICE_DEVNET })).status).toBe('STALE');
    // mint não registrado, e conta de outro programa no mesmo endereço
    expect(await readPriceFeed(real.mint, { connection: conn(feedSlot, false), priceProgramId: KIRYAT_PRICE_DEVNET })).toMatchObject({ feed: null, status: null, totalSupply: null });
    expect((await readPriceFeed(real.mint, { connection: conn(feedSlot, true, '11111111111111111111111111111111'), priceProgramId: KIRYAT_PRICE_DEVNET })).feed).toBeNull();
    await expect(readPriceFeed('x', { connection: conn(1), priceProgramId: KIRYAT_PRICE_DEVNET })).rejects.toThrow('mint inválido');
  });

  it('verifyOnChain lê pelo RPC informado por quem chama, num único pedido', async () => {
    const { PublicKey } = await import('@solana/web3.js');
    const read = reads.get(mint)!;
    let asked: string[] = [];
    const connection = { getMultipleAccountsInfoAndContext: async (keys: InstanceType<typeof PublicKey>[]) => {
      asked = keys.map((k) => k.toBase58());
      const conv = (a: { owner: string; data: Uint8Array } | null) => (a ? { owner: new PublicKey(a.owner), data: Buffer.from(a.data), lamports: 1, executable: false } : null);
      return { context: { slot: read.slot }, value: [read.mint, read.pool, read.tokenVault, read.quoteVault, read.metadata].map(conv) };
    } };
    const v = await api.verifyOnChain(mint, { connection: connection as never, programId: PROGRAM, cluster: 'devnet' });
    expect(v.matches).toBe(true);
    expect(v.onChainSlot).toBe(read.slot);
    const tk = await api.token(mint);
    expect(asked).toEqual([mint, tk.proofAccounts.pool, tk.proofAccounts.tokenVault, tk.proofAccounts.quoteVault, tk.proofAccounts.metadata]);
  });
});
