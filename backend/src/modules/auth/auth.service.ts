import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { authSessions, mfaTotp, users, type User } from '../../db/schema.js';
import { badRequest, conflict, unauthorized } from '../../shared/errors.js';
import type { Logger } from '../../shared/logger.js';
import type { WalletService } from '../wallet/wallet.service.js';
import { validateCpfCnpj } from '../kyc/cpf-cnpj.js';
import { assertPasswordAcceptable } from './password-policy.js';

const SESSION_TTL_DAYS = 30;
/** Sessão intermediária do login em 2 passos (MFA): só vale para /auth/mfa/verify. */
const PENDING_MFA_TTL_MINUTES = 5;
/**
 * Parâmetros do scrypt (OWASP-aceitável; N=2^14, 64 MB): a senha INTEIRA entra no
 * KDF — sem truncamento (limites 8..200 validados nas rotas). Migração para
 * Argon2id é decisão pendente (dependência nativa × bundle serverless) —
 * ver docs/security/admin-auth-review.md §3.
 */
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 };

export interface RegisterInput {
  name: string;
  email: string;
  phoneDdi: string;
  phoneNumber: string;
  wallet: string;
  password: string;
  /** CPF (11 dígitos) ou CNPJ (14) do titular — validado pelos dígitos verificadores. */
  cpfCnpj: string;
  /** true quando o cadastro já confirmou o código enviado ao e-mail. */
  emailVerified?: boolean;
}

export interface UserDTO {
  id: string;
  name: string;
  email: string;
  phone: { ddi: string; number: string };
  wallet: string;
  walletNetwork: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  createdAt: string;
}

export interface SessionResult {
  token: string;
  expiresAt: string;
  user: UserDTO;
}

/** Login em 2 passos: a conta tem MFA ativo — troque o pendingToken + código em /auth/mfa/verify. */
export interface MfaPendingResult {
  mfaRequired: true;
  pendingToken: string;
  expiresAt: string;
}

export type LoginResult = SessionResult | MfaPendingResult;

export function toUserDTO(u: User): UserDTO {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: { ddi: u.phoneDdi, number: u.phoneNumber },
    wallet: u.walletAddress,
    walletNetwork: u.walletNetwork,
    emailVerified: u.emailVerified,
    phoneVerified: u.phoneVerified,
    createdAt: u.createdAt.toISOString(),
  };
}

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64!, 'base64');
  const actual = scryptSync(password, Buffer.from(saltB64!, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return timingSafeEqual(expected, actual);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly wallet: WalletService,
    private readonly logger: Logger,
    /** Contas administrativas têm sessão curta (prazo absoluto, sem renovação). */
    private readonly adminSessions: { emails: string[]; hours: number } = { emails: [], hours: 12 },
  ) {}

  private isAdminEmail(email: string): boolean {
    const e = email.trim().toLowerCase();
    return this.adminSessions.emails.some((a) => a.trim().toLowerCase() === e);
  }

  async register(input: RegisterInput): Promise<SessionResult> {
    const wallet = this.wallet.assertValid(input.wallet, 'wallet');
    const email = input.email.trim().toLowerCase();
    const phoneDdi = input.phoneDdi.replace(/\D/g, '');
    const phoneNumber = input.phoneNumber.replace(/\D/g, '');
    const phoneE164 = `+${phoneDdi}${phoneNumber}`;
    if (!/^\+[1-9]\d{7,14}$/.test(phoneE164)) {
      throw badRequest('PHONE_INVALID', 'Telefone inválido. Confira o DDI e o número.', [{ field: 'phoneNumber', message: 'Telefone inválido.' }]);
    }

    // CPF/CNPJ: dígitos verificadores (mesma regra do KYC) + um documento por conta.
    const doc = validateCpfCnpj(input.cpfCnpj);
    if (!doc) {
      throw badRequest('CPF_CNPJ_INVALID', 'CPF/CNPJ inválido. Confira os dígitos.', [{ field: 'cpfCnpj', message: 'CPF/CNPJ inválido.' }]);
    }
    await this.assertCpfCnpjAvailable(doc.digits);

    // Política de senha: bloqueia senhas comuns/derivadas do e-mail (mín/máx no zod da rota).
    assertPasswordAcceptable(input.password, email);

    try {
      const [row] = await this.db
        .insert(users)
        .values({
          name: input.name.trim().replace(/\s+/g, ' '),
          email,
          phoneDdi,
          phoneNumber,
          phoneE164,
          walletAddress: wallet.address,
          walletNetwork: wallet.network,
          passHash: hashPassword(input.password),
          cpfCnpj: doc.digits,
          emailVerified: input.emailVerified ?? false,
        })
        .returning();
      this.logger.info({ userId: row!.id }, 'Conta criada');
      return this.createSession(row!);
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if (e?.code === '23505' || e?.cause?.code === '23505') {
        throw conflict('EMAIL_IN_USE', 'Já existe uma conta com este e-mail. Faça login.', [
          { field: 'email', message: 'Já existe uma conta com este e-mail.' },
        ]);
      }
      throw err;
    }
  }

  /** Já existe conta com este e-mail? (pré-checagem do cadastro, antes de consumir o código). */
  async emailInUse(emailRaw: string): Promise<boolean> {
    const email = String(emailRaw || '').trim().toLowerCase();
    const [row] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    return Boolean(row);
  }

  /** Um documento por conta: rejeita CPF/CNPJ já cadastrado (recebe só dígitos). */
  async assertCpfCnpjAvailable(digits: string): Promise<void> {
    const [row] = await this.db.select({ id: users.id }).from(users).where(eq(users.cpfCnpj, digits)).limit(1);
    if (row) {
      throw conflict('CPF_CNPJ_IN_USE', 'Já existe uma conta com este CPF/CNPJ.', [
        { field: 'cpfCnpj', message: 'Já existe uma conta com este CPF/CNPJ.' },
      ]);
    }
  }

  async login(emailRaw: string, password: string): Promise<LoginResult> {
    const email = String(emailRaw || '').trim().toLowerCase();
    const [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    // Mensagem única para e-mail inexistente e senha errada (não revela qual dos dois).
    if (!user || !verifyPassword(String(password || ''), user.passHash)) {
      throw unauthorized('E-mail ou senha incorretos.');
    }

    // Conta com MFA confirmado → login em 2 passos: sessão PENDENTE curta, que não
    // passa em nenhuma rota autenticada; só /auth/mfa/verify a aceita e a rotaciona.
    const [mfa] = await this.db
      .select({ userId: mfaTotp.userId })
      .from(mfaTotp)
      .where(and(eq(mfaTotp.userId, user.id), isNotNull(mfaTotp.confirmedAt)))
      .limit(1);
    if (mfa) {
      const pending = await this.createSession(user, { pendingMfa: true });
      return { mfaRequired: true, pendingToken: pending.token, expiresAt: pending.expiresAt };
    }

    return this.createSession(user);
  }

  /** Reautenticação por senha (operações críticas: cadastrar/desativar MFA). */
  verifyUserPassword(user: User, password: string): boolean {
    return verifyPassword(String(password || ''), user.passHash);
  }

  /**
   * Redefine a senha de quem tem este e-mail e revoga TODAS as sessões ativas
   * (força novo login em todos os dispositivos). A posse do e-mail já deve ter
   * sido comprovada por código antes de chamar isto. Resposta sempre genérica:
   * se a conta não existe, o UPDATE não afeta linhas e nada é revelado.
   */
  async setPasswordByEmail(emailRaw: string, newPassword: string): Promise<void> {
    const email = String(emailRaw || '').trim().toLowerCase();
    assertPasswordAcceptable(newPassword, email);
    const [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) return; // não vaza existência da conta
    await this.db
      .update(users)
      .set({ passHash: hashPassword(newPassword), updatedAt: sql`now()` })
      .where(eq(users.id, user.id));
    await this.db.delete(authSessions).where(eq(authSessions.userId, user.id));
    this.logger.info({ userId: user.id }, 'Senha redefinida');
  }

  /** Valida o Bearer token e devolve o usuário; renova nada (TTL fixo). */
  async me(token: string): Promise<UserDTO> {
    const user = await this.userFromToken(token);
    return toUserDTO(user);
  }

  async logout(token: string): Promise<void> {
    await this.db.delete(authSessions).where(eq(authSessions.tokenHash, sha256(token)));
  }

  /** Revogação centralizada: encerra TODAS as sessões do usuário (todos os dispositivos). */
  async logoutAll(userId: string): Promise<number> {
    const deleted = await this.db.delete(authSessions).where(eq(authSessions.userId, userId)).returning({ tokenHash: authSessions.tokenHash });
    return deleted.length;
  }

  /** Sessão PLENA + usuário (sessões pendentes de MFA são rejeitadas aqui). */
  async sessionFromToken(token: string): Promise<{ user: User; session: typeof authSessions.$inferSelect }> {
    const row = await this.rowFromToken(token);
    // Sessão pendente de MFA não vale como autenticação em NENHUMA rota.
    if (row.session.pendingMfa) throw unauthorized('Sessão inválida. Faça login novamente.');
    return row;
  }

  async userFromToken(token: string): Promise<User> {
    return (await this.sessionFromToken(token)).user;
  }

  /** Sessão PENDENTE de MFA (passo 2 do login) — apenas /auth/mfa/verify usa. */
  async pendingFromToken(token: string): Promise<{ user: User; session: typeof authSessions.$inferSelect }> {
    const row = await this.rowFromToken(token);
    if (!row.session.pendingMfa) throw unauthorized('Sessão inválida. Faça login novamente.');
    return row;
  }

  /** Troca a sessão pendente por uma sessão plena ROTACIONADA (token novo, MFA verificado). */
  async promotePendingSession(pendingToken: string, user: User): Promise<SessionResult> {
    await this.db.delete(authSessions).where(eq(authSessions.tokenHash, sha256(pendingToken)));
    return this.createSession(user, { mfaVerified: true });
  }

  /** Marca a sessão atual como MFA-verificada (usado na confirmação do cadastro TOTP). */
  async markSessionMfaVerified(tokenHash: string): Promise<void> {
    await this.db.update(authSessions).set({ mfaVerified: true }).where(eq(authSessions.tokenHash, tokenHash));
  }

  /** Hash do token (p/ correlacionar a sessão sem nunca persistir o token em claro). */
  tokenHashOf(token: string): string {
    return sha256(token);
  }

  private async rowFromToken(token: string): Promise<{ user: User; session: typeof authSessions.$inferSelect }> {
    if (!token || token.length < 32) throw unauthorized('Sessão inválida. Faça login novamente.');
    const [row] = await this.db
      .select({ session: authSessions, user: users })
      .from(authSessions)
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(eq(authSessions.tokenHash, sha256(token)))
      .limit(1);
    if (!row) throw unauthorized('Sessão inválida. Faça login novamente.');
    if (row.session.expiresAt.getTime() < Date.now()) {
      await this.db.delete(authSessions).where(eq(authSessions.tokenHash, row.session.tokenHash));
      throw unauthorized('Sessão expirada. Faça login novamente.');
    }
    return row;
  }

  private async createSession(user: User, opts: { pendingMfa?: boolean; mfaVerified?: boolean } = {}): Promise<SessionResult> {
    const token = randomBytes(32).toString('base64url');
    const ttlMs = opts.pendingMfa
      ? PENDING_MFA_TTL_MINUTES * 60_000
      : this.isAdminEmail(user.email)
        ? this.adminSessions.hours * 60 * 60_000
        : SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.db.insert(authSessions).values({
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt,
      pendingMfa: opts.pendingMfa ?? false,
      mfaVerified: opts.mfaVerified ?? false,
    });
    // Limpeza oportunista de sessões vencidas do usuário.
    await this.db.delete(authSessions).where(sql`${authSessions.userId} = ${user.id} and ${authSessions.expiresAt} < now()`);
    return { token, expiresAt: expiresAt.toISOString(), user: toUserDTO(user) };
  }
}
