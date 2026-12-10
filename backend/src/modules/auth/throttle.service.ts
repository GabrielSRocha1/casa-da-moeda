import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { authThrottle } from '../../db/schema.js';
import { tooManyRequests } from '../../shared/errors.js';

/**
 * Trava progressiva de login persistida no banco — funciona entre instâncias
 * serverless (o express-rate-limit em memória é por instância e não protege).
 *
 * Política (documentada em docs/security/admin-auth-review.md):
 * - chave primária CONTA+ORIGEM: 5 falhas na janela de 15 min → trava progressiva
 *   (1, 2, 4, 8… min, teto de 15 min);
 * - chave global por CONTA: 30 falhas na janela (ataque distribuído) → trava de 15 min.
 *   O teto curto evita que terceiros bloqueiem uma conta permanentemente (sem DoS barato).
 * - sucesso zera os contadores; mensagens não revelam se a conta existe.
 * - as chaves são sha256 — nem e-mail nem IP ficam em claro na tabela.
 */
const WINDOW_MS = 15 * 60_000;
const PAIR_THRESHOLD = 5;
const GLOBAL_THRESHOLD = 30;
const MAX_LOCK_MS = 15 * 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class AuthThrottleService {
  constructor(
    private readonly db: Database,
    private readonly enabled: boolean,
  ) {}

  private keys(email: string, ip: string): { pair: string; global: string } {
    const e = email.trim().toLowerCase();
    return { pair: sha256(`${e}|${ip}`), global: sha256(e) };
  }

  /** Lança 429 genérico se a conta/origem estiver travada. Chamar ANTES de verificar a senha. */
  async assertAllowed(email: string, ip: string): Promise<void> {
    if (!this.enabled) return;
    const { pair, global } = this.keys(email, ip);
    const rows = await this.db.select().from(authThrottle).where(sql`${authThrottle.key} in (${pair}, ${global})`);
    const now = Date.now();
    for (const row of rows) {
      if (row.lockedUntil && row.lockedUntil.getTime() > now) {
        throw tooManyRequests('TOO_MANY_ATTEMPTS', 'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
      }
    }
  }

  /** Registra uma falha de login e aplica as travas progressivas. */
  async onFailure(email: string, ip: string): Promise<void> {
    if (!this.enabled) return;
    const { pair, global } = this.keys(email, ip);
    await this.bump(pair, PAIR_THRESHOLD);
    await this.bump(global, GLOBAL_THRESHOLD);
  }

  /** Sucesso zera os contadores (evita acúmulo de falhas antigas legítimas). */
  async onSuccess(email: string, ip: string): Promise<void> {
    if (!this.enabled) return;
    const { pair, global } = this.keys(email, ip);
    await this.db.delete(authThrottle).where(sql`${authThrottle.key} in (${pair}, ${global})`);
  }

  private async bump(key: string, threshold: number): Promise<void> {
    const [row] = await this.db.select().from(authThrottle).where(eq(authThrottle.key, key)).limit(1);
    const now = new Date();
    const windowExpired = !row || now.getTime() - row.windowStartedAt.getTime() > WINDOW_MS;
    const failures = windowExpired ? 1 : row.failures + 1;
    const over = failures - threshold; // 0 na primeira trava, cresce a cada falha seguinte
    const lockedUntil = over >= 0 ? new Date(now.getTime() + Math.min(2 ** over * 60_000, MAX_LOCK_MS)) : null;

    await this.db
      .insert(authThrottle)
      .values({ key, failures, windowStartedAt: windowExpired ? now : row!.windowStartedAt, lockedUntil, updatedAt: now })
      .onConflictDoUpdate({
        target: authThrottle.key,
        set: { failures, windowStartedAt: windowExpired ? now : row!.windowStartedAt, lockedUntil, updatedAt: now },
      });
  }
}
