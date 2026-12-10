import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspPorReports,
  kuspSupplySnapshots,
  type KuspPorReport,
} from '../../db/kusp-schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspRegistryService } from './registry.service.js';
import type { KuspReserveService } from './reserve.service.js';
import { KuspSigner, canonicalJson } from './kusp-signer.js';
import { must } from './kusp-util.js';

/**
 * KUSP Proof of Reserves — relatórios de comprovação das reservas.
 *
 * Níveis de verificação (NUNCA confundidos):
 *   DECLARED — números autodeclarados pela Kiryat, sem atestação;
 *   ATTESTED — um responsável identificado atesta os números (exige attestor);
 *   AUDITED  — auditoria independente (exige auditor + documentos comprobatórios).
 *
 * O relatório congela os snapshots de reserva/supply que o embasaram e é assinado
 * digitalmente quando há chave configurada. Dados declarados jamais são exibidos
 * como auditados; sem comprovação suficiente, o nível permanece DECLARED.
 */
export class KuspPorService {
  constructor(
    private readonly db: Database,
    private readonly registry: KuspRegistryService,
    private readonly reserve: KuspReserveService,
    private readonly audit: KuspAuditService,
    private readonly signer: KuspSigner | null,
  ) {}

  async generate(
    actor: string,
    input: {
      assetIdOrCode: string;
      verificationLevel?: 'DECLARED' | 'ATTESTED' | 'AUDITED';
      attestor?: string;
      auditor?: string;
      documents?: Array<Record<string, unknown>>;
      publish?: boolean;
    },
  ): Promise<KuspPorReport> {
    const asset = await this.registry.getAsset(input.assetIdOrCode);
    const level = input.verificationLevel ?? 'DECLARED';
    if ((level === 'ATTESTED' || level === 'AUDITED') && !input.attestor?.trim()) {
      throw badRequest('ATTESTOR_REQUIRED', 'Relatório atestado/auditado exige o responsável pela atestação (attestor).');
    }
    if (level === 'AUDITED') {
      if (!input.auditor?.trim()) throw badRequest('AUDITOR_REQUIRED', 'Relatório auditado exige o auditor independente.');
      if (!input.documents?.length) throw badRequest('DOCUMENTS_REQUIRED', 'Relatório auditado exige documentos comprobatórios.');
    }

    const reserveSnap = await this.reserve.latestSnapshot(asset.id);
    const [supplySnap] = await this.db
      .select()
      .from(kuspSupplySnapshots)
      .where(and(eq(kuspSupplySnapshots.assetId, asset.id), sql`${kuspSupplySnapshots.deploymentId} is null`))
      .orderBy(desc(kuspSupplySnapshots.capturedAt))
      .limit(1);
    if (!supplySnap) throw badRequest('NO_SUPPLY_SNAPSHOT', 'Sem snapshot de supply consolidado — sincronize o supply antes de gerar o relatório.');

    const investments = (BigInt(reserveSnap.redeemableInvestmentsBase) + BigInt(reserveSnap.maturingInvestmentsBase)).toString();
    const reportedAt = new Date();
    const payload = canonicalJson({
      assetCode: asset.assetCode,
      reportedAt: reportedAt.toISOString(),
      circulatingSupply: supplySnap.circulatingSupply,
      redemptionObligationsBase: reserveSnap.redemptionObligationsBase,
      eligibleReservesBase: reserveSnap.eligibleReservesBase,
      immediateLiquidityBase: reserveSnap.immediateLiquidityBase,
      investmentsBase: investments,
      inTransitBase: reserveSnap.inTransitBase,
      currency: reserveSnap.currency,
      coverageBps: reserveSnap.coverageBps,
      verificationLevel: level,
      attestor: input.attestor ?? null,
      auditor: input.auditor ?? null,
    });
    const signed = this.signer ? this.signer.sign(payload) : null;

    const [inserted] = await this.db
      .insert(kuspPorReports)
      .values({
        assetId: asset.id,
        reserveSnapshotId: reserveSnap.id,
        supplySnapshotId: supplySnap.id,
        circulatingSupply: supplySnap.circulatingSupply,
        redemptionObligationsBase: reserveSnap.redemptionObligationsBase,
        eligibleReservesBase: reserveSnap.eligibleReservesBase,
        immediateLiquidityBase: reserveSnap.immediateLiquidityBase,
        investmentsBase: investments,
        inTransitBase: reserveSnap.inTransitBase,
        currency: reserveSnap.currency,
        coverageBps: reserveSnap.coverageBps,
        verificationLevel: level,
        attestor: input.attestor,
        auditor: input.auditor,
        documents: input.documents ?? [],
        payloadHash: signed?.payloadHash ?? KuspSigner.hash(payload),
        signature: signed?.signature ?? null,
        signerPubkey: signed?.signerPubkey ?? null,
        published: input.publish ?? false,
        reportedAt,
        createdBy: actor,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({
      actor,
      action: 'por.generate',
      entity: 'kusp_por_reports',
      entityId: row.id,
      after: { asset: asset.assetCode, level, coverageBps: row.coverageBps, published: row.published, signed: Boolean(signed) },
    });
    return row;
  }

  async publish(actor: string, reportId: string): Promise<KuspPorReport> {
    const [row] = await this.db.update(kuspPorReports).set({ published: true }).where(eq(kuspPorReports.id, reportId)).returning();
    if (!row) throw notFound('REPORT_NOT_FOUND', 'Relatório não encontrado.');
    await this.audit.log({ actor, action: 'por.publish', entity: 'kusp_por_reports', entityId: reportId });
    return row;
  }

  async list(assetIdOrCode: string, onlyPublished = false): Promise<KuspPorReport[]> {
    const asset = await this.registry.getAsset(assetIdOrCode);
    const conds = [eq(kuspPorReports.assetId, asset.id), onlyPublished ? eq(kuspPorReports.published, true) : undefined].filter(
      (c): c is NonNullable<typeof c> => Boolean(c),
    );
    return this.db
      .select()
      .from(kuspPorReports)
      .where(and(...conds))
      .orderBy(desc(kuspPorReports.reportedAt))
      .limit(100);
  }

  /** Último relatório PUBLICADO (página pública de transparência). */
  async latestPublished(assetIdOrCode: string): Promise<KuspPorReport | null> {
    const asset = await this.registry.getAsset(assetIdOrCode);
    const [row] = await this.db
      .select()
      .from(kuspPorReports)
      .where(and(eq(kuspPorReports.assetId, asset.id), eq(kuspPorReports.published, true)))
      .orderBy(desc(kuspPorReports.reportedAt))
      .limit(1);
    return row ?? null;
  }
}
