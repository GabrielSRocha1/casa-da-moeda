import { createHash } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { kuspAuditLog, type KuspAuditEntry } from '../../db/kusp-schema.js';
import { canonicalJson } from './kusp-signer.js';
import { must } from './kusp-util.js';

export interface AuditEvent {
  actor: string;
  actorType?: 'user' | 'service' | 'system';
  action: string;
  entity: string;
  entityId?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  source?: 'api' | 'webhook' | 'system' | 'job';
  result?: string;
  onchainTx?: string;
  requestId?: string;
}

/**
 * KUSP Audit Manager — log append-only com hash encadeado.
 *
 * Cada linha guarda sha256(chainHash anterior + payload da linha): qualquer
 * alteração/remoção silenciosa quebra a cadeia e é detectável por verifyChain().
 * Não existe rota de UPDATE/DELETE para esta tabela.
 */
export class KuspAuditService {
  constructor(private readonly db: Database) {}

  async log(event: AuditEvent): Promise<KuspAuditEntry> {
    const [prev] = await this.db
      .select({ chainHash: kuspAuditLog.chainHash })
      .from(kuspAuditLog)
      .orderBy(desc(kuspAuditLog.seq))
      .limit(1);
    // canonicalJson: o jsonb do Postgres reordena chaves — a serialização do hash
    // precisa ser idêntica na escrita e na releitura (verifyChain).
    const payload = canonicalJson({
      actor: event.actor,
      action: event.action,
      entity: event.entity,
      entityId: event.entityId ?? null,
      before: event.before ?? null,
      after: event.after ?? null,
      result: event.result ?? 'ok',
    });
    const chainHash = createHash('sha256').update((prev?.chainHash ?? 'KUSP_GENESIS') + payload).digest('hex');
    const [row] = await this.db
      .insert(kuspAuditLog)
      .values({
        actor: event.actor,
        actorType: event.actorType ?? 'user',
        action: event.action,
        entity: event.entity,
        entityId: event.entityId,
        before: event.before,
        after: event.after,
        source: event.source ?? 'api',
        result: event.result ?? 'ok',
        onchainTx: event.onchainTx,
        requestId: event.requestId,
        chainHash,
      })
      .returning();
    return must(row);
  }

  async list(filter: { entity?: string; entityId?: string; actor?: string; limit?: number; offset?: number } = {}) {
    const conds = [
      filter.entity ? eq(kuspAuditLog.entity, filter.entity) : undefined,
      filter.entityId ? eq(kuspAuditLog.entityId, filter.entityId) : undefined,
      filter.actor ? eq(kuspAuditLog.actor, filter.actor) : undefined,
    ].filter((c): c is NonNullable<typeof c> => Boolean(c));
    const where = conds.length ? and(...conds) : undefined;
    const limit = Math.min(filter.limit ?? 50, 200);
    const rows = await this.db
      .select()
      .from(kuspAuditLog)
      .where(where)
      .orderBy(desc(kuspAuditLog.seq))
      .limit(limit)
      .offset(filter.offset ?? 0);
    const [agg] = await this.db.select({ total: sql<number>`count(*)::int` }).from(kuspAuditLog).where(where);
    return { rows, total: agg?.total ?? 0 };
  }

  /**
   * Reconstrói a cadeia de hashes do início ao fim e aponta a primeira quebra.
   * Útil para auditoria externa: alterações silenciosas tornam-se evidentes.
   */
  async verifyChain(): Promise<{ ok: boolean; checked: number; brokenAt?: string }> {
    const rows = await this.db.select().from(kuspAuditLog).orderBy(kuspAuditLog.seq);
    let prevHash = 'KUSP_GENESIS';
    for (const row of rows) {
      const payload = canonicalJson({
        actor: row.actor,
        action: row.action,
        entity: row.entity,
        entityId: row.entityId ?? null,
        before: row.before ?? null,
        after: row.after ?? null,
        result: row.result,
      });
      const expected = createHash('sha256').update(prevHash + payload).digest('hex');
      if (expected !== row.chainHash) return { ok: false, checked: rows.length, brokenAt: row.id };
      prevHash = row.chainHash;
    }
    return { ok: true, checked: rows.length };
  }
}
