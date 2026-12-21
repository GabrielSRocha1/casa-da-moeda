import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { LEGAL_DISCLAIMER } from '../../config/constants.js';
import { asyncHandler, created, ok } from '../../shared/http.js';
import { forbidden } from '../../shared/errors.js';
import { parseFiatToCents } from '../../shared/money.js';
import { bearerToken } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import type { AuthAuditService } from '../auth/auth-audit.service.js';
import type { AdminGuard } from '../../middlewares/admin-guard.js';
import { WEBHOOK_STATUSES } from './order-status.js';
import type { P2PService } from './p2p.service.js';

// ------------------------------------------------------------------ Schemas de entrada

const CreateOrderBody = z.object({
  assetSymbol: z
    .string({ required_error: 'assetSymbol é obrigatório (ex.: "BDC")' })
    .trim()
    .regex(/^[A-Za-z0-9]{2,10}$/, 'assetSymbol inválido: use 2 a 10 letras/números.')
    .transform((s) => s.toUpperCase()),
  fiatAmount: z
    .union([z.number(), z.string()], { required_error: 'fiatAmount é obrigatório (valor em BRL)' })
    .transform((v, ctx) => {
      const cents = parseFiatToCents(v);
      if (cents === null || cents <= 0n) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'fiatAmount deve ser um valor positivo em BRL com até 2 casas decimais (ex.: 150.00).' });
        return z.NEVER;
      }
      return cents;
    }),
  userWalletAddress: z.string({ required_error: 'userWalletAddress é obrigatório' }).max(200),
});

const IdempotencyKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,80}$/, 'Idempotency-Key deve ter 8–80 caracteres (letras, números, _ ou -).')
  .optional();

const OrderIdParam = z.object({ id: z.string().min(1).max(64) });

const UpdateStatusBody = z.object({
  status: z
    .string({ required_error: 'status é obrigatório' })
    .transform((s) => s.trim().toUpperCase())
    .pipe(z.enum(WEBHOOK_STATUSES, { errorMap: () => ({ message: `status deve ser um de: ${WEBHOOK_STATUSES.join(', ')}` }) })),
  paymentReference: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().max(500).optional(),
});

const AdminListQuery = z.object({
  status: z
    .string()
    .transform((s) => s.trim().toUpperCase())
    .pipe(z.enum(['PENDING', 'PAID', 'COMPLETED', 'CANCELLED', 'EXPIRED']))
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
/** Prazo de validade de um pedido de confirmação à espera do segundo administrador. */
const APPROVAL_TTL_MS = 24 * 60 * 60_000;
const AdminConfirmBody = z.object({ paymentReference: z.string().trim().min(1).max(120).optional() });
const AdminDeliverBody = z.object({ txHash: z.string().trim().min(1).max(120).optional() });

// ------------------------------------------------------------------ Rotas

/**
 * POST  /api/p2p/orders             → cria ordem e devolve cobrança Pix (copia e cola + QR)
 * GET   /api/p2p/orders/:id         → status atual + linha do tempo
 * POST  /api/p2p/orders/:id/cancel  → cancelamento pelo usuário (apenas PENDING)
 * PATCH /api/p2p/orders/:id/status  → webhook do pagamento (exige x-webhook-secret)
 * Operador (guarda admin central: Bearer + ADMIN_EMAILS + MFA quando exigido; tudo auditado):
 *   GET  /api/p2p/admin/orders?status=&limit=        → fila de ordens
 *   POST /api/p2p/admin/orders/:id/confirm-payment   → PENDING → PAID (conferiu o Pix no extrato); com a dupla
 *                                                      aprovação ligada, o 1º admin pede (202) e outro aprova
 *   POST /api/p2p/admin/orders/:id/deliver           → PAID → COMPLETED; com { txHash } registra o
 *                                                      envio MANUAL, sem txHash envia pela tesouraria
 *   POST /api/p2p/admin/orders/:id/cancel            → PENDING → CANCELLED
 */
export function p2pRoutes(
  service: P2PService,
  auth: AuthService,
  guards: { write: RequestHandler; webhook: RequestHandler },
  opts: {
    kycRequired: boolean;
    autoSettle?: boolean;
    /** fourEyes: confirmar pagamento exige dois administradores diferentes (quem pede não aprova). */
    admin?: { adminGuard: AdminGuard; audit: AuthAuditService; fourEyes?: boolean };
  } = { kycRequired: false },
): Router {
  const router = Router();

  router.post(
    '/orders',
    guards.write,
    asyncHandler(async (req, res) => {
      // Compra com Pix só é liberada para quem tem KYC aprovado (quando exigido pelo ambiente).
      if (opts.kycRequired) {
        const user = await auth.userFromToken(bearerToken(req.header('authorization')));
        if (user.kycStatus !== 'approved') {
          throw forbidden('KYC_REQUIRED', 'Conclua a verificação de identidade (KYC) para comprar com Pix. O Pix deve ser pago pelo mesmo CPF/CNPJ cadastrado.');
        }
      }
      const body = CreateOrderBody.parse(req.body);
      const idempotencyKey = IdempotencyKey.parse(req.header('idempotency-key') ?? undefined);
      const { order, created: isNew } = await service.createOrder({
        assetSymbol: body.assetSymbol,
        fiatCents: body.fiatAmount,
        userWalletAddress: body.userWalletAddress,
        idempotencyKey,
      });
      const meta = { idempotentReplay: !isNew, disclaimer: LEGAL_DISCLAIMER };
      if (isNew) res.setHeader('Location', `/api/p2p/orders/${order.id}`);
      return isNew ? created(res, order, meta) : ok(res, order, meta);
    }),
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      const { id } = OrderIdParam.parse(req.params);
      const withQrCode = req.query.qrcode !== 'false';
      return ok(res, await service.getOrder(id, { withQrCode }));
    }),
  );

  /** Cancelamento pelo próprio usuário (botão vermelho "Cancelar ordem"): só vale para PENDING. */
  router.post(
    '/orders/:id/cancel',
    guards.write,
    asyncHandler(async (req, res) => {
      const { id } = OrderIdParam.parse(req.params);
      const { order, changed } = await service.updateStatus(id, { status: 'CANCELLED', note: 'Cancelada pelo usuário' }, 'api');
      return ok(res, order, { changed });
    }),
  );

  router.patch(
    '/orders/:id/status',
    guards.webhook,
    asyncHandler(async (req, res) => {
      const { id } = OrderIdParam.parse(req.params);
      const body = UpdateStatusBody.parse(req.body);
      const { order, changed } = await service.updateStatus(id, body, 'webhook');
      return ok(res, order, { changed });
    }),
  );

  // ---------------------------------------------------------------- Operador (admin)
  const admin = opts.admin;
  if (admin) {
    router.get(
      '/admin/orders',
      asyncHandler(async (req, res) => {
        await admin.adminGuard.requireAdmin(req, 'p2p.orders');
        const q = AdminListQuery.parse(req.query);
        // Pedidos de confirmação aguardando o segundo administrador: orderId → quem pediu.
        const pendingConfirmations: Record<string, string> = {};
        if (admin.fourEyes) {
          for (const ev of (await admin.audit.recent('p2p.payment_confirm_requested', APPROVAL_TTL_MS)).reverse()) {
            const orderId = (ev.meta as { orderId?: string } | null)?.orderId;
            if (orderId && ev.email) pendingConfirmations[orderId] = ev.email;
          }
        }
        return ok(res, await service.listOrders(q), { autoSettle: Boolean(opts.autoSettle), fourEyes: Boolean(admin.fourEyes), pendingConfirmations });
      }),
    );

    router.post(
      '/admin/orders/:id/confirm-payment',
      asyncHandler(async (req, res) => {
        const user = await admin.adminGuard.requireAdmin(req, 'p2p.confirm-payment');
        const { id } = OrderIdParam.parse(req.params);
        const body = AdminConfirmBody.parse(req.body ?? {});
        let paymentReference = body.paymentReference;
        let requestedBy: string | null = null;

        // Dupla aprovação: o primeiro administrador PEDE (202, nada muda na ordem); só outro aprova.
        if (admin.fourEyes) {
          const current = await service.getOrder(id, { withQrCode: false });
          if (current.status === 'PENDING') {
            const requests = await admin.audit.forOrder('p2p.payment_confirm_requested', id, APPROVAL_TTL_MS);
            const other = requests.find((r) => r.userId && r.userId !== user.id);
            if (!other) {
              if (!requests.some((r) => r.userId === user.id)) {
                await admin.audit.record({
                  type: 'p2p.payment_confirm_requested',
                  userId: user.id,
                  email: user.email,
                  req,
                  meta: { orderId: id, paymentReference: body.paymentReference ?? null },
                });
              }
              return ok(res, current, { changed: false, pendingApproval: true, message: 'Pedido registrado. Outro administrador precisa aprovar a confirmação deste pagamento.' }, 202);
            }
            requestedBy = other.email;
            paymentReference ??= (other.meta as { paymentReference?: string | null } | null)?.paymentReference ?? undefined;
          }
        }

        const { order, changed } = await service.updateStatus(
          id,
          { status: 'PAID', paymentReference, note: 'Pagamento Pix confirmado pelo operador' },
          'api',
        );
        await admin.audit.log({ type: 'p2p.payment_confirmed', userId: user.id, email: user.email, req, meta: { orderId: id, changed, requestedBy } });
        return ok(res, order, { changed });
      }),
    );

    router.post(
      '/admin/orders/:id/deliver',
      asyncHandler(async (req, res) => {
        const user = await admin.adminGuard.requireAdmin(req, 'p2p.deliver');
        const { id } = OrderIdParam.parse(req.params);
        const body = AdminDeliverBody.parse(req.body ?? {});
        const { order, changed } = await service.updateStatus(id, { status: 'COMPLETED', manualTxHash: body.txHash }, 'api');
        await admin.audit.log({ type: 'p2p.delivered', userId: user.id, email: user.email, req, meta: { orderId: id, changed, manual: Boolean(body.txHash) } });
        return ok(res, order, { changed });
      }),
    );

    router.post(
      '/admin/orders/:id/cancel',
      asyncHandler(async (req, res) => {
        const user = await admin.adminGuard.requireAdmin(req, 'p2p.cancel');
        const { id } = OrderIdParam.parse(req.params);
        const { order, changed } = await service.updateStatus(id, { status: 'CANCELLED', note: 'Cancelada pelo operador' }, 'api');
        await admin.audit.log({ type: 'p2p.cancelled', userId: user.id, email: user.email, req, meta: { orderId: id, changed } });
        return ok(res, order, { changed });
      }),
    );
  }

  return router;
}
