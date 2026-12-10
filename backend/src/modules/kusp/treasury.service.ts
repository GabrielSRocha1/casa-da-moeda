import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspApprovals,
  kuspBankAccounts,
  kuspTreasuryMovements,
  type KuspApproval,
  type KuspBankAccount,
  type KuspTreasuryMovement,
} from '../../db/kusp-schema.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { KuspAuditService } from './audit.service.js';
import { must } from './kusp-util.js';

export interface MovementInput {
  accountId: string;
  direction: 'IN' | 'OUT';
  kind: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'YIELD' | 'FEE' | 'REDEMPTION_PAYOUT' | 'ADJUSTMENT';
  amountBase: bigint;
  currency: string;
  assetId?: string | null;
  reference?: string;
  counterparty?: string;
  proofRef?: string;
  idempotencyKey?: string;
  occurredAt?: Date;
}

/**
 * KUSP Treasury Manager — contas bancárias autorizadas e movimentações.
 *
 * Regras centrais:
 * - Titularidade NUNCA é presumida: a conta nasce PENDING_VERIFICATION e só é
 *   usável depois que alguém registra COMO verificou (verifiedBy/verificationNote).
 * - Toda movimentação tem id único, idempotência e trilha de auditoria.
 * - Saídas (OUT) acima do limiar exigem segunda aprovação de pessoa DIFERENTE
 *   (maker-checker via kusp_approvals) antes de serem confirmadas.
 * - Saldo = soma de movimentos CONFIRMED/RECONCILED. PENDING = "em trânsito".
 */
export class KuspTreasuryService {
  constructor(
    private readonly db: Database,
    private readonly audit: KuspAuditService,
    private readonly approvalThresholdBase: bigint,
  ) {}

  // ---------------------------------------------------------------- Contas
  async createAccount(
    actor: string,
    input: {
      institution: string;
      institutionCountry?: string;
      agency?: string;
      accountNumber: string;
      currency: string;
      holderName: string;
      holderDocument: string;
    },
  ): Promise<KuspBankAccount> {
    const holderDocument = input.holderDocument.replace(/\D/g, '') || input.holderDocument.trim();
    const [inserted] = await this.db
      .insert(kuspBankAccounts)
      .values({
        institution: input.institution.trim(),
        institutionCountry: input.institutionCountry ?? 'BR',
        agency: input.agency,
        accountNumber: input.accountNumber.trim(),
        currency: input.currency.toUpperCase(),
        holderName: input.holderName.trim(),
        holderDocument,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'treasury.account.create', entity: 'kusp_bank_accounts', entityId: row.id, after: { institution: row.institution, currency: row.currency } });
    return row;
  }

  /** Registra a verificação de titularidade — exige nota de COMO foi verificado. */
  async verifyAccount(actor: string, id: string, verificationNote: string): Promise<KuspBankAccount> {
    if (!verificationNote.trim()) throw badRequest('VERIFICATION_NOTE_REQUIRED', 'Descreva como a titularidade foi verificada (documento, contrato, API…).');
    const [row] = await this.db
      .update(kuspBankAccounts)
      .set({ status: 'VERIFIED', verificationNote: verificationNote.trim(), verifiedBy: actor, verifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(kuspBankAccounts.id, id))
      .returning();
    if (!row) throw notFound('ACCOUNT_NOT_FOUND', 'Conta bancária não encontrada.');
    await this.audit.log({ actor, action: 'treasury.account.verify', entity: 'kusp_bank_accounts', entityId: id, after: { verificationNote } });
    return row;
  }

  async suspendAccount(actor: string, id: string, reason: string): Promise<KuspBankAccount> {
    const [row] = await this.db
      .update(kuspBankAccounts)
      .set({ status: 'SUSPENDED', updatedAt: new Date() })
      .where(eq(kuspBankAccounts.id, id))
      .returning();
    if (!row) throw notFound('ACCOUNT_NOT_FOUND', 'Conta bancária não encontrada.');
    await this.audit.log({ actor, action: 'treasury.account.suspend', entity: 'kusp_bank_accounts', entityId: id, after: { reason } });
    return row;
  }

  async getAccount(id: string): Promise<KuspBankAccount> {
    const [row] = await this.db.select().from(kuspBankAccounts).where(eq(kuspBankAccounts.id, id)).limit(1);
    if (!row) throw notFound('ACCOUNT_NOT_FOUND', 'Conta bancária não encontrada.');
    return row;
  }

  async listAccounts(): Promise<KuspBankAccount[]> {
    return this.db.select().from(kuspBankAccounts).orderBy(kuspBankAccounts.institution);
  }

  // ---------------------------------------------------------------- Movimentações
  /**
   * Registra uma movimentação. Nasce PENDING ("em trânsito") — só entra no saldo
   * após confirmação. Saídas grandes criam proposta de aprovação em vez de
   * executar diretamente.
   */
  async createMovement(actor: string, input: MovementInput): Promise<{ movement: KuspTreasuryMovement; approvalRequired: boolean }> {
    if (input.amountBase <= 0n) throw badRequest('INVALID_AMOUNT', 'O valor deve ser positivo (unidades-base).');
    const account = await this.getAccount(input.accountId);
    if (account.status !== 'VERIFIED') {
      throw forbidden('ACCOUNT_NOT_VERIFIED', 'A conta precisa ter a titularidade verificada antes de registrar movimentações.');
    }
    if (account.currency !== input.currency.toUpperCase()) {
      throw badRequest('CURRENCY_MISMATCH', `A conta é em ${account.currency}; a movimentação veio em ${input.currency}.`);
    }

    if (input.idempotencyKey) {
      const [dup] = await this.db
        .select()
        .from(kuspTreasuryMovements)
        .where(eq(kuspTreasuryMovements.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (dup) return { movement: dup, approvalRequired: false };
    }

    const approvalRequired = input.direction === 'OUT' && this.approvalThresholdBase > 0n && input.amountBase >= this.approvalThresholdBase;

    const [inserted] = await this.db
      .insert(kuspTreasuryMovements)
      .values({
        accountId: input.accountId,
        direction: input.direction,
        kind: input.kind,
        amountBase: input.amountBase.toString(),
        currency: input.currency.toUpperCase(),
        assetId: input.assetId ?? null,
        reference: input.reference,
        counterparty: input.counterparty,
        proofRef: input.proofRef,
        idempotencyKey: input.idempotencyKey,
        occurredAt: input.occurredAt,
        createdBy: actor,
      })
      .returning();
    const row = must(inserted);

    if (approvalRequired) {
      await this.db.insert(kuspApprovals).values({
        kind: 'treasury.movement.confirm',
        payload: { movementId: row.id, amountBase: row.amountBase, currency: row.currency, direction: row.direction },
        requestedBy: actor,
        requiredApprovals: 1,
      });
    }

    await this.audit.log({
      actor,
      action: 'treasury.movement.create',
      entity: 'kusp_treasury_movements',
      entityId: row.id,
      after: { direction: row.direction, kind: row.kind, amountBase: row.amountBase, currency: row.currency, approvalRequired },
    });
    return { movement: row, approvalRequired };
  }

  /**
   * Confirma uma movimentação (entra no saldo). Exige comprovante. Para saídas
   * acima do limiar, exige que a proposta de aprovação tenha sido APROVADA por
   * pessoa diferente do proponente.
   */
  async confirmMovement(actor: string, id: string, proofRef?: string): Promise<KuspTreasuryMovement> {
    const [mov] = await this.db.select().from(kuspTreasuryMovements).where(eq(kuspTreasuryMovements.id, id)).limit(1);
    if (!mov) throw notFound('MOVEMENT_NOT_FOUND', 'Movimentação não encontrada.');
    if (mov.status !== 'PENDING') throw conflict('MOVEMENT_NOT_PENDING', `Movimentação já está ${mov.status}.`);
    const proof = proofRef ?? mov.proofRef;
    if (!proof) throw badRequest('PROOF_REQUIRED', 'Confirmação exige comprovante (proofRef).');

    const needsApproval = mov.direction === 'OUT' && this.approvalThresholdBase > 0n && BigInt(mov.amountBase) >= this.approvalThresholdBase;
    if (needsApproval) {
      const [approval] = await this.db
        .select()
        .from(kuspApprovals)
        .where(and(eq(kuspApprovals.kind, 'treasury.movement.confirm'), sql`${kuspApprovals.payload}->>'movementId' = ${id}`))
        .orderBy(desc(kuspApprovals.createdAt))
        .limit(1);
      if (!approval || approval.status !== 'APPROVED') {
        throw forbidden('APPROVAL_REQUIRED', 'Esta saída exige aprovação prévia de outro responsável (kusp_approvals).');
      }
      await this.db.update(kuspApprovals).set({ status: 'EXECUTED', executedAt: new Date() }).where(eq(kuspApprovals.id, approval.id));
    }

    const [row] = await this.db
      .update(kuspTreasuryMovements)
      .set({ status: 'CONFIRMED', proofRef: proof, confirmedBy: actor, confirmedAt: new Date() })
      .where(and(eq(kuspTreasuryMovements.id, id), eq(kuspTreasuryMovements.status, 'PENDING')))
      .returning();
    if (!row) throw conflict('MOVEMENT_RACE', 'A movimentação foi alterada por outra operação.');
    await this.audit.log({ actor, action: 'treasury.movement.confirm', entity: 'kusp_treasury_movements', entityId: id, after: { proofRef: proof } });
    return row;
  }

  async rejectMovement(actor: string, id: string, reason: string): Promise<KuspTreasuryMovement> {
    const [row] = await this.db
      .update(kuspTreasuryMovements)
      .set({ status: 'REJECTED' })
      .where(and(eq(kuspTreasuryMovements.id, id), eq(kuspTreasuryMovements.status, 'PENDING')))
      .returning();
    if (!row) throw conflict('MOVEMENT_NOT_PENDING', 'Só movimentações pendentes podem ser rejeitadas.');
    await this.audit.log({ actor, action: 'treasury.movement.reject', entity: 'kusp_treasury_movements', entityId: id, after: { reason } });
    return row;
  }

  async listMovements(filter: { accountId?: string; assetId?: string; status?: 'PENDING' | 'CONFIRMED' | 'RECONCILED' | 'REJECTED'; limit?: number; offset?: number } = {}) {
    const conds = [
      filter.accountId ? eq(kuspTreasuryMovements.accountId, filter.accountId) : undefined,
      filter.assetId ? eq(kuspTreasuryMovements.assetId, filter.assetId) : undefined,
      filter.status ? eq(kuspTreasuryMovements.status, filter.status) : undefined,
    ].filter((c): c is NonNullable<typeof c> => Boolean(c));
    const where = conds.length ? and(...conds) : undefined;
    const rows = await this.db
      .select()
      .from(kuspTreasuryMovements)
      .where(where)
      .orderBy(desc(kuspTreasuryMovements.createdAt))
      .limit(Math.min(filter.limit ?? 50, 200))
      .offset(filter.offset ?? 0);
    const [agg] = await this.db.select({ total: sql<number>`count(*)::int` }).from(kuspTreasuryMovements).where(where);
    return { rows, total: agg?.total ?? 0 };
  }

  // ---------------------------------------------------------------- Saldos
  /**
   * Saldo consolidado por moeda (e, opcionalmente, por ativo vinculado).
   * confirmed = CONFIRMED+RECONCILED; inTransit = PENDING (nunca somados juntos).
   */
  async balances(filter: { assetId?: string } = {}): Promise<
    Array<{ currency: string; confirmedBase: string; inTransitInBase: string; inTransitOutBase: string }>
  > {
    const conds = [filter.assetId ? eq(kuspTreasuryMovements.assetId, filter.assetId) : undefined].filter(
      (c): c is NonNullable<typeof c> => Boolean(c),
    );
    const rows = await this.db
      .select({
        currency: kuspTreasuryMovements.currency,
        confirmed: sql<string>`coalesce(sum(case when ${kuspTreasuryMovements.status} in ('CONFIRMED','RECONCILED') then (case when ${kuspTreasuryMovements.direction} = 'IN' then ${kuspTreasuryMovements.amountBase} else -${kuspTreasuryMovements.amountBase} end) else 0 end), 0)::text`,
        inTransitIn: sql<string>`coalesce(sum(case when ${kuspTreasuryMovements.status} = 'PENDING' and ${kuspTreasuryMovements.direction} = 'IN' then ${kuspTreasuryMovements.amountBase} else 0 end), 0)::text`,
        inTransitOut: sql<string>`coalesce(sum(case when ${kuspTreasuryMovements.status} = 'PENDING' and ${kuspTreasuryMovements.direction} = 'OUT' then ${kuspTreasuryMovements.amountBase} else 0 end), 0)::text`,
      })
      .from(kuspTreasuryMovements)
      .where(conds.length ? and(...conds) : undefined)
      .groupBy(kuspTreasuryMovements.currency);
    return rows.map((r) => ({
      currency: r.currency,
      confirmedBase: r.confirmed,
      inTransitInBase: r.inTransitIn,
      inTransitOutBase: r.inTransitOut,
    }));
  }

  // ---------------------------------------------------------------- Aprovações (maker-checker)
  async listApprovals(status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'EXPIRED'): Promise<KuspApproval[]> {
    return this.db
      .select()
      .from(kuspApprovals)
      .where(status ? eq(kuspApprovals.status, status) : undefined)
      .orderBy(desc(kuspApprovals.createdAt))
      .limit(200);
  }

  /** Aprova uma proposta — o proponente NUNCA pode aprovar a própria operação. */
  async approve(actor: string, approvalId: string): Promise<KuspApproval> {
    const [approval] = await this.db.select().from(kuspApprovals).where(eq(kuspApprovals.id, approvalId)).limit(1);
    if (!approval) throw notFound('APPROVAL_NOT_FOUND', 'Proposta não encontrada.');
    if (approval.status !== 'PENDING') throw conflict('APPROVAL_NOT_PENDING', `Proposta já está ${approval.status}.`);
    if (approval.requestedBy.toLowerCase() === actor.toLowerCase()) {
      throw forbidden('SELF_APPROVAL', 'Segregação de funções: quem propôs não pode aprovar a própria operação.');
    }
    if (approval.approvals.some((a) => a.approver.toLowerCase() === actor.toLowerCase())) {
      throw conflict('ALREADY_APPROVED', 'Você já aprovou esta proposta.');
    }
    const approvals = [...approval.approvals, { approver: actor, at: new Date().toISOString() }];
    const done = approvals.length >= approval.requiredApprovals;
    const [row] = await this.db
      .update(kuspApprovals)
      .set({ approvals, status: done ? 'APPROVED' : 'PENDING' })
      .where(and(eq(kuspApprovals.id, approvalId), eq(kuspApprovals.status, 'PENDING')))
      .returning();
    if (!row) throw conflict('APPROVAL_RACE', 'A proposta foi alterada por outra operação.');
    await this.audit.log({ actor, action: 'approval.approve', entity: 'kusp_approvals', entityId: approvalId, after: { approvals: approvals.length, done } });
    return row;
  }

  async rejectApproval(actor: string, approvalId: string, reason: string): Promise<KuspApproval> {
    const [row] = await this.db
      .update(kuspApprovals)
      .set({ status: 'REJECTED', result: { reason, rejectedBy: actor } })
      .where(and(eq(kuspApprovals.id, approvalId), eq(kuspApprovals.status, 'PENDING')))
      .returning();
    if (!row) throw conflict('APPROVAL_NOT_PENDING', 'Só propostas pendentes podem ser rejeitadas.');
    await this.audit.log({ actor, action: 'approval.reject', entity: 'kusp_approvals', entityId: approvalId, after: { reason } });
    return row;
  }
}
