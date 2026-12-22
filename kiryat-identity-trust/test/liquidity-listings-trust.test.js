import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedToken, newSolWallet, ACTOR, addSignedReserve, addAssetMint } from './helpers.js';
import { constantProductImpact } from '../src/liquidity.js';
import { handleTokenIssued, syncReserveItems, integrationStatus } from '../src/integrations/products.js';
import { tokenInput } from './helpers.js';
import { EvmReader, SolanaReader } from '../src/chain/readers.js';
import { AuthService } from '../src/auth.js';
import { Store } from '../src/core/store.js';
import { totpAt } from '../src/core/crypto.js';
import { makeClock } from './helpers.js';

const pool = (base, quote) => ({ network: 'solana', address: newSolWallet().address, protocol: 'KiryatPool', model: 'constant_product', feeBps: 30, pair: { base: { symbol: 'KUSD', address: base, decimals: 6 }, quote: { symbol: 'USDT', address: quote, decimals: 6, usdPerUnit: '1' } } });

// ---------- LIQUIDEZ ----------
test('Liquidez: impacto de preço x*y=k é calculado e cresce com o tamanho da ordem', () => {
  const a = constantProductImpact({ baseReserve: 1_000_000, quoteReserve: 1_000_000, feeBps: 30, quoteTradeSize: 1_000 });
  const b = constantProductImpact({ baseReserve: 1_000_000, quoteReserve: 1_000_000, feeBps: 30, quoteTradeSize: 100_000 });
  assert.ok(a.buyImpactPct > 0.3 && a.buyImpactPct < 0.5);
  assert.ok(b.buyImpactPct > 10);
  assert.equal(constantProductImpact({ baseReserve: 0, quoteReserve: 1, quoteTradeSize: 1 }), null);
});

test('Liquidez: pool existente NÃO significa liquidez suficiente; negociação ≠ recursos de resgate', async () => {
  const ctx = setup(); const { k } = ctx; const { key, mint } = await makeVerifiedToken(ctx);
  assert.ok(k.liquidity.view(key).limitations.some((l) => l.code === 'NO_POOL_REGISTERED'));
  const p = k.liquidity.addPool(key, pool(mint, newSolWallet().address), ACTOR);
  k.liquidity.setManualReserves(key, p.id, { baseRaw: '1000000000', quoteRaw: '1000000000' }, ACTOR);
  const v = k.liquidity.view(key);
  const codes = v.limitations.map((l) => l.code);
  assert.ok(codes.includes('TRADING_LIQUIDITY_IS_NOT_REDEMPTION_FUNDS'));
  assert.ok(codes.includes('RESERVES_NOT_VERIFIED_ONCHAIN'), 'reservas manuais sinalizadas');
  assert.ok(codes.includes('HIGH_PRICE_IMPACT'), '$100k em pool de $1k de profundidade');
  assert.ok(codes.includes('NO_PUBLISHED_RESERVES_REPORT'));
  assert.ok(codes.includes('REDEMPTION_TERMS_NOT_PUBLISHED'));
  assert.equal(v.redemption.fundsAvailableForRedemptionUsd, null);
  assert.equal(v.tradingLiquidity.pools[0].depth.quoteLiquidityUsd, 1000);
  assert.match(v.notice, /não comprova liquidez suficiente/);
  assert.ok(!JSON.stringify(v).toLowerCase().includes('liquidez suficiente":'), 'sem veredito de suficiência');
});

test('Liquidez: pool com dados velhos, e pool endereço não-verificado aparece como tal', async () => {
  const ctx = setup(); const { k, clock } = ctx; const { key, mint } = await makeVerifiedToken(ctx);
  const p = k.liquidity.addPool(key, pool(mint, newSolWallet().address), ACTOR);
  k.liquidity.setManualReserves(key, p.id, { baseRaw: '1', quoteRaw: '1' }, ACTOR);
  clock.advance(2 * 3600_000);
  const v = k.liquidity.view(key);
  assert.ok(v.limitations.some((l) => l.code === 'STALE_POOL_DATA'));
  assert.equal(v.tradingLiquidity.pools[0].addressVerified, false);
  assert.ok(v.limitations.some((l) => l.code === 'SINGLE_POOL'));
});

test('Liquidez: refresh on-chain sem leitor falha explicitamente; com adapter Kiryat Pool lê e marca verificado', async () => {
  const ctx = setup(); const { k } = ctx; const { key, mint } = await makeVerifiedToken(ctx);
  const p = k.liquidity.addPool(key, pool(mint, newSolWallet().address), ACTOR);
  await assert.rejects(() => k.liquidity.refreshPool(key, p.id), { code: 'POOL_READER_NOT_AVAILABLE' });
  const adapter = { name: 'kiryat-pool', supports: () => true, readPool: async () => ({ baseRaw: '5000000000', quoteRaw: '5000000000', ref: 'slot:1', volume24hUsd: '1234' }) };
  const ctx2 = setup({ integrations: { pool: adapter } }); const t2 = await makeVerifiedToken(ctx2);
  const p2 = ctx2.k.liquidity.addPool(t2.key, pool(t2.mint, newSolWallet().address), ACTOR);
  const r = await ctx2.k.liquidity.refreshPool(t2.key, p2.id);
  assert.equal(r.reserves.verified, true); assert.equal(r.reserves.source, 'adapter:kiryat-pool');
});

test('Liquidez: recursos de resgate vêm do relatório de reservas PUBLICADO, não do pool', async () => {
  const ctx = setup(); const { k } = ctx; const { key } = await makeVerifiedToken(ctx);
  k.liquidity.setRedemptionTerms(key, { conditions: ['KYC do titular', 'Mínimo 100 tokens'], minAmount: '100', settlementWindow: 'D+2' }, ACTOR);
  k.reserves.addItem(key, { label: 'Conta', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'p:1', asset: 'USD', amount: '500', unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'B', accountRef: '1' }, asOf: new Date(ctx.clock.now).toISOString() }, ACTOR, { trusted: true });
  const r = k.reserves.buildReport(key, {}, ACTOR); k.reserves.publish(key, r.reportId, ACTOR);
  const v = k.liquidity.view(key);
  assert.equal(v.redemption.fundsAvailableForRedemptionUsd, '500');
  assert.equal(v.redemption.terms.settlementWindow, 'D+2');
  assert.ok(!v.limitations.some((l) => l.code === 'REDEMPTION_TERMS_NOT_PUBLISHED'));
});

// ---------- LISTAGENS ----------
test('Listagens: nada é "reconhecido" sem aprovação com evidência; integração só com teste real', async () => {
  const ctx = setup(); const { k } = ctx; const { key } = await makeVerifiedToken(ctx);
  const l = k.listings.create(key, 'coingecko', { notes: 'primeira tentativa' }, ACTOR);
  assert.equal(l.status, 'draft');
  assert.throws(() => k.listings.transition(l.id, 'submitted', { submissionRef: 'x' }, ACTOR), { code: 'MUST_PREPARE_FIRST' });
  const prep = k.listings.transition(l.id, 'prepared', {}, ACTOR);
  assert.ok(prep.package.checklist.find((c) => c.item === 'marketData').ok === false);
  assert.match(prep.package.reminder, /aceitação não é garantida/);
  assert.throws(() => k.listings.transition(l.id, 'submitted', {}, ACTOR), { code: 'SUBMISSION_REF_REQUIRED' });
  k.listings.transition(l.id, 'submitted', { submissionRef: 'https://coingecko.com/ticket/1' }, ACTOR);
  assert.throws(() => k.listings.transition(l.id, 'approved', {}, ACTOR), { code: 'APPROVAL_EVIDENCE_REQUIRED' });
  assert.deepEqual(k.listings.recognitionStatus(key)[0], { platform: 'coingecko', requestStatus: 'submitted', listed: false, integrationConfirmed: false, evidenceUrl: null });
  assert.throws(() => k.listings.recordIntegrationTest(l.id, { status: 'passed', description: 'visto' }, ACTOR), { code: 'EVIDENCE_REQUIRED' });
  k.listings.transition(l.id, 'approved', { evidenceUrl: 'https://coingecko.com/coins/kusd' }, ACTOR);
  assert.equal(k.listings.recognitionStatus(key)[0].listed, true);
  assert.equal(k.listings.recognitionStatus(key)[0].integrationConfirmed, false, 'aprovado ≠ integração testada');
  k.listings.recordIntegrationTest(l.id, { status: 'passed', evidence: 'https://x/print.png', description: 'token apareceu na wallet X' }, ACTOR);
  assert.equal(k.listings.recognitionStatus(key)[0].integrationConfirmed, true);
  assert.throws(() => k.listings.transition(l.id, 'rejected', {}, ACTOR), { code: 'LISTING_CLOSED' });
  assert.throws(() => k.listings.create(key, 'plataforma-x', {}, ACTOR), { code: 'UNKNOWN_PLATFORM' });
});

// ---------- SELOS ----------
const bankItem = (ctx, amount, over = {}) => ({ label: 'Conta', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'p:1', asset: 'USD', amount, unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'B', accountRef: '1' }, asOf: new Date(ctx.clock.now).toISOString(), ...over });

async function tokenWithReserves(ctx, { amount = '1000000', extraReport = {} } = {}) {
  const { k } = ctx; const t = await makeVerifiedToken(ctx);
  k.manifests.publishToken(t.key, ACTOR);
  await k.metadata.publish(t.key, ACTOR); await k.metadata.verifyPublished(t.key, ACTOR);
  k.reserves.addItem(t.key, bankItem(ctx, amount), ACTOR, { trusted: true });
  const r = k.reserves.buildReport(t.key, { liabilities: { eligibleTokens: '1000000' }, ...extraReport }, ACTOR); k.reserves.publish(t.key, r.reportId, ACTOR);
  return t;
}

test('Selos: token recém-criado não tem NENHUM selo', async () => {
  const ctx = setup(); const t = await makeVerifiedToken(ctx);
  assert.deepEqual(Object.values(ctx.k.trust.profile(t.key).badges).map((b) => b.granted), [false, false, false, false, false]);
});

test('Selos: fluxo completo — derivados, concessão administrativa e perda automática ao envelhecer', async () => {
  const ctx = setup(); const { k, clock } = ctx; const t = await tokenWithReserves(ctx);
  let b = k.trust.profile(t.key).badges;
  assert.equal(b.identity_verified.granted, true);
  assert.equal(b.metadata_published.granted, true);
  assert.equal(b.reserves_attested.granted, true);
  assert.equal(b.backing_seal.granted, false); assert.deepEqual(b.backing_seal.missing, ['administrative_grant']);
  assert.equal(b.independent_audit.granted, false);
  assert.throws(() => k.trust.grantBackingSeal(t.key, {}, ACTOR), { code: 'NOTE_REQUIRED' });
  const seal = k.trust.grantBackingSeal(t.key, { note: 'cobertura 100% confirmada' }, ACTOR);
  assert.equal(seal.granted, true); assert.equal(seal.scope, 'verified_scope');
  clock.advance(25 * 3600_000);
  b = k.trust.profile(t.key).badges;
  assert.equal(b.reserves_attested.granted, false); assert.equal(b.backing_seal.granted, false);
  assert.ok(b.backing_seal.missing.includes('reserves_attested'));
});

test('Selos: cobertura disponível < 100% bloqueia o selo', async () => {
  const ctx = setup(); const t = await tokenWithReserves(ctx, { amount: '900000' });
  assert.throws(() => ctx.k.trust.grantBackingSeal(t.key, { note: 'tentativa' }, ACTOR), (e) => e.code === 'SEAL_BLOCKED' && e.details.blockers.includes('available_coverage_below_100pct'));
});

test('Selos: relatório novo invalida a concessão anterior; revogação do token zera selos', async () => {
  const ctx = setup(); const { k } = ctx; const t = await tokenWithReserves(ctx);
  k.trust.grantBackingSeal(t.key, { note: 'ok' }, ACTOR);
  const r2 = k.reserves.buildReport(t.key, { liabilities: { eligibleTokens: '1000000' } }, ACTOR); k.reserves.publish(t.key, r2.reportId, ACTOR);
  assert.ok(k.trust.profile(t.key).badges.backing_seal.missing.includes('report_changed_since_grant'));
  k.trust.grantBackingSeal(t.key, { note: 'reconcedido' }, ACTOR);
  assert.equal(k.trust.profile(t.key).badges.backing_seal.granted, true);
  k.tokens.revoke(t.key, 'comprometido', ACTOR);
  assert.deepEqual(k.tokens.getByKey(t.key).badges, {});
  assert.equal(k.trust.profile(t.key).badges.identity_verified.granted, false);
});

test('Selos: saldo só de carteira exige reconhecimento explícito e o escopo fica registrado', async () => {
  const ctx = setup(); const { k, readerState } = ctx; const t = await makeVerifiedToken(ctx);
  k.manifests.publishToken(t.key, ACTOR);
  const holder = addSignedReserve(k, t.key).address; const usdt = addAssetMint(readerState);
  readerState.balances[`${holder}|${usdt}`] = { amountRaw: '1000000000000', slot: 5 };
  await k.reserves.collectOnchainItem(t.key, { network: 'solana', holder, assetMint: usdt, assetSymbol: 'USDT', assetDecimals: 6, unitValueUsd: '1', valuationBasis: 'market' }, ACTOR);
  // 'elegíveis' minúsculo declarado pelo operador NÃO infla a cobertura: ela é sobre todos os emitidos
  const tiny = k.reserves.buildReport(t.key, { liabilities: { eligibleTokens: '1' } }, ACTOR);
  assert.equal(tiny.coverage.confirmedBps, 10000); assert.ok(tiny.coverage.confirmedVsEligibleDeclaredBps > 10000);
  const r = k.reserves.buildReport(t.key, {}, ACTOR); k.reserves.publish(t.key, r.reportId, ACTOR);
  assert.throws(() => k.trust.grantBackingSeal(t.key, { note: 'x' }, ACTOR), (e) => e.details.blockers.includes('wallet_balances_only_requires_acknowledgement'));
  const seal = k.trust.grantBackingSeal(t.key, { note: 'lastro on-chain', acknowledgeWalletOnly: true }, ACTOR);
  assert.equal(seal.scope, 'onchain_wallet_balances_only');
});

test('Selos: auditoria independente só com evidência e dentro de 365 dias', async () => {
  const ctx = setup(); const { k, clock } = ctx; const t = await tokenWithReserves(ctx, { extraReport: { auditEvidence: { auditorName: 'Auditora SA', reportSha256: 'b'.repeat(64), reportUri: 'https://a.com/r.pdf', signedAt: new Date(ctx.clock.now).toISOString(), independenceStatement: true } } });
  assert.equal(k.trust.profile(t.key).badges.independent_audit.granted, true);
  clock.advance(366 * 86_400_000);
  assert.equal(k.trust.profile(t.key).badges.independent_audit.granted, false);
});

// ---------- INTEGRAÇÃO COM PRODUTOS ----------
test('Integração Casa da Moeda: cria registro, publica metadados, verifica, promove, publica manifesto — e NÃO concede selos', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const { makeVerifiedIssuer } = await import('./helpers.js');
  const { issuer, wallet } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { updateAuthority: wallet.address }, metadata: null };
  const { issuerId: _i, ...tok } = tokenInput(issuer.id, mint, { issuerAddress: wallet.address });
  const ev = { eventId: 'evt-1', issuerId: issuer.id, token: tok, reserveAddresses: [{ role: 'reserve', network: 'solana', address: newSolWallet().address }] };
  // sem a permissão de verificar tokens o evento só cadastra e confere: não promove, não assina manifesto
  const plain = await handleTokenIssued({ ...ev, eventId: 'evt-0', token: { ...tok, address: (() => { const m2 = newSolWallet().address; readerState.tokens[m2] = { ...readerState.tokens[mint] }; return m2; })(), symbol: 'KUSD2', name: 'Kiryat Dollar' }, reserveAddresses: [] }, k);
  assert.equal(plain.status, 'pending_verification'); assert.equal(plain.steps.find((s) => s.step === 'promote').status, 'skipped');
  k.tokens.revoke(plain.tokenKey, 'limpeza do cenário', ACTOR);
  const out = await handleTokenIssued(ev, k, 'integration:tester', { allowPromote: true });
  assert.equal(out.status, 'verified');
  const by = Object.fromEntries(out.steps.map((s) => [s.step, s.status]));
  assert.equal(by.register, 'ok'); assert.equal(by.metadata, 'ok'); assert.equal(by.verify_contract, 'ok'); assert.equal(by.promote, 'ok'); assert.equal(by.manifest, 'skipped', 'manifesto assinado exige a rota própria com OTP'); assert.equal(by.badges, 'not_granted');
  assert.equal(k.manifests.latest('token', out.tokenKey), null);
  assert.equal(k.trust.profile(out.tokenKey).badges.backing_seal.granted, false);
  assert.equal(k.tokens.getByKey(out.tokenKey).reserveAddresses[0].verification.status, 'unverified');
  const again = await handleTokenIssued(ev, k);
  assert.equal(again.idempotent, true); assert.equal(k.tokens.all().length, 2);
});

test('Integração: sem armazenamento/leitor os passos são "skipped" e o token fica pendente (nada simulado)', async () => {
  const ctx = setup({ storages: [] }); const { k } = ctx;
  const { makeVerifiedIssuer } = await import('./helpers.js');
  const { issuer } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const { issuerId: _i, ...tok } = tokenInput(issuer.id, mint);
  const out = await handleTokenIssued({ eventId: 'e2', issuerId: issuer.id, token: tok }, k, 'integration:tester', { allowPromote: true });
  const by = Object.fromEntries(out.steps.map((s) => [s.step, s.status]));
  assert.equal(by.metadata, 'skipped');
  assert.equal(by.verify_contract, 'failed'); // leitor falso não conhece o mint
  assert.equal(by.promote, 'blocked'); assert.equal(out.status, 'pending_verification');
});

test('Integração: produtos não conectados reportam not_connected; Reserve Monitor conectado alimenta itens', async () => {
  const ctx = setup(); const st = integrationStatus(ctx.k.integrations);
  assert.ok(st.every((s) => s.connected === false && s.reason === 'adapter_not_configured'));
  await assert.rejects(() => syncReserveItems(ctx.k, 'x', 'reserveMonitor', ACTOR), { code: 'INTEGRATION_NOT_CONNECTED' });
  const rm = { name: 'rm', listReserveItems: async () => [{ label: 'Conta DPL', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'p:9', asset: 'USD', amount: '10', unitValueUsd: '1', valuationBasis: 'contractual', location: { institution: 'B', accountRef: '9' }, asOf: new Date(T0()).toISOString() }] };
  const ctx2 = setup({ integrations: { reserveMonitor: rm } }); const t = await makeVerifiedToken(ctx2);
  const r = await syncReserveItems(ctx2.k, t.key, 'reserveMonitor', ACTOR);
  assert.equal(r.added, 1); assert.equal(ctx2.k.reserves.listItems(t.key).length, 1);
});
function T0() { return Date.parse('2026-12-15T12:00:00Z'); }

// ---------- LEITORES ON-CHAIN (respostas simuladas; NÃO são testes contra RPC real) ----------
const rpcOk = (result) => async () => ({ ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
const abiString = (s) => '0x' + '20'.padStart(64, '0') + Buffer.from(s).length.toString(16).padStart(64, '0') + Buffer.from(s).toString('hex').padEnd(64, '0');

test('EvmReader: decodifica ERC-20, faz fallback entre RPCs e rejeita endereço sem contrato', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    if (url.includes('down')) throw new Error('timeout');
    const { method, params } = JSON.parse(init.body);
    const data = params[0]?.data;
    const r = method === 'eth_getCode' ? '0x6080' : method === 'eth_blockNumber' ? '0x10' : data === '0x313ce567' ? '0x' + '12'.padStart(64, '0') : data === '0x06fdde03' ? abiString('Kiryat Dollar') : data === '0x95d89b41' ? abiString('KUSD') : '0x' + (5000).toString(16).padStart(64, '0');
    return { ok: true, json: async () => ({ result: r }) };
  };
  const r = new EvmReader({ rpcUrls: { ethereum: ['https://down.rpc/x', 'https://ok.rpc/x'] }, fetchFn });
  const t = await r.readToken({ network: 'ethereum', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' });
  assert.deepEqual([t.decimals, t.name, t.symbol, t.totalSupplyRaw, t.observedAt.block], [18, 'Kiryat Dollar', 'KUSD', '5000', 16]);
  assert.ok(calls.some((c) => c.includes('down')) && calls.some((c) => c.includes('ok.rpc')));
  const none = new EvmReader({ rpcUrls: { ethereum: ['https://ok.rpc/x'] }, fetchFn: async (u, i) => ({ ok: true, json: async () => ({ result: '0x' }) }) });
  await assert.rejects(() => none.readToken({ network: 'ethereum', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }), { code: 'NOT_A_CONTRACT' });
  await assert.rejects(() => new EvmReader({ rpcUrls: { ethereum: ['https://down.rpc/x'] }, fetchFn }).readToken({ network: 'ethereum', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }), { code: 'RPC_UNAVAILABLE' });
  await assert.rejects(() => new EvmReader({ rpcUrls: {}, fetchFn }).readToken({ network: 'base', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }), { code: 'RPC_NOT_CONFIGURED' });
});

test('SolanaReader: lê mint SPL/Token-2022, autoridades e metadados da extensão; rejeita não-mint', async () => {
  const mintInfo = (owner, extra = {}) => ({ context: { slot: 42 }, value: { owner, data: { parsed: { type: 'mint', info: { decimals: 6, supply: '1000', mintAuthority: 'Auth111', freezeAuthority: null, ...extra } } } } });
  const t22 = new SolanaReader({ rpcUrls: { solana: ['https://rpc.x'] }, fetchFn: rpcOk(mintInfo('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', { extensions: [{ extension: 'tokenMetadata', state: { name: 'N', symbol: 'S', uri: 'https://m/j.json', updateAuthority: 'UA' } }] })) });
  const a = await t22.readToken({ network: 'solana', address: 'M' });
  assert.equal(a.standard, 'Token-2022'); assert.equal(a.symbol, 'S'); assert.equal(a.authorities.mintAuthority, 'Auth111'); assert.equal(a.metadata.uri, 'https://m/j.json'); assert.equal(a.observedAt.slot, 42);
  const spl = new SolanaReader({ rpcUrls: { solana: ['https://rpc.x'] }, fetchFn: rpcOk(mintInfo('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')) });
  const b = await spl.readToken({ network: 'solana', address: 'M' });
  assert.equal(b.standard, 'SPL Token'); assert.equal(b.symbol, null);
  await assert.rejects(() => new SolanaReader({ rpcUrls: { solana: ['https://rpc.x'] }, fetchFn: rpcOk({ context: {}, value: { owner: 'System1111', data: { parsed: { type: 'account' } } } }) }).readToken({ network: 'solana', address: 'M' }), { code: 'NOT_A_MINT' });
  await assert.rejects(() => new SolanaReader({ rpcUrls: { solana: ['https://rpc.x'] }, fetchFn: rpcOk({ context: {}, value: null }) }).readToken({ network: 'solana', address: 'M' }), { code: 'MINT_NOT_FOUND' });
  const bal = new SolanaReader({ rpcUrls: { solana: ['https://rpc.x'] }, fetchFn: rpcOk({ context: { slot: 7 }, value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: '300' } } } } } }, { account: { data: { parsed: { info: { tokenAmount: { amount: '200' } } } } } }] }) });
  assert.deepEqual(await bal.readBalance({ network: 'solana', holder: 'H', token: 'M' }), { amountRaw: '500', slot: 7 });
});

// ---------- AUTENTICAÇÃO FORTE ----------
function authFixture() {
  const clock = makeClock(); const store = new Store();
  const audit = { events: [], record(e) { this.events.push(e); } };
  const auth = new AuthService({ store, audit, clock: clock.fn, dataKey: 'cd'.repeat(32) });
  return { clock, auth, audit };
}

test('Auth: chave + TOTP; OTP reutilizado é rejeitado; papéis restringem permissões', () => {
  const { clock, auth } = authFixture();
  const c = auth.createUser({ name: 'Ana', role: 'operator' }, 'root');
  const otp = totpAt(c.totpSecret, clock.now);
  const u = auth.authenticate({ apiKey: c.apiKey, otp });
  assert.equal(u.role, 'operator');
  assert.throws(() => auth.authenticate({ apiKey: c.apiKey, otp }), { code: 'UNAUTHORIZED' }, 'replay');
  assert.ok(auth.can(u, 'token.write')); assert.ok(!auth.can(u, 'revoke')); assert.ok(!auth.can(u, 'manifest.publish'));
  assert.throws(() => auth.require(u, 'revoke'), { code: 'FORBIDDEN' });
  assert.throws(() => auth.require(null, 'revoke'), { code: 'UNAUTHORIZED' });
  clock.advance(30_000);
  assert.ok(auth.authenticate({ apiKey: c.apiKey, otp: totpAt(c.totpSecret, clock.now) }));
});

test('Auth: chave errada, OTP errado e usuário desativado dão a MESMA resposta genérica', () => {
  const { clock, auth } = authFixture();
  const c = auth.createUser({ name: 'Ana', role: 'admin' }, 'root');
  const msgs = new Set();
  for (const args of [{ apiKey: 'kyk_000000000000_' + '0'.repeat(48), otp: '123456' }, { apiKey: c.apiKey, otp: '000000' }, { apiKey: c.apiKey.slice(0, -1) + '0', otp: totpAt(c.totpSecret, clock.now) }]) {
    try { auth.authenticate(args); } catch (e) { msgs.add(e.code + e.message); }
  }
  assert.equal(msgs.size, 1);
  auth.setDisabled(c.user.id, true, 'root');
  assert.throws(() => auth.authenticate({ apiKey: c.apiKey, otp: totpAt(c.totpSecret, clock.now) }), { code: 'UNAUTHORIZED' });
});

test('Auth: bloqueio após falhas repetidas; segredos nunca ficam em claro no armazenamento', () => {
  const { clock, auth } = authFixture();
  const c = auth.createUser({ name: 'Ana', role: 'admin' }, 'root');
  for (let i = 0; i < 5; i++) assert.throws(() => auth.authenticate({ apiKey: c.apiKey, otp: '000000', ip: '1.1.1.1' }), { code: 'UNAUTHORIZED' });
  assert.throws(() => auth.authenticate({ apiKey: c.apiKey, otp: totpAt(c.totpSecret, clock.now), ip: '1.1.1.1' }), { code: 'AUTH_LOCKED' });
  clock.advance(16 * 60_000);
  assert.ok(auth.authenticate({ apiKey: c.apiKey, otp: totpAt(c.totpSecret, clock.now), ip: '1.1.1.1' }));
  const raw = JSON.stringify(auth.store.list('users'));
  assert.ok(!raw.includes(c.totpSecret)); assert.ok(!raw.includes(c.apiKey.split('_')[2]));
});

test('Auth: rotação de chave invalida a anterior', () => {
  const { clock, auth } = authFixture();
  const c = auth.createUser({ name: 'Ana', role: 'viewer' }, 'root');
  const n = auth.rotateApiKey(c.user.id, 'root');
  assert.throws(() => auth.authenticate({ apiKey: c.apiKey, otp: totpAt(c.totpSecret, clock.now) }), { code: 'UNAUTHORIZED' });
  assert.ok(auth.authenticate({ apiKey: n.apiKey, otp: totpAt(c.totpSecret, clock.now) }));
});
