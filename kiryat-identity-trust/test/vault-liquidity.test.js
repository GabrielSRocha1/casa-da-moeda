// Liquidez do cofre (venda e recompra a preço fixo): o Scan indica, o Ident confere e lê na rede. Nada é presumido.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, makeVerifiedIssuer, newSolWallet, tokenInput, ACTOR } from './helpers.js';
import { base58Decode } from '../src/core/crypto.js';
import { findProgramAddress } from '../src/chain/solana-pda.js';
import { DEFAULT_VAULT_PROGRAMS, UPGRADEABLE_LOADER, SPL_TOKEN_PROGRAMS } from '../src/chain/control-proofs.js';
import { createScanVaultFeed } from '../src/integrations/scan-vault.js';
import { createApp } from '../src/api/app.js';

const PROGRAM = DEFAULT_VAULT_PROGRAMS.solana[0].programId;
const b = (addr) => Buffer.from(base58Decode(addr));
const DISC = crypto.createHash('sha256').update('account:Pool').digest().subarray(0, 8);
const tokenAccount = (mint, owner, amount) => { const d = Buffer.alloc(165); b(mint).copy(d, 0); b(owner).copy(d, 32); d.writeBigUInt64LE(BigInt(amount), 64); return d; };
const mintAccount = (decimals) => { const d = Buffer.alloc(82); d[44] = decimals; return d; };

/** Token verificado com cofre PDA provado, 999.999 no estoque, 1,96 de reserva em "USDC" de 6 casas e um Scan simulado. */
async function world({ scan = {}, reserveOwner, reserveMint, feeBps = 200, phase = 1 } = {}) {
  const ctx = setup(); const { k, readerState } = ctx;
  const raw = new Map(); const programData = newSolWallet().address;
  raw.set(PROGRAM, { owner: UPGRADEABLE_LOADER, executable: true, data: Buffer.concat([Buffer.from([2, 0, 0, 0]), b(programData)]) });
  const pd = Buffer.alloc(45); pd.writeUInt32LE(3, 0); pd.writeBigUInt64LE(777n, 4); pd[12] = 1; b(newSolWallet().address).copy(pd, 13);
  raw.set(programData, { owner: UPGRADEABLE_LOADER, executable: false, data: pd });
  ctx.reader.readAccountRaw = async ({ address }) => { const a = raw.get(address); return a ? { lamports: 1, slot: 4242, executable: false, ...a } : null; };
  const { issuer, wallet } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address; const usdc = newSolWallet().address; const reserveAccount = newSolWallet().address;
  const pda = findProgramAddress([Buffer.from('mf_pool'), b(mint)], PROGRAM).address;
  raw.set(pda, { owner: PROGRAM, data: Buffer.concat([DISC, b(wallet.address), Buffer.alloc(32), b(mint), b(newSolWallet().address), b(newSolWallet().address), b(newSolWallet().address), Buffer.from([9, 6]), Buffer.alloc(64)]) });
  raw.set(reserveAccount, { owner: SPL_TOKEN_PROGRAMS[0], data: tokenAccount(reserveMint ?? usdc, reserveOwner ?? pda, 1960000) });
  raw.set(usdc, { owner: SPL_TOKEN_PROGRAMS[0], data: mintAccount(6) });
  readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: pda }, metadata: null, observedAt: { slot: 4242 } };
  readerState.balances[`${pda}|${mint}`] = { amountRaw: '999998040000', slot: 4300 };
  const key = k.tokens.register(tokenInput(issuer.id, mint), ACTOR).key;
  const calls = [];
  const report = () => ({ data: { mint, state: 'PRICE_UNAVAILABLE',
    referencePrice: { usd: '0.999727341391', source: 'onchain:vault-policy', mint, pool: pda, timestamp: new Date(ctx.clock.now).toISOString(), reliability: 'high', inQuoteAsset: { mint: usdc, value: '1', usdPerUnit: '0.999727341391' }, phase, programId: PROGRAM, paused: false, feeBps, ...scan.referencePrice },
    reserveValue: { vault: reserveAccount, mint: usdc, pool: pda, raw: '999', ...scan.reserveValue }, ...scan.data } });
  k.liquidity.vaultFeed = createScanVaultFeed({ baseUrl: 'https://scan.example.invalid', fetchFn: async (url) => { calls.push(url); return scan.status === 404 ? { status: 404, json: async () => ({ error: {} }) } : { status: 200, json: async () => report() }; } });
  return { ctx, k, key, mint, pda, usdc, reserveAccount, calls, raw };
}

test('Cofre: com o PDA provado, o Ident lê estoque e reserva na rede e calcula venda, recompra líquida e capacidade', async () => {
  const w = await world(); const { k, key } = w;
  await assert.rejects(() => k.liquidity.refreshVault(key, ACTOR), (e) => e.code === 'VAULT_NOT_PROVEN', 'sem conferência do contrato não há cofre provado');
  assert.equal(k.liquidity.view(key).vaultLiquidity, null);
  await k.tokens.verifyContract(key, ACTOR);
  const v = await k.liquidity.refreshVault(key, ACTOR);
  assert.equal(v.address, w.pda); assert.equal(v.addressProof, 'onchain_pda_proof'); assert.equal(v.model, 'fixed_price_vault');
  assert.deepEqual(v.buy, { pricePerTokenInQuote: '1', pricePerTokenUsd: '0.999727341391' });
  assert.deepEqual(v.sellBack, { feeBps: 200, netPerTokenInQuote: '0.98', netPerTokenUsd: '0.979732794563' });
  assert.equal(v.stock.amount, '999998.04'); assert.equal(v.stock.raw, '999998040000');
  // a reserva é a LIDA NA REDE pelo Ident (1,96), não o número que o Scan mandou ("999")
  assert.equal(v.reserve.raw, '1960000'); assert.equal(v.reserve.amount, '1.96'); assert.equal(v.reserve.usd, '1.959465589126'); assert.equal(v.reserve.buybackCapacityTokens, '2');
  assert.deepEqual(v.quoteAsset, { mint: w.usdc, decimals: 6, usdPerUnit: '0.999727341391', usdSource: 'kiryat-scan' });
  const view = k.liquidity.view(key);
  assert.deepEqual(view.vaultLiquidity, v);
  assert.ok(view.limitations.some((l) => l.code === 'VAULT_IS_NOT_TRADING_LIQUIDITY'));
  assert.ok(view.limitations.some((l) => l.code === 'NO_POOL_REGISTERED'), 'cofre não vira pool');
  assert.deepEqual(view.tradingLiquidity.pools, []);
});

test('Cofre: o que não confere com a rede é recusado e nada é gravado', async () => {
  const code = async (opts) => { const w = await world(opts); await w.k.tokens.verifyContract(w.key, ACTOR); try { await w.k.liquidity.refreshVault(w.key, ACTOR); return 'OK'; } catch (e) { assert.equal(w.k.liquidity.view(w.key).vaultLiquidity, null); return e.code; } };
  const other = newSolWallet().address;
  assert.equal(await code({ scan: { referencePrice: { pool: other }, reserveValue: { pool: other } } }), 'VAULT_MISMATCH');
  assert.equal(await code({ reserveOwner: other }), 'RESERVE_ACCOUNT_MISMATCH', 'conta de reserva de outro dono');
  assert.equal(await code({ reserveMint: other }), 'RESERVE_ACCOUNT_MISMATCH', 'conta de reserva de outro ativo');
  assert.equal(await code({ scan: { reserveValue: { vault: other } } }), 'RESERVE_ACCOUNT_MISMATCH', 'conta de reserva inexistente');
  assert.equal(await code({ scan: { referencePrice: { inQuoteAsset: null } } }), 'SCAN_BAD_RESPONSE');
  assert.equal(await code({ scan: { referencePrice: { usd: null } } }), 'SCAN_NO_VAULT');
  assert.equal(await code({ scan: { status: 404 } }), 'SCAN_NOT_TRACKED');
});

test('Cofre: fase sem preço fixo ou sem taxa conhecida não tem recompra nem capacidade calculadas', async () => {
  for (const opts of [{ phase: 2 }, { feeBps: null }]) {
    const w = await world(opts); await w.k.tokens.verifyContract(w.key, ACTOR);
    const v = await w.k.liquidity.refreshVault(w.key, ACTOR);
    assert.equal(v.sellBack, null); assert.equal(v.reserve.buybackCapacityTokens, null); assert.equal(v.reserve.amount, '1.96');
    assert.ok(w.k.liquidity.view(w.key).limitations.some((l) => l.code === 'VAULT_PHASE_NOT_MODELED'));
  }
});

test('Cofre: a consulta pública relê sozinha quando a leitura venceu, sem insistir após falha, e marca leitura antiga', async () => {
  const w = await world(); const { k, key, mint, ctx } = w; const app = createApp(k);
  const get = async () => JSON.parse((await app.handleRequest({ method: 'GET', url: `/api/v1/tokens/solana/${mint}/liquidity`, headers: {}, ip: '10.0.0.9' })).body);
  assert.equal((await get()).vaultLiquidity, null); assert.equal(w.calls.length, 0, 'sem cofre provado não consulta o Scan');
  await k.tokens.verifyContract(key, ACTOR);
  assert.equal((await get()).vaultLiquidity.reserve.amount, '1.96'); assert.equal(w.calls.length, 1);
  await get(); assert.equal(w.calls.length, 1, 'leitura recente é reaproveitada');
  ctx.clock.advance(6 * 60_000);
  w.raw.get(w.reserveAccount).data.writeBigUInt64LE(5000000n, 64);
  assert.equal((await get()).vaultLiquidity.reserve.amount, '5'); assert.equal(w.calls.length, 2);
  // falha: mantém o último dado, com a data dele, e espera 10 minutos para tentar de novo
  k.liquidity.vaultFeed = { name: 'kiryat-scan', forToken: async () => { w.calls.push('x'); throw Object.assign(new Error('fora'), { code: 'SCAN_UNAVAILABLE' }); } };
  ctx.clock.advance(6 * 60_000);
  assert.equal((await get()).vaultLiquidity.reserve.amount, '5'); assert.equal(w.calls.length, 3);
  ctx.clock.advance(6 * 60_000); await get(); assert.equal(w.calls.length, 3);
  ctx.clock.advance(60 * 60_000);
  const late = await get();
  assert.equal(late.vaultLiquidity.stale, true); assert.ok(late.limitations.some((l) => l.code === 'STALE_VAULT_DATA'));
});

test('Reservas: a reserva do cofre provado conta como verificada, com cotação do Scan e cobertura sobre os tokens fora do cofre', async () => {
  const w = await world(); const { k, key, mint, pda, usdc } = w;
  await assert.rejects(() => k.reserves.collectVaultReserve(key, {}, ACTOR), (e) => e.code === 'VAULT_NOT_PROVEN');
  await k.tokens.verifyContract(key, ACTOR);
  // o caminho com valor digitado é recusado para o cofre: preço e saldo não podem vir do operador
  await assert.rejects(() => k.reserves.collectOnchainItem(key, { network: 'solana', holder: pda, assetMint: usdc, assetSymbol: 'USDC', unitValueUsd: '5', valuationBasis: 'market' }, ACTOR), (e) => e.code === 'USE_VAULT_COLLECT');
  await assert.rejects(() => k.reserves.collectVaultReserve(key, { assetSymbol: 'US DC!' }, ACTOR), (e) => e.code === 'INVALID_ITEM');
  const item = await k.reserves.collectVaultReserve(key, { assetSymbol: 'USDC' }, ACTOR);
  assert.equal(item.amount, '1.96'); assert.equal(item.unitValueUsd, '0.999727', 'cotação do Scan, cortada para baixo em 6 casas');
  assert.deepEqual(item.valuation, { source: 'kiryat-scan', usdPerUnit: '0.999727341391', asOf: new Date(w.ctx.clock.now).toISOString() });
  assert.deepEqual(item.vault, { address: pda, programId: PROGRAM, proof: 'onchain_pda_proof', stockRaw: '999998040000', totalSupplyRaw: '1000000000000' });
  assert.equal(item.location.holder, pda); assert.equal(item.location.account, w.reserveAccount); assert.equal(item.proof.slot, 4242);
  const r = k.reserves.buildReport(key, { liabilities: { eligibleTokens: '', obligations: [] } }, ACTOR); // campo vazio do painel não derruba o cálculo
  assert.equal(r.assets.items[0].evidenceClass, 'onchain_verified'); assert.equal(r.assets.verifiedTotalUsd, '1.959464');
  assert.equal(r.liabilities.tokensIssued, '1000000'); assert.equal(r.liabilities.tokensInProvenVault, '999998.04'); assert.equal(r.liabilities.tokensOutstanding, '1.96');
  assert.equal(r.liabilities.totalOutstandingUsd, '1.96'); assert.equal(r.liabilities.totalIssuedUsd, '1000000'); assert.equal(r.liabilities.vault.address, pda);
  assert.equal(r.coverage.basis, 'issued_minus_proven_vault_stock'); assert.equal(r.coverage.confirmedBps, 9997); assert.equal(r.coverage.confirmedVsIssuedBps, 0);
  // nova leitura substitui a anterior (não acumula itens do cofre)
  w.raw.get(w.reserveAccount).data.writeBigUInt64LE(3920000n, 64);
  await k.reserves.collectVaultReserve(key, {}, ACTOR);
  const items = k.reserves.listItems(key); assert.equal(items.length, 1); assert.equal(items[0].amount, '3.92'); assert.equal(items[0].asset, usdc, 'sem sigla informada, o ativo é identificado pelo mint');
  // leitura vencida: o desconto do cofre deixa de valer e a conta volta a ser sobre todos os emitidos
  w.ctx.clock.advance(49 * 3600_000);
  const old = k.reserves.buildReport(key, {}, ACTOR);
  assert.equal(old.coverage.basis, 'issued_supply_onchain'); assert.equal(old.liabilities.tokensOutstanding, null); assert.equal(old.coverage.confirmedBps, 0);
  assert.ok(old.warnings.some((x) => x.code === 'STALE_ITEMS'));
});

test('Reservas: item do cofre fabricado ou de outro titular não ganha o desconto nem vira verificado', async () => {
  const w = await world(); const { k, key, pda, usdc } = w; await k.tokens.verifyContract(key, ACTOR);
  // item digitado tentando se passar pela leitura do cofre: a API recusa a origem
  assert.throws(() => k.reserves.addItem(key, { label: 'x', category: 'onchain', source: 'chain_reader', asset: 'USDC', amount: '9', unitValueUsd: '1', valuationBasis: 'market', asOf: new Date(w.ctx.clock.now).toISOString(), location: { network: 'solana', holder: pda }, vault: { address: pda, stockRaw: '1000000000000', totalSupplyRaw: '1000000000000' } }, ACTOR), { code: 'SOURCE_NOT_ALLOWED' });
  // leitura on-chain comum (valor unitário digitado) de OUTRA carteira dizendo ser o cofre: continua "informado" e sem desconto
  const other = newSolWallet().address; w.ctx.readerState.tokens[usdc] = { standard: 'SPL Token', decimals: 6, name: 'USD', symbol: 'USDC', totalSupplyRaw: '1', authorities: {}, metadata: null, observedAt: { slot: 1 } };
  w.ctx.readerState.balances[`${other}|${usdc}`] = { amountRaw: '5000000', slot: 9 };
  await k.reserves.collectOnchainItem(key, { network: 'solana', holder: other, assetMint: usdc, assetSymbol: 'USDC', unitValueUsd: '1', valuationBasis: 'market' }, ACTOR);
  const r = k.reserves.buildReport(key, {}, ACTOR);
  assert.equal(r.assets.items[0].evidenceClass, 'reported'); assert.equal(r.coverage.basis, 'issued_supply_onchain'); assert.equal(r.liabilities.tokensInProvenVault, null);
});
