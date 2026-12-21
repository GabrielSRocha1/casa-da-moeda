import type { RequestHandler, Request } from 'express';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { kuspUserRoles, type KuspRole } from '../../db/kusp-schema.js';
import { users, type User } from '../../db/schema.js';
import { forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler } from '../../shared/http.js';
import type { AuthService } from '../auth/auth.service.js';
import { bearerToken } from '../auth/auth.routes.js';
import type { KuspAuditService } from './audit.service.js';

/** Usuário autenticado + papéis, anexado ao request pelas rotas KUSP. */
export interface KuspActor {
  user: User;
  roles: KuspRole[];
  isSuperadmin: boolean;
  /** A sessão passou pelo segundo fator (MFA) no login. */
  mfaVerified: boolean;
}

declare module 'express-serve-static-core' {
  interface Request {
    kuspActor?: KuspActor;
  }
}

export const KUSP_ROLES: KuspRole[] = [
  'SUPERADMIN',
  'FINANCE_ADMIN',
  'TREASURY_MANAGER',
  'RESERVE_MANAGER',
  'INVESTMENT_MANAGER',
  'REDEMPTION_OPERATOR',
  'AUDITOR',
  'ANALYST',
  'ISSUER_CLIENT',
];

/** Papéis com leitura ampla (podem ver tudo, sem escrever). */
const READ_ALL: KuspRole[] = ['AUDITOR', 'ANALYST'];

/**
 * Controle de acesso por função (RBAC) do KUSP.
 *
 * - Papéis persistidos em kusp_user_roles (concedidos por um SUPERADMIN).
 * - Bootstrap: e-mails em KUSP_SUPERADMIN_EMAILS (ou ADMIN_EMAILS como fallback)
 *   são superadmins mesmo sem linha na tabela — permite o primeiro acesso.
 * - Segregação de funções: quem propõe uma operação sensível nunca pode
 *   aprová-la (ver kusp_approvals / treasury.service).
 */
export class KuspRbac {
  private readonly superadminEmails: Set<string>;

  constructor(
    private readonly db: Database,
    private readonly auth: AuthService,
    private readonly audit: KuspAuditService,
    superadminEmails: string[],
    /** true = rotas com papel (administrativas) só passam com sessão verificada por MFA. */
    private readonly mfaRequired = false,
  ) {
    this.superadminEmails = new Set(superadminEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  }

  async actorFromRequest(req: Request): Promise<KuspActor> {
    const { user, session } = await this.auth.sessionFromToken(bearerToken(req.headers.authorization));
    const rows = await this.db.select({ role: kuspUserRoles.role }).from(kuspUserRoles).where(eq(kuspUserRoles.userId, user.id));
    const roles = rows.map((r) => r.role);
    const isSuperadmin = roles.includes('SUPERADMIN') || this.superadminEmails.has(user.email.toLowerCase());
    return { user, roles, isSuperadmin, mfaVerified: session.mfaVerified };
  }

  /**
   * Middleware: exige sessão válida + um dos papéis listados (superadmin passa
   * sempre; AUDITOR/ANALYST passam em rotas somente leitura via allowReadAll).
   */
  require(rolesAllowed: KuspRole[], opts: { allowReadAll?: boolean } = {}): RequestHandler {
    return asyncHandler(async (req, _res, next) => {
      const actor = await this.actorFromRequest(req);
      const allowed =
        actor.isSuperadmin ||
        actor.roles.some((r) => rolesAllowed.includes(r)) ||
        (opts.allowReadAll === true && actor.roles.some((r) => READ_ALL.includes(r)));
      if (!allowed) {
        throw forbidden('KUSP_FORBIDDEN', `Acesso negado: requer um dos papéis ${rolesAllowed.join(', ')}.`);
      }
      // Segundo fator obrigatório para quem tem papel no KUSP (tesouraria, reservas, resgates…).
      if (this.mfaRequired && !actor.mfaVerified) {
        throw forbidden('MFA_REQUIRED', 'Ative a verificação em duas etapas (MFA) e entre de novo para usar o painel KUSP.');
      }
      req.kuspActor = actor;
      next();
    });
  }

  /** Qualquer usuário autenticado (ex.: solicitar o próprio resgate). */
  requireAuth(): RequestHandler {
    return asyncHandler(async (req, _res, next) => {
      req.kuspActor = await this.actorFromRequest(req);
      next();
    });
  }

  private async findUserByEmail(email: string): Promise<User> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
    if (!user) throw notFound('USER_NOT_FOUND', `Usuário ${email} não encontrado.`);
    return user;
  }

  async grant(actor: KuspActor, userEmail: string, role: KuspRole): Promise<void> {
    if (!actor.isSuperadmin) throw forbidden('KUSP_FORBIDDEN', 'Apenas superadmins concedem papéis.');
    const user = await this.findUserByEmail(userEmail);
    await this.db.insert(kuspUserRoles).values({ userId: user.id, role, grantedBy: actor.user.email }).onConflictDoNothing();
    await this.audit.log({ actor: actor.user.email, action: 'rbac.grant', entity: 'kusp_user_roles', entityId: user.id, after: { email: userEmail, role } });
  }

  async revoke(actor: KuspActor, userEmail: string, role: KuspRole): Promise<void> {
    if (!actor.isSuperadmin) throw forbidden('KUSP_FORBIDDEN', 'Apenas superadmins revogam papéis.');
    const user = await this.findUserByEmail(userEmail);
    await this.db.delete(kuspUserRoles).where(and(eq(kuspUserRoles.userId, user.id), eq(kuspUserRoles.role, role)));
    await this.audit.log({ actor: actor.user.email, action: 'rbac.revoke', entity: 'kusp_user_roles', entityId: user.id, before: { email: userEmail, role } });
  }

  async listGrants(): Promise<Array<{ email: string; role: KuspRole; grantedBy: string }>> {
    const rows = await this.db
      .select({ email: users.email, role: kuspUserRoles.role, grantedBy: kuspUserRoles.grantedBy })
      .from(kuspUserRoles)
      .innerJoin(users, eq(users.id, kuspUserRoles.userId));
    return rows;
  }
}
