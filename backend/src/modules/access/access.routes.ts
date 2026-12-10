import { Router } from 'express';
import { asyncHandler, ok } from '../../shared/http.js';
import { forbidden } from '../../shared/errors.js';
import { bearerToken } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';

/**
 * Controle de acesso a páginas restritas por lista de e-mails.
 * GET /api/access/contrato → 200 {allowed:true} se o usuário logado (Bearer) está em CONTRATO_EMAILS;
 *                            403 CONTRATO_FORBIDDEN caso contrário.
 */
export function accessRoutes(auth: AuthService, contratoEmails: string[]): Router {
  const router = Router();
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
