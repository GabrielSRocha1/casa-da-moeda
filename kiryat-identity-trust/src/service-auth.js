// Autenticação servidor-servidor: OAuth 2.0 Client Credentials com JWT (RFC 6749 §4.4, RFC 7523 private_key_jwt, RFC 9068).
//
// - Cada sistema (Kiryat Bit, Kiryat Scan…) é um CLIENTE com par de chaves Ed25519 próprio. Aqui só fica a chave PÚBLICA:
//   não há segredo de cliente guardado no registro.
// - O cliente prova quem é com um JWT curto assinado por ele (client_assertion) e recebe um access token JWT de curta
//   duração assinado por ESTE serviço, com os scopes concedidos.
// - Único algoritmo aceito: EdDSA. Nada de "none", HMAC ou RSA — a lista é fechada no código.
// - Credencial de serviço NUNCA promove token, publica manifesto, concede selo, suspende ou revoga: essas ações seguem
//   exigindo operador humano com TOTP (rotas /admin).
import crypto from 'node:crypto';
import { err } from './core/errors.js';
import { parsePublicKeyPem, keyIdOf } from './core/crypto.js';

export const SERVICE_SCOPES = ['issuers:register', 'tokens:register', 'tokens:read', 'verification:read'];
export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const CLIENT_ID_RE = /^[a-z][a-z0-9-]{2,39}$/;
const MAX_ACTIVE_KEYS = 2; // a nova e a antiga, durante a rotação
const MAX_JWT_BYTES = 4096;

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const b64uJson = (obj) => b64u(JSON.stringify(obj));

/** Erro no formato do RFC 6749 §5.2 (o endpoint de token não usa o envelope {error:{code}} do restante da API). */
export class OAuthError extends Error {
  constructor(error, description, status = 400) { super(description); this.name = 'OAuthError'; this.error = error; this.status = status; }
}
const oerr = (error, description, status = 400) => new OAuthError(error, description, status);

/** Assina um JWT EdDSA. Usado pelo servidor (access token) e, nos testes e clientes Node, para a assertion. */
export function signJwt({ header = {}, payload, privateKey }) {
  const key = typeof privateKey === 'string' ? crypto.createPrivateKey(privateKey) : privateKey;
  if (key.asymmetricKeyType !== 'ed25519') throw err('UNSUPPORTED_KEY_TYPE', 'Somente chaves Ed25519 são aceitas.', 500);
  const input = `${b64uJson({ alg: 'EdDSA', typ: 'JWT', ...header })}.${b64uJson(payload)}`;
  return `${input}.${b64u(crypto.sign(null, Buffer.from(input), key))}`;
}

/** Decodifica SEM confiar: só separa as partes. A verificação de assinatura vem depois, com a chave escolhida pelo `kid`. */
function decodeJwt(token) {
  if (typeof token !== 'string' || token.length > MAX_JWT_BYTES) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!header || typeof header !== 'object' || Array.isArray(header) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return { header, payload, input: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], 'base64url') };
  } catch { return null; }
}

function verifyEd25519(input, signature, publicKey) {
  try { return signature.length === 64 && crypto.verify(null, Buffer.from(input), publicKey, signature); } catch { return false; }
}

const isInt = (v) => Number.isInteger(v) && v > 0;

export class ServiceAuth {
  #privateKey = null;
  #jti = new Map(); // jti da assertion → expiração (ms). Uma assertion só vale uma vez.

  /**
   * @param signingKeyPem  chave privada Ed25519 DEDICADA aos access tokens (não é a chave dos manifestos). Sem ela o
   *                       serviço fica desligado: nenhum token é emitido nem aceito.
   * @param issuer         URL pública deste serviço (vira `iss` e `aud` dos access tokens e o `aud` esperado da assertion).
   */
  constructor({ store, audit, clock, signingKeyPem = null, issuer = null, tokenTtlSec = 300, assertionMaxTtlSec = 120, skewSec = 30 }) {
    Object.assign(this, { store, audit, clock, tokenTtlSec, assertionMaxTtlSec, skewSec });
    this.issuer = issuer ? String(issuer).replace(/\/+$/, '') : null;
    if (signingKeyPem) {
      try { this.#privateKey = crypto.createPrivateKey(signingKeyPem); } catch { throw err('INVALID_PRIVATE_KEY', 'Chave de assinatura dos tokens de serviço inválida.', 500); }
      if (this.#privateKey.asymmetricKeyType !== 'ed25519') throw err('UNSUPPORTED_KEY_TYPE', 'A chave dos tokens de serviço deve ser Ed25519.', 500);
      this.publicKey = crypto.createPublicKey(this.#privateKey);
      this.kid = keyIdOf(this.publicKey.export({ type: 'spki', format: 'pem' }));
    }
    // Assertions emitidas antes desta instância subir são recusadas: a memória de `jti` não sobrevive a um reinício,
    // então sem este corte uma assertion capturada poderia ser reapresentada logo após o restart.
    this.startedAtSec = Math.floor(this.clock() / 1000);
  }

  get enabled() { return !!this.#privateKey && !!this.issuer; }
  get tokenEndpoint() { return `${this.issuer}/oauth/token`; }
  #now() { return Math.floor(this.clock() / 1000); }
  #iso() { return new Date(this.clock()).toISOString(); }

  // ---------------------------------------------------------------- clientes
  #load(clientId) {
    const c = this.store.get('serviceClients', clientId);
    if (!c) throw err('CLIENT_NOT_FOUND', 'Cliente de serviço não encontrado.', 404);
    return c;
  }
  #validScopes(scopes) {
    if (!Array.isArray(scopes) || !scopes.length) throw err('INVALID_SCOPES', 'Informe ao menos um scope.');
    const bad = scopes.filter((s) => !SERVICE_SCOPES.includes(s));
    if (bad.length) throw err('INVALID_SCOPES', `Scope desconhecido: ${bad.join(', ')}. Válidos: ${SERVICE_SCOPES.join(', ')}`);
    return [...new Set(scopes)];
  }
  publicView(c) {
    return {
      clientId: c.clientId, name: c.name, allowedScopes: c.allowedScopes, disabled: c.disabled,
      keys: c.keys.map((k) => ({ kid: k.kid, addedAt: k.addedAt, revokedAt: k.revokedAt })),
      createdAt: c.createdAt, createdBy: c.createdBy, tokensValidAfter: c.tokensValidAfter,
    };
  }
  list() { return this.store.list('serviceClients').map((c) => this.publicView(c)); }
  get(clientId) { return this.publicView(this.#load(clientId)); }

  createClient({ clientId, name, allowedScopes, publicKeyPem } = {}, actor) {
    if (!CLIENT_ID_RE.test(clientId ?? '')) throw err('INVALID_CLIENT_ID', 'clientId: 3–40 caracteres, minúsculas, dígitos e hífen, começando por letra.');
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw err('INVALID_NAME', 'Nome obrigatório (até 80 caracteres).');
    if (this.store.has('serviceClients', clientId)) throw err('CLIENT_EXISTS', 'Já existe um cliente com esse clientId.', 409);
    const c = { clientId, name: name.trim(), allowedScopes: this.#validScopes(allowedScopes), keys: [], disabled: false, tokensValidAfter: 0, createdAt: this.#iso(), createdBy: actor ?? 'system' };
    if (publicKeyPem) c.keys.push(this.#newKey(c, publicKeyPem));
    this.store.put('serviceClients', clientId, c);
    this.audit.record({ actor, action: 'client.created', target: clientId, details: { allowedScopes: c.allowedScopes, kids: c.keys.map((k) => k.kid) } });
    return this.publicView(c);
  }
  #newKey(c, publicKeyPem) {
    const kid = keyIdOf(publicKeyPem); // valida PEM e tipo (Ed25519)
    if (c.keys.some((k) => k.kid === kid)) throw err('KEY_EXISTS', 'Esta chave já está cadastrada neste cliente.', 409);
    if (c.keys.filter((k) => !k.revokedAt).length >= MAX_ACTIVE_KEYS) throw err('TOO_MANY_KEYS', `Máximo de ${MAX_ACTIVE_KEYS} chaves ativas: revogue a antiga antes de cadastrar outra.`, 409);
    return { kid, publicKeyPem: parsePublicKeyPem(publicKeyPem).export({ type: 'spki', format: 'pem' }), addedAt: this.#iso(), revokedAt: null };
  }
  /** Rotação: cadastra a chave nova (a antiga segue valendo até ser revogada). */
  addKey(clientId, publicKeyPem, actor) {
    const c = this.#load(clientId);
    const k = this.#newKey(c, publicKeyPem);
    c.keys.push(k); this.store.put('serviceClients', clientId, c);
    this.audit.record({ actor, action: 'client.key_added', target: clientId, details: { kid: k.kid } });
    return this.publicView(c);
  }
  revokeKey(clientId, kid, actor) {
    const c = this.#load(clientId);
    const k = c.keys.find((x) => x.kid === kid && !x.revokedAt);
    if (!k) throw err('KEY_NOT_FOUND', 'Chave ativa não encontrada.', 404);
    k.revokedAt = this.#iso();
    c.tokensValidAfter = this.#now(); // tokens obtidos com a chave revogada deixam de valer na hora
    this.store.put('serviceClients', clientId, c);
    this.audit.record({ actor, action: 'client.key_revoked', target: clientId, details: { kid } });
    return this.publicView(c);
  }
  setDisabled(clientId, disabled, actor) {
    const c = this.#load(clientId);
    c.disabled = !!disabled;
    c.tokensValidAfter = this.#now(); // desativar E reativar invalidam o que já foi emitido
    this.store.put('serviceClients', clientId, c);
    this.audit.record({ actor, action: disabled ? 'client.revoked' : 'client.reinstated', target: clientId });
    return this.publicView(c);
  }
  setScopes(clientId, allowedScopes, actor) {
    const c = this.#load(clientId);
    c.allowedScopes = this.#validScopes(allowedScopes);
    c.tokensValidAfter = this.#now();
    this.store.put('serviceClients', clientId, c);
    this.audit.record({ actor, action: 'client.scopes_changed', target: clientId, details: { allowedScopes: c.allowedScopes } });
    return this.publicView(c);
  }

  // ---------------------------------------------------------------- emissão (POST /oauth/token)
  #fail(clientId, reason, ip, e) {
    this.audit.record({ actor: clientId ? `svc:${clientId}` : 'anonymous', action: 'service.auth_failed', outcome: 'failure', ip, details: { reason } });
    return e;
  }

  /** Troca a assertion assinada pelo cliente por um access token. Lança OAuthError (formato RFC 6749). */
  issueToken({ grantType, assertionType, assertion, scope, ip = null } = {}) {
    if (!this.enabled) throw oerr('temporarily_unavailable', 'Autenticação de serviço não configurada neste servidor.', 503);
    if (grantType !== 'client_credentials') throw oerr('unsupported_grant_type', 'Use grant_type=client_credentials.');
    if (assertionType !== ASSERTION_TYPE) throw oerr('invalid_request', `Use client_assertion_type=${ASSERTION_TYPE}.`);
    // A mesma mensagem para qualquer falha de identidade: não revela se o cliente existe nem qual checagem falhou.
    const denied = (clientId, reason) => this.#fail(clientId, reason, ip, oerr('invalid_client', 'Credenciais do cliente inválidas.', 401));

    const jwt = decodeJwt(assertion);
    if (!jwt) throw denied(null, 'malformed_assertion');
    const { header, payload } = jwt;
    if (header.alg !== 'EdDSA') throw denied(null, 'alg_not_allowed');
    const clientId = typeof payload.iss === 'string' ? payload.iss : null;
    if (!clientId || !CLIENT_ID_RE.test(clientId) || payload.sub !== clientId) throw denied(null, 'iss_sub_mismatch');
    const c = this.store.get('serviceClients', clientId);
    if (!c) throw denied(null, 'unknown_client');
    if (c.disabled) throw denied(clientId, 'client_disabled');
    const key = c.keys.find((k) => k.kid === header.kid && !k.revokedAt);
    if (!key) throw denied(clientId, 'unknown_or_revoked_key');
    if (!verifyEd25519(jwt.input, jwt.signature, crypto.createPublicKey(key.publicKeyPem))) throw denied(clientId, 'bad_signature');

    const now = this.#now();
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(this.tokenEndpoint) && !auds.includes(this.issuer)) throw denied(clientId, 'wrong_audience');
    if (!isInt(payload.exp) || !isInt(payload.iat)) throw denied(clientId, 'missing_exp_or_iat');
    if (payload.exp <= now - this.skewSec) throw denied(clientId, 'assertion_expired');
    if (payload.iat > now + this.skewSec) throw denied(clientId, 'assertion_from_future');
    if (payload.exp - payload.iat > this.assertionMaxTtlSec) throw denied(clientId, 'assertion_lifetime_too_long');
    if (payload.iat < this.startedAtSec - this.skewSec) throw denied(clientId, 'assertion_predates_restart');
    if (typeof payload.jti !== 'string' || payload.jti.length < 8 || payload.jti.length > 128) throw denied(clientId, 'missing_jti');
    const jtiKey = `${clientId}|${payload.jti}`;
    for (const [k, until] of this.#jti) if (until <= this.clock()) this.#jti.delete(k);
    if (this.#jti.has(jtiKey)) throw denied(clientId, 'assertion_replay');
    this.#jti.set(jtiKey, (payload.exp + this.skewSec) * 1000);

    const requested = scope == null || String(scope).trim() === '' ? c.allowedScopes : String(scope).trim().split(/\s+/);
    const bad = requested.filter((s) => !c.allowedScopes.includes(s));
    if (bad.length) throw this.#fail(clientId, 'scope_not_allowed', ip, oerr('invalid_scope', 'Scope não concedido a este cliente.'));
    const granted = [...new Set(requested)];

    const jti = crypto.randomBytes(12).toString('hex');
    // `iat` nunca coincide com o instante de uma revogação: um token emitido NO MESMO segundo em que a chave/scope foi
    // revogado seria indistinguível do anterior. Por isso a emissão começa um segundo depois do corte.
    const iat = Math.max(now, c.tokensValidAfter + 1);
    const token = signJwt({
      header: { typ: 'at+jwt', kid: this.kid },
      payload: { iss: this.issuer, sub: clientId, aud: this.issuer, client_id: clientId, scope: granted.join(' '), iat, exp: iat + this.tokenTtlSec, jti },
      privateKey: this.#privateKey,
    });
    this.audit.record({ actor: `svc:${clientId}`, action: 'service.token_issued', ip, details: { scope: granted, jti, kid: key.kid, expiresInSec: this.tokenTtlSec } });
    return { access_token: token, token_type: 'Bearer', expires_in: this.tokenTtlSec, scope: granted.join(' ') };
  }

  // ---------------------------------------------------------------- uso (rotas /api/v1/service/*)
  /** Valida o access token e devolve o principal. Lança UNAUTHORIZED sem dizer qual checagem falhou. */
  authenticate(token, ip = null) {
    const denied = (clientId, reason) => this.#fail(clientId, reason, ip, err('UNAUTHORIZED', 'Token de serviço ausente, inválido ou expirado. Obtenha outro em POST /oauth/token.', 401));
    if (!this.enabled) throw err('SERVICE_AUTH_NOT_CONFIGURED', 'Autenticação de serviço não configurada neste servidor.', 503);
    const jwt = decodeJwt(token);
    if (!jwt) throw denied(null, 'malformed_token');
    const { header, payload } = jwt;
    if (header.alg !== 'EdDSA' || header.typ !== 'at+jwt' || header.kid !== this.kid) throw denied(null, 'header_not_allowed');
    if (!verifyEd25519(jwt.input, jwt.signature, this.publicKey)) throw denied(null, 'bad_signature');
    const now = this.#now();
    if (payload.iss !== this.issuer || payload.aud !== this.issuer) throw denied(null, 'wrong_issuer_or_audience');
    if (!isInt(payload.exp) || !isInt(payload.iat) || payload.exp <= now || payload.iat > now + this.skewSec) throw denied(payload.sub ?? null, 'token_expired');
    const c = typeof payload.sub === 'string' ? this.store.get('serviceClients', payload.sub) : null;
    if (!c || c.disabled) throw denied(payload.sub ?? null, 'client_disabled_or_unknown');
    if (payload.iat <= c.tokensValidAfter) throw denied(c.clientId, 'token_revoked');
    // O que vale é a interseção: se um scope foi retirado do cliente, o token antigo não o carrega mais.
    const scopes = String(payload.scope ?? '').split(/\s+/).filter((s) => c.allowedScopes.includes(s));
    return { id: `svc:${c.clientId}`, service: true, clientId: c.clientId, name: c.name, scopes, jti: payload.jti };
  }

  requireScope(principal, scope) {
    if (!principal?.service) throw err('UNAUTHORIZED', 'Autenticação de serviço necessária.', 401);
    if (!principal.scopes.includes(scope)) {
      this.audit.record({ actor: principal.id, action: 'service.forbidden', outcome: 'failure', details: { scope } });
      throw err('INSUFFICIENT_SCOPE', `Este cliente não tem o scope "${scope}".`, 403);
    }
  }

  /** JWKS (RFC 7517) com a chave pública que assina os access tokens. */
  jwks() {
    if (!this.enabled) return { keys: [] };
    const jwk = this.publicKey.export({ format: 'jwk' });
    return { keys: [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, kid: this.kid, use: 'sig', alg: 'EdDSA' }] };
  }
}
