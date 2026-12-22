// Etapa 3.2 — quatro papéis separados, proveniência declarada, histórico de autoridades e atestado de identidade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedIssuer, makeVerifiedToken, newSolWallet, tokenInput, ACTOR } from './helpers.js';
import { createApp } from '../src/api/app.js';

const onchain = (over = {}) => ({ standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: 100 }, ...over });
const SIG = '5'.repeat(88);

test('papéis: criador, candidato a emissor, deployer, mint authority e plataforma ficam separados', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const creator = newSolWallet(); const deployer = newSolWallet(); const program = newSolWallet(); const pool = newSolWallet(); const mint = newSolWallet().address;
  const cand = k.issuers.create({ name: 'Criador ainda não verificado', authorizedNetworks: ['solana'], wallets: [{ network: 'solana', address: creator.address }] }, ACTOR);
  readerState.tokens[mint] = onchain({ authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: pool.address } });
  const t = k.tokens.register(tokenInput(cand.id, mint, { provenance: { platform: 'kiryat-bit', programId: program.address, poolAddress: pool.address, creatorWallet: creator.address, deployer: deployer.address, creationSignature: SIG } }), ACTOR);

  let r = k.tokens.roles(k.tokens.getByKey(t.key));
  assert.deepEqual(r.creator, { wallet: creator.address, source: 'declared' });
  assert.equal(r.officialIssuer, null, 'candidato não é emissor oficial');
  assert.equal(r.issuerCandidate.issuerId, cand.id); assert.equal(r.issuerCandidate.verificationStatus, 'unverified');
  assert.deepEqual(r.technicalDeployer, { wallet: deployer.address, programId: program.address, source: 'declared' });
  assert.deepEqual(r.currentMintAuthority, { status: 'not_checked' });
  assert.deepEqual(r.platform, { id: 'kiryat-bit', role: 'creation_infrastructure', isIssuer: false });

  await k.tokens.verifyContract(t.key, ACTOR);
  r = k.tokens.roles(k.tokens.getByKey(t.key));
  assert.equal(r.currentMintAuthority.address, null); assert.equal(r.currentMintAuthority.revoked, true); assert.equal(r.currentMintAuthority.slot, 100);
  // a plataforma nunca aparece como emissor, e o deployer não vira emissor por ter feito o deploy
  assert.notEqual(r.issuerCandidate.name, 'kiryat-bit');
  assert.equal(k.tokens.promote(t.key, ACTOR).promoted, false);
});

test('papéis: o candidato só vira emissor oficial depois de verificado pelo Ident', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const r = k.tokens.roles(k.tokens.getByKey(key));
  assert.equal(r.issuerCandidate, null);
  assert.equal(r.officialIssuer.verificationStatus, 'technically_verified');
  assert.equal(r.creator, null, 'sem proveniência declarada não se inventa criador');
  assert.equal(r.platform, null); assert.equal(r.technicalDeployer, null);
});

test('proveniência: validação de formato; sem o campo o cadastro segue igual ao de antes', async () => {
  const ctx = setup(); const { k } = ctx;
  const { issuer } = await makeVerifiedIssuer(k);
  const reg = (provenance) => k.tokens.register(tokenInput(issuer.id, newSolWallet().address, { symbol: 'T' + Math.random().toString(36).slice(2, 7).toUpperCase(), name: 'Tok ' + Math.random(), provenance }), ACTOR);
  assert.throws(() => reg('texto'), { code: 'INVALID_PROVENANCE' });
  assert.throws(() => reg({ creatorWallet: 'nao-e-endereco' }), { code: 'INVALID_PROVENANCE' });
  assert.throws(() => reg({ platform: 'Kiryat Bit' }), { code: 'INVALID_PROVENANCE' });
  assert.throws(() => reg({ creationSignature: 'curta' }), { code: 'INVALID_PROVENANCE' });
  const sem = reg(undefined);
  assert.equal(sem.provenance, null); assert.deepEqual(sem.authorityHistory, []);
  const com = reg({ platform: 'kiryat-bit', creationSignature: SIG });
  assert.equal(com.provenance.source, 'declared'); assert.equal(com.provenance.creatorWallet, null);
});

test('histórico de autoridades: linha de base, troca, revogação; só acrescenta', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const { issuer } = await makeVerifiedIssuer(k);
  const a1 = newSolWallet().address; const a2 = newSolWallet().address; const mint = newSolWallet().address;
  readerState.tokens[mint] = onchain({ authorities: { mintAuthority: a1, freezeAuthority: a1, updateAuthority: null }, observedAt: { slot: 10 } });
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  await k.tokens.verifyContract(t.key, ACTOR);
  let h = k.tokens.getByKey(t.key).authorityHistory;
  assert.deepEqual(h.map((e) => [e.kind, e.role, e.from, e.to, e.slot]), [['baseline', 'mintAuthority', null, a1, 10], ['baseline', 'freezeAuthority', null, a1, 10], ['baseline', 'updateAuthority', null, null, 10]]);

  await k.tokens.verifyContract(t.key, ACTOR); // nada mudou → nada novo
  assert.equal(k.tokens.getByKey(t.key).authorityHistory.length, 3);

  readerState.tokens[mint] = onchain({ authorities: { mintAuthority: a2, freezeAuthority: null, updateAuthority: null }, observedAt: { slot: 20 } });
  await k.tokens.verifyContract(t.key, ACTOR);
  h = k.tokens.getByKey(t.key).authorityHistory;
  assert.deepEqual(h.slice(3).map((e) => [e.kind, e.role, e.from, e.to, e.slot]), [['changed', 'mintAuthority', a1, a2, 20], ['revoked', 'freezeAuthority', a1, null, 20]]);
  assert.deepEqual(h.slice(0, 3).map((e) => e.kind), ['baseline', 'baseline', 'baseline'], 'registros antigos intactos');
  const audit = k.audit.list({ limit: 50 }).filter((e) => e.action === 'token.authority_changed');
  assert.equal(audit.length, 1); assert.equal(audit[0].details.changes.length, 2);
  assert.equal(k.tokens.roles(k.tokens.getByKey(t.key)).currentMintAuthority.address, a2);
});

test('mudança de autoridade em token JÁ verificado abre revisão', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  const { key, mint, wallet } = await makeVerifiedToken(ctx);
  assert.equal(k.tokens.getByKey(key).reviewFlags.filter((f) => f.type === 'authority_changed').length, 0);
  const intruso = newSolWallet().address;
  readerState.tokens[mint] = { ...readerState.tokens[mint], authorities: { mintAuthority: intruso, freezeAuthority: null, updateAuthority: wallet.address }, observedAt: { slot: 999 } };
  await k.tokens.verifyContract(key, ACTOR);
  const flags = k.tokens.getByKey(key).reviewFlags.filter((f) => f.type === 'authority_changed');
  assert.equal(flags.length, 1); assert.equal(flags[0].status, 'open');
  assert.deepEqual([flags[0].changes[0].role, flags[0].changes[0].to], ['mintAuthority', intruso]);
});

test('atestado de identidade: sem dado pessoal, pendente até decisão humana, quem envia não aprova', async () => {
  const ctx = setup(); const { k } = ctx;
  const w = newSolWallet();
  const i = k.issuers.create({ name: 'Pessoa física', authorizedNetworks: ['solana'], wallets: [{ network: 'solana', address: w.address }] }, ACTOR);
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: w.address });
  k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR);
  assert.equal(k.issuers.get(i.id).verification.status, 'unverified', 'carteira sozinha não basta');

  const base = { provider: 'kiryat-bit', subjectType: 'natural_person', level: 'kyc-approved', approvedAt: '2026-12-01T00:00:00Z' };
  for (const ref of ['52998224725', '529.982.247-25', 'cpf-52998224725', '11.222.333/0001-81', 'ana@exemplo.com', 'Ana Souza', 'abc']) assert.throws(() => k.issuers.addIdentityAttestation(i.id, { ...base, subjectRef: ref }, 'svc:kiryat-bit'), { code: 'INVALID_ATTESTATION' }, ref);
  assert.throws(() => k.issuers.addIdentityAttestation(i.id, { ...base, subjectRef: 'usr_9f3a7c21d4', subjectType: 'alien' }, 'svc:kiryat-bit'), { code: 'INVALID_ATTESTATION' });

  // identificadores opacos comuns são aceitos (hex, base32, uuid)
  for (const ok of ['kyc_mfrggzdfmztwq2lk', '3f9a7c21-d4e5-4b6a-9c8d-1e2f3a4b5c6d']) k.issuers.addIdentityAttestation(k.issuers.create({ name: 'Tmp ' + ok, authorizedNetworks: ['solana'] }, ACTOR).id, { ...base, subjectRef: ok }, 'svc:kiryat-bit');
  const a = k.issuers.addIdentityAttestation(i.id, { ...base, subjectRef: 'usr_9f3a7c21d4' }, 'svc:kiryat-bit');
  assert.equal(a.status, 'pending_review');
  assert.equal(k.issuers.get(i.id).verification.status, 'unverified', 'atestado pendente não verifica ninguém');
  assert.throws(() => k.issuers.addIdentityAttestation(i.id, { ...base, subjectRef: 'usr_9f3a7c21d4' }, 'svc:kiryat-bit'), { code: 'ATTESTATION_EXISTS' });
  assert.throws(() => k.issuers.reviewIdentityAttestation(i.id, a.id, { approve: true }, 'svc:kiryat-bit'), { code: 'SELF_REVIEW_NOT_ALLOWED' });
  assert.throws(() => k.issuers.reviewIdentityAttestation(i.id, a.id, { approve: 'sim' }, 'operador'), { code: 'INVALID_REVIEW' });

  k.issuers.reviewIdentityAttestation(i.id, a.id, { approve: true, note: 'conferido' }, 'operador');
  const v = k.issuers.get(i.id).verification;
  assert.equal(v.status, 'technically_verified'); assert.equal(v.identityBasis, 'attestation');
  assert.throws(() => k.issuers.reviewIdentityAttestation(i.id, a.id, { approve: false }, 'operador'), { code: 'ATTESTATION_ALREADY_REVIEWED' });
  // visão pública: mostra que há identidade aprovada, nunca a referência do titular
  const pub = JSON.stringify(k.issuers.publicView(i.id));
  assert.equal(pub.includes('usr_9f3a7c21d4'), false); assert.equal(pub.includes('"provider":"kiryat-bit"'), true);
});

test('atestado rejeitado não verifica; emissor com domínio continua funcionando como antes', async () => {
  const ctx = setup(); const { k } = ctx;
  const w = newSolWallet();
  const i = k.issuers.create({ name: 'Outra pessoa', authorizedNetworks: ['solana'], wallets: [{ network: 'solana', address: w.address }] }, ACTOR);
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: w.address });
  k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: w.address, signature: w.sign(ch.message) }, ACTOR);
  const a = k.issuers.addIdentityAttestation(i.id, { provider: 'kiryat-bit', subjectRef: 'usr_aaaaaaaa01', subjectType: 'natural_person' }, 'svc:kiryat-bit');
  k.issuers.reviewIdentityAttestation(i.id, a.id, { approve: false }, 'operador');
  assert.equal(k.issuers.get(i.id).verification.status, 'unverified');
  const { issuer } = await makeVerifiedIssuer(k, { name: 'Com domínio', domain: 'com-dominio.com.br' });
  assert.equal(issuer.verification.status, 'technically_verified'); assert.equal(issuer.verification.identityBasis, 'domain');
});

test('API pública expõe roles, provenance e authorityHistory no detalhe do token', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key, mint } = await makeVerifiedToken(ctx);
  const app = createApp(k);
  const r = await app.handleRequest({ method: 'GET', url: `/api/v1/tokens/solana/${mint}`, headers: {}, ip: '10.0.0.1' });
  const j = JSON.parse(r.body);
  assert.equal(r.status, 200);
  assert.equal(j.roles.officialIssuer.verificationStatus, 'technically_verified');
  assert.equal(j.provenance, null);
  assert.equal(j.authorityHistory.length, 3); assert.equal(j.authorityHistory[0].kind, 'baseline');
  assert.ok(key);
});
