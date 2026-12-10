import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import type { Database } from '../../db/client.js';
import { mfaRecoveryCodes, mfaTotp, type User } from '../../db/schema.js';
import { badRequest, conflict, forbidden, unauthorized } from '../../shared/errors.js';
import type { AuthService, SessionResult } from './auth.service.js';
import type { AuthAuditService } from './auth-audit.service.js';
import type { AuthThrottleService } from './throttle.service.js';
import { decryptSecret, encryptSecret, generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

const RECOVERY_CODE_COUNT = 8;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Código de recuperação legível (ex.: "K7PT-W2MH-9QRC"): 60 bits de entropia, uso único. */
function newRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem I/L/O/0/1 (ambíguos)
  const pick = () => alphabet[randomBytes(1)[0]! % alphabet.length];
  const group = () => Array.from({ length: 4 }, pick).join('');
  return `${group()}-${group()}-${group()}`;
}

/**
 * MFA TOTP (RFC 6238) para contas do backend — pensado para administradores.
 *
 * - Cadastro exige sessão plena + REAUTENTICAÇÃO por senha (operação crítica).
 * - O segredo vai ao banco criptografado (AES-256-GCM, chave MFA_TOTP_KEY fora do banco)
 *   e NUNCA aparece em log; é devolvido UMA vez no cadastro (QR/otpauth).
 * - Códigos de recuperação: uso único, só o verificador sha256 persiste.
 * - Login vira 2 passos: sessão pendente (5 min) → /mfa/verify → sessão plena ROTACIONADA.
 * - TOTP não é resistente a phishing como WebAuthn — tratado como primeiro degrau
 *   (ver docs/security/admin-auth-review.md §3, decisão 1).
 */
export class MfaService {
  constructor(
    private readonly db: Database,
    private readonly auth: AuthService,
    /** null = MFA_TOTP_KEY ausente → cadastro negado (negar por padrão). */
    private readonly key: Buffer | null,
    private readonly audit: AuthAuditService,
    private readonly throttle: AuthThrottleService,
  ) {}

  /** O usuário tem TOTP CONFIRMADO? (cadastro não confirmado não conta como MFA ativo) */
  async isEnabled(userId: string): Promise<boolean> {
    const [row] = await this.db.select({ confirmedAt: mfaTotp.confirmedAt }).from(mfaTotp).where(eq(mfaTotp.userId, userId)).limit(1);
    return Boolean(row?.confirmedAt);
  }

  /** Passo 1 do cadastro: gera o segredo (devolvido UMA vez) após reautenticação por senha. */
  async enroll(user: User, password: string, req?: Request): Promise<{ secret: string; otpauthUrl: string }> {
    if (!this.key) {
      throw forbidden('MFA_NOT_CONFIGURED', 'Cadastro de MFA indisponível: MFA_TOTP_KEY não configurada no servidor.');
    }
    if (!this.auth.verifyUserPassword(user, password)) throw unauthorized('Senha incorreta.');
    if (await this.isEnabled(user.id)) {
      throw conflict('MFA_ALREADY_ENABLED', 'MFA já está ativo. Desative-o antes de cadastrar um novo autenticador.');
    }

    const secret = generateTotpSecret();
    const secretEnc = encryptSecret(secret, this.key);
    await this.db
      .insert(mfaTotp)
      .values({ userId: user.id, secretEnc })
      .onConflictDoUpdate({ target: mfaTotp.userId, set: { secretEnc, confirmedAt: null } });
    await this.audit.log({ type: 'mfa.enrolled', userId: user.id, email: user.email, req });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  /** Passo 2: confirma com um código do app e devolve os códigos de recuperação (uma única vez). */
  async confirm(user: User, code: string, sessionTokenHash: string, req?: Request): Promise<{ recoveryCodes: string[] }> {
    const [row] = await this.db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id)).limit(1);
    if (!row) throw badRequest('MFA_NOT_ENROLLED', 'Inicie o cadastro do MFA antes de confirmar.');
    if (row.confirmedAt) throw conflict('MFA_ALREADY_ENABLED', 'MFA já confirmado.');
    if (!this.key) throw forbidden('MFA_NOT_CONFIGURED', 'MFA_TOTP_KEY não configurada no servidor.');
    if (!verifyTotp(decryptSecret(row.secretEnc, this.key), code)) {
      throw unauthorized('Código inválido. Confira o app autenticador.');
    }

    await this.db.update(mfaTotp).set({ confirmedAt: new Date() }).where(eq(mfaTotp.userId, user.id));

    // Códigos de recuperação: plaintext devolvido UMA vez; só o hash persiste.
    await this.db.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await this.db.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId: user.id, codeHash: sha256(c) })));

    // A sessão que acabou de provar posse do autenticador vira MFA-verificada.
    await this.auth.markSessionMfaVerified(sessionTokenHash);
    await this.audit.log({ type: 'mfa.confirmed', userId: user.id, email: user.email, req });
    return { recoveryCodes: codes };
  }

  /**
   * Passo 2 do LOGIN: troca a sessão pendente + código (TOTP ou recuperação) por uma
   * sessão plena rotacionada. Tentativas passam pela mesma trava anti força bruta.
   */
  async verifyLogin(pendingToken: string, code: string, req?: Request): Promise<SessionResult> {
    const { user } = await this.auth.pendingFromToken(pendingToken);
    const ip = req?.ip ?? 'unknown';
    await this.throttle.assertAllowed(`mfa:${user.email}`, ip);

    const [row] = await this.db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id)).limit(1);
    if (!row?.confirmedAt || !this.key) throw unauthorized('MFA não está ativo para esta conta.');

    const normalized = String(code || '').trim().toUpperCase();
    let via: 'totp' | 'recovery' | null = null;

    if (verifyTotp(decryptSecret(row.secretEnc, this.key), normalized)) {
      via = 'totp';
    } else {
      // Código de recuperação (uso único): consome atomicamente apenas se ainda não usado.
      const [consumed] = await this.db
        .update(mfaRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(and(eq(mfaRecoveryCodes.userId, user.id), eq(mfaRecoveryCodes.codeHash, sha256(normalized)), isNull(mfaRecoveryCodes.usedAt)))
        .returning();
      if (consumed) via = 'recovery';
    }

    if (!via) {
      await this.throttle.onFailure(`mfa:${user.email}`, ip);
      await this.audit.log({ type: 'mfa.verify_fail', userId: user.id, email: user.email, req });
      throw unauthorized('Código inválido.');
    }

    await this.throttle.onSuccess(`mfa:${user.email}`, ip);
    const session = await this.auth.promotePendingSession(pendingToken, user);
    await this.audit.log({ type: via === 'recovery' ? 'mfa.recovery_used' : 'mfa.verify_ok', userId: user.id, email: user.email, req });
    return session;
  }

  /** Desativação = operação crítica: exige senha E um código válido (TOTP ou recuperação). */
  async disable(user: User, password: string, code: string, req?: Request): Promise<void> {
    if (!this.auth.verifyUserPassword(user, password)) throw unauthorized('Senha incorreta.');
    const [row] = await this.db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id)).limit(1);
    if (!row?.confirmedAt) throw badRequest('MFA_NOT_ENROLLED', 'MFA não está ativo.');
    if (!this.key) throw forbidden('MFA_NOT_CONFIGURED', 'MFA_TOTP_KEY não configurada no servidor.');

    const normalized = String(code || '').trim().toUpperCase();
    let valid = verifyTotp(decryptSecret(row.secretEnc, this.key), normalized);
    if (!valid) {
      const [consumed] = await this.db
        .update(mfaRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(and(eq(mfaRecoveryCodes.userId, user.id), eq(mfaRecoveryCodes.codeHash, sha256(normalized)), isNull(mfaRecoveryCodes.usedAt)))
        .returning();
      valid = Boolean(consumed);
    }
    if (!valid) throw unauthorized('Código inválido.');

    await this.db.delete(mfaTotp).where(eq(mfaTotp.userId, user.id));
    await this.db.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
    await this.audit.log({ type: 'mfa.disabled', userId: user.id, email: user.email, req });
  }
}
