import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedIssuer, makeVerifiedToken, tokenInput, newSolWallet, addSignedReserve, ACTOR } from './helpers.js';
import { createDomainVerifier } from '../src/issuers.js';

test('Emissor: verificação técnica exige domínio E carteira; legalCertification nunca é preenchido', async () => {
  const { k } = setup();
  const w = newSolWallet();
  const i = k.issuers.create({ name: 'Acme', authorizedNetworks: ['solana'], officialDomains: ['acme.com.br'], wallets: [{ network: 'solana', address: w.address }] }, ACTOR);
  assert.equal(i.verification.status, 'unverified');
  await k.issuers.verifyDomain(i.id, 'acme.com.br', ACTOR);
  assert.equal(k.issuers.get(i.id).verification.status, 'unverified', 'só domínio não basta');
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: w.address });
  k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR);
  const v = k.issuers.get(i.id);
  assert.equal(v.verification.status, 'technically_verified');
  assert.equal(v.verification.level, 'technical');
  assert.match(v.verification.notice, /Não constitui certificação jurídica/);
  assert.equal(v.legalCertification.status, 'not_assessed');
});

test('Emissor: assinatura de outra carteira é rejeitada; desafio não pode ser reutilizado', () => {
  const { k } = setup();
  const w = newSolWallet(); const other = newSolWallet();
  const i = k.issuers.create({ name: 'Acme', authorizedNetworks: ['solana'], wallets: [{ network: 'solana', address: w.address }] }, ACTOR);
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: w.address });
  assert.throws(() => k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: other.sign(ch.message) }, ACTOR), { code: 'INVALID_SIGNATURE' });
  k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR);
  assert.throws(() => k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR), { code: 'NO_CHALLENGE' });
});

test('Emissor: desafio expirado é rejeitado', () => {
  const { k, clock } = setup();
  const w = newSolWallet();
  const i = k.issuers.create({ name: 'Acme', wallets: [{ network: 'solana', address: w.address }] }, ACTOR);
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: w.address });
  clock.advance(16 * 60_000);
  assert.throws(() => k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR), { code: 'CHALLENGE_EXPIRED' });
});

test('Emissor: EVM sem assinatura automática; atestação manual exige evidência e fica marcada como manual', () => {
  const { k } = setup();
  const i = k.issuers.create({ name: 'Acme EVM', authorizedNetworks: ['ethereum'], wallets: [{ network: 'ethereum', address: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' }] }, ACTOR);
  const addr = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
  assert.throws(() => k.issuers.verifyWalletSignature(i.id, { network: 'ethereum', address: addr, signature: 'x' }, ACTOR), { code: 'SIGNATURE_METHOD_PENDING' });
  assert.throws(() => k.issuers.attestWalletManually(i.id, { network: 'ethereum', address: addr, evidence: { description: 'sem prova' } }, ACTOR), { code: 'EVIDENCE_REQUIRED' });
  const v = k.issuers.attestWalletManually(i.id, { network: 'ethereum', address: addr, evidence: { txHash: '0xabc', description: 'tx enviada do endereço' } }, ACTOR);
  assert.equal(v.wallets[0].verification.method, 'manual_evidence');
});

test('Emissor: rede não autorizada, domínio inválido, histórico de alterações', () => {
  const { k } = setup();
  const w = newSolWallet();
  const i = k.issuers.create({ name: 'Acme', authorizedNetworks: ['solana'] }, ACTOR);
  assert.throws(() => k.issuers.addWallet(i.id, { network: 'ethereum', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }, ACTOR), { code: 'NETWORK_NOT_AUTHORIZED' });
  assert.throws(() => k.issuers.addDomain(i.id, 'not a domain', ACTOR), { code: 'INVALID_DOMAIN' });
  k.issuers.addWallet(i.id, { network: 'solana', address: w.address }, ACTOR);
  const hist = k.changes.list('issuer', i.id);
  assert.ok(hist.some((h) => h.action === 'wallet_added'));
});

test('Verificador de domínio: TXT correto, token errado e well-known', async () => {
  const good = createDomainVerifier({ resolveTxt: async () => [['kiryat-verify=tok123']], fetchFn: async () => { throw new Error('offline'); } });
  assert.equal((await good({ domain: 'a.com', issuerId: 'i', challengeToken: 'tok123' })).ok, true);
  const bad = createDomainVerifier({ resolveTxt: async () => [['kiryat-verify=OUTRO']], fetchFn: async () => { throw new Error('offline'); } });
  assert.equal((await bad({ domain: 'a.com', issuerId: 'i', challengeToken: 'tok123' })).ok, false);
  const wk = createDomainVerifier({ resolveTxt: async () => { throw new Error('nx'); }, fetchFn: async () => ({ ok: true, json: async () => ({ issuerId: 'i', challengeToken: 'tok123' }) }) });
  const r = await wk({ domain: 'a.com', issuerId: 'i', challengeToken: 'tok123' });
  assert.equal(r.ok, true); assert.equal(r.method, 'well_known');
  const wrongIssuer = createDomainVerifier({ resolveTxt: async () => { throw new Error('nx'); }, fetchFn: async () => ({ ok: true, json: async () => ({ issuerId: 'OUTRO', challengeToken: 'tok123' }) }) });
  assert.equal((await wrongIssuer({ domain: 'a.com', issuerId: 'i', challengeToken: 'tok123' })).ok, false);
});

test('Token: registro exige rede+endereço válidos, nunca verifica sozinho', async () => {
  const ctx = setup(); const { k } = ctx;
  const { issuer, wallet } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint, { issuerAddress: wallet.address }), ACTOR);
  assert.equal(t.status, 'pending_verification');
  assert.equal(t.key, `solana:${mint}`);
  assert.match(t.tokenId, /^ktk_[0-9a-f]{20}$/);
  assert.deepEqual(t.badges, {});
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint), ACTOR), { code: 'TOKEN_EXISTS' });
});

test('Token: divergência rede/endereço, símbolo/decimais inválidos e endereço do emissor desconhecido', async () => {
  const { k } = setup();
  const { issuer } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'), ACTOR), { code: 'ADDRESS_NETWORK_MISMATCH' });
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint, { symbol: 'TOO LONG SYMBOL!!' }), ACTOR), { code: 'INVALID_SYMBOL' });
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint, { decimals: 99 }), ACTOR), { code: 'INVALID_DECIMALS' });
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint, { website: 'http://insegura.com' }), ACTOR), { code: 'INVALID_WEBSITE' });
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint, { issuerAddress: newSolWallet().address }), ACTOR), { code: 'ISSUER_ADDRESS_UNKNOWN' });
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, mint, { network: 'tron' }), ACTOR), { code: 'NETWORK_ADAPTER_PENDING' });
});

test('Token: promoção exige emissor verificado + contrato verificado on-chain', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const { issuer, wallet } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  const p1 = k.tokens.promote(t.key, ACTOR);
  assert.equal(p1.promoted, false);
  assert.ok(p1.blockers.includes('CONTRACT_NOT_VERIFIED_ONCHAIN'));
  readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { mintAuthority: null, freezeAuthority: null }, metadata: null };
  const c = await k.tokens.verifyContract(t.key, ACTOR);
  assert.equal(c.status, 'verified');
  // o mint existe e confere, mas NADA liga o token ao emissor → não promove (qualquer um poderia registrar o mint de terceiros)
  assert.equal(c.control.proven, false); assert.equal(c.control.reason, 'NO_ACTIVE_ONCHAIN_AUTHORITY');
  assert.deepEqual(k.tokens.promote(t.key, ACTOR).blockers, ['ISSUER_CONTROL_NOT_PROVEN']);
  // autoridade ativa de OUTRA carteira também não prova
  const stranger = newSolWallet().address;
  readerState.tokens[mint].authorities = { mintAuthority: stranger, freezeAuthority: null };
  assert.equal((await k.tokens.verifyContract(t.key, ACTOR)).control.reason, 'NO_AUTHORITY_IS_A_SIGNATURE_VERIFIED_ISSUER_WALLET');
  assert.equal(k.tokens.promote(t.key, ACTOR).promoted, false);
  // carteira do emissor só ATESTADA manualmente não serve como prova de controle
  k.issuers.addWallet(issuer.id, { network: 'solana', address: stranger }, ACTOR);
  k.issuers.attestWalletManually(issuer.id, { network: 'solana', address: stranger, evidence: { uri: 'https://e.io/x', description: 'digitado' } }, ACTOR);
  assert.equal((await k.tokens.verifyContract(t.key, ACTOR)).control.proven, false);
  // autoridade = carteira do emissor verificada por ASSINATURA → controle provado; supply passa a ser o lido da rede
  readerState.tokens[mint].authorities = { mintAuthority: null, updateAuthority: wallet.address };
  readerState.tokens[mint].totalSupplyRaw = '999';
  const ok = await k.tokens.verifyContract(t.key, ACTOR);
  assert.deepEqual(ok.control.via, [{ role: 'updateAuthority', address: wallet.address }]);
  assert.equal(k.tokens.promote(t.key, ACTOR).promoted, true);
  assert.equal(k.tokens.getByKey(t.key).totalSupplyRaw, '999');
  assert.throws(() => k.tokens.update(t.key, { totalSupplyRaw: '5' }, ACTOR), { code: 'SUPPLY_IS_ONCHAIN' });
});

test('Token: divergência on-chain (símbolo/decimais) reprova o contrato; supply divergente vira alerta', async () => {
  const { k, readerState } = setup();
  const { issuer } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  readerState.tokens[mint] = { standard: 'SPL Token', decimals: 9, name: 'Kiryat Dollar', symbol: 'OUTRO', totalSupplyRaw: '5', authorities: { mintAuthority: 'Autoridade11111111111111111111111111111111', freezeAuthority: null }, metadata: null };
  const c = await k.tokens.verifyContract(t.key, ACTOR);
  assert.equal(c.status, 'failed');
  assert.deepEqual(c.mismatches.map((m) => m.field).sort(), ['decimals', 'symbol']);
  assert.ok(c.warnings.some((w) => w.code === 'SUPPLY_DIVERGES'));
  assert.ok(c.warnings.some((w) => w.code === 'MINTAUTHORITY_ACTIVE'));
  assert.ok(c.warnings.some((w) => w.code === 'MINTAUTHORITY_NOT_ISSUER_CONTROLLED'));
  assert.equal(k.tokens.promote(t.key, ACTOR).promoted, false);
});

test('Token: falha do RPC não altera o estado e é auditada', async () => {
  const { k } = setup();
  const { issuer } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  await assert.rejects(() => k.tokens.verifyContract(t.key, ACTOR), { code: 'MINT_NOT_FOUND' });
  assert.equal(k.tokens.getByKey(t.key).verification.contract.status, 'not_checked');
  assert.ok(k.audit.list().some((e) => e.action === 'token.contract_check_failed'));
});

test('Token: campos de identidade são imutáveis; histórico registra alterações', async () => {
  const ctx = setup();
  const { key } = await makeVerifiedToken(ctx);
  const { k } = ctx;
  for (const f of ['symbol', 'name', 'decimals', 'address', 'network', 'issuerId', 'status']) assert.throws(() => k.tokens.update(key, { [f]: 'x' }, ACTOR), { code: 'IMMUTABLE_FIELD' });
  k.tokens.update(key, { website: 'https://novo.empresa-teste.com.br' }, ACTOR);
  assert.ok(k.changes.list('token', key).some((c) => c.action === 'updated' && c.changedFields.includes('website')));
});

test('Token: status efetivo reflete suspensão/revogação do emissor (pior caso)', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key, issuer } = await makeVerifiedToken(ctx);
  assert.equal(k.tokens.effectiveStatus(k.tokens.getByKey(key)), 'verified');
  k.issuers.suspend(issuer.id, 'investigação', ACTOR);
  assert.equal(k.tokens.effectiveStatus(k.tokens.getByKey(key)), 'suspended');
  k.issuers.revoke(issuer.id, 'fraude', ACTOR);
  assert.equal(k.tokens.effectiveStatus(k.tokens.getByKey(key)), 'revoked');
  assert.throws(() => k.tokens.register(tokenInput(issuer.id, newSolWallet().address), ACTOR), { code: 'ISSUER_NOT_ACTIVE' });
});

test('Token: revogação é terminal e exige motivo', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  assert.throws(() => k.tokens.revoke(key, '', ACTOR), { code: 'REASON_REQUIRED' });
  k.tokens.revoke(key, 'comprometido', ACTOR);
  assert.throws(() => k.tokens.update(key, { website: 'https://x.com' }, ACTOR), { code: 'TOKEN_REVOKED' });
  assert.equal(k.tokens.promote(key, ACTOR).promoted, false);
});

test('Endereços de reserva: verificação por assinatura (Solana) ou manual com evidência', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const r = newSolWallet();
  k.tokens.addAddress(key, 'reserve', { network: 'solana', address: r.address, label: 'Reserva' }, ACTOR);
  assert.equal(k.tokens.verifiedAddresses(k.tokens.getByKey(key)).length, 0);
  const ch = k.tokens.createAddressChallenge(key, 'reserve', { network: 'solana', address: r.address });
  assert.throws(() => k.tokens.verifyAddressBySignature(key, 'reserve', { network: 'solana', address: r.address, signature: newSolWallet().sign(ch.message) }, ACTOR), { code: 'INVALID_SIGNATURE' });
  k.tokens.verifyAddressBySignature(key, 'reserve', { network: 'solana', address: r.address, signature: r.sign(ch.message) }, ACTOR);
  assert.equal(k.tokens.verifiedAddresses(k.tokens.getByKey(key))[0].verification.method, 'challenge_signature');
  // Não existe verificação manual: endereço sem assinatura continua não verificado.
  const v = newSolWallet();
  k.tokens.addAddress(key, 'vault', { network: 'solana', address: v.address }, ACTOR);
  assert.equal(typeof k.tokens.verifyAddressManually, 'undefined');
  assert.equal(k.tokens.verifiedAddresses(k.tokens.getByKey(key), 'vault').length, 0);
});

test('Supply circulante: verificado apenas quando calculado on-chain; declarado fica verified=false', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const { key, mint } = await makeVerifiedToken(ctx);
  const r = newSolWallet();
  k.tokens.addAddress(key, 'reserve', { network: 'solana', address: r.address }, ACTOR);
  k.tokens.verifyAddressBySignature(key, 'reserve', { network: 'solana', address: r.address, signature: r.sign(k.tokens.createAddressChallenge(key, 'reserve', { network: 'solana', address: r.address }).message) }, ACTOR);
  readerState.balances[`${r.address}|${mint}`] = { amountRaw: '400000000000', slot: 9 };
  const c = await k.tokens.computeCirculatingSupply(key, ACTOR);
  assert.equal(c.raw, '600000000000'); assert.equal(c.verified, true);
  const d = k.tokens.setCirculatingSupplyDeclared(key, '1', ACTOR).circulatingSupply;
  assert.equal(d.verified, false);
});

test('Supply circulante dinâmico: total lido da rede no mesmo cálculo; recalcula sozinho após 24 h; falha de rede mantém o valor anterior', async () => {
  const ctx = setup(); const { k, readerState, clock } = ctx;
  const { key, mint } = await makeVerifiedToken(ctx);
  const r = addSignedReserve(k, key);
  readerState.balances[`${r.address}|${mint}`] = { amountRaw: '400000000000', slot: 9 };
  let reads = 0; const reader = k.tokens.chainReaders.solana; const readToken = reader.readToken.bind(reader);
  reader.readToken = async (a) => { reads++; return readToken(a); };

  // Nunca calculado: a primeira consulta calcula.
  assert.equal(await k.tokens.refreshCirculatingIfStale(key), true);
  let c = k.tokens.getByKey(key).circulatingSupply;
  assert.equal(c.raw, '600000000000'); assert.equal(c.totalSupplyRaw, '1000000000000'); assert.equal(c.totalSource, 'onchain'); assert.equal(c.verified, true);
  const first = c.asOf;

  // Dentro da validade não lê a rede de novo.
  clock.advance(23 * 3600_000); reads = 0;
  assert.equal(await k.tokens.refreshCirculatingIfStale(key), false); assert.equal(reads, 0);

  // Cunhagem na rede + validade vencida: recalcula com o total novo e o cadastro acompanha.
  readerState.tokens[mint].totalSupplyRaw = '1500000000000';
  clock.advance(3600_000);
  const [a, b] = await Promise.all([k.tokens.refreshCirculatingIfStale(key), k.tokens.refreshCirculatingIfStale(key)]);
  assert.equal(a, true); assert.equal(b, true); assert.equal(reads, 1, 'consultas simultâneas fazem um cálculo só');
  c = k.tokens.getByKey(key).circulatingSupply;
  assert.equal(c.raw, '1100000000000'); assert.notEqual(c.asOf, first);
  assert.equal(k.tokens.getByKey(key).totalSupplyRaw, '1500000000000');

  // Rede fora do ar: o valor anterior fica, com a data dele; nova tentativa só depois de 10 minutos.
  clock.advance(25 * 3600_000); delete readerState.balances[`${r.address}|${mint}`]; reads = 0;
  assert.equal(await k.tokens.refreshCirculatingIfStale(key), false);
  assert.deepEqual(k.tokens.getByKey(key).circulatingSupply, c);
  assert.equal(k.tokens.circulatingIsFresh(k.tokens.getByKey(key)), false);
  assert.equal(await k.tokens.refreshCirculatingIfStale(key), false); assert.equal(reads, 1, 'não insiste a cada consulta');
  clock.advance(10 * 60_000); readerState.balances[`${r.address}|${mint}`] = { amountRaw: '100000000000', slot: 11 };
  assert.equal(await k.tokens.refreshCirculatingIfStale(key), true);
  assert.equal(k.tokens.getByKey(key).circulatingSupply.raw, '1400000000000');
});

test('Supply circulante dinâmico: token sem contrato conferido não é calculado sozinho; valor declarado é trocado pelo lido da rede', async () => {
  const ctx = setup(); const { k } = ctx;
  const { issuer } = await makeVerifiedIssuer(k);
  const pending = k.tokens.register(tokenInput(issuer.id, newSolWallet().address), ACTOR);
  assert.equal(await k.tokens.refreshCirculatingIfStale(pending.key), false);
  assert.equal(k.tokens.getByKey(pending.key).circulatingSupply, null);

  const ctx2 = setup(); const { key } = await makeVerifiedToken(ctx2);
  ctx2.k.tokens.setCirculatingSupplyDeclared(key, '1', ACTOR);
  assert.equal(await ctx2.k.tokens.refreshCirculatingIfStale(key), true);
  const c = ctx2.k.tokens.getByKey(key).circulatingSupply;
  assert.equal(c.verified, true); assert.equal(c.raw, '1000000000000');
});
