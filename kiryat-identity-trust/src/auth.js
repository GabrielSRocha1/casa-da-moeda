// Autenticação forte do painel/API administrativa: chave de API (alta entropia, guardada só como hash)
// + TOTP (RFC 6238, anti-replay) + RBAC + bloqueio por tentativas. Toda decisão é auditada.
import crypto from 'node:crypto';
import { err } from './core/errors.js';
import { sha256Hex, timingSafeEqualStr, generateTotpSecret, verifyTotp, encryptSecret, decryptSecret, randomId } from './core/crypto.js';

export const PERMISSIONS = [
  'read.admin', 'issuer.write', 'issuer.verify', 'token.write', 'token.verify', 'metadata.publish', 'address.manage', 'price.refresh',
  'liquidity.write', 'reserves.write', 'listing.write', 'integration.run',
  'manifest.publish', 'reserves.publish', 'badge.grant', 'suspend', 'revoke', 'user.manage', 'audit.read',
];
const OPERATOR = ['read.admin', 'issuer.write', 'issuer.verify', 'token.write', 'token.verify', 'metadata.publish', 'address.manage', 'price.refresh', 'liquidity.write', 'reserves.write', 'listing.write', 'integration.run'];
export const ROLES = {
  viewer: ['read.admin'],
  operator: OPERATOR,
  publisher: [...OPERATOR, 'manifest.publish', 'reserves.publish', 'badge.grant', 'suspend', 'audit.read'],
  admin: [...PERMISSIONS],
};

export const STEP_UP_PERMISSIONS = ['revoke', 'manifest.publish', 'reserves.publish', 'badge.grant', 'user.manage', 'suspend'];
const KEY_RE = /^kyk_([0-9a-f]{12})_([0-9a-f]{48})$/;

export class AuthService {
  #fails = new Map();
  constructor({ store, audit, clock, dataKey, maxFailures = 5, lockMs = 15 * 60_000, sessionIdleMs = 8 * 3600_000, sessionMaxMs = 8 * 3600_000, bindIp = true }) {
    if (!(sessionIdleMs > 0) || !(sessionMaxMs > 0)) throw new Error('sessionIdleMs e sessionMaxMs devem ser números positivos.');
    Object.assign(this, { store, audit, clock, dataKey, maxFailures, lockMs, sessionIdleMs, sessionMaxMs, bindIp });
  }
  #now() { return new Date(this.clock()).toISOString(); }

  /** Retorna a chave de API e o segredo TOTP UMA ÚNICA VEZ. */
  createUser({ name, role }, actor) {
    if (!ROLES[role]) throw err('INVALID_ROLE', `Papel inválido. Use: ${Object.keys(ROLES).join(', ')}`);
    if (!name) throw err('INVALID_NAME', 'Nome é obrigatório.');
    if (!this.dataKey) throw err('DATA_KEY_MISSING', 'KIRYAT_DATA_KEY é obrigatório para guardar segredos TOTP.', 500);
    const id = randomId('kusr', 6);
    const keyId = crypto.randomBytes(6).toString('hex');
    const secret = crypto.randomBytes(24).toString('hex');
    const totpSecret = generateTotpSecret();
    const user = { id, name, role, keyId, keyHash: sha256Hex(secret), totpSecretEnc: encryptSecret(totpSecret, this.dataKey), lastTotpStep: 0, disabled: false, createdAt: this.#now() };
    this.store.put('users', id, user);
    this.audit.record({ actor, action: 'user.created', target: id, details: { role } });
    return {
      user: this.#public(user), apiKey: `kyk_${keyId}_${secret}`, totpSecret,
      otpauthUri: `otpauth://totp/Kiryat:${encodeURIComponent(name)}?secret=${totpSecret}&issuer=Kiryat&digits=6&period=30`,
      notice: 'Guarde a chave e o segredo TOTP agora: não serão exibidos novamente.',
    };
  }
  #public(u) { return { id: u.id, name: u.name, role: u.role, disabled: u.disabled, createdAt: u.createdAt }; }
  listUsers() { return this.store.list('users').map((u) => this.#public(u)); }

  setDisabled(id, disabled, actor) {
    const u = this.store.get('users', id); if (!u) throw err('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    u.disabled = !!disabled; this.store.put('users', id, u);
    this.audit.record({ actor, action: disabled ? 'user.disabled' : 'user.enabled', target: id });
  }
  setRole(id, role, actor) {
    if (!ROLES[role]) throw err('INVALID_ROLE', 'Papel inválido.');
    const u = this.store.get('users', id); if (!u) throw err('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    u.role = role; this.store.put('users', id, u);
    this.audit.record({ actor, action: 'user.role_changed', target: id, details: { role } });
  }
  rotateApiKey(id, actor) {
    const u = this.store.get('users', id); if (!u) throw err('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    const secret = crypto.randomBytes(24).toString('hex');
    u.keyId = crypto.randomBytes(6).toString('hex'); u.keyHash = sha256Hex(secret);
    this.store.put('users', id, u);
    this.audit.record({ actor, action: 'user.key_rotated', target: id });
    return { apiKey: `kyk_${u.keyId}_${secret}`, notice: 'Guarde a nova chave agora.' };
  }

  #locked(k) { const f = this.#fails.get(k); return f && f.count >= this.maxFailures && this.clock() - f.last < this.lockMs; }
  #fail(k) {
    const f = this.#fails.get(k); const now = this.clock();
    if (!f || now - f.last >= this.lockMs) this.#fails.set(k, { count: 1, last: now });
    else { f.count++; f.last = now; }
  }

  /** Autentica (chave + OTP). Mensagem de erro genérica para não vazar qual fator falhou. */
  authenticate({ apiKey, otp, ip = 'unknown' }) {
    const ipKey = `ip|${ip}`;
    if (this.#locked(ipKey)) throw err('AUTH_LOCKED', 'Muitas tentativas. Tente novamente mais tarde.', 429);
    const m = KEY_RE.exec(apiKey ?? '');
    const user = m ? this.store.list('users').find((u) => u.keyId === m[1]) : null;
    const lockKey = user ? `user|${user.id}` : null;
    if (lockKey && this.#locked(lockKey)) throw err('AUTH_LOCKED', 'Conta temporariamente bloqueada.', 429);
    const genericFail = (reason) => {
      this.#fail(ipKey); if (lockKey) this.#fail(lockKey);
      this.audit.record({ actor: user?.id ?? 'anonymous', action: 'auth.failed', outcome: 'failure', ip, details: { reason } });
      return err('UNAUTHORIZED', 'Credenciais inválidas.', 401);
    };
    if (!user || user.disabled) throw genericFail(user?.disabled ? 'disabled' : 'unknown_key');
    if (!timingSafeEqualStr(sha256Hex(m[2]), user.keyHash)) throw genericFail('bad_secret');
    const step = verifyTotp(decryptSecret(user.totpSecretEnc, this.dataKey), otp, this.clock());
    if (step === null) throw genericFail('bad_otp');
    if (step <= user.lastTotpStep) throw genericFail('otp_replay');
    user.lastTotpStep = step; this.store.put('users', user.id, user);
    this.#fails.delete(ipKey); this.#fails.delete(lockKey);
    return { id: user.id, name: user.name, role: user.role };
  }

  // ----- sessões (um OTP só pode ser usado uma vez; a sessão evita pedir OTP a cada clique) -----
  /** Autentica (chave + OTP) e emite token de sessão opaco. O token só é guardado como hash. */
  login({ apiKey, otp, ip = 'unknown' }) {
    const user = this.authenticate({ apiKey, otp, ip });
    const token = 'kses_' + crypto.randomBytes(32).toString('hex');
    const now = this.clock();
    this.store.put('sessions', sha256Hex(token), { userId: user.id, ip, createdAt: now, lastSeen: now });
    this.audit.record({ actor: user.id, action: 'auth.login', ip });
    return { token, user, expiresInSeconds: Math.min(this.sessionIdleMs, this.sessionMaxMs) / 1000, stepUpPermissions: STEP_UP_PERMISSIONS };
  }
  logout(token, actor) { this.store.remove('sessions', sha256Hex(token)); this.audit.record({ actor, action: 'auth.logout' }); }

  resolveSession(token, ip = 'unknown') {
    if (typeof token !== 'string' || !token.startsWith('kses_')) return null;
    const h = sha256Hex(token); const s = this.store.get('sessions', h);
    if (!s) return null;
    const now = this.clock();
    const expired = now - s.lastSeen > this.sessionIdleMs || now - s.createdAt > this.sessionMaxMs;
    if (expired || (this.bindIp && s.ip !== ip)) { this.store.remove('sessions', h); return null; }
    const u = this.store.get('users', s.userId);
    if (!u || u.disabled) { this.store.remove('sessions', h); return null; }
    s.lastSeen = now; this.store.put('sessions', h, s);
    return { id: u.id, name: u.name, role: u.role, sessionId: h.slice(0, 12) };
  }

  /** Reautenticação para ações críticas: exige OTP NOVO (passo posterior ao último usado). */
  stepUp(user, otp) {
    const u = this.store.get('users', user.id);
    const step = verifyTotp(decryptSecret(u.totpSecretEnc, this.dataKey), otp, this.clock());
    if (step === null || step <= u.lastTotpStep) {
      this.audit.record({ actor: user.id, action: 'auth.stepup_failed', outcome: 'failure' });
      throw err('STEP_UP_REQUIRED', 'Ação crítica: informe um código OTP novo (aguarde o próximo código de 30s) no cabeçalho x-kiryat-otp.', 401);
    }
    u.lastTotpStep = step; this.store.put('users', u.id, u);
    return true;
  }

  can(user, permission) { return !!user && ROLES[user.role]?.includes(permission); }
  require(user, permission) {
    if (!user) throw err('UNAUTHORIZED', 'Autenticação necessária.', 401);
    if (!this.can(user, permission)) {
      this.audit.record({ actor: user.id, action: 'auth.forbidden', outcome: 'failure', details: { permission } });
      throw err('FORBIDDEN', `Permissão necessária: ${permission}`, 403);
    }
  }
}
