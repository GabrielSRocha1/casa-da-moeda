import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedToken, newSolWallet, ACTOR, T0, addSignedReserve, addAssetMint } from './helpers.js';
import { aggregateQuotes, DEFAULT_PRICE_CONFIG, geckoTerminalSource, dexScreenerSource, coinGeckoSource } from '../src/price.js';
import { computeReserveReport } from '../src/reserves.js';

const src = (id, quote) => ({ id, name: id, kind: 'test', quote: typeof quote === 'function' ? quote : async () => quote });
const q = (price, over = {}) => ({ price, currency: 'USD', asOf: T0, liquidityUsd: 50_000, volume24hUsd: 10_000, poolAddress: `pool-${price}`, ...over });

// ---------- PRICE ----------
test('Preço: sem fonte configurada NÃO existe preço de mercado (nunca US$ 1 padrão)', async () => {
  const ctx = setup(); const { key } = await makeVerifiedToken(ctx);
  const p = await ctx.k.price.get(key);
  assert.equal(p.marketPrice, null); assert.equal(p.referencePrice, null); assert.equal(p.estimatedPrice, null);
  assert.equal(p.confidence, 'none');
  assert.ok(p.warnings.some((w) => w.code === 'NO_SOURCES_CONFIGURED'));
  assert.equal(p.nominalValue.value, '1'); assert.equal(p.nominalValue.kind, 'declared_nominal');
  assert.equal(p.redemptionValue.kind, 'contractual_redemption');
  assert.match(p.disclaimer, /Paridade declarada/);
});

test('Preço: nominal e resgate 1:1 não viram preço de mercado; mercado vem das fontes', async () => {
  const ctx = setup({ priceSources: [src('a', q(0.97)), src('b', q(0.98, { poolAddress: 'p2' })), src('c', q(0.975, { poolAddress: 'p3' }))] });
  const { key } = await makeVerifiedToken(ctx);
  const p = await ctx.k.price.get(key);
  assert.equal(p.nominalValue.value, '1');
  assert.equal(p.marketPrice.value, '0.975');
  assert.equal(p.referencePrice.value, '0.975');
  assert.equal(p.referencePrice.sources.length, 3);
  assert.equal(p.confidence, 'medium'); // spread 1,03% > 1%
  assert.ok(p.marketPrice.sources.every((s) => s.asOf && s.source));
  assert.ok(p.marketPrice.methodology && p.generatedAt);
});

test('Preço: fonte única → confiança baixa, sem preço de referência', async () => {
  const ctx = setup({ priceSources: [src('a', q(0.9))] }); const { key } = await makeVerifiedToken(ctx);
  const p = await ctx.k.price.get(key);
  assert.equal(p.marketPrice.confidence, 'low'); assert.equal(p.referencePrice, null);
  assert.ok(p.warnings.some((w) => w.code === 'SINGLE_SOURCE'));
});

test('Preço: cotação velha, liquidez baixa e outlier são excluídos com motivo', () => {
  const now = T0; const cfg = DEFAULT_PRICE_CONFIG;
  const res = [
    { sourceId: 'old', ok: true, quote: q(1, { asOf: now - 3600_000 }) },
    { sourceId: 'thin', ok: true, quote: q(1, { liquidityUsd: 10 }) },
    { sourceId: 'neg', ok: true, quote: q(-1) },
    { sourceId: 'eur', ok: true, quote: q(1, { currency: 'EUR' }) },
    { sourceId: 'down', ok: false, error: 'SOURCE_TIMEOUT' },
    { sourceId: 'fut', ok: true, quote: q(1, { asOf: now + 3600_000 }) },
    { sourceId: 'g1', ok: true, quote: q(1.00) }, { sourceId: 'g2', ok: true, quote: q(1.01) }, { sourceId: 'g3', ok: true, quote: q(1.005) },
    { sourceId: 'bad', ok: true, quote: q(2.5) },
  ];
  const { usable, excluded } = aggregateQuotes(res, cfg, now);
  assert.deepEqual(usable.map((u) => u.source).sort(), ['g1', 'g2', 'g3']);
  const reasons = Object.fromEntries(excluded.map((e) => [e.source, e.reason]));
  assert.deepEqual(reasons, { old: 'STALE_QUOTE', thin: 'LOW_LIQUIDITY', neg: 'INVALID_PRICE', eur: 'UNSUPPORTED_CURRENCY', down: 'SOURCE_ERROR', fut: 'FUTURE_TIMESTAMP', bad: 'OUTLIER' });
});

test('Preço: fontes no mesmo pool não são evidência independente', async () => {
  const ctx = setup({ priceSources: [src('a', q(1, { poolAddress: 'P' })), src('b', q(1, { poolAddress: 'P' }))] });
  const { key } = await makeVerifiedToken(ctx);
  const p = await ctx.k.price.get(key);
  assert.equal(p.referencePrice, null);
  assert.ok(p.warnings.some((w) => w.code === 'SHARED_UNDERLYING_POOL'));
});

test('Preço: falha de atualização serve último snapshot e envelhece até deixar de ser mercado', async () => {
  let fail = false;
  const ctx = setup({ priceSources: [src('a', async () => { if (fail) throw new Error('down'); return q(0.99, { asOf: ctx.clock.now }); }), src('b', async () => { if (fail) throw new Error('down'); return q(0.98, { asOf: ctx.clock.now, poolAddress: 'x' }); })] });
  const { key } = await makeVerifiedToken(ctx);
  assert.ok((await ctx.k.price.get(key)).marketPrice);
  fail = true; ctx.clock.advance(2 * 60_000);
  const p2 = await ctx.k.price.get(key);
  assert.ok(p2.marketPrice, 'ainda fresco (≤15min)');
  ctx.clock.advance(20 * 60_000);
  const p3 = await ctx.k.price.get(key);
  assert.equal(p3.marketPrice, null);
  assert.ok(p3.warnings.some((w) => w.code === 'STALE_DATA'));
  const w = p3.warnings.find((x) => x.code === 'LATEST_REFRESH_WITHOUT_USABLE_QUOTES');
  assert.ok(w && w.excluded.length >= 1, 'falhas de atualização registradas e expostas');
});

test('Preço: estimativa sem mercado só com relatório de reservas PUBLICADO e fresco; rotulada como estimativa', async () => {
  const ctx = setup(); const { k } = ctx; const { key } = await makeVerifiedToken(ctx);
  assert.equal((await k.price.get(key)).estimatedPrice, null);
  // reserva de 80% confirmada manualmente via item bank_api confirmado
  k.reserves.addItem(key, { label: 'Conta DPL', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'pluggy:abc', asset: 'USD', amount: '800000', unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'Banco X', accountRef: '123' }, asOf: new Date(ctx.clock.now).toISOString() }, ACTOR, { trusted: true });
  const r = k.reserves.buildReport(key, {}, ACTOR);
  assert.equal(r.coverage.confirmedBps, 8000);
  assert.equal((await k.price.get(key)).estimatedPrice, null, 'rascunho não conta');
  k.reserves.publish(key, r.reportId, ACTOR);
  const e = (await k.price.get(key)).estimatedPrice;
  assert.equal(e.isEstimate, true); assert.equal(e.value, '0.8'); assert.equal(e.confidence, 'low');
  assert.match(e.note, /Não é preço negociado/);
  ctx.clock.advance(25 * 3600_000);
  assert.equal((await k.price.get(key)).estimatedPrice, null, 'relatório velho não sustenta estimativa');
});

test('Fontes HTTP: adapters interpretam respostas (mock) e nunca devolvem preço padrão', async () => {
  const gt = geckoTerminalSource({ fetchFn: async () => ({ ok: true, json: async () => ({ data: { attributes: { price_usd: '0.5', total_reserve_in_usd: '9000', volume_usd: { h24: '123' } } } }) }), clock: () => T0 });
  const r = await gt.quote({ network: 'solana', address: 'X' });
  assert.equal(r.price, 0.5); assert.equal(r.liquidityUsd, 9000); assert.equal(r.asOfBasis, 'fetch_time');
  const gtEmpty = geckoTerminalSource({ fetchFn: async () => ({ ok: true, json: async () => ({ data: { attributes: { price_usd: null } } }) }) });
  await assert.rejects(() => gtEmpty.quote({ network: 'solana', address: 'X' }), { code: 'SOURCE_NO_PRICE' });
  const ds = dexScreenerSource({ fetchFn: async () => ({ ok: true, json: async () => ({ pairs: [{ chainId: 'solana', baseToken: { address: 'X' }, priceUsd: '1.1', liquidity: { usd: 100 }, pairAddress: 'P1' }, { chainId: 'solana', baseToken: { address: 'X' }, priceUsd: '1.2', liquidity: { usd: 900 }, pairAddress: 'P2' }, { chainId: 'bsc', baseToken: { address: 'X' }, priceUsd: '9', liquidity: { usd: 9e9 }, pairAddress: 'P3' }] }) }), clock: () => T0 });
  const d = await ds.quote({ network: 'solana', address: 'X' });
  assert.equal(d.poolAddress, 'P2'); assert.equal(d.price, 1.2);
  await assert.rejects(() => dexScreenerSource({ fetchFn: async () => ({ ok: true, json: async () => ({ pairs: [] }) }) }).quote({ network: 'solana', address: 'X' }), { code: 'SOURCE_NO_PRICE' });
  await assert.rejects(() => dexScreenerSource({ fetchFn: async () => ({ ok: false, status: 500 }) }).quote({ network: 'solana', address: 'X' }), { code: 'SOURCE_HTTP_ERROR' });
  const cg = coinGeckoSource({ fetchFn: async () => ({ ok: true, json: async () => ({ abc: { usd: 2, last_updated_at: Math.floor(T0 / 1000) } }) }) });
  const c = await cg.quote({ network: 'ethereum', address: 'ABC' });
  assert.equal(c.price, 2); assert.equal(c.asOfBasis, 'source_timestamp');
  await assert.rejects(() => cg.quote({ network: 'tron', address: 'T' }), { code: 'SOURCE_UNSUPPORTED_NETWORK' });
});

// ---------- RESERVAS ----------
const iso = (ms = T0) => new Date(ms).toISOString();
// trusted: true = item gravado por caminho do sistema (adapter bancário conectado), não digitado pela API
const bank = (over = {}) => ({ id: 'b1', trusted: true, label: 'Conta USD', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'pluggy:1', asset: 'USD', amount: '1000', unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'Banco', accountRef: '1' }, asOf: iso(), ...over });
const tok = (supplyRaw = '1000000000', redemption = '1') => ({ key: 'solana:M', symbol: 'K', decimals: 6, totalSupplyRaw: supplyRaw, verification: { contract: { status: 'verified' } }, pricing: redemption ? { redemption: { value: redemption, currency: 'USD', conditions: 'x' } } : null });

test('Reservas: classes de evidência e cobertura separadas (confirmado × informado × pendente)', () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, items: [
    bank({ id: 'b1', amount: '600' }),
    bank({ id: 'b2', source: 'manual', providerConfirmed: false, amount: '300', location: { institution: 'Banco', accountRef: '2' }, label: 'Informado' }),
    bank({ id: 'b3', source: 'promise', amount: '5000', location: { institution: 'Banco', accountRef: '3' }, label: 'Promessa' }),
  ] });
  assert.equal(r.assets.bankConfirmedUsd, '600'); assert.equal(r.assets.bankReportedUsd, '300'); assert.equal(r.assets.pendingExcludedUsd, '5000');
  assert.equal(r.liabilities.totalEligibleUsd, '1000');
  assert.equal(r.coverage.confirmedBps, 6000);
  assert.equal(r.coverage.confirmedPlusReportedBps, 9000);
  assert.ok(r.warnings.some((w) => w.code === 'PENDING_TRANSFERS_EXCLUDED'));
  assert.ok(r.warnings.some((w) => w.code === 'REPORTED_NOT_VERIFIED'));
  assert.equal(r.proofLevel, 'partial');
});

test('Reservas: promessa de transferência nunca vira reserva recebida', () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, items: [bank({ source: 'promise', amount: '999999' }), bank({ id: 'p2', pendingTransfer: true, amount: '1', location: { institution: 'B', accountRef: '9' } })] });
  assert.equal(r.assets.verifiedTotalUsd, '0'); assert.equal(r.coverage.confirmedBps, 0); assert.equal(r.proofLevel, 'insufficient');
});

test('Reservas: duplicidade do mesmo ativo não é somada duas vezes', () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, items: [
    bank({ id: 'x1', amount: '500' }), bank({ id: 'x2', amount: '500' }), // mesma conta
    bank({ id: 'x3', amount: '500', sameFundsAs: 'x1', location: { institution: 'Outro', accountRef: '7' } }), // espelho
  ] });
  assert.equal(r.assets.bankConfirmedUsd, '500');
  assert.equal(r.integrity.duplicatesRemoved.length, 1); assert.equal(r.integrity.mirrorsExcluded.length, 1);
  assert.ok(r.warnings.some((w) => w.code === 'DUPLICATES_REMOVED'));
});

test('Reservas: duplicata mantém o item de maior evidência', () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, items: [bank({ id: 'm', source: 'manual', providerConfirmed: false, amount: '900' }), bank({ id: 'c', amount: '400' })] });
  assert.equal(r.assets.items.length, 1); assert.equal(r.assets.items[0].id, 'c'); assert.equal(r.assets.bankConfirmedUsd, '400');
});

test('Reservas: saldo de carteira on-chain NÃO é prova completa; item com holder não verificado é "informado"', async () => {
  const ctx = setup(); const { k, readerState } = ctx; const { key, mint } = await makeVerifiedToken(ctx);
  const hw = newSolWallet(); const holder = hw.address; const usdt = addAssetMint(readerState);
  readerState.balances[`${holder}|${usdt}`] = { amountRaw: '1000000000', slot: 77 };
  await k.reserves.collectOnchainItem(key, { network: 'solana', holder, assetMint: usdt, assetSymbol: 'USDT', assetDecimals: 6, unitValueUsd: '1', valuationBasis: 'market', label: 'USDT' }, ACTOR);
  let r = k.reserves.buildReport(key, {}, ACTOR);
  assert.equal(r.assets.items[0].evidenceClass, 'reported', 'holder ainda não verificado para este token');
  assert.equal(r.coverage.confirmedBps, 0);
  // endereço marcado como verificado por evidência digitada (método que o serviço não oferece mais) NÃO basta: continua informado
  k.tokens.addAddress(key, 'reserve', { network: 'solana', address: holder }, ACTOR);
  k.tokens.mutate(key, (t) => { t.reserveAddresses[0].verification = { status: 'verified', method: 'manual_evidence', verifiedAt: null, evidence: { uri: 'https://e.io/tx', description: 'prova' } }; }, 'test_manual', ACTOR);
  assert.equal(k.reserves.buildReport(key, {}, ACTOR).assets.items[0].evidenceClass, 'reported', 'evidência digitada não prova posse');
  // prova a posse por assinatura e reconstrói
  const ch = k.tokens.createAddressChallenge(key, 'reserve', { network: 'solana', address: holder });
  k.tokens.verifyAddressBySignature(key, 'reserve', { network: 'solana', address: holder, signature: hw.sign(ch.message) }, ACTOR);
  // decimais divergentes dos lidos da rede são recusados
  await assert.rejects(k.reserves.collectOnchainItem(key, { network: 'solana', holder, assetMint: usdt, assetSymbol: 'USDT', assetDecimals: 2, unitValueUsd: '1', valuationBasis: 'market' }, ACTOR), { code: 'ASSET_DECIMALS_MISMATCH' });
  // item digitado dizendo-se on-chain/banco é recusado
  assert.throws(() => k.reserves.addItem(key, bank(), ACTOR), { code: 'SOURCE_NOT_ALLOWED' });
  assert.throws(() => k.reserves.addItem(key, bank({ source: 'chain_reader', category: 'onchain', proof: { slot: 1 }, location: { network: 'solana', holder } }), ACTOR), { code: 'SOURCE_NOT_ALLOWED' });
  const it = k.reserves.listItems(key)[0]; k.reserves.removeItem(key, it.id, ACTOR);
  await k.reserves.collectOnchainItem(key, { network: 'solana', holder, assetMint: usdt, assetSymbol: 'USDT', assetDecimals: 6, unitValueUsd: '1', valuationBasis: 'market', label: 'USDT' }, ACTOR);
  r = k.reserves.buildReport(key, {}, ACTOR);
  assert.equal(r.assets.items[0].evidenceClass, 'onchain_verified');
  assert.equal(r.proofLevel, 'wallet_balances_only');
  assert.ok(r.warnings.some((w) => w.code === 'WALLET_BALANCES_ONLY'));
  assert.equal(r.assets.items[0].proof.slot, 77);
  void mint;
});

test('Reservas: sem valor de resgate declarado a cobertura é null (não inventa)', () => {
  const r = computeReserveReport({ token: tok('1000000000', null), referenceMs: T0, items: [bank()] });
  assert.equal(r.coverage.confirmedBps, null); assert.equal(r.coverage.reason, 'NO_REDEMPTION_VALUE_DECLARED');
  assert.equal(r.liabilities.totalEligibleUsd, null);
});

test('Reservas: bloqueados fora do disponível; obrigações entram no passivo; elegíveis ≤ emitidos', () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, liabilities: { eligibleTokens: '800', obligations: [{ description: 'Taxas a pagar', valueUsd: '100' }] }, items: [bank({ amount: '900' }), bank({ id: 'l', amount: '100', locked: true, lockReason: 'vesting', location: { institution: 'B', accountRef: 'L' } })] });
  assert.equal(r.liabilities.totalEligibleUsd, '900'); // 800*1 + 100
  assert.equal(r.assets.lockedVerifiedUsd, '100'); assert.equal(r.assets.availableVerifiedUsd, '900');
  // cobertura oficial é sobre TODOS os emitidos (1000 + 100 de obrigações); 'elegíveis' declarado é só informativo
  assert.equal(r.coverage.confirmedBps, 9090); assert.equal(r.coverage.availableBps, 8181); assert.equal(r.coverage.confirmedVsEligibleDeclaredBps, 11111);
  // sem o supply lido da rede não há cobertura
  const nv = computeReserveReport({ token: { ...tok(), verification: { contract: { status: 'not_checked' } } }, referenceMs: T0, items: [bank()] });
  assert.equal(nv.coverage.confirmedBps, null); assert.equal(nv.coverage.reason, 'SUPPLY_NOT_VERIFIED_ONCHAIN');
  // item com cara de 'banco confirmado' mas sem a marca do sistema fica como informado
  assert.equal(computeReserveReport({ token: tok(), referenceMs: T0, items: [bank({ trusted: false })] }).assets.bankConfirmedUsd, '0');
  assert.throws(() => computeReserveReport({ token: tok(), referenceMs: T0, liabilities: { eligibleTokens: '1001' }, items: [] }), { code: 'ELIGIBLE_EXCEEDS_ISSUED' });
});

test('Reservas: itens velhos geram alerta; valuationBasis é obrigatório (sem US$ 1 implícito)', async () => {
  const r = computeReserveReport({ token: tok(), referenceMs: T0, items: [bank({ asOf: iso(T0 - 72 * 3600_000) })] });
  assert.ok(r.warnings.some((w) => w.code === 'STALE_ITEMS'));
  const ctx = setup(); const { key } = await makeVerifiedToken(ctx);
  assert.throws(() => ctx.k.reserves.addItem(key, { ...bank(), valuationBasis: undefined }, ACTOR), { code: 'INVALID_ITEM' });
  assert.throws(() => ctx.k.reserves.addItem(key, { ...bank(), unitValueUsd: undefined }, ACTOR));
});

test('Reservas: auditoria independente só com evidência do auditor', async () => {
  const ctx = setup(); const { k } = ctx; const { key } = await makeVerifiedToken(ctx);
  k.reserves.addItem(key, bank({ id: undefined }), ACTOR, { trusted: true });
  assert.throws(() => k.reserves.buildReport(key, { claimsIndependentAudit: true }, ACTOR), { code: 'AUDIT_EVIDENCE_REQUIRED' });
  assert.throws(() => k.reserves.buildReport(key, { auditEvidence: { auditorName: 'X' } }, ACTOR), { code: 'INVALID_AUDIT_EVIDENCE' });
  assert.equal(k.reserves.buildReport(key, {}, ACTOR).audit.status, 'none');
  const ev = { auditorName: 'Auditora SA', reportSha256: 'a'.repeat(64), reportUri: 'https://auditora.com/r.pdf', signedAt: iso(), independenceStatement: true };
  const r = k.reserves.buildReport(key, { auditEvidence: ev }, ACTOR);
  assert.equal(r.audit.status, 'evidenced'); assert.match(r.audit.note, /Kiryat não é auditora/);
});

test('Reservas: relatório publicado é assinado, versionado; sem relatório → "não confirmado"', async () => {
  const ctx = setup(); const { k } = ctx; const { key } = await makeVerifiedToken(ctx);
  const v0 = k.reserves.publicView(key);
  assert.equal(v0.status, 'no_published_report'); assert.match(v0.message, /NÃO estão confirmadas/);
  k.reserves.addItem(key, bank({ id: undefined, amount: '1000' }), ACTOR, { trusted: true });
  const r = k.reserves.buildReport(key, {}, ACTOR);
  const pub = k.reserves.publish(key, r.reportId, ACTOR);
  assert.ok(k.manifests.verify(pub.manifest).valid); assert.equal(pub.manifest.type, 'reserves');
  assert.throws(() => k.reserves.publish(key, r.reportId, ACTOR), { code: 'ALREADY_PUBLISHED' });
  assert.equal(k.reserves.publicView(key).status, 'current');
  ctx.clock.advance(25 * 3600_000);
  assert.equal(k.reserves.publicView(key).status, 'stale');
  assert.equal(k.reserves.history(key).length, 1);
});
