import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspInvestmentEvents,
  kuspInvestments,
  type KuspInvestment,
} from '../../db/kusp-schema.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import { must } from './kusp-util.js';

export interface InvestmentSummary {
  currency: string;
  /** B. Resgate imediato/prazo conhecido (principal líquido ainda aplicado). */
  redeemableBase: string;
  /** C. Vencimento futuro. */
  maturingBase: string;
  /** D. Rendimentos efetivamente recebidos. */
  receivedYieldBase: string;
  /** E. Rendimentos estimados/apropriados, ainda não recebidos. */
  accruedYieldBase: string;
  /** Custos/impostos pagos. */
  costsBase: string;
}

/**
 * KUSP Investment Manager — aplicações financeiras das reservas.
 *
 * Separação obrigatória (nunca misturada em um número só):
 *   A. caixa imediato (fica na tesouraria, não aqui);
 *   B. investimento resgatável de imediato/prazo conhecido;
 *   C. investimento com vencimento futuro;
 *   D. rendimento efetivamente RECEBIDO;
 *   E. rendimento estimado (nunca apresentado como recebido);
 *   F. recursos comprometidos com resgates (no redemption manager).
 *
 * O serviço NÃO altera preço de referência, supply nem política de resgate.
 */
export class KuspInvestmentsService {
  constructor(
    private readonly db: Database,
    private readonly audit: KuspAuditService,
    private readonly monitoring: KuspMonitoringService,
  ) {}

  async create(
    actor: string,
    input: {
      assetId?: string | null;
      accountId?: string | null;
      institution: string;
      instrument: string;
      principalBase: bigint;
      currency: string;
      rateBps?: number;
      rateType?: 'CONTRACTED' | 'ESTIMATED';
      startDate: Date;
      maturityDate?: Date | null;
      liquidityClass: 'IMMEDIATE' | 'SCHEDULED' | 'AT_MATURITY';
      liquidityDays?: number | null;
      riskGrade?: string;
      notes?: string;
    },
  ): Promise<KuspInvestment> {
    if (input.principalBase <= 0n) throw badRequest('INVALID_PRINCIPAL', 'O principal deve ser positivo (unidades-base).');
    if (input.liquidityClass === 'SCHEDULED' && !input.liquidityDays) {
      throw badRequest('LIQUIDITY_DAYS_REQUIRED', 'Investimento com resgate agendado exige o prazo em dias (liquidityDays).');
    }
    if (input.liquidityClass === 'AT_MATURITY' && !input.maturityDate) {
      throw badRequest('MATURITY_REQUIRED', 'Investimento com liquidez só no vencimento exige maturityDate.');
    }
    const [inserted] = await this.db
      .insert(kuspInvestments)
      .values({
        assetId: input.assetId ?? null,
        accountId: input.accountId ?? null,
        institution: input.institution.trim(),
        instrument: input.instrument.trim(),
        principalBase: input.principalBase.toString(),
        currency: input.currency.toUpperCase(),
        rateBps: input.rateBps ?? 0,
        rateType: input.rateType ?? 'ESTIMATED',
        startDate: input.startDate,
        maturityDate: input.maturityDate ?? null,
        liquidityClass: input.liquidityClass,
        liquidityDays: input.liquidityDays ?? null,
        riskGrade: input.riskGrade ?? 'N/A',
        notes: input.notes,
        createdBy: actor,
      })
      .returning();
    const row = must(inserted);
    await this.db.insert(kuspInvestmentEvents).values({
      investmentId: row.id,
      kind: 'APPLY',
      amountBase: row.principalBase,
      actor,
      note: `Aplicação em ${row.institution} / ${row.instrument}`,
    });
    await this.audit.log({ actor, action: 'investment.create', entity: 'kusp_investments', entityId: row.id, after: { institution: row.institution, principalBase: row.principalBase, currency: row.currency } });
    return row;
  }

  async get(id: string): Promise<KuspInvestment> {
    const [row] = await this.db.select().from(kuspInvestments).where(eq(kuspInvestments.id, id)).limit(1);
    if (!row) throw notFound('INVESTMENT_NOT_FOUND', 'Investimento não encontrado.');
    return row;
  }

  async list(filter: { assetId?: string; status?: 'ACTIVE' | 'MATURED' | 'REDEEMED' | 'DEFAULTED'; limit?: number } = {}) {
    const conds = [
      filter.assetId ? eq(kuspInvestments.assetId, filter.assetId) : undefined,
      filter.status ? eq(kuspInvestments.status, filter.status) : undefined,
    ].filter((c): c is NonNullable<typeof c> => Boolean(c));
    return this.db
      .select()
      .from(kuspInvestments)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(kuspInvestments.createdAt))
      .limit(Math.min(filter.limit ?? 100, 500));
  }

  async listEvents(investmentId: string) {
    return this.db.select().from(kuspInvestmentEvents).where(eq(kuspInvestmentEvents.investmentId, investmentId)).orderBy(desc(kuspInvestmentEvents.occurredAt));
  }

  /** Registra resgate (parcial/total) do principal. */
  async redeem(actor: string, id: string, amountBase: bigint, proofRef?: string): Promise<KuspInvestment> {
    const inv = await this.get(id);
    if (inv.status === 'REDEEMED') throw conflict('ALREADY_REDEEMED', 'Investimento já totalmente resgatado.');
    if (amountBase <= 0n) throw badRequest('INVALID_AMOUNT', 'Valor do resgate deve ser positivo.');
    const remaining = BigInt(inv.principalBase) - BigInt(inv.redeemedBase);
    if (amountBase > remaining) throw badRequest('REDEEM_EXCEEDS', `Resgate (${amountBase}) excede o principal remanescente (${remaining}).`);
    const redeemed = BigInt(inv.redeemedBase) + amountBase;
    const total = redeemed >= BigInt(inv.principalBase);
    const [updated] = await this.db
      .update(kuspInvestments)
      .set({ redeemedBase: redeemed.toString(), status: total ? 'REDEEMED' : inv.status, updatedAt: new Date() })
      .where(eq(kuspInvestments.id, id))
      .returning();
    const row = must(updated);
    await this.db.insert(kuspInvestmentEvents).values({ investmentId: id, kind: 'REDEEM', amountBase: amountBase.toString(), actor, proofRef });
    await this.audit.log({ actor, action: 'investment.redeem', entity: 'kusp_investments', entityId: id, after: { amountBase: amountBase.toString(), total } });
    return row;
  }

  /** Registra rendimento EFETIVAMENTE RECEBIDO (exige comprovante). */
  async recordYieldReceived(actor: string, id: string, amountBase: bigint, proofRef: string): Promise<KuspInvestment> {
    if (!proofRef?.trim()) throw badRequest('PROOF_REQUIRED', 'Rendimento recebido exige comprovante (proofRef).');
    if (amountBase <= 0n) throw badRequest('INVALID_AMOUNT', 'Valor deve ser positivo.');
    const inv = await this.get(id);
    const received = BigInt(inv.receivedYieldBase) + amountBase;
    // O que foi recebido deixa de ser "estimado".
    const accrued = BigInt(inv.accruedYieldBase) > amountBase ? BigInt(inv.accruedYieldBase) - amountBase : 0n;
    const [updated] = await this.db
      .update(kuspInvestments)
      .set({ receivedYieldBase: received.toString(), accruedYieldBase: accrued.toString(), updatedAt: new Date() })
      .where(eq(kuspInvestments.id, id))
      .returning();
    const row = must(updated);
    await this.db.insert(kuspInvestmentEvents).values({ investmentId: id, kind: 'YIELD_RECEIVED', amountBase: amountBase.toString(), actor, proofRef });
    await this.audit.log({ actor, action: 'investment.yield_received', entity: 'kusp_investments', entityId: id, after: { amountBase: amountBase.toString() } });
    return row;
  }

  /** Marca a estimativa de rendimento apropriado (NUNCA somada ao recebido). */
  async markAccruedYield(actor: string, id: string, accruedBase: bigint, note?: string): Promise<KuspInvestment> {
    if (accruedBase < 0n) throw badRequest('INVALID_AMOUNT', 'Estimativa não pode ser negativa.');
    const inv = await this.get(id);
    const [updated] = await this.db
      .update(kuspInvestments)
      .set({ accruedYieldBase: accruedBase.toString(), updatedAt: new Date() })
      .where(eq(kuspInvestments.id, id))
      .returning();
    const row = must(updated);
    await this.db.insert(kuspInvestmentEvents).values({ investmentId: id, kind: 'MARK', amountBase: accruedBase.toString(), actor, note: note ?? `Estimativa anterior: ${inv.accruedYieldBase}` });
    return row;
  }

  /** Varre vencimentos: marca MATURED e abre alertas de vencimento próximo/vencido. */
  async sweepMaturities(withinDays = 7): Promise<{ matured: number; maturingSoon: number }> {
    const now = Date.now();
    const soonCutoff = new Date(now + withinDays * 86_400_000);
    const active = await this.db.select().from(kuspInvestments).where(eq(kuspInvestments.status, 'ACTIVE'));
    let matured = 0;
    let maturingSoon = 0;
    for (const inv of active) {
      if (!inv.maturityDate) continue;
      if (inv.maturityDate.getTime() <= now) {
        await this.db.update(kuspInvestments).set({ status: 'MATURED', updatedAt: new Date() }).where(and(eq(kuspInvestments.id, inv.id), eq(kuspInvestments.status, 'ACTIVE')));
        await this.db.insert(kuspInvestmentEvents).values({ investmentId: inv.id, kind: 'MATURITY', amountBase: '0', actor: 'kusp-monitor', note: 'Vencimento atingido' });
        await this.monitoring.raise({
          severity: 'HIGH',
          kind: 'investment.matured',
          assetId: inv.assetId,
          dedupeKey: inv.id,
          message: `Investimento ${inv.institution}/${inv.instrument} venceu em ${inv.maturityDate.toISOString().slice(0, 10)} e aguarda resgate/baixa.`,
        });
        matured += 1;
      } else if (inv.maturityDate <= soonCutoff) {
        await this.monitoring.raise({
          severity: 'WARNING',
          kind: 'investment.maturing_soon',
          assetId: inv.assetId,
          dedupeKey: inv.id,
          message: `Investimento ${inv.institution}/${inv.instrument} vence em ${inv.maturityDate.toISOString().slice(0, 10)}.`,
        });
        maturingSoon += 1;
      }
    }
    return { matured, maturingSoon };
  }

  /**
   * Resumo segregado por moeda para um ativo (usado pelo Reserve Manager).
   * Principal líquido = principal − resgatado, por classe de liquidez.
   */
  async summary(assetId: string | null): Promise<InvestmentSummary[]> {
    const conds = [
      assetId === null ? sql`${kuspInvestments.assetId} is null` : eq(kuspInvestments.assetId, assetId),
      sql`${kuspInvestments.status} in ('ACTIVE','MATURED')`,
    ];
    const outstanding = sql`(${kuspInvestments.principalBase} - ${kuspInvestments.redeemedBase})`;
    const rows = await this.db
      .select({
        currency: kuspInvestments.currency,
        redeemable: sql<string>`coalesce(sum(case when ${kuspInvestments.liquidityClass} in ('IMMEDIATE','SCHEDULED') then ${outstanding} else 0 end), 0)::text`,
        maturing: sql<string>`coalesce(sum(case when ${kuspInvestments.liquidityClass} = 'AT_MATURITY' then ${outstanding} else 0 end), 0)::text`,
        received: sql<string>`coalesce(sum(${kuspInvestments.receivedYieldBase}), 0)::text`,
        accrued: sql<string>`coalesce(sum(${kuspInvestments.accruedYieldBase}), 0)::text`,
        costs: sql<string>`coalesce(sum(${kuspInvestments.costsBase}), 0)::text`,
      })
      .from(kuspInvestments)
      .where(and(...conds))
      .groupBy(kuspInvestments.currency);
    return rows.map((r) => ({
      currency: r.currency,
      redeemableBase: r.redeemable,
      maturingBase: r.maturing,
      receivedYieldBase: r.received,
      accruedYieldBase: r.accrued,
      costsBase: r.costs,
    }));
  }

  /** Exposição por instituição (para o limite maxInstitutionExposureBps da política). */
  async exposureByInstitution(assetId: string): Promise<Array<{ institution: string; outstandingBase: string }>> {
    const outstanding = sql`(${kuspInvestments.principalBase} - ${kuspInvestments.redeemedBase})`;
    const rows = await this.db
      .select({ institution: kuspInvestments.institution, outstanding: sql<string>`coalesce(sum(${outstanding}), 0)::text` })
      .from(kuspInvestments)
      .where(and(eq(kuspInvestments.assetId, assetId), sql`${kuspInvestments.status} in ('ACTIVE','MATURED')`))
      .groupBy(kuspInvestments.institution);
    return rows.map((r) => ({ institution: r.institution, outstandingBase: r.outstanding }));
  }
}
