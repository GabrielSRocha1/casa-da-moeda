import type { Request } from 'express';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { authEvents } from '../../db/schema.js';

type AuthEvent = typeof authEvents.$inferSelect;
import type { Logger } from '../../shared/logger.js';

export type AuthEventType =
  | 'login.ok'
  | 'login.fail'
  | 'login.locked'
  | 'login.lock_applied'
  | 'login.mfa_pending'
  | 'password.reset'
  | 'logout.all'
  | 'mfa.enrolled'
  | 'mfa.confirmed'
  | 'mfa.verify_ok'
  | 'mfa.verify_fail'
  | 'mfa.recovery_used'
  | 'mfa.disabled'
  | 'admin.granted'
  | 'admin.denied'
  | 'kyc.document_viewed'
  | 'kyc.review'
  | 'p2p.payment_confirm_requested'
  | 'p2p.payment_confirmed'
  | 'p2p.delivered'
  | 'p2p.cancelled';

export interface AuthEventInput {
  type: AuthEventType;
  userId?: string | null;
  email?: string | null;
  req?: Request;
  /** Metadados NÃO sensíveis (decisão, rota, motivo). Nunca senha/código/token. */
  meta?: Record<string, unknown>;
}

/**
 * Trilha de auditoria de autenticação/admin. Gravação "best effort": falha de
 * auditoria é logada mas NUNCA derruba a requisição do usuário.
 */
export class AuthAuditService {
  constructor(
    private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /** Grava o evento e PROPAGA falha — para registros dos quais uma decisão depende (ex.: pedido de aprovação). */
  async record(input: AuthEventInput): Promise<void> {
    await this.db.insert(authEvents).values({
      type: input.type,
      userId: input.userId ?? null,
      email: input.email?.trim().toLowerCase() ?? null,
      ip: input.req?.ip?.slice(0, 64) ?? null,
      userAgent: input.req?.header('user-agent')?.slice(0, 300) ?? null,
      meta: input.meta ?? null,
    });
  }

  /** Eventos de um tipo ligados a uma ordem (meta.orderId), mais recentes primeiro. */
  async forOrder(type: AuthEventType, orderId: string, sinceMs: number): Promise<AuthEvent[]> {
    return this.db
      .select()
      .from(authEvents)
      .where(and(eq(authEvents.type, type), gt(authEvents.createdAt, new Date(Date.now() - sinceMs)), sql`${authEvents.meta}->>'orderId' = ${orderId}`))
      .orderBy(desc(authEvents.createdAt));
  }

  /** Pedidos de um tipo ainda dentro do prazo, mais recentes primeiro (painel do operador). */
  async recent(type: AuthEventType, sinceMs: number, limit = 500): Promise<AuthEvent[]> {
    return this.db
      .select()
      .from(authEvents)
      .where(and(eq(authEvents.type, type), gt(authEvents.createdAt, new Date(Date.now() - sinceMs))))
      .orderBy(desc(authEvents.createdAt))
      .limit(limit);
  }

  async log(input: AuthEventInput): Promise<void> {
    try {
      await this.record(input);
    } catch (err) {
      this.logger.warn({ err, type: input.type }, 'auditoria: falha ao gravar evento (segue sem)');
    }
  }
}
