import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../../shared/http.js';
import type { AuthService } from '../auth/auth.service.js';
import { bearerToken } from '../auth/auth.routes.js';
import type { AuthAuditService } from '../auth/auth-audit.service.js';
import type { AdminGuard } from '../../middlewares/admin-guard.js';
import type { KycService } from './kyc.service.js';

const SubmitBody = z.object({
  cpfCnpj: z.string({ required_error: 'cpfCnpj é obrigatório' }).trim().min(11).max(20),
  document: z.string({ required_error: 'document é obrigatório' }).min(1), // data URL (data:image/...;base64,...)
  selfie: z.string({ required_error: 'selfie é obrigatória' }).min(1), // selfie segurando o documento
  docType: z.enum(['rg', 'cnh'], { errorMap: () => ({ message: 'Selecione o tipo de documento: RG ou CNH.' }) }),
  fullName: z.string().trim().max(120).optional(),
});

const DocKindQuery = z.object({ kind: z.enum(['document', 'selfie']).optional() });

const UserIdParam = z.object({ userId: z.string().uuid('userId inválido.') });
const ReviewBody = z.object({
  decision: z.enum(['approve', 'reject'], { errorMap: () => ({ message: "decision deve ser 'approve' ou 'reject'." }) }),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Usuário (Bearer):
 *   POST /api/kyc/submit  → envia CPF/CNPJ + foto do documento (fila de revisão manual)
 *   GET  /api/kyc/status  → status do KYC do usuário logado
 * Admin (guarda central: Bearer + ADMIN_EMAILS + MFA quando exigido + auditoria):
 *   GET  /api/kyc/admin/pending            → lista submissões em análise
 *   GET  /api/kyc/admin/:userId/document   → imagem do documento (para revisão; auditada)
 *   POST /api/kyc/admin/:userId/review     → { decision: approve|reject, reason? } (auditada)
 *
 * O limite de corpo próprio (imagem) é montado em app.ts (o express.json global é de 20 kB).
 */
export function kycRoutes(
  service: KycService,
  auth: AuthService,
  guards: { verify: RequestHandler },
  security: { adminGuard: AdminGuard; audit: AuthAuditService },
): Router {
  const router = Router();
  const { adminGuard, audit } = security;

  router.post(
    '/submit',
    guards.verify,
    asyncHandler(async (req, res) => {
      const user = await auth.userFromToken(bearerToken(req.header('authorization')));
      const body = SubmitBody.parse(req.body);
      const result = await service.submit(user, { cpfCnpj: body.cpfCnpj, documentDataUrl: body.document, selfieDataUrl: body.selfie, docType: body.docType, fullName: body.fullName });
      return ok(res, result);
    }),
  );

  router.get(
    '/status',
    asyncHandler(async (req, res) => {
      const user = await auth.userFromToken(bearerToken(req.header('authorization')));
      return ok(res, service.statusOf(user));
    }),
  );

  // --------------------------------------------------- Admin (guarda central + auditoria)
  router.get(
    '/admin/pending',
    asyncHandler(async (req, res) => {
      await adminGuard.requireAdmin(req, 'kyc.pending');
      return ok(res, await service.listPending());
    }),
  );

  router.get(
    '/admin/:userId/document',
    asyncHandler(async (req, res) => {
      const admin = await adminGuard.requireAdmin(req, 'kyc.document');
      const { userId } = UserIdParam.parse(req.params);
      const { kind } = DocKindQuery.parse(req.query);
      const { mime, buffer } = await service.getDocument(userId, kind ?? 'document');
      // Trilha: quem viu o documento de quem (dado pessoal sensível).
      await audit.log({ type: 'kyc.document_viewed', userId: admin.id, email: admin.email, req, meta: { subjectUserId: userId, kind: kind ?? 'document' } });
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    }),
  );

  router.post(
    '/admin/:userId/review',
    asyncHandler(async (req, res) => {
      const admin = await adminGuard.requireAdmin(req, 'kyc.review');
      const { userId } = UserIdParam.parse(req.params);
      const body = ReviewBody.parse(req.body);
      const result = await service.review(userId, body.decision, body.reason);
      await audit.log({ type: 'kyc.review', userId: admin.id, email: admin.email, req, meta: { subjectUserId: userId, decision: body.decision } });
      return ok(res, result);
    }),
  );

  return router;
}
