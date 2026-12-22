import { Router } from 'express';
import { asyncHandler, ok } from '../../shared/http.js';
import { forbidden } from '../../shared/errors.js';
import { bearerToken } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';

/**
 * Controle de acesso a páginas restritas por lista de e-mails.
 * GET /api/access/contrato → 200 {allowed:true} se o usuário logado (Bearer) está em CONTRATO_EMAILS;
 *                            403 CONTRATO_FORBIDDEN caso contrário.
 * GET /api/access/ferramentas → 200 {allowed:true, tools:{scan,identity}} se o usuário logado está em ADMIN_EMAILS;
 *                               403 ADMIN_FORBIDDEN caso contrário. Só devolve endereços http(s) configurados.
 */
export interface AdminTools { adminEmails: string[]; scanUrl?: string; identityUrl?: string }

/** Aceita só URL absoluta http(s); qualquer outra coisa (vazio, javascript:, caminho relativo) vira null. */
export function safeToolUrl(raw: string | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function accessRoutes(auth: AuthService, contratoEmails: string[], adminTools: AdminTools = { adminEmails: [] }): Router {
  const router = Router();
  const admins = new Set(adminTools.adminEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const tools = { scan: safeToolUrl(adminTools.scanUrl), identity: safeToolUrl(adminTools.identityUrl) };

  router.get(
    '/ferramentas',
    asyncHandler(async (req, res) => {
      const user = await auth.userFromToken(bearerToken(req.header('authorization')));
      if (!admins.has(user.email.toLowerCase())) {
        throw forbidden('ADMIN_FORBIDDEN', 'Acesso restrito a administradores.');
      }
      return ok(res, { allowed: true, tools });
    }),
  );
  const contrato = new Set(contratoEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));

  router.get(
    '/contrato',
    asyncHandler(async (req, res) => {
      const user = await auth.userFromToken(bearerToken(req.header('authorization')));
      if (!contrato.has(user.email.toLowerCase())) {
        throw forbidden('CONTRATO_FORBIDDEN', 'Acesso ao contrato restrito a usuários autorizados.');
      }
      return ok(res, { allowed: true });
    }),
  );

  return router;
}
