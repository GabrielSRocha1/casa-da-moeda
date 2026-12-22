// MÓDULO 1 — Registro oficial de emissores.
// ATENÇÃO: "verificado" aqui é VERIFICAÇÃO TÉCNICA (controle de domínio + controle de carteira).
// Não é certificação jurídica da empresa. O campo legalCertification é separado e nunca é preenchido automaticamente.
import dns from 'node:dns/promises';
import { err, assert } from './core/errors.js';
import { randomId, parsePublicKeyPem, keyIdOf, verifySolanaSignature } from './core/crypto.js';

export const TECHNICAL_ONLY_NOTICE =
  'Verificação técnica de domínio e de endereços. Não constitui certificação jurídica, auditoria ou aval regulatório da empresa.';

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomain(d) {
  const v = String(d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!DOMAIN_RE.test(v)) throw err('INVALID_DOMAIN', `Domínio inválido: "${d}"`);
  return v;
}

/** Verificador de domínio padrão: TXT _kiryat.<dominio> ou /.well-known/kiryat-issuer.json. Dependências injetáveis. */
export function createDomainVerifier({ resolveTxt = dns.resolveTxt, fetchFn = globalThis.fetch, timeoutMs = 8000 } = {}) {
  return async function verifyDomain({ domain, issuerId, challengeToken }) {
    const evidence = [];
    try {
      const recs = (await resolveTxt(`_kiryat.${domain}`)).map((r) => r.join(''));
      const want = `kiryat-verify=${challengeToken}`;
      if (recs.some((r) => r.trim() === want)) return { ok: true, method: 'dns_txt', evidence: [`TXT _kiryat.${domain}`] };
      evidence.push('TXT presente sem o token esperado');
    } catch { evidence.push('TXT _kiryat não encontrado'); }
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      const res = await fetchFn(`https://${domain}/.well-known/kiryat-issuer.json`, { signal: ctl.signal, redirect: 'error' });
      clearTimeout(t);
      if (res.ok) {
        const j = await res.json();
        if (j.issuerId === issuerId && j.challengeToken === challengeToken) {
          return { ok: true, method: 'well_known', evidence: [`https://${domain}/.well-known/kiryat-issuer.json`] };
        }
        evidence.push('well-known presente, porém issuerId/challengeToken divergentes');
      } else evidence.push(`well-known HTTP ${res.status}`);
    } catch { evidence.push('well-known inacessível'); }
    return { ok: false, method: null, evidence };
  };
}

export class IssuerService {
  constructor({ store, audit, changes, clock, networks, domainVerifier }) {
    Object.assign(this, { store, audit, changes, clock, networks });
    this.domainVerifier = domainVerifier ?? createDomainVerifier();
  }
  #now() { return new Date(this.clock()).toISOString(); }

  #load(id) {
    const i = this.store.get('issuers', id);
    if (!i) throw err('ISSUER_NOT_FOUND', `Emissor não encontrado: ${id}`, 404);
    return i;
  }

  #recompute(i) {
    if (i.verification.status === 'suspended' || i.verification.status === 'revoked') return;
    const domainOk = i.officialDomains.some((d) => d.verification.status === 'verified');
    const walletOk = i.wallets.some((w) => w.verification.status === 'verified');
    // Pessoa física não tem domínio: a identidade pode ser comprovada por um atestado externo APROVADO por operador.
    const identityOk = domainOk || (i.identityAttestations ?? []).some((a) => a.status === 'approved');
    i.verification.status = identityOk && walletOk ? 'technically_verified' : 'unverified';
    i.verification.identityBasis = domainOk ? 'domain' : identityOk ? 'attestation' : null;
    i.verification.checkedAt = this.#now();
  }

  #save(i, action, actor, before) {
    i.updatedAt = this.#now();
    this.store.put('issuers', i.id, i);
    this.changes.record({ entity: 'issuer', id: i.id, action, actor, before, after: i });
    this.audit.record({ actor, action: `issuer.${action}`, target: i.id });
    return i;
  }

  create(input, actor) {
    assert(typeof input?.name === 'string' && input.name.trim().length >= 2, 'INVALID_NAME', 'Nome institucional é obrigatório.');
    const id = input.id ?? randomId('kiss');
    assert(!this.store.has('issuers', id), 'ISSUER_EXISTS', 'Emissor já existe.', 409);
    const authorizedNetworks = [...new Set(input.authorizedNetworks ?? [])];
    for (const n of authorizedNetworks) this.networks.get(n);
    const i = {
      id,
      name: input.name.trim(),
      legalName: input.legalName ?? null,
      // Quem cadastrou por integração (cliente de serviço + referência opaca dele). null = cadastrado por operador.
      origin: input.origin ? { clientId: String(input.origin.clientId), externalRef: String(input.origin.externalRef), subjectType: input.origin.subjectType ?? null } : null,
      createdAt: this.#now(),
      updatedAt: this.#now(),
      authorizedNetworks,
      officialDomains: [],
      wallets: [],
      publicKeys: [],
      verification: { status: 'unverified', level: 'technical', checkedAt: this.#now(), notice: TECHNICAL_ONLY_NOTICE },
      legalCertification: { status: 'not_assessed', note: 'Nenhuma certificação jurídica foi avaliada ou emitida pela plataforma.' },
      suspension: null,
    };
    this.store.put('issuers', id, i);
    this.changes.record({ entity: 'issuer', id, action: 'created', actor, after: i });
    this.audit.record({ actor, action: 'issuer.created', target: id });
    for (const d of input.officialDomains ?? []) this.addDomain(id, d, actor);
    for (const w of input.wallets ?? []) this.addWallet(id, w, actor);
    for (const k of input.publicKeys ?? []) this.addPublicKey(id, k, actor);
    return this.get(id);
  }

  get(id) { return this.#load(id); }
  list() { return this.store.list('issuers'); }

  update(id, patch, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    if (patch.name !== undefined) { assert(typeof patch.name === 'string' && patch.name.trim().length >= 2, 'INVALID_NAME', 'Nome inválido.'); i.name = patch.name.trim(); }
    if (patch.legalName !== undefined) i.legalName = patch.legalName;
    if (patch.authorizedNetworks) {
      for (const n of patch.authorizedNetworks) this.networks.get(n);
      i.authorizedNetworks = [...new Set(patch.authorizedNetworks)];
    }
    return this.#save(i, 'updated', actor, before);
  }

  // ----- domínios -----
  addDomain(id, domain, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    const d = normalizeDomain(domain);
    if (i.officialDomains.some((x) => x.domain === d)) throw err('DOMAIN_EXISTS', 'Domínio já cadastrado.', 409);
    i.officialDomains.push({
      domain: d,
      challengeToken: randomId('kvt', 16),
      verification: { status: 'pending', method: null, verifiedAt: null, evidence: [] },
    });
    this.#recompute(i);
    return this.#save(i, 'domain_added', actor, before);
  }

  async verifyDomain(id, domain, actor) {
    const i = this.#load(id);
    const d = normalizeDomain(domain);
    const entry = i.officialDomains.find((x) => x.domain === d);
    if (!entry) throw err('DOMAIN_NOT_FOUND', 'Domínio não cadastrado neste emissor.', 404);
    const result = await this.domainVerifier({ domain: d, issuerId: id, challengeToken: entry.challengeToken });
    const fresh = this.#load(id); const before = structuredClone(fresh);
    const e2 = fresh.officialDomains.find((x) => x.domain === d);
    e2.verification = result.ok
      ? { status: 'verified', method: result.method, verifiedAt: this.#now(), evidence: result.evidence }
      : { status: 'failed', method: null, verifiedAt: null, evidence: result.evidence, lastAttemptAt: this.#now() };
    this.#recompute(fresh);
    this.#save(fresh, result.ok ? 'domain_verified' : 'domain_verification_failed', actor, before);
    return { verified: result.ok, ...e2.verification };
  }

  removeDomain(id, domain, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    const d = normalizeDomain(domain);
    i.officialDomains = i.officialDomains.filter((x) => x.domain !== d);
    this.#recompute(i);
    return this.#save(i, 'domain_removed', actor, before);
  }

  // ----- carteiras institucionais -----
  addWallet(id, { network, address, label = null }, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    const addr = this.networks.normalizeAddress(network, address);
    if (i.authorizedNetworks.length && !i.authorizedNetworks.includes(network)) {
      throw err('NETWORK_NOT_AUTHORIZED', `Rede "${network}" não autorizada para este emissor.`, 403);
    }
    if (i.wallets.some((w) => w.network === network && w.address === addr)) throw err('WALLET_EXISTS', 'Carteira já cadastrada.', 409);
    i.wallets.push({
      network, address: addr, label,
      verification: { status: 'pending', method: null, verifiedAt: null, evidence: null },
    });
    this.#recompute(i);
    return this.#save(i, 'wallet_added', actor, before);
  }

  /** Cria desafio a ser assinado pela carteira (Solana: Ed25519 automático). */
  createWalletChallenge(id, { network, address }) {
    const i = this.#load(id);
    const addr = this.networks.normalizeAddress(network, address);
    const w = i.wallets.find((x) => x.network === network && x.address === addr);
    if (!w) throw err('WALLET_NOT_FOUND', 'Carteira não cadastrada neste emissor.', 404);
    const nonce = randomId('kn', 16);
    const expiresAt = new Date(this.clock() + 15 * 60_000).toISOString();
    const message = `kiryat-issuer-wallet-verification:v1\nissuer:${id}\nnetwork:${network}\naddress:${addr}\nnonce:${nonce}\nexpires:${expiresAt}`;
    this.store.put('challenges', `${id}|${network}|${addr}`, { nonce, expiresAt, message });
    return { message, expiresAt };
  }

  verifyWalletSignature(id, { network, address, signature }, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    const addr = this.networks.normalizeAddress(network, address);
    const w = i.wallets.find((x) => x.network === network && x.address === addr);
    if (!w) throw err('WALLET_NOT_FOUND', 'Carteira não cadastrada neste emissor.', 404);
    const net = this.networks.get(network);
    if (net.family !== 'solana') {
      throw err('SIGNATURE_METHOD_PENDING', 'Verificação por assinatura ainda só está implementada para Solana (Ed25519). Para EVM use attestWalletManually com evidência on-chain.', 501);
    }
    const ch = this.store.get('challenges', `${id}|${network}|${addr}`);
    if (!ch) throw err('NO_CHALLENGE', 'Crie um desafio antes de verificar.', 400);
    if (Date.parse(ch.expiresAt) < this.clock()) throw err('CHALLENGE_EXPIRED', 'Desafio expirado.', 400);
    if (!verifySolanaSignature(addr, ch.message, signature)) {
      this.audit.record({ actor, action: 'issuer.wallet_signature_invalid', target: id, outcome: 'failure' });
      throw err('INVALID_SIGNATURE', 'Assinatura não corresponde à carteira.', 400);
    }
    this.store.remove('challenges', `${id}|${network}|${addr}`);
    w.verification = { status: 'verified', method: 'challenge_signature', verifiedAt: this.#now(), evidence: { challengeNonce: ch.nonce } };
    this.#recompute(i);
    return this.#save(i, 'wallet_verified', actor, before);
  }

  /** Atestação manual com evidência: marcada explicitamente como manual, para consumidores ponderarem. */
  attestWalletManually(id, { network, address, evidence }, actor) {
    assert(evidence && (evidence.txHash || evidence.uri) && evidence.description, 'EVIDENCE_REQUIRED', 'Atestação manual exige evidência (txHash ou uri) e descrição.');
    const i = this.#load(id); const before = structuredClone(i);
    const addr = this.networks.normalizeAddress(network, address);
    const w = i.wallets.find((x) => x.network === network && x.address === addr);
    if (!w) throw err('WALLET_NOT_FOUND', 'Carteira não cadastrada neste emissor.', 404);
    w.verification = { status: 'verified', method: 'manual_evidence', verifiedAt: this.#now(), evidence };
    this.#recompute(i);
    return this.#save(i, 'wallet_attested_manually', actor, before);
  }

  // ----- chaves públicas do emissor -----
  addPublicKey(id, publicKeyPem, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    parsePublicKeyPem(publicKeyPem);
    const keyId = keyIdOf(publicKeyPem);
    if (i.publicKeys.some((k) => k.keyId === keyId)) throw err('KEY_EXISTS', 'Chave já cadastrada.', 409);
    i.publicKeys.push({ keyId, publicKeyPem, algorithm: 'Ed25519', status: 'active', addedAt: this.#now() });
    return this.#save(i, 'public_key_added', actor, before);
  }

  revokePublicKey(id, keyId, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const i = this.#load(id); const before = structuredClone(i);
    const k = i.publicKeys.find((x) => x.keyId === keyId);
    if (!k) throw err('KEY_NOT_FOUND', 'Chave não encontrada.', 404);
    k.status = 'revoked'; k.revokedAt = this.#now(); k.revokeReason = reason;
    return this.#save(i, 'public_key_revoked', actor, before);
  }

  // ----- ciclo de vida -----
  suspend(id, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const i = this.#load(id); const before = structuredClone(i);
    if (i.verification.status === 'revoked') throw err('ISSUER_REVOKED', 'Emissor revogado não pode ser suspenso.', 409);
    i.verification.status = 'suspended';
    i.suspension = { reason, at: this.#now() };
    return this.#save(i, 'suspended', actor, before);
  }
  reinstate(id, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    if (i.verification.status !== 'suspended') throw err('NOT_SUSPENDED', 'Emissor não está suspenso.', 409);
    i.verification.status = 'unverified'; i.suspension = null;
    this.#recompute(i);
    return this.#save(i, 'reinstated', actor, before);
  }
  revoke(id, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const i = this.#load(id); const before = structuredClone(i);
    i.verification.status = 'revoked';
    i.revocation = { reason, at: this.#now() };
    return this.#save(i, 'revoked', actor, before);
  }

  /**
   * Atestado de identidade vindo de um provedor de verificação (ex.: KYC de outra plataforma). NÃO carrega dado pessoal:
   * só a referência opaca do provedor. Entra como `pending_review` e não muda nada até um operador decidir.
   */
  addIdentityAttestation(id, { provider, subjectRef, subjectType, level = null, approvedAt = null } = {}, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    assert(typeof provider === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(provider), 'INVALID_ATTESTATION', 'provider: minúsculas, dígitos e hífen (2–40).');
    // Referência OPACA: letras, dígitos e -_.: — precisa ter letra e nenhum trecho só de dígitos com 8+ casas, o que barra CPF/CNPJ (com ou sem pontuação ou prefixo), telefone, e-mail e nome. Quem envia deve usar um identificador aleatório ou derivado em base32/hex, nunca o documento.
    assert(typeof subjectRef === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/.test(subjectRef) && /[A-Za-z]/.test(subjectRef) && !subjectRef.split(/[._:-]/).some((seg) => /^\d{8,}$/.test(seg)), 'INVALID_ATTESTATION', 'subjectRef deve ser um identificador opaco (8–80), nunca documento, e-mail ou nome.');
    assert(['natural_person', 'legal_entity'].includes(subjectType), 'INVALID_ATTESTATION', 'subjectType: natural_person ou legal_entity.');
    if (level !== null) assert(typeof level === 'string' && level.length <= 40, 'INVALID_ATTESTATION', 'level inválido.');
    if (approvedAt !== null) assert(!Number.isNaN(Date.parse(approvedAt)), 'INVALID_ATTESTATION', 'approvedAt deve ser uma data ISO.');
    const list = (i.identityAttestations ??= []);
    if (list.some((a) => a.provider === provider && a.subjectRef === subjectRef && a.status !== 'rejected')) throw err('ATTESTATION_EXISTS', 'Atestado já registrado.', 409);
    const a = { id: randomId('kat', 6), provider, subjectRef, subjectType, level, approvedAt, receivedAt: this.#now(), receivedFrom: actor ?? 'system', status: 'pending_review', review: null };
    list.push(a);
    this.#recompute(i);
    this.#save(i, 'identity_attestation_added', actor, before);
    return a;
  }
  /** Decisão humana sobre o atestado. Quem enviou não é quem aprova. */
  reviewIdentityAttestation(id, attestationId, { approve, note = null } = {}, actor) {
    const i = this.#load(id); const before = structuredClone(i);
    const a = (i.identityAttestations ?? []).find((x) => x.id === attestationId);
    if (!a) throw err('ATTESTATION_NOT_FOUND', 'Atestado não encontrado.', 404);
    assert(a.status === 'pending_review', 'ATTESTATION_ALREADY_REVIEWED', 'Atestado já decidido.', 409);
    assert(typeof approve === 'boolean', 'INVALID_REVIEW', 'approve deve ser true ou false.');
    assert(actor && actor !== a.receivedFrom, 'SELF_REVIEW_NOT_ALLOWED', 'Quem enviou o atestado não pode aprová-lo.', 403);
    a.status = approve ? 'approved' : 'rejected';
    a.review = { by: actor, at: this.#now(), note };
    this.#recompute(i);
    this.#save(i, approve ? 'identity_attestation_approved' : 'identity_attestation_rejected', actor, before);
    return a;
  }

  isTechnicallyVerified(id) { return this.store.get('issuers', id)?.verification.status === 'technically_verified'; }
  isAuthorizedFor(id, network) {
    const i = this.store.get('issuers', id);
    return !!i && (i.authorizedNetworks.length === 0 || i.authorizedNetworks.includes(network));
  }

  /** Visão pública (sem challengeToken de domínio). */
  publicView(id, { tokens = [], history = [] } = {}) {
    const i = this.#load(id);
    return {
      id: i.id, name: i.name, legalName: i.legalName,
      registeredVia: i.origin ? { platform: i.origin.clientId, subjectType: i.origin.subjectType } : null, // a plataforma que cadastrou; nunca a referência do titular
      verification: i.verification,
      legalCertification: i.legalCertification,
      authorizedNetworks: i.authorizedNetworks,
      officialDomains: i.officialDomains.map((d) => ({ domain: d.domain, verification: d.verification })),
      wallets: i.wallets,
      // Público só vê que existe uma identidade aprovada e por qual provedor — nunca a referência do titular.
      identityAttestations: (i.identityAttestations ?? []).filter((a) => a.status === 'approved').map((a) => ({ provider: a.provider, subjectType: a.subjectType, level: a.level, reviewedAt: a.review?.at ?? null })),
      publicKeys: i.publicKeys.map(({ keyId, publicKeyPem, algorithm, status }) => ({ keyId, publicKeyPem, algorithm, status })),
      issuanceHistory: tokens,
      changeHistory: history,
      suspension: i.suspension ?? null,
      revocation: i.revocation ?? null,
    };
  }
}
