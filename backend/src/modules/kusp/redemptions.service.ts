import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspRedemptionEvents,
  kuspRedemptions,
  type KuspRedemption,
  type KuspRedemptionStatus,
} from '../../db/kusp-schema.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { divFloor, toUnits } from '../../shared/money.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import type { KuspRegistryService } from './registry.service.js';
import type { KuspReserveService } from './reserve.service.js';
import { KUSP_FIAT_SCALE } from './reserve.service.js';
import type { KuspTreasuryService } from './treasury.service.js';
import { must } from './kusp-util.js';

/** Transições válidas da máquina de estados de resgate. */
const TRANSITIONS: Record<KuspRedemptionStatus, KuspRedemptionStatus[]> = {
  REQUESTED: ['IN_REVIEW', 'REJECTED', 'CANCELLED'],
  IN_REVIEW: ['AWAITING_APPROVAL', 'REJECTED', 'CANCELLED', 'INVESTIGATING'],
  AWAITING_APPROVAL: ['APPROVED', 'AWAITING_LIQUIDITY', 'REJECTED', 'CANCELLED'],
  AWAITING_LIQUIDITY: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PROCESSING', 'INVESTIGATING', 'CANCELLED'],
  PROCESSING: ['PAID', 'INVESTIGATING'],
  INVESTIGATING: ['PROCESSING', 'REJECTED', 'CANCELLED'],
  PAID: [],
  REJECTED: [],
  CANCELLED: [],
};

/**
 * KUSP Redemption Manager — resgate de stablecoins pelo valor de referência.
 *
 * Regras:
 * - A solicitação trava o preço de referência vigente (nunca recalculado depois).
 * - Aprovar exige liquidez: cria um movimento OUT PENDING na tesouraria que
 *   RESERVA os recursos; sem liquidez, o estado vai para AWAITING_LIQUIDITY.
 * - PAID exige comprovante de pagamento e confirma o movimento reservado.
 * - Tokens devolvidos RETORNAM AO COFRE (regra do protocolo: nunca burn em
 *   recompra/resgate) — o campo tokenReturnTx guarda a tx on-chain da devolução.
 * - Idempotência + detecção de duplicidade (mesmo documento+ativo+valor em 10 min).
 * - Nunca se promete resgate instantâneo: os prazos vêm da política do ativo.
 */
export class KuspRedemptionsService {
  constructor(
    private readonly db: Database,
    private readonly registry: KuspRegistryService,
    private readonly reserve: KuspReserveService,
    private readonly treasury: KuspTreasuryService,
    private readonly audit: KuspAuditService,
    private readonly monitoring: KuspMonitoringService,
    private readonly limits: { maxPerRequestBase: bigint; maxPerUserDayBase: bigint },
  ) {}

  async request(
    actor: string,
    input: {
      assetIdOrCode: string;
      userId?: string | null;
      requesterName: string;
      requesterDocument: string;
      tokenAmountBase: bigint;
      destination: Record<string, unknown>;
      sourceWallet?: string;
      idempotencyKey?: string;
    },
  ): Promise<KuspRedemption> {
    const asset = await this.registry.getAsset(input.assetIdOrCode);
    if (asset.status !== 'ACTIVE') throw conflict('ASSET_NOT_ACTIVE', `O ativo ${asset.assetCode} não está ativo para resgate.`);
    if (!asset.redeemable) throw forbidden('NOT_REDEEMABLE', 'A política deste ativo não prevê direito de resgate.');
    if (input.tokenAmountBase <= 0n) throw badRequest('INVALID_AMOUNT', 'Quantidade de tokens deve ser positiva.');
    const requesterDocument = input.requesterDocument.replace(/\D/g, '');
    if (!requesterDocument) throw badRequest('INVALID_DOCUMENT', 'Documento do solicitante é obrigatório.');

    if (input.idempotencyKey) {
      const [dup] = await this.db.select().from(kuspRedemptions).where(eq(kuspRedemptions.idempotencyKey, input.idempotencyKey)).limit(1);
      if (dup) return dup;
    }

    // Valor devido = tokens × preço de referência travado agora.
    const priceUnits = toUnits(asset.referencePrice, 8);
    const fiatAmountBase = divFloor(input.tokenAmountBase * priceUnits, 10n ** BigInt(asset.decimals + 8 - KUSP_FIAT_SCALE));
    if (fiatAmountBase <= 0n) throw badRequest('AMOUNT_TOO_SMALL', 'Quantidade resulta em valor de resgate zero.');

    // Limites por operação e por usuário/dia.
    if (this.limits.maxPerRequestBase > 0n && fiatAmountBase > this.limits.maxPerRequestBase) {
      throw forbidden('LIMIT_PER_REQUEST', 'Valor acima do limite por solicitação. Divida em solicitações menores ou contate o suporte.');
    }
    if (this.limits.maxPerUserDayBase > 0n) {
      const dayAgo = new Date(Date.now() - 86_400_000);
      const [agg] = await this.db
        .select({ total: sql<string>`coalesce(sum(${kuspRedemptions.fiatAmountBase}), 0)::text` })
        .from(kuspRedemptions)
        .where(
          and(
            eq(kuspRedemptions.requesterDocument, requesterDocument),
            gte(kuspRedemptions.requestedAt, dayAgo),
            sql`${kuspRedemptions.status} not in ('REJECTED','CANCELLED')`,
          ),
        );
      if (BigInt(agg?.total ?? '0') + fiatAmountBase > this.limits.maxPerUserDayBase) {
        throw forbidden('LIMIT_PER_DAY', 'Limite diário de resgate do titular excedido.');
      }
    }

    // Duplicidade: mesma pessoa+ativo+quantidade nos últimos 10 minutos sem idempotency-key.
    const tenMinAgo = new Date(Date.now() - 10 * 60_000);
    const [recent] = await this.db
      .select({ id: kuspRedemptions.id })
      .from(kuspRedemptions)
      .where(
        and(
          eq(kuspRedemptions.assetId, asset.id),
          eq(kuspRedemptions.requesterDocument, requesterDocument),
          eq(kuspRedemptions.tokenAmountBase, input.tokenAmountBase.toString()),
          gte(kuspRedemptions.requestedAt, tenMinAgo),
          sql`${kuspRedemptions.status} not in ('REJECTED','CANCELLED')`,
        ),
      )
      .limit(1);
    if (recent) {
      throw conflict('DUPLICATE_REQUEST', `Solicitação idêntica registrada há menos de 10 minutos (${recent.id}). Use Idempotency-Key para reenvio intencional.`);
    }

    const [inserted] = await this.db
      .insert(kuspRedemptions)
      .values({
        assetId: asset.id,
        userId: input.userId ?? null,
        requesterName: input.requesterName.trim(),
        requesterDocument,
        tokenAmountBase: input.tokenAmountBase.toString(),
        referencePrice: asset.referencePrice,
        fiatAmountBase: fiatAmountBase.toString(),
        currency: asset.referenceCurrency,
        destination: input.destination,
        sourceWallet: input.sourceWallet,
        idempotencyKey: input.idempotencyKey,
      })
      .returning();
    const row = must(inserted);
    await this.db.insert(kuspRedemptionEvents).values({ redemptionId: row.id, fromStatus: null, toStatus: 'REQUESTED', actor, note: 'Solicitação criada' });
    await this.audit.log({ actor, action: 'redemption.request', entity: 'kusp_redemptions', entityId: row.id, after: { asset: asset.assetCode, tokenAmountBase: row.tokenAmountBase, fiatAmountBase: row.fiatAmountBase } });
    return row;
  }

  async get(id: string): Promise<KuspRedemption> {
    const [row] = await this.db.select().from(kuspRedemptions).where(eq(kuspRedemptions.id, id)).limit(1);
    if (!row) throw notFound('REDEMPTION_NOT_FOUND', 'Solicitação de resgate não encontrada.');
    return row;
  }

  async list(filter: { assetId?: string; status?: KuspRedemptionStatus; userId?: string; limit?: number; offset?: number } = {}) {
    const conds = [
      filter.assetId ? eq(kuspRedemptions.assetId, filter.assetId) : undefined,
      filter.status ? eq(kuspRedemptions.status, filter.status) : undefined,
      filter.userId ? eq(kuspRedemptions.userId, filter.userId) : undefined,
    ].filter((c): c is NonNullable<typeof c> => Boolean(c));
    const where = conds.length ? and(...conds) : undefined;
    const rows = await this.db
      .select()
      .from(kuspRedemptions)
      .where(where)
      .orderBy(desc(kuspRedemptions.requestedAt))
      .limit(Math.min(filter.limit ?? 50, 200))
      .offset(filter.offset ?? 0);
    const [agg] = await this.db.select({ total: sql<number>`count(*)::int` }).from(kuspRedemptions).where(where);
    return { rows, total: agg?.total ?? 0 };
  }

  async timeline(id: string) {
    return this.db.select().from(kuspRedemptionEvents).where(eq(kuspRedemptionEvents.redemptionId, id)).orderBy(kuspRedemptionEvents.createdAt);
  }

  /**
   * Transição genérica com validação da máquina de estados. Transições com efeito
   * financeiro (APPROVED, PAID) têm métodos próprios — esta rota cobre o resto.
   */
  async transition(actor: string, id: string, to: KuspRedemptionStatus, note?: string): Promise<KuspRedemption> {
    if (to === 'APPROVED' || to === 'PAID') {
      throw badRequest('USE_DEDICATED_ENDPOINT', `Use o endpoint dedicado para ${to} (exige liquidez/comprovante).`);
    }
    const current = await this.get(id);
    this.assertTransition(current.status, to);
    const [row] = await this.db
      .update(kuspRedemptions)
      .set({
        status: to,
        updatedAt: new Date(),
        ...(to === 'REJECTED' ? { rejectionReason: note, closedAt: new Date() } : {}),
        ...(to === 'CANCELLED' ? { closedAt: new Date() } : {}),
      })
      .where(and(eq(kuspRedemptions.id, id), eq(kuspRedemptions.status, current.status)))
      .returning();
    if (!row) throw conflict('REDEMPTION_RACE', 'A solicitação foi alterada por outra operação.');
    await this.db.insert(kuspRedemptionEvents).values({ redemptionId: id, fromStatus: current.status, toStatus: to, actor, note });
    await this.audit.log({ actor, action: 'redemption.transition', entity: 'kusp_redemptions', entityId: id, before: { status: current.status }, after: { status: to, note } });
    return row;
  }

  /**
   * Aprova o resgate: verifica liquidez imediata no último snapshot de cobertura
   * e RESERVA os recursos criando um movimento OUT pendente na conta indicada.
   * Sem liquidez suficiente → AWAITING_LIQUIDITY (nunca aprova descoberto).
   */
  async approve(actor: string, id: string, accountId: string): Promise<KuspRedemption> {
    const current = await this.get(id);
    this.assertTransition(current.status, 'APPROVED');

    const snap = await this.reserve.latestSnapshot(current.assetId).catch(() => null);
    const available = snap ? BigInt(snap.immediateLiquidityBase) - BigInt(snap.committedToRedemptionsBase) : 0n;
    if (!snap || !snap.dataComplete || available < BigInt(current.fiatAmountBase)) {
      const [moved] = await this.db
        .update(kuspRedemptions)
        .set({ status: 'AWAITING_LIQUIDITY', updatedAt: new Date() })
        .where(and(eq(kuspRedemptions.id, id), eq(kuspRedemptions.status, current.status)))
        .returning();
      if (!moved) throw conflict('REDEMPTION_RACE', 'A solicitação foi alterada por outra operação.');
      await this.db.insert(kuspRedemptionEvents).values({
        redemptionId: id,
        fromStatus: current.status,
        toStatus: 'AWAITING_LIQUIDITY',
        actor,
        note: snap ? 'Liquidez imediata insuficiente no último snapshot de cobertura.' : 'Sem snapshot de cobertura — calcule a cobertura antes de aprovar.',
      });
      await this.monitoring.raise({
        severity: 'HIGH',
        kind: 'redemption.awaiting_liquidity',
        assetId: current.assetId,
        dedupeKey: id,
        message: `Resgate ${id} aguardando liquidez (${current.fiatAmountBase} ${current.currency}).`,
      });
      return moved;
    }

    const { movement } = await this.treasury.createMovement(actor, {
      accountId,
      direction: 'OUT',
      kind: 'REDEMPTION_PAYOUT',
      amountBase: BigInt(current.fiatAmountBase),
      currency: current.currency,
      assetId: current.assetId,
      reference: `redemption:${id}`,
      counterparty: current.requesterName,
      idempotencyKey: `kusp-redemption-${id}`,
    });

    const [row] = await this.db
      .update(kuspRedemptions)
      .set({ status: 'APPROVED', approvedBy: actor, approvedAt: new Date(), reservedMovementId: movement.id, updatedAt: new Date() })
      .where(and(eq(kuspRedemptions.id, id), eq(kuspRedemptions.status, current.status)))
      .returning();
    if (!row) throw conflict('REDEMPTION_RACE', 'A solicitação foi alterada por outra operação.');
    await this.db.insert(kuspRedemptionEvents).values({ redemptionId: id, fromStatus: current.status, toStatus: 'APPROVED', actor, note: `Recursos reservados (movimento ${movement.id})` });
    await this.audit.log({ actor, action: 'redemption.approve', entity: 'kusp_redemptions', entityId: id, after: { reservedMovementId: movement.id } });
    return row;
  }

  /** Marca como PAGO: exige comprovante; confirma o movimento de tesouraria reservado. */
  async markPaid(actor: string, id: string, paymentProofRef: string, tokenReturnTx?: string): Promise<KuspRedemption> {
    if (!paymentProofRef?.trim()) throw badRequest('PROOF_REQUIRED', 'Pagamento exige comprovante (paymentProofRef).');
    const current = await this.get(id);
    this.assertTransition(current.status, 'PAID');
    if (current.reservedMovementId) {
      await this.treasury.confirmMovement(actor, current.reservedMovementId, paymentProofRef);
    }
    const [row] = await this.db
      .update(kuspRedemptions)
      .set({
        status: 'PAID',
        paymentProofRef,
        payoutMovementId: current.reservedMovementId,
        tokenReturnTx: tokenReturnTx ?? current.tokenReturnTx,
        paidAt: new Date(),
        closedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(kuspRedemptions.id, id), eq(kuspRedemptions.status, current.status)))
      .returning();
    if (!row) throw conflict('REDEMPTION_RACE', 'A solicitação foi alterada por outra operação.');
    await this.db.insert(kuspRedemptionEvents).values({ redemptionId: id, fromStatus: current.status, toStatus: 'PAID', actor, note: `Comprovante: ${paymentProofRef}` });
    await this.monitoring.resolveByKind('redemption.awaiting_liquidity', id);
    await this.audit.log({ actor, action: 'redemption.paid', entity: 'kusp_redemptions', entityId: id, after: { paymentProofRef, tokenReturnTx } });

    if (!row.tokenReturnTx) {
      await this.monitoring.raise({
        severity: 'WARNING',
        kind: 'redemption.missing_token_return',
        assetId: row.assetId,
        dedupeKey: id,
        message: `Resgate ${id} pago sem registro da devolução on-chain dos tokens ao cofre (tokenReturnTx).`,
      });
    }
    return row;
  }

  /** Registra a tx on-chain da devolução dos tokens ao cofre (nunca burn). */
  async recordTokenReturn(actor: string, id: string, tokenReturnTx: string): Promise<KuspRedemption> {
    const [row] = await this.db
      .update(kuspRedemptions)
      .set({ tokenReturnTx, updatedAt: new Date() })
      .where(eq(kuspRedemptions.id, id))
      .returning();
    if (!row) throw notFound('REDEMPTION_NOT_FOUND', 'Solicitação não encontrada.');
    await this.monitoring.resolveByKind('redemption.missing_token_return', id);
    await this.audit.log({ actor, action: 'redemption.token_return', entity: 'kusp_redemptions', entityId: id, onchainTx: tokenReturnTx });
    return row;
  }

  private assertTransition(from: KuspRedemptionStatus, to: KuspRedemptionStatus): void {
    if (!TRANSITIONS[from]?.includes(to)) {
      throw conflict('INVALID_TRANSITION', `Transição ${from} → ${to} não permitida. Permitidas: ${TRANSITIONS[from]?.join(', ') || '(nenhuma — estado final)'}.`);
    }
  }
}
