import type { Request } from 'express';
import type { User } from '../db/schema.js';
import { forbidden } from '../shared/errors.js';
import type { AuthService } from '../modules/auth/auth.service.js';
import { bearerToken } from '../modules/auth/auth.routes.js';
import type { AuthAuditService } from '../modules/auth/auth-audit.service.js';
import type { MfaService } from '../modules/auth/mfa.service.js';

export interface AdminGuardOptions {
  adminEmails: string[];
  /** Quando true, admin só passa com MFA ativo E sessão verificada por MFA (sem exceção por rota). */
  mfaRequired: boolean;
}

export interface AdminGuard {
  /** Autentica, autoriza (allowlist), aplica MFA quando exigido e AUDITA o resultado. */
  requireAdmin(req: Request, scope: string): Promise<User>;
}

/**
 * Guarda administrativa única do backend (negar por padrão) — usada pelo KYC e
 * reutilizável por qualquer rota admin futura. Toda negativa e concessão gera
 * evento em auth_events (sem tokens/segredos).
 */
export function createAdminGuard(auth: AuthService, mfa: MfaService, audit: AuthAuditService, opts: AdminGuardOptions): AdminGuard {
  const admins = new Set(opts.adminEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));

  return {
    async requireAdmin(req: Request, scope: string): Promise<User> {
      // 1) Autenticação: Bearer válido e NÃO pendente de MFA (sessionFromToken já rejeita).
      const { user, session } = await auth.sessionFromToken(bearerToken(req.header('authorization')));

      // 2) Autorização: allowlist de administradores.
      if (!admins.has(user.email.toLowerCase())) {
        await audit.log({ type: 'admin.denied', userId: user.id, email: user.email, req, meta: { scope, reason: 'not_admin' } });
        throw forbidden('ADMIN_ONLY', 'Acesso restrito a administradores.');
      }

      // 3) MFA obrigatório (quando ligado): exige autenticador ativo e sessão que passou pelo passo 2.
      if (opts.mfaRequired) {
        if (!(await mfa.isEnabled(user.id))) {
          await audit.log({ type: 'admin.denied', userId: user.id, email: user.email, req, meta: { scope, reason: 'mfa_not_enrolled' } });
          throw forbidden('MFA_ENROLLMENT_REQUIRED', 'Cadastre um autenticador (MFA) para acessar funções administrativas.');
        }
        if (!session.mfaVerified) {
          await audit.log({ type: 'admin.denied', userId: user.id, email: user.email, req, meta: { scope, reason: 'session_without_mfa' } });
          throw forbidden('MFA_REQUIRED', 'Esta sessão não passou pela verificação MFA. Faça login novamente.');
        }
      }

      await audit.log({ type: 'admin.granted', userId: user.id, email: user.email, req, meta: { scope } });
      return user;
    },
  };
}
