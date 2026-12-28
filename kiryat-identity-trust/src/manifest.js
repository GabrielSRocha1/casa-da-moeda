// MÓDULO 4 — Identidade criptográfica: manifestos assinados (Ed25519), versionados, com revogação.
// A chave privada fica fora do registro (Signer injetado: arquivo/KMS). O registro guarda apenas chaves PÚBLICAS.
import { maskAddress } from './core/mask.js';
import { err, assert } from './core/errors.js';
import { canonicalize, sha256Hex, randomId, verifySignature, keyIdOf } from './core/crypto.js';

export const MANIFEST_SCHEMA = 'kiryat.manifest/1';
export const REVOCATION_SCHEMA = 'kiryat.revocation/1';

export class ManifestService {
  constructor({ store, audit, clock, signer, tokens, issuers }) {
    Object.assign(this, { store, audit, clock, signer, tokens, issuers });
    if (signer) this.#ensureKey(signer);
  }
  #now() { return new Date(this.clock()).toISOString(); }

  #ensureKey(signer) {
    if (!this.store.has('platformKeys', signer.keyId)) {
      this.store.put('platformKeys', signer.keyId, { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, algorithm: 'Ed25519', status: 'active', createdAt: this.#now() });
    }
  }
  #requireSigner() {
    if (!this.signer) throw err('SIGNER_NOT_CONFIGURED', 'Chave de assinatura Kiryat não configurada (KIRYAT_SIGNING_KEY_FILE).', 503);
    const k = this.store.get('platformKeys', this.signer.keyId);
    if (k?.status !== 'active') throw err('SIGNING_KEY_NOT_ACTIVE', 'A chave de assinatura atual não está ativa.', 503);
  }

  /** Troca o signer (rotação). A chave anterior fica "retired": manifestos antigos continuam verificáveis. */
  rotateSigner(newSigner, actor) {
    const old = this.signer;
    this.signer = newSigner; this.#ensureKey(newSigner);
    if (old && old.keyId !== newSigner.keyId) {
      const k = this.store.get('platformKeys', old.keyId);
      if (k && k.status === 'active') { k.status = 'retired'; k.retiredAt = this.#now(); this.store.put('platformKeys', old.keyId, k); }
    }
    this.audit.record({ actor, action: 'manifest.key_rotated', target: newSigner.keyId });
  }

  revokeKey(keyId, { reason, compromised = false }, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const k = this.store.get('platformKeys', keyId);
    if (!k) throw err('KEY_NOT_FOUND', 'Chave não encontrada.', 404);
    k.status = 'revoked'; k.revokedAt = this.#now(); k.revokeReason = reason; k.compromised = !!compromised;
    this.store.put('platformKeys', keyId, k);
    this.audit.record({ actor, action: 'manifest.key_revoked', target: keyId, details: { reason, compromised } });
    return k;
  }
  listKeys() { return this.store.list('platformKeys').map(({ keyId, publicKeyPem, algorithm, status, createdAt, retiredAt, revokedAt, compromised }) => ({ keyId, publicKeyPem, algorithm, status, createdAt, retiredAt, revokedAt, compromised })); }

  // ---------- construção de payloads ----------
  buildIssuerPayload(issuerId) {
    const i = this.issuers.get(issuerId);
    return {
      issuer: {
        id: i.id, name: i.name,
        verification: { status: i.verification.status, level: 'technical', notice: i.verification.notice },
        legalCertification: i.legalCertification,
        authorizedNetworks: i.authorizedNetworks,
        domains: i.officialDomains.filter((d) => d.verification.status === 'verified').map((d) => ({ domain: d.domain, method: d.verification.method, verifiedAt: d.verification.verifiedAt })),
        // manifestos novos já nascem com a carteira mascarada: o que é assinado é o que o público pode ver
        wallets: i.wallets.map((w) => ({ network: w.network, address: maskAddress(w.address), status: w.verification.status, method: w.verification.method })),
        publicKeys: i.publicKeys.filter((k) => k.status === 'active').map((k) => ({ keyId: k.keyId, publicKeyPem: k.publicKeyPem })),
      },
    };
  }

  buildTokenPayload(key) {
    const t = this.tokens.getByKey(key);
    const issuerPart = this.buildIssuerPayload(t.issuerId);
    return {
      ...issuerPart,
      token: {
        tokenId: t.tokenId, name: t.name, symbol: t.symbol, network: t.network, networkId: t.networkId, chainId: t.chainId,
        address: t.address, decimals: t.decimals, standard: t.standard, totalSupplyRaw: t.totalSupplyRaw,
        issuerAddress: t.issuerAddress ? maskAddress(t.issuerAddress) : null, website: t.website, status: t.status,
      },
      metadata: t.metadata ? { sha256: t.metadata.sha256, uris: t.metadata.uris, version: t.metadata.version } : null,
      // Cada endereço carrega o seu estado: apenas "verified" significa verificado de fato.
      addresses: [...t.reserveAddresses, ...t.pools].map((a) => ({
        role: a.role, network: a.network, address: a.address,
        status: a.verification.status === 'verified' ? 'verified' : 'unverified', method: a.verification.method ?? null,
      })),
      documents: t.documentation.map((d) => ({ title: d.title, uri: d.uri, sha256: d.sha256 ?? null, hashMissing: !d.sha256 })),
    };
  }

  // ---------- publicação ----------
  #publish({ type, subject, payload, actor }) {
    this.#requireSigner();
    const last = this.latest(type, subject);
    const body = {
      schema: MANIFEST_SCHEMA, manifestId: randomId('kman', 12), type, subject,
      version: (last?.version ?? 0) + 1, previousHash: last?.hash ?? null,
      publishedAt: this.#now(), ...payload,
    };
    const canon = canonicalize(body);
    const manifest = { ...body, hash: sha256Hex(canon), signature: this.signer.sign(canon) };
    this.store.put('manifests', manifest.manifestId, manifest);
    this.store.put('manifestHeads', `${type}|${subject}`, { manifestId: manifest.manifestId, version: manifest.version });
    this.audit.record({ actor, action: 'manifest.published', target: `${type}:${subject}`, details: { manifestId: manifest.manifestId, version: manifest.version } });
    return manifest;
  }

  publishToken(key, actor) {
    const t = this.tokens.getByKey(key);
    const blockers = [];
    if (this.tokens.effectiveStatus(t) !== 'verified') blockers.push('TOKEN_NOT_VERIFIED');
    if (!this.issuers.isTechnicallyVerified(t.issuerId)) blockers.push('ISSUER_NOT_TECHNICALLY_VERIFIED');
    if (blockers.length) throw err('MANIFEST_BLOCKED', 'Manifesto só pode ser publicado para token verificado de emissor verificado.', 409, { blockers });
    return this.#publish({ type: 'token', subject: key, payload: this.buildTokenPayload(key), actor });
  }

  publishIssuer(issuerId, actor) {
    if (!this.issuers.isTechnicallyVerified(issuerId)) throw err('MANIFEST_BLOCKED', 'Emissor não está tecnicamente verificado.', 409, { blockers: ['ISSUER_NOT_TECHNICALLY_VERIFIED'] });
    return this.#publish({ type: 'issuer', subject: issuerId, payload: this.buildIssuerPayload(issuerId), actor });
  }

  /** Relatório de reservas assinado (conteúdo calculado por ReservesService). */
  publishReserves(key, report, actor) {
    return this.#publish({ type: 'reserves', subject: key, payload: { report, reportHash: sha256Hex(canonicalize(report)) }, actor });
  }

  // ---------- consulta ----------
  get(manifestId) { return this.store.get('manifests', manifestId); }
  latest(type, subject) {
    const h = this.store.get('manifestHeads', `${type}|${subject}`);
    return h ? this.store.get('manifests', h.manifestId) : null;
  }
  history(type, subject) {
    return this.store.list('manifests').filter((m) => m.type === type && m.subject === subject)
      .sort((a, b) => a.version - b.version)
      .map((m) => ({ manifestId: m.manifestId, version: m.version, hash: m.hash, previousHash: m.previousHash, publishedAt: m.publishedAt, keyId: m.signature.keyId, revoked: this.isRevoked(m) }));
  }

  // ---------- revogação ----------
  #sealRevocation(body) {
    this.#requireSigner();
    const canon = canonicalize(body);
    return { ...body, hash: sha256Hex(canon), signature: this.signer.sign(canon) };
  }
  revokeManifest(manifestId, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const m = this.get(manifestId);
    if (!m) throw err('MANIFEST_NOT_FOUND', 'Manifesto não encontrado.', 404);
    const rec = this.#sealRevocation({ schema: REVOCATION_SCHEMA, scope: 'manifest', target: manifestId, subject: `${m.type}:${m.subject}`, reason, revokedAt: this.#now() });
    this.store.put('revocations', `manifest|${manifestId}`, rec);
    this.audit.record({ actor, action: 'manifest.revoked', target: manifestId, details: { reason } });
    return rec;
  }
  /** Revoga TODOS os manifestos de um sujeito (ex.: token comprometido). */
  revokeSubject(type, subject, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const rec = this.#sealRevocation({ schema: REVOCATION_SCHEMA, scope: 'subject', target: `${type}:${subject}`, subject: `${type}:${subject}`, reason, revokedAt: this.#now() });
    this.store.put('revocations', `subject|${type}:${subject}`, rec);
    this.audit.record({ actor, action: 'manifest.subject_revoked', target: `${type}:${subject}`, details: { reason } });
    return rec;
  }
  isRevoked(m) {
    return !!(this.store.get('revocations', `manifest|${m.manifestId}`) || this.store.get('revocations', `subject|${m.type}:${m.subject}`));
  }
  listRevocations() { return this.store.list('revocations'); }

  // ---------- verificação (também reproduzível offline com a chave pública) ----------
  verify(manifest) {
    const reasons = [];
    if (!manifest || manifest.schema !== MANIFEST_SCHEMA) return { valid: false, reasons: ['INVALID_SCHEMA'] };
    const { hash, signature, ...body } = manifest;
    const canon = canonicalize(body);
    const hashOk = sha256Hex(canon) === hash;
    if (!hashOk) reasons.push('HASH_MISMATCH');
    const key = this.store.get('platformKeys', signature?.keyId);
    let sigOk = false;
    if (!key) reasons.push('UNKNOWN_SIGNING_KEY');
    else {
      sigOk = verifySignature(canon, signature.value, key.publicKeyPem);
      if (!sigOk) reasons.push('INVALID_SIGNATURE');
      if (key.status === 'revoked' && (key.compromised || Date.parse(manifest.publishedAt) >= Date.parse(key.revokedAt))) reasons.push('SIGNING_KEY_REVOKED');
    }
    const revoked = this.isRevoked(manifest);
    if (revoked) reasons.push('MANIFEST_REVOKED');
    const head = this.store.get('manifestHeads', `${manifest.type}|${manifest.subject}`);
    return { valid: reasons.length === 0, reasons, signatureValid: sigOk, hashValid: hashOk, revoked, latest: head ? head.manifestId === manifest.manifestId : null, keyId: signature?.keyId };
  }

  /** Verificação independente com chave pública fornecida (sem depender do registro). */
  static verifyStandalone(manifest, publicKeyPem) {
    const { hash, signature, ...body } = manifest;
    const canon = canonicalize(body);
    return sha256Hex(canon) === hash && verifySignature(canon, signature.value, publicKeyPem) && signature.keyId === keyIdOf(publicKeyPem);
  }
}
