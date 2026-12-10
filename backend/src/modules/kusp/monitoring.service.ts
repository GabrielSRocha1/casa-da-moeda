import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspAlerts,
  kuspReconciliationExceptions,
  type KuspAlert,
  type KuspReconciliationException,
} from '../../db/kusp-schema.js';
import { notFound } from '../../shared/errors.js';
import type { KuspAuditService } from './audit.service.js';
import { must } from './kusp-util.js';

export type AlertSeverity = 'INFO' | 'WARNING' | 'HIGH' | 'CRITICAL';

/**
 * KUSP Monitoring — alertas com severidade + fila de exceções de conciliação.
 *
 * Alertas são deduplicados por (kind, dedupeKey) enquanto houver um OPEN: o mesmo
 * problema não gera 200 linhas. Exceções de conciliação NUNCA são resolvidas
 * automaticamente — sempre exigem análise humana com registro de quem/como.
 */
export class KuspMonitoringService {
  constructor(
    private readonly db: Database,
    private readonly audit: KuspAuditService,
  ) {}

  // ---------------------------------------------------------------- Alertas
  async raise(input: {
    severity: AlertSeverity;
    kind: string;
    message: string;
    assetId?: string | null;
    details?: Record<string, unknown>;
    dedupeKey?: string;
  }): Promise<KuspAlert | null> {
    const dedupeKey = input.dedupeKey ?? input.assetId ?? 'global';
    const [existing] = await this.db
      .select({ id: kuspAlerts.id })
      .from(kuspAlerts)
      .where(and(eq(kuspAlerts.kind, input.kind), eq(kuspAlerts.dedupeKey, dedupeKey), eq(kuspAlerts.status, 'OPEN')))
      .limit(1);
    if (existing) return null; // já existe um alerta aberto idêntico
    const [inserted] = await this.db
      .insert(kuspAlerts)
      .values({
        severity: input.severity,
        kind: input.kind,
        message: input.message,
        assetId: input.assetId ?? null,
        details: input.details ?? {},
        dedupeKey,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor: 'kusp-monitor', actorType: 'system', source: 'system', action: 'alert.raise', entity: 'kusp_alerts', entityId: row.id, after: { kind: input.kind, severity: input.severity } });
    return row;
  }

  /** Fecha alertas OPEN de um tipo quando a condição deixou de valer (ex.: cobertura voltou ao mínimo). */
  async resolveByKind(kind: string, dedupeKey: string, resolvedBy = 'kusp-monitor'): Promise<void> {
    await this.db
      .update(kuspAlerts)
      .set({ status: 'RESOLVED', resolvedBy, resolvedAt: new Date() })
      .where(and(eq(kuspAlerts.kind, kind), eq(kuspAlerts.dedupeKey, dedupeKey), eq(kuspAlerts.status, 'OPEN')));
  }

  async listAlerts(filter: { status?: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'; severity?: AlertSeverity; limit?: number } = {}) {
    const conds = [
      filter.status ? eq(kuspAlerts.status, filter.status) : undefined,
      filter.severity ? eq(kuspAlerts.severity, filter.severity) : undefined,
    ].filter((c): c is NonNullable<typeof c> => Boolean(c));
    return this.db
      .select()
      .from(kuspAlerts)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(kuspAlerts.createdAt))
      .limit(Math.min(filter.limit ?? 100, 500));
  }

  async acknowledgeAlert(id: string, actor: string): Promise<KuspAlert> {
    const [row] = await this.db
      .update(kuspAlerts)
      .set({ status: 'ACKNOWLEDGED', acknowledgedBy: actor })
      .where(and(eq(kuspAlerts.id, id), eq(kuspAlerts.status, 'OPEN')))
      .returning();
    if (!row) throw notFound('ALERT_NOT_FOUND', 'Alerta não encontrado ou já tratado.');
    await this.audit.log({ actor, action: 'alert.acknowledge', entity: 'kusp_alerts', entityId: id });
    return row;
  }

  async resolveAlert(id: string, actor: string, note?: string): Promise<KuspAlert> {
    const [row] = await this.db
      .update(kuspAlerts)
      .set({ status: 'RESOLVED', resolvedBy: actor, resolvedAt: new Date() })
      .where(eq(kuspAlerts.id, id))
      .returning();
    if (!row) throw notFound('ALERT_NOT_FOUND', 'Alerta não encontrado.');
    await this.audit.log({ actor, action: 'alert.resolve', entity: 'kusp_alerts', entityId: id, after: { note } });
    return row;
  }

  // ---------------------------------------------------------------- Exceções de conciliação
  async openException(input: {
    kind: string;
    description: string;
    assetId?: string | null;
    expected?: Record<string, unknown>;
    actual?: Record<string, unknown>;
  }): Promise<KuspReconciliationException> {
    const [inserted] = await this.db
      .insert(kuspReconciliationExceptions)
      .values({
        kind: input.kind,
        description: input.description,
        assetId: input.assetId ?? null,
        expected: input.expected,
        actual: input.actual,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor: 'kusp-recon', actorType: 'system', source: 'system', action: 'recon.exception.open', entity: 'kusp_reconciliation_exceptions', entityId: row.id, after: { kind: input.kind } });
    return row;
  }

  async listExceptions(filter: { status?: 'OPEN' | 'INVESTIGATING' | 'RESOLVED'; limit?: number } = {}) {
    return this.db
      .select()
      .from(kuspReconciliationExceptions)
      .where(filter.status ? eq(kuspReconciliationExceptions.status, filter.status) : undefined)
      .orderBy(desc(kuspReconciliationExceptions.createdAt))
      .limit(Math.min(filter.limit ?? 100, 500));
  }

  /** Resolução SEMPRE humana e registrada — nunca automática. */
  async resolveException(id: string, actor: string, resolution: string, status: 'INVESTIGATING' | 'RESOLVED'): Promise<KuspReconciliationException> {
    const [row] = await this.db
      .update(kuspReconciliationExceptions)
      .set(status === 'RESOLVED' ? { status, resolution, resolvedBy: actor, resolvedAt: new Date() } : { status, resolution })
      .where(eq(kuspReconciliationExceptions.id, id))
      .returning();
    if (!row) throw notFound('EXCEPTION_NOT_FOUND', 'Exceção não encontrada.');
    await this.audit.log({ actor, action: 'recon.exception.update', entity: 'kusp_reconciliation_exceptions', entityId: id, after: { status, resolution } });
    return row;
  }

  /** Contagens para o dashboard (alertas abertos por severidade + exceções abertas). */
  async summary() {
    const alerts = await this.db
      .select({ severity: kuspAlerts.severity, count: sql<number>`count(*)::int` })
      .from(kuspAlerts)
      .where(eq(kuspAlerts.status, 'OPEN'))
      .groupBy(kuspAlerts.severity);
    const [exceptions] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(kuspReconciliationExceptions)
      .where(eq(kuspReconciliationExceptions.status, 'OPEN'));
    return {
      openAlerts: Object.fromEntries(alerts.map((a) => [a.severity, a.count])),
      openExceptions: exceptions?.count ?? 0,
    };
  }
}
