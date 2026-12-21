import type { Request } from 'express';
import type { Database } from '../../db/client.js';
import { authEvents } from '../../db/schema.js';
import type { Logger } from '../../shared/logger.js';

export type AuthEventType =
  | 'login.ok'
  | 'login.fail'
  | 'login.locked'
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

  async log(input: AuthEventInput): Promise<void> {
    try {
      await this.db.insert(authEvents).values({
        type: input.type,
        userId: input.userId ?? null,
        email: input.email?.trim().toLowerCase() ?? null,
        ip: input.req?.ip?.slice(0, 64) ?? null,
        userAgent: input.req?.header('user-agent')?.slice(0, 300) ?? null,
        meta: input.meta ?? null,
      });
    } catch (err) {
      this.logger.warn({ err, type: input.type }, 'auditoria: falha ao gravar evento (segue sem)');
    }
  }
}
