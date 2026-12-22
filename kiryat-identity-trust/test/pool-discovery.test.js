import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedToken, newSolWallet, ACTOR } from './helpers.js';
import { createScanPoolFeed } from '../src/integrations/scan-pools.js';
import { base58Decode } from '../src/core/crypto.js';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const AMM = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const WSOL = 'So11111111111111111111111111111111111111112';
const addr = () => newSolWallet().address;
const vaultData = (mint, raw) => { const b = Buffer.alloc(72); Buffer.from(base58Decode(mint)).copy(b, 0); b.writeBigUInt64LE(BigInt(raw), 64); return b; };

/** Cenário: um Scan (falso) que indica um pool e uma rede (falsa) onde o Ident confere por conta própria. */
async function scenario() {
  const ctx = setup(); const { k } = ctx; const { key, mint } = await makeVerifiedToken(ctx);
  const p = { poolId: addr(), tokenVault: addr(), counterVault: addr() };
  const chain = { [p.poolId]: { owner: AMM, data: Buffer.alloc(1) }, [p.tokenVault]: { owner: TOKEN_PROGRAM, data: vaultData(mint, '5000000') }, [p.counterVault]: { owner: TOKEN_PROGRAM, data: vaultData(WSOL, '2000000000') } };
  ctx.reader.readAccountRaw = async ({ address }) => (chain[address] ? { ...chain[address], executable: false, lamports: 1, slot: 777 } : null);
  const scan = { status: 200, body: { data: { mint, status: 'POOLS_FOUND', checkedAt: '2026-12-22T00:00:00.000Z', pools: [{ poolId: p.poolId, programId: AMM, protocol: 'Raydium AMM v4', model: 'constant-product', validation: { stale: false },
    reserves: { token: { mint, vault: p.tokenVault, raw: '4999999', decimals: 6 }, counter: { mint: WSOL, vault: p.counterVault, raw: '1999999999', decimals: 9, kind: 'wrapped-sol' } } }] } } };
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { status: scan.status, json: async () => scan.body }; };
  k.liquidity.poolFeed = createScanPoolFeed({ baseUrl: 'https://scan.example.invalid', fetchFn });
  return { ctx, k, key, mint, p, chain, scan, calls };
}

test('Pools: o Ident busca no Scan, confere na rede e registra o pool com o saldo que ELE leu', async () => {
  const s = await scenario();
  const r = await s.k.liquidity.syncDiscovered(s.key, ACTOR);
  assert.equal(r.status, 'POOLS_FOUND'); assert.equal(r.accepted.length, 1); assert.deepEqual(r.rejected, []);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, `https://scan.example.invalid/api/v1/pools/tokens/${s.mint}`);
  assert.equal(s.calls[0].init.method ?? 'GET', 'GET'); // só leitura: nada é enviado ao Scan
  assert.equal(s.calls[0].init.headers.authorization, undefined);
  const v = s.k.liquidity.view(s.key);
  const pool = v.tradingLiquidity.pools[0];
  assert.equal(pool.address, s.p.poolId); assert.equal(pool.protocol, 'Raydium AMM v4');
  // o saldo registrado é o da rede (5000000 / 2000000000), não o que o Scan informou
  assert.equal(Number(pool.reserves.base.amount), 5); assert.equal(Number(pool.reserves.quote.amount), 2);
  assert.equal(pool.reserves.quote.symbol, 'SOL');
  assert.equal(pool.reserves.verified, true); assert.equal(pool.reserves.source, 'onchain:kiryat-ident');
  assert.equal(pool.addressVerified, false); // pool descoberto não vira endereço provado pelo emissor
  assert.ok(v.limitations.some((l) => l.code === 'POOL_ADDRESS_NOT_PROVEN_BY_ISSUER' && l.pool === s.p.poolId));
  assert.ok(v.limitations.some((l) => l.code === 'TRADING_LIQUIDITY_IS_NOT_REDEMPTION_FUNDS'));
  assert.equal(v.tradingLiquidity.discovery.status, 'POOLS_FOUND');
  // repetir não duplica
  await s.k.liquidity.syncDiscovered(s.key, ACTOR);
  assert.equal(s.k.liquidity.view(s.key).tradingLiquidity.pools.length, 1);
});

test('Pools: pool cujo programa na rede difere do informado NÃO é registrado', async () => {
  const s = await scenario();
  s.chain[s.p.poolId].owner = '11111111111111111111111111111111';
  const r = await s.k.liquidity.syncDiscovered(s.key, ACTOR);
  assert.equal(r.accepted.length, 0); assert.equal(r.rejected[0].reason, 'program_mismatch');
  assert.equal(s.k.liquidity.view(s.key).tradingLiquidity.pools.length, 0);
});

test('Pools: conta de pool inexistente e cofre de outro mint são recusados', async () => {
  const a = await scenario(); delete a.chain[a.p.poolId];
  assert.equal((await a.k.liquidity.syncDiscovered(a.key, ACTOR)).rejected[0].reason, 'pool_account_not_found');
  const b = await scenario(); b.chain[b.p.tokenVault].data = vaultData(WSOL, '5000000');
  assert.equal((await b.k.liquidity.syncDiscovered(b.key, ACTOR)).rejected[0].reason, 'vault_mismatch');
  const c = await scenario(); c.chain[c.p.counterVault].owner = AMM; // não é conta de token
  assert.equal((await c.k.liquidity.syncDiscovered(c.key, ACTOR)).rejected[0].reason, 'vault_mismatch');
  for (const x of [a, b, c]) assert.equal(x.k.liquidity.view(x.key).tradingLiquidity.pools.length, 0);
});

test('Pools: POOL_NOT_FOUND é informado; indisponível NÃO é tratado como "não existe"', async () => {
  const s = await scenario();
  s.scan.body = { data: { mint: s.mint, status: 'POOL_NOT_FOUND', checkedAt: '2026-12-22T00:00:00.000Z', pools: [] } };
  assert.equal((await s.k.liquidity.syncDiscovered(s.key, ACTOR)).status, 'POOL_NOT_FOUND');
  assert.ok(s.k.liquidity.view(s.key).limitations.some((l) => l.code === 'POOL_NOT_FOUND'));
  s.scan.body = { data: { mint: s.mint, status: 'UNAVAILABLE', checkedAt: null, pools: [] } };
  assert.equal((await s.k.liquidity.syncDiscovered(s.key, ACTOR)).status, 'UNAVAILABLE');
  assert.ok(!s.k.liquidity.view(s.key).limitations.some((l) => l.code === 'POOL_NOT_FOUND'));
});

test('Pools: pool já registrado não é apagado quando o Scan fica indisponível ou devolve vazio', async () => {
  const s = await scenario();
  await s.k.liquidity.syncDiscovered(s.key, ACTOR);
  s.scan.body = { data: { mint: s.mint, status: 'UNAVAILABLE', checkedAt: null, pools: [] } };
  await s.k.liquidity.syncDiscovered(s.key, ACTOR);
  assert.equal(s.k.liquidity.view(s.key).tradingLiquidity.pools.length, 1);
});

test('Pools: resposta malformada ou de outro mint é recusada; Scan fora do ar vira erro claro', async () => {
  const s = await scenario();
  s.scan.body.data.pools[0].reserves.token.raw = '12.5';
  await assert.rejects(s.k.liquidity.syncDiscovered(s.key, ACTOR), (e) => e.code === 'SCAN_BAD_RESPONSE');
  const t = await scenario(); t.scan.body.data.mint = addr();
  await assert.rejects(t.k.liquidity.syncDiscovered(t.key, ACTOR), (e) => e.code === 'SCAN_BAD_RESPONSE');
  const u = await scenario(); u.scan.body.data.pools[0].reserves.token.mint = WSOL; // lado "token" de outro mint
  await assert.rejects(u.k.liquidity.syncDiscovered(u.key, ACTOR), (e) => e.code === 'SCAN_BAD_RESPONSE');
  const w = await scenario();
  w.k.liquidity.poolFeed = createScanPoolFeed({ baseUrl: 'https://scan.example.invalid', fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(w.k.liquidity.syncDiscovered(w.key, ACTOR), (e) => e.code === 'SCAN_UNAVAILABLE');
  for (const x of [s, t, u, w]) assert.equal(x.k.liquidity.view(x.key).tradingLiquidity.pools.length, 0);
});

test('Pools: sem KIRYAT_SCAN_URL a descoberta responde "não configurada"; URL insegura é recusada', async () => {
  const ctx = setup(); const { key } = await makeVerifiedToken(ctx);
  await assert.rejects(ctx.k.liquidity.syncDiscovered(key, ACTOR), (e) => e.code === 'POOL_DISCOVERY_NOT_CONFIGURED');
  assert.throws(() => createScanPoolFeed({ baseUrl: 'http://scan.example.invalid' }), /https/);
  assert.throws(() => createScanPoolFeed({ baseUrl: 'https://user:pw@scan.example.invalid' }), /credenciais/);
  assert.doesNotThrow(() => createScanPoolFeed({ baseUrl: 'http://127.0.0.1:8080' }));
});
