// Etapa 3.4 — rotas servidor-servidor: cadastro de candidato a emissor, vínculo de carteira, atestado, evento de token
// criado e consulta da prova de controle. Fluxo completo pela API, com o token OAuth de verdade.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createKiryat } from '../src/index.js';
import { Store } from '../src/core/store.js';
import { createApp } from '../src/api/app.js';
import { generateEd25519KeyPair, keyIdOf, base58Decode } from '../src/core/crypto.js';
import { signJwt, ASSERTION_TYPE } from '../src/service-auth.js';
import { findProgramAddress } from '../src/chain/solana-pda.js';
import { DEFAULT_VAULT_PROGRAMS, UPGRADEABLE_LOADER } from '../src/chain/control-proofs.js';
import { makeClock, newSolWallet, fakeReader } from './helpers.js';

const ISSUER = 'https://ident.exemplo.test';
const PROGRAM = DEFAULT_VAULT_PROGRAMS.solana[0].programId;
const b = (a) => Buffer.from(base58Decode(a));
const DISC = crypto.createHash('sha256').update('account:Pool').digest().subarray(0, 8);
const SIG = '3'.repeat(88);

function world() {
  const clock = makeClock();
  const readerState = { tokens: {}, balances: {} }; const reader = fakeReader(readerState);
  const raw = new Map(); const txs = new Map(); const programData = newSolWallet().address;
  raw.set(PROGRAM, { owner: UPGRADEABLE_LOADER, executable: true, data: Buffer.concat([Buffer.from([2, 0, 0, 0]), b(programData)]) });
  const pd = Buffer.alloc(45); pd.writeUInt32LE(3, 0); pd[12] = 1; b(newSolWallet().address).copy(pd, 13); raw.set(programData, { owner: UPGRADEABLE_LOADER, data: pd });
  reader.readAccountRaw = async ({ address }) => { const a = raw.get(address); return a ? { lamports: 1, slot: 900, executable: false, ...a } : null; };
  reader.readTransaction = async ({ signature }) => txs.get(signature) ?? null;
  const k = createKiryat({ store: new Store(), clock: clock.fn, chainReaders: { solana: reader }, dataKey: 'cd'.repeat(32), serviceAuth: { signingKeyPem: generateEd25519KeyPair().privateKeyPem, issuer: ISSUER } });
  const app = createApp(k);
  const req = async (method, url, { body, form, token } = {}) => {
    const h = {}; let rawBody = null;
    if (form) { rawBody = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; } else if (body !== undefined) { rawBody = JSON.stringify(body); h['content-type'] = 'application/json'; }
    if (token) h.authorization = `Bearer ${token}`;
    const r = await app.handleRequest({ method, url, headers: h, body: rawBody, ip: '10.1.1.1' });
    return { status: r.status, json: r.body ? JSON.parse(r.body) : null };
  };
  const client = async (clientId, allowedScopes) => {
    const kp = generateEd25519KeyPair(); k.serviceAuth.createClient({ clientId, name: clientId, allowedScopes, publicKeyPem: kp.publicKeyPem }, 'adm');
    const now = Math.floor(clock.now / 1000);
    const assertion = signJwt({ header: { kid: keyIdOf(kp.publicKeyPem) }, payload: { iss: clientId, sub: clientId, aud: `${ISSUER}/oauth/token`, iat: now, exp: now + 60, jti: crypto.randomBytes(12).toString('hex') }, privateKey: kp.privateKeyPem });
    const t = await req('POST', '/oauth/token', { form: { grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion } });
    assert.equal(t.status, 200, JSON.stringify(t.json));
    return t.json.access_token;
  };
  /** Publica "na rede" um mint com cofre do verum_protocol administrado por `authority`. */
  const mintWithVault = (authority, { name = 'Moeda Teste', symbol = 'MTS' } = {}) => {
    const mint = newSolWallet().address; const pool = findProgramAddress([Buffer.from('mf_pool'), b(mint)], PROGRAM).address;
    raw.set(pool, { owner: PROGRAM, data: Buffer.concat([DISC, b(authority), Buffer.alloc(32), b(mint), b(newSolWallet().address), b(newSolWallet().address), b(newSolWallet().address), Buffer.from([9, 6]), Buffer.alloc(64)]) });
    readerState.tokens[mint] = { standard: 'SPL Token', decimals: 9, name, symbol, totalSupplyRaw: '1000000000000000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: pool }, metadata: null, observedAt: { slot: 900 } };
    return { mint, pool };
  };
  return { k, clock, req, client, mintWithVault, txs };
}
const BIT = ['issuers:register', 'tokens:register', 'tokens:read'];
const SCAN = ['tokens:read', 'verification:read'];
const CRIADOR_PADRAO = newSolWallet().address;
/** Evento kiryat.token.issued/2 completo e válido; `over` troca campos de topo. */
const evento = (mint, issuerId, { name = 'Moeda Teste', symbol = 'MTS', creator = CRIADOR_PADRAO, pool = null, over = {} } = {}) => ({ schema: 'kiryat.token.issued/2', eventId: `kiryat.token.issued:solana:${mint}`, occurredAt: '2026-12-21T09:00:05.000Z', issuerId,
  token: { network: 'solana', mintAddress: mint, name, symbol, decimals: 9, supplyRaw: '1' }, provenance: { programId: PROGRAM, creatorWallet: creator, creationSignature: SIG, ...(pool ? { poolAddress: pool } : {}) }, confirmation: { commitment: 'finalized', slot: 880 }, ...over });

test('fluxo completo Bit → Ident: candidato, carteira assinada, atestado, evento, decisão do operador, prova por PDA', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT); const scan = await w.client('kiryat-scan', SCAN);
  const creator = newSolWallet(); const { mint, pool } = w.mintWithVault(creator.address);

  // 1) candidato a emissor — nasce NÃO verificado; repetir é idempotente
  const body = { externalRef: 'usr_mfrggzdfmztwq2lk', name: 'Criadora Exemplo', subjectType: 'natural_person', authorizedNetworks: ['solana'] };
  const c1 = await w.req('POST', '/api/v1/service/issuers', { token: bit, body });
  assert.equal(c1.status, 201, JSON.stringify(c1.json)); assert.equal(c1.json.created, true); assert.equal(c1.json.verification.status, 'unverified');
  const c2 = await w.req('POST', '/api/v1/service/issuers', { token: bit, body });
  assert.equal(c2.status, 200); assert.equal(c2.json.created, false); assert.equal(c2.json.issuerId, c1.json.issuerId);
  const issuerId = c1.json.issuerId;

  // 2) evento de token criado — registra, confere na rede, NÃO promove
  const event = evento(mint, issuerId, { over: { provenance: { platform: 'outra-plataforma', programId: PROGRAM, poolAddress: pool, creatorWallet: creator.address, deployer: creator.address, creationSignature: SIG } } });
  w.txs.set(SIG, { slot: 880, blockTime: '2026-12-21T09:00:00.000Z', err: null, accountKeys: [{ pubkey: creator.address, signer: true }, { pubkey: mint, signer: true }, { pubkey: PROGRAM, signer: false }] });
  const e1 = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: event });
  assert.equal(e1.status, 201, JSON.stringify(e1.json));
  assert.equal(e1.json.eventId, event.eventId); assert.equal(e1.json.status, 'pending_verification');
  const step = (n) => e1.json.steps.find((s) => s.step === n);
  assert.equal(step('register').status, 'ok'); assert.equal(step('verify_contract').status, 'ok');
  assert.deepEqual(step('promote'), { step: 'promote', status: 'skipped', reason: 'REQUIRES_TOKEN_VERIFY_PERMISSION' });
  const e2 = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: event });
  assert.equal(e2.status, 200); assert.equal(e2.json.idempotent, true);

  // 3) o Scan consulta: estrutura do cofre conferida, mas controle ainda NÃO provado (carteira não assinou)
  let ctl = await w.req('GET', `/api/v1/service/tokens/solana/${mint}/control`, { token: scan });
  assert.equal(ctl.status, 200);
  assert.equal(ctl.json.control.pda.ok, true); assert.equal(ctl.json.control.proven, false);
  assert.equal(ctl.json.control.reason, 'PDA_CONTROLLER_NOT_A_SIGNATURE_VERIFIED_ISSUER_WALLET');
  assert.equal(ctl.json.roles.platform.id, 'kiryat-bit', 'a plataforma é quem autenticou, não o que o corpo declarou');
  assert.equal(ctl.json.roles.platform.isIssuer, false); assert.equal(ctl.json.roles.officialIssuer, null);
  assert.equal(ctl.json.roles.creator.source, 'onchain'); assert.equal(ctl.json.supply, undefined);
  assert.deepEqual(ctl.json.promotionBlockers.sort(), ['ISSUER_CONTROL_NOT_PROVEN', 'ISSUER_NOT_TECHNICALLY_VERIFIED']);
  // o supply declarado pelo Bit ("1") foi substituído pelo lido da rede
  assert.equal((await w.req('GET', `/api/v1/service/tokens/solana/${mint}`, { token: scan })).json.totalSupplyRaw, '1000000000000000');

  // 4) vínculo da carteira: desafio do Ident, assinatura feita pela carteira do criador
  const ch = await w.req('POST', `/api/v1/service/issuers/${issuerId}/wallets/challenge`, { token: bit, body: { network: 'solana', address: creator.address } });
  assert.equal(ch.status, 200); assert.match(ch.json.message, /kiryat-issuer-wallet-verification/);
  const falsa = await w.req('POST', `/api/v1/service/issuers/${issuerId}/wallets/verify`, { token: bit, body: { network: 'solana', address: creator.address, signature: newSolWallet().sign(ch.json.message) } });
  assert.equal(falsa.status >= 400, true, 'assinatura de outra chave é recusada');
  const vw = await w.req('POST', `/api/v1/service/issuers/${issuerId}/wallets/verify`, { token: bit, body: { network: 'solana', address: creator.address, signature: creator.sign(ch.json.message) } });
  assert.equal(vw.status, 200, JSON.stringify(vw.json));
  assert.deepEqual(vw.json.wallets[0].verification, { status: 'verified', method: 'challenge_signature' });
  assert.equal(vw.json.verification.status, 'unverified', 'carteira sozinha não faz emissor oficial');

  // 5) atestado de identidade: pendente; o cliente não consegue aprovar
  const at = await w.req('POST', `/api/v1/service/issuers/${issuerId}/attestations`, { token: bit, body: { provider: 'forjado', subjectRef: 'kyc_mfrggzdfmztwq2lk', subjectType: 'natural_person', level: 'kyc-approved' } });
  assert.equal(at.status, 201); assert.equal(at.json.status, 'pending_review');
  assert.equal(w.k.issuers.get(issuerId).identityAttestations[0].provider, 'kiryat-bit', 'provedor = cliente autenticado');
  assert.equal((await w.req('POST', `/api/v1/admin/issuers/${issuerId}/attestations/${at.json.id}/review`, { token: bit, body: { approve: true } })).status, 401);
  w.k.issuers.reviewIdentityAttestation(issuerId, at.json.id, { approve: true }, 'operador-humano');

  // 6) reconferência pedida pelo Bit → prova por PDA concluída; promoção continua sendo ato de operador
  const rv = await w.req('POST', `/api/v1/service/tokens/solana/${mint}/verify-contract`, { token: bit });
  assert.equal(rv.status, 200, JSON.stringify(rv.json));
  assert.equal(rv.json.contract.control.proven, true); assert.equal(rv.json.contract.control.method, 'pda');
  assert.equal(rv.json.status, 'pending_verification', 'serviço nunca promove');
  ctl = await w.req('GET', `/api/v1/service/tokens/solana/${mint}/control`, { token: scan });
  assert.deepEqual(ctl.json.promotionBlockers, []);
  assert.equal(ctl.json.roles.officialIssuer.issuerId, issuerId); assert.equal(ctl.json.roles.issuerCandidate, null);
  assert.equal(w.k.tokens.promote(`solana:${mint}`, 'operador-humano').promoted, true);
  // trilha: escritas de serviço ficam registradas
  assert.ok(w.k.audit.list({ limit: 500 }).filter((e) => e.action === 'service.call' && e.actor === 'svc:kiryat-bit').length >= 6);
});

test('scopes: o Scan só consulta; o Bit não lê o detalhe da prova', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT); const scan = await w.client('kiryat-scan', SCAN);
  const neg = async (method, url, token, body) => { const r = await w.req(method, url, { token, body }); assert.equal(r.status, 403, `${method} ${url}`); assert.equal(r.json.error.code, 'INSUFFICIENT_SCOPE'); };
  await neg('POST', '/api/v1/service/issuers', scan, { externalRef: 'usr_aaaaaaaaaaaa', name: 'X Y', subjectType: 'natural_person' });
  await neg('POST', '/api/v1/service/tokens/issued', scan, evento(newSolWallet().address, 'kiss_x'));
  await neg('POST', '/api/v1/service/tokens/solana/' + newSolWallet().address + '/verify-contract', scan);
  await neg('GET', '/api/v1/service/tokens/solana/' + newSolWallet().address + '/control', bit);
  assert.equal(w.k.audit.list({ limit: 100 }).filter((e) => e.action === 'service.forbidden').length, 4);
});

test('isolamento: um cliente não mexe no emissor nem no token cadastrado por outro, nem nos do operador', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT); const outro = await w.client('outra-plataforma', BIT);
  const creator = newSolWallet(); const { mint } = w.mintWithVault(creator.address);
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_bbbbbbbbbbbb', name: 'Criador B', subjectType: 'legal_entity', authorizedNetworks: ['solana'] } })).json.issuerId;
  assert.equal((await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss) })).status, 201);
  const doOperador = w.k.issuers.create({ name: 'Emissor do operador', authorizedNetworks: ['solana'] }, 'operador').id;
  for (const [m, u, bd] of [
    ['GET', `/api/v1/service/issuers/${iss}`], ['POST', `/api/v1/service/issuers/${iss}/wallets/challenge`, { network: 'solana', address: creator.address }],
    ['POST', `/api/v1/service/issuers/${iss}/attestations`, { subjectRef: 'kyc_cccccccccccc', subjectType: 'legal_entity' }],
    ['POST', '/api/v1/service/tokens/issued', evento(w.mintWithVault(creator.address).mint, iss)],
    ['POST', `/api/v1/service/tokens/solana/${mint}/verify-contract`],
  ]) { const r = await w.req(m, u, { token: outro, body: bd }); assert.equal(r.status, 403, `${m} ${u}`); assert.equal(r.json.error.code, 'FORBIDDEN_ISSUER'); }
  assert.equal((await w.req('GET', `/api/v1/service/issuers/${doOperador}`, { token: bit })).status, 403);
  // mesma externalRef em clientes diferentes → emissores diferentes
  const a = (await w.req('POST', '/api/v1/service/issuers', { token: outro, body: { externalRef: 'usr_bbbbbbbbbbbb', name: 'Homônimo', subjectType: 'legal_entity', authorizedNetworks: ['solana'] } })).json;
  assert.notEqual(a.issuerId, iss); assert.equal(a.created, true);
  // um ativo só tem UM registro: outro cliente não consegue registrar o mesmo mint
  const dup = await w.req('POST', '/api/v1/service/tokens/issued', { token: outro, body: evento(mint, a.issuerId) });
  assert.equal(dup.status, 409); assert.equal(dup.json.error.code, 'ASSET_ALREADY_REGISTERED');
  assert.equal(w.k.tokens.getByKey(`solana:${mint}`).issuerId, iss);
});

test('validação: externalRef com cara de documento, schema desconhecido, dado declarado que diverge da rede', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT);
  for (const ref of ['52998224725', '529.982.247-25', 'cpf-52998224725', 'ana@exemplo.com', 'curto']) {
    const r = await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: ref, name: 'Nome', subjectType: 'natural_person' } });
    assert.equal(r.status, 400, ref); assert.equal(r.json.error.code, 'INVALID_EXTERNAL_REF', ref);
  }
  assert.equal((await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_dddddddddddd', name: 'Nome', subjectType: 'robo' } })).json.error.code, 'INVALID_SUBJECT_TYPE');
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_dddddddddddd', name: 'Criador D', subjectType: 'natural_person', authorizedNetworks: ['solana'] } })).json.issuerId;
  const { mint } = w.mintWithVault(newSolWallet().address);
  assert.equal((await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss, { over: { schema: 'kiryat.token.issued/9' } }) })).json.error.code, 'UNSUPPORTED_SCHEMA');
  assert.equal((await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss, { over: { schema: 'kiryat.token.issued/1' } }) })).json.error.code, 'UNSUPPORTED_SCHEMA');
  // nome/símbolo declarados ≠ rede → o token fica registrado com o contrato "failed": dado declarado não vira verdade
  const ev = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss, { name: 'Nome Inventado', symbol: 'FAKE' }) });
  assert.equal(ev.status, 201, JSON.stringify(ev.json));
  const t = w.k.tokens.getByKey(`solana:${mint}`);
  assert.equal(t.verification.contract.status, 'failed');
  assert.deepEqual(t.verification.contract.mismatches.map((m) => m.field).sort(), ['name', 'symbol']);
  assert.equal(ev.json.asset.status.onchain.contract, 'failed'); assert.equal(ev.json.asset.status.identityVerification.state, 'pending_verification');
});

test('evento recusado no cadastro não fica gravado: corrigido o motivo e reenviado com o MESMO eventId, é processado', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT);
  // emissor sem autorização para a rede do token → o cadastro é recusado
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_ffffffffffff', name: 'Criador F', subjectType: 'natural_person', authorizedNetworks: ['solana-devnet'] } })).json.issuerId;
  const { mint } = w.mintWithVault(newSolWallet().address);
  const ruim = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss) });
  assert.equal(ruim.status, 422, JSON.stringify(ruim.json)); assert.equal(ruim.json.registered, false); assert.equal(ruim.json.steps[0].code, 'NETWORK_NOT_AUTHORIZED'); assert.equal(ruim.json.asset, null);
  assert.equal(w.k.store.has('tokens', `solana:${mint}`), false);
  w.k.issuers.update(iss, { authorizedNetworks: ['solana', 'solana-devnet'] }, 'operador-humano');
  const bom = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss) });
  assert.equal(bom.status, 201, JSON.stringify(bom.json)); assert.equal(bom.json.idempotent, undefined); assert.equal(bom.json.tokenKey, `solana:${mint}`);
});

test('entregas simultâneas do mesmo evento: a segunda recebe "ainda processando" (503), nunca uma recusa definitiva', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT);
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_hhhhhhhhhhhh', name: 'Criador H', subjectType: 'natural_person', authorizedNetworks: ['solana'] } })).json.issuerId;
  const { mint } = w.mintWithVault(newSolWallet().address);
  // a primeira entrega está no meio do processamento quando a segunda chega: o ativo aparece no registro entre a checagem e o cadastro
  const reader = w.k.chainReaders.solana; const original = reader.readToken; let primeira = true;
  reader.readToken = async (a) => { const r = await original(a); if (primeira) { primeira = false; w.k.tokens.register({ network: 'solana', address: mint, name: 'Moeda Teste', symbol: 'MTS', decimals: 9, totalSupplyRaw: '1', issuerId: iss }, 'svc:kiryat-bit'); } return r; };
  const r = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss) });
  assert.equal(r.status, 503, JSON.stringify(r.json)); assert.equal(r.json.error.code, 'EVENT_IN_PROGRESS'); assert.equal(r.json.error.details.retryable, true);
  assert.equal(w.k.tokens.all().filter((t) => t.address === mint).length, 1);
});

test('credencial de serviço não publica metadados, mesmo com armazenamento configurado', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT);
  let publicacoes = 0;
  w.k.storages.push({ name: 'a', async put() { publicacoes++; return { uri: 'https://a.cdn.invalid/x' }; } }, { name: 'b', async put() { publicacoes++; return { uri: 'https://b.cdn.invalid/x' }; } });
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_gggggggggggg', name: 'Criador G', subjectType: 'natural_person', authorizedNetworks: ['solana'] } })).json.issuerId;
  const { mint } = w.mintWithVault(newSolWallet().address);
  const r = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss) });
  assert.equal(r.status, 201);
  assert.deepEqual(r.json.steps.find((s) => s.step === 'metadata'), { step: 'metadata', status: 'skipped', reason: 'REQUIRES_METADATA_PUBLISH_PERMISSION' });
  assert.equal(publicacoes, 0); assert.equal(w.k.tokens.getByKey(`solana:${mint}`).metadata, null);
});

test('rotas de serviço não aceitam requisição sem token nem com sessão vencida', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT);
  assert.equal((await w.req('POST', '/api/v1/service/issuers', { body: { externalRef: 'usr_eeeeeeeeeeee', name: 'N N', subjectType: 'natural_person' } })).status, 401);
  w.clock.advance(301_000);
  assert.equal((await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_eeeeeeeeeeee', name: 'N N', subjectType: 'natural_person' } })).status, 401);
  assert.equal(w.k.issuers.list().length, 0);
});

// ---- Fase 07: listagem do registro para sincronização (Kiryat Scan) ----
test('listagem do registro: paginada, em ordem estável, com perfil de identidade e revisão que muda quando algo muda', async () => {
  const w = world(); const bit = await w.client('kiryat-bit', BIT); const scan = await w.client('kiryat-scan', SCAN);
  const iss = (await w.req('POST', '/api/v1/service/issuers', { token: bit, body: { externalRef: 'usr_feedfeedfeed', name: 'Emissor Feed', subjectType: 'legal_entity', authorizedNetworks: ['solana'] } })).json.issuerId;
  const mints = [];
  for (let i = 0; i < 3; i++) { const { mint } = w.mintWithVault(newSolWallet().address, { name: `Moeda ${i}`, symbol: `MF${i}` }); w.txs.set(SIG, null); const r = await w.req('POST', '/api/v1/service/tokens/issued', { token: bit, body: evento(mint, iss, { name: `Moeda ${i}`, symbol: `MF${i}` }) }); assert.equal(r.status, 201, JSON.stringify(r.json)); mints.push(mint); }

  const p1 = await w.req('GET', '/api/v1/service/registry/assets?limit=2', { token: scan });
  assert.equal(p1.status, 200, JSON.stringify(p1.json));
  assert.equal(p1.json.schema, 'kiryat.registry.feed/1'); assert.equal(p1.json.total, 3); assert.equal(p1.json.items.length, 2); assert.ok(p1.json.nextCursor);
  const p2 = await w.req('GET', `/api/v1/service/registry/assets?limit=2&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { token: scan });
  assert.equal(p2.json.items.length, 1); assert.equal(p2.json.nextCursor, null);
  const all = [...p1.json.items, ...p2.json.items];
  assert.deepEqual(all.map((x) => x.assetId), mints.map((m) => `solana:${m}`).sort());
  const it = all[0];
  assert.equal(it.schema, 'kiryat.registry.identity/1'); assert.equal(it.asset.schema, 'kiryat.registry.asset/1'); assert.equal(it.asset.assetId, it.assetId); assert.match(it.revision, /^[0-9a-f]{64}$/);
  assert.deepEqual(it.identity.issuer, { id: iss, name: 'Emissor Feed', subjectType: 'legal_entity', registeredVia: 'kiryat-bit', verification: 'unverified', verifiedDomains: [], identityAttestations: [] });
  assert.equal(it.identity.source, 'kiryat-ident'); assert.equal(it.identity.logo, null);
  // nada do titular vaza: nem a referência externa, nem dados internos do emissor
  const dump = JSON.stringify(all); assert.ok(!dump.includes('usr_feedfeedfeed')); assert.ok(!dump.includes('challengeToken')); assert.ok(!dump.includes('externalRef'));

  // perfil de um ativo só; revisão estável enquanto nada muda
  const mint = it.asset.mintAddress;
  const one = await w.req('GET', `/api/v1/service/registry/assets/solana/${mint}/identity`, { token: scan });
  assert.equal(one.status, 200); assert.equal(one.json.revision, it.revision);
  // suspender muda o status E a revisão
  w.k.tokens.suspend(`solana:${mint}`, 'Suspenso para teste', 'operador');
  const after = (await w.req('GET', `/api/v1/service/registry/assets/solana/${mint}/identity`, { token: scan })).json;
  assert.notEqual(after.revision, it.revision); assert.equal(after.asset.status.identityVerification.state, 'suspended'); assert.equal(after.identity.statusReason, 'Suspenso para teste');

  // entradas inválidas e acesso
  assert.equal((await w.req('GET', '/api/v1/service/registry/assets?limit=0', { token: scan })).json.error.code, 'INVALID_QUERY');
  assert.equal((await w.req('GET', '/api/v1/service/registry/assets?cursor=%3Cscript%3E', { token: scan })).json.error.code, 'INVALID_QUERY');
  assert.equal((await w.req('GET', `/api/v1/service/registry/assets/solana/${newSolWallet().address}/identity`, { token: scan })).json.error.code, 'ASSET_NOT_REGISTERED');
  assert.equal((await w.req('GET', '/api/v1/service/registry/assets')).status, 401);
  const semEscopo = await w.client('outro', ['issuers:register']);
  assert.equal((await w.req('GET', '/api/v1/service/registry/assets', { token: semEscopo })).status, 403);
});
