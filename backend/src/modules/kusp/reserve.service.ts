import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspRedemptions,
  kuspReservePolicies,
  kuspReserveSnapshots,
  kuspSupplySnapshots,
  type KuspReservePolicy,
  type KuspReserveSnapshot,
} from '../../db/kusp-schema.js';
import { notFound } from '../../shared/errors.js';
import { divFloor, toUnits } from '../../shared/money.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspInvestmentsService } from './investments.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import type { KuspRegistryService } from './registry.service.js';
import type { KuspTreasuryService } from './treasury.service.js';
import { must } from './kusp-util.js';

/** Escala uniforme das moedas fiat no KUSP: 2 casas (centavos). */
export const KUSP_FIAT_SCALE = 2;
/** Idade máxima do snapshot de supply para o cálculo ser considerado completo. */
const SUPPLY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const DEFAULT_POLICY = {
  minCoverageBps: 10_000,
  minImmediateLiquidityBps: 2_000,
  criticalCoverageBps: 9_500,
  eligibleClasses: ['cash', 'investment_immediate', 'investment_scheduled'],
  maxInstitutionExposureBps: 5_000,
};

/**
 * KUSP Reserve Manager — cálculo de cobertura por ativo.
 *
 *   Cobertura = ativos elegíveis p/ cobertura / obrigações de resgate
 *
 * Indicadores SEPARADOS (nunca somados num número só):
 *   1. cobertura total; 2. liquidez imediata; 3. investimentos resgatáveis;
 *   4. investimentos a vencer; 5. obrigações de resgate; 6. recursos em trânsito;
 *   7. divergências de conciliação abertas.
 *
 * Investimentos bloqueados/ilíquidos e valores não confirmados NUNCA contam como
 * liquidez imediata. Se os dados estiverem incompletos ou velhos, o snapshot sai
 * com dataComplete=false e o painel mostra "dados insuficientes" — nunca "coberto".
 */
export class KuspReserveService {
  constructor(
    private readonly db: Database,
    private readonly registry: KuspRegistryService,
    private readonly treasury: KuspTreasuryService,
    private readonly investments: KuspInvestmentsService,
    private readonly audit: KuspAuditService,
    private readonly monitoring: KuspMonitoringService,
  ) {}

  // ---------------------------------------------------------------- Política
  async getPolicy(assetId: string): Promise<KuspReservePolicy | (typeof DEFAULT_POLICY & { assetId: string; isDefault: true })> {
    const [row] = await this.db.select().from(kuspReservePolicies).where(eq(kuspReservePolicies.assetId, assetId)).limit(1);
    return row ?? { ...DEFAULT_POLICY, assetId, isDefault: true as const };
  }

  async upsertPolicy(
    actor: string,
    assetId: string,
    patch: Partial<{
      minCoverageBps: number;
      minImmediateLiquidityBps: number;
      criticalCoverageBps: number;
      eligibleClasses: string[];
      maxInstitutionExposureBps: number;
    }>,
  ): Promise<KuspReservePolicy> {
    await this.registry.getAsset(assetId);
    const [existing] = await this.db.select().from(kuspReservePolicies).where(eq(kuspReservePolicies.assetId, assetId)).limit(1);
    if (existing) {
      const [updated] = await this.db
        .update(kuspReservePolicies)
        .set({ ...patch, updatedBy: actor, updatedAt: new Date() })
        .where(eq(kuspReservePolicies.assetId, assetId))
        .returning();
      const row = must(updated);
      await this.audit.log({ actor, action: 'reserve.policy.update', entity: 'kusp_reserve_policies', entityId: row.id, before: pickPolicy(existing), after: patch });
      return row;
    }
    const [inserted] = await this.db
      .insert(kuspReservePolicies)
      .values({ assetId, ...DEFAULT_POLICY, ...patch, updatedBy: actor })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'reserve.policy.create', entity: 'kusp_reserve_policies', entityId: row.id, after: pickPolicy(row) });
    return row;
  }

  // ---------------------------------------------------------------- Cálculo de cobertura
  /** Calcula e PERSISTE um snapshot de cobertura do ativo (append-only). */
  async computeSnapshot(assetId: string): Promise<KuspReserveSnapshot> {
    const asset = await this.registry.getAsset(assetId);
    const policy = await this.getPolicy(assetId);
    const currency = asset.referenceCurrency;
    const notes: Record<string, unknown> = {};
    let dataComplete = true;

    // ---- Obrigações de resgate = circulante × preço de referência
    const [supply] = await this.db
      .select()
      .from(kuspSupplySnapshots)
      .where(and(eq(kuspSupplySnapshots.assetId, assetId), sql`${kuspSupplySnapshots.deploymentId} is null`))
      .orderBy(desc(kuspSupplySnapshots.capturedAt))
      .limit(1);

    let obligationsBase = 0n;
    if (!supply) {
      dataComplete = false;
      notes.supply = 'Nenhum snapshot de supply registrado — obrigações desconhecidas.';
    } else {
      if (Date.now() - supply.capturedAt.getTime() > SUPPLY_MAX_AGE_MS) {
        dataComplete = false;
        notes.supply = `Snapshot de supply com mais de 24h (${supply.capturedAt.toISOString()}).`;
      }
      if (supply.source !== 'onchain') notes.supplySource = `Supply de origem '${supply.source}' (declarado, não verificado on-chain).`;
      if (asset.redeemable) {
        // tokens(base, decimals) × preço(escala 8) → moeda(escala 2)
        const priceUnits = toUnits(asset.referencePrice, 8);
        const divisor = 10n ** BigInt(asset.decimals + 8 - KUSP_FIAT_SCALE);
        obligationsBase = divFloor(BigInt(supply.circulatingSupply) * priceUnits, divisor);
      }
    }

    // ---- Liquidez imediata = caixa CONFIRMADO na tesouraria, na moeda de referência
    const balances = await this.treasury.balances({ assetId });
    const cash = balances.find((b) => b.currency === currency);
    const otherCurrencies = balances.filter((b) => b.currency !== currency && b.confirmedBase !== '0');
    if (otherCurrencies.length) {
      notes.otherCurrencies = `Saldos em ${otherCurrencies.map((b) => b.currency).join(', ')} não entram na cobertura (sem conversão cambial automática).`;
    }
    const immediateLiquidity = BigInt(cash?.confirmedBase ?? '0');
    const inTransit = BigInt(cash?.inTransitInBase ?? '0');

    // ---- Investimentos segregados (B = resgatável, C = a vencer)
    const invSummary = await this.investments.summary(assetId);
    const inv = invSummary.find((s) => s.currency === currency);
    const redeemableInvestments = BigInt(inv?.redeemableBase ?? '0');
    const maturingInvestments = BigInt(inv?.maturingBase ?? '0');

    // ---- Recursos já comprometidos com resgates aprovados e ainda não pagos
    const [committed] = await this.db
      .select({
        total: sql<string>`coalesce(sum(${kuspRedemptions.fiatAmountBase}), 0)::text`,
      })
      .from(kuspRedemptions)
      .where(
        and(
          eq(kuspRedemptions.assetId, assetId),
          sql`${kuspRedemptions.status} in ('AWAITING_LIQUIDITY','APPROVED','PROCESSING')`,
          eq(kuspRedemptions.currency, currency),
        ),
      );
    const committedToRedemptions = BigInt(committed?.total ?? '0');

    // ---- Elegibilidade conforme a política do ativo
    const classes = new Set(policy.eligibleClasses);
    let eligible = 0n;
    if (classes.has('cash')) eligible += immediateLiquidity;
    if (classes.has('investment_immediate') || classes.has('investment_scheduled')) eligible += redeemableInvestments;
    if (classes.has('investment_at_maturity')) eligible += maturingInvestments;
    // Recursos reservados para resgates não cobrem o circulante restante duas vezes.
    eligible = eligible > committedToRedemptions ? eligible - committedToRedemptions : 0n;

    // ---- Divergências abertas
    const exceptions = await this.monitoring.listExceptions({ status: 'OPEN' });
    const openExceptions = exceptions.filter((e) => !e.assetId || e.assetId === assetId).length;

    const coverageBps = obligationsBase > 0n ? Number(divFloor(eligible * 10_000n, obligationsBase)) : null;

    const [inserted] = await this.db
      .insert(kuspReserveSnapshots)
      .values({
        assetId,
        currency,
        redemptionObligationsBase: obligationsBase.toString(),
        eligibleReservesBase: eligible.toString(),
        immediateLiquidityBase: immediateLiquidity.toString(),
        redeemableInvestmentsBase: redeemableInvestments.toString(),
        maturingInvestmentsBase: maturingInvestments.toString(),
        inTransitBase: inTransit.toString(),
        committedToRedemptionsBase: committedToRedemptions.toString(),
        coverageBps,
        openExceptions,
        dataComplete,
        details: notes,
      })
      .returning();
    const row = must(inserted);

    await this.evaluateAlerts(asset.id, asset.assetCode, policy, row);
    return row;
  }

  /** Alerta quando a cobertura/liquidez fica abaixo da política; resolve quando normaliza. */
  private async evaluateAlerts(
    assetId: string,
    assetCode: string,
    policy: { minCoverageBps: number; criticalCoverageBps: number; minImmediateLiquidityBps: number },
    snap: KuspReserveSnapshot,
  ): Promise<void> {
    const obligations = BigInt(snap.redemptionObligationsBase);
    if (!snap.dataComplete) {
      await this.monitoring.raise({
        severity: 'HIGH',
        kind: 'reserve.data_incomplete',
        assetId,
        message: `Cobertura de ${assetCode} não pode ser atestada: dados insuficientes/desatualizados.`,
        details: snap.details,
      });
      return;
    }
    await this.monitoring.resolveByKind('reserve.data_incomplete', assetId);

    if (snap.coverageBps !== null && snap.coverageBps < policy.minCoverageBps) {
      await this.monitoring.raise({
        severity: snap.coverageBps < policy.criticalCoverageBps ? 'CRITICAL' : 'HIGH',
        kind: 'reserve.undercoverage',
        assetId,
        message: `Cobertura de ${assetCode} em ${(snap.coverageBps / 100).toFixed(2)}% — abaixo do mínimo de ${(policy.minCoverageBps / 100).toFixed(2)}%.`,
        details: { coverageBps: snap.coverageBps, minCoverageBps: policy.minCoverageBps },
      });
    } else {
      await this.monitoring.resolveByKind('reserve.undercoverage', assetId);
    }

    if (obligations > 0n) {
      const liquidityBps = Number(divFloor(BigInt(snap.immediateLiquidityBase) * 10_000n, obligations));
      if (liquidityBps < policy.minImmediateLiquidityBps) {
        await this.monitoring.raise({
          severity: 'HIGH',
          kind: 'reserve.low_liquidity',
          assetId,
          message: `Liquidez imediata de ${assetCode} em ${(liquidityBps / 100).toFixed(2)}% das obrigações — mínimo da política é ${(policy.minImmediateLiquidityBps / 100).toFixed(2)}%.`,
        });
      } else {
        await this.monitoring.resolveByKind('reserve.low_liquidity', assetId);
      }
    }
  }

  /** Último snapshot persistido (o painel NÃO recalcula a cada page view). */
  async latestSnapshot(assetId: string): Promise<KuspReserveSnapshot> {
    const [row] = await this.db
      .select()
      .from(kuspReserveSnapshots)
      .where(eq(kuspReserveSnapshots.assetId, assetId))
      .orderBy(desc(kuspReserveSnapshots.computedAt))
      .limit(1);
    if (!row) throw notFound('NO_RESERVE_SNAPSHOT', 'Nenhum cálculo de cobertura registrado para este ativo. Execute o cálculo primeiro.');
    return row;
  }

  async snapshotHistory(assetId: string, limit = 50): Promise<KuspReserveSnapshot[]> {
    return this.db
      .select()
      .from(kuspReserveSnapshots)
      .where(eq(kuspReserveSnapshots.assetId, assetId))
      .orderBy(desc(kuspReserveSnapshots.computedAt))
      .limit(Math.min(limit, 500));
  }

  /**
   * Checagem prévia de uma APLICAÇÃO financeira: a liquidez imediata restante
   * após aplicar precisa respeitar o mínimo da política. Usada pelo fluxo de
   * investimento ANTES de registrar a aplicação.
   */
  async checkInvestmentAllowed(assetId: string, amountBase: bigint, institution: string): Promise<{ allowed: boolean; reasons: string[] }> {
    const reasons: string[] = [];
    const policy = await this.getPolicy(assetId);
    let snap: KuspReserveSnapshot;
    try {
      snap = await this.latestSnapshot(assetId);
    } catch {
      return { allowed: false, reasons: ['Sem snapshot de cobertura — calcule a cobertura antes de aplicar.'] };
    }
    if (!snap.dataComplete) reasons.push('Dados de cobertura incompletos/desatualizados.');

    const obligations = BigInt(snap.redemptionObligationsBase);
    const remainingLiquidity = BigInt(snap.immediateLiquidityBase) - amountBase;
    if (remainingLiquidity < 0n) {
      reasons.push('A aplicação excede o caixa imediato disponível.');
    } else if (obligations > 0n) {
      const liquidityBps = Number(divFloor(remainingLiquidity * 10_000n, obligations));
      if (liquidityBps < policy.minImmediateLiquidityBps) {
        reasons.push(
          `A liquidez imediata restante (${(liquidityBps / 100).toFixed(2)}%) ficaria abaixo do mínimo da política (${(policy.minImmediateLiquidityBps / 100).toFixed(2)}%).`,
        );
      }
    }

    // Concentração por instituição
    const exposure = await this.investments.exposureByInstitution(assetId);
    const current = BigInt(exposure.find((e) => e.institution === institution)?.outstandingBase ?? '0');
    const totalReserves = BigInt(snap.eligibleReservesBase);
    if (totalReserves > 0n) {
      const newExposureBps = Number(divFloor((current + amountBase) * 10_000n, totalReserves));
      if (newExposureBps > policy.maxInstitutionExposureBps) {
        reasons.push(
          `Exposição à instituição ${institution} ficaria em ${(newExposureBps / 100).toFixed(2)}% das reservas — limite é ${(policy.maxInstitutionExposureBps / 100).toFixed(2)}%.`,
        );
      }
    }
    return { allowed: reasons.length === 0, reasons };
  }
}

function pickPolicy(p: KuspReservePolicy): Record<string, unknown> {
  return {
    minCoverageBps: p.minCoverageBps,
    minImmediateLiquidityBps: p.minImmediateLiquidityBps,
    criticalCoverageBps: p.criticalCoverageBps,
    eligibleClasses: p.eligibleClasses,
    maxInstitutionExposureBps: p.maxInstitutionExposureBps,
  };
}
