import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { authThrottle } from '../../db/schema.js';
import { tooManyRequests } from '../../shared/errors.js';

/**
 * Bloqueio progressivo de login persistido no banco — funciona entre instâncias
 * serverless (o express-rate-limit em memória é por instância e não protege).
 *
 * Política (docs/08-SEGURANCA.md):
 * - chave CONTA+REDE DE ORIGEM (/24 em IPv4, /64 em IPv6): a cada 3 erros SEGUIDOS a
 *   origem é bloqueada — 2 h no primeiro ciclo, 9 h no segundo, 24 h do terceiro em diante.
 *   O ciclo fica em `failures` (erros acumulados desde o último acerto), no banco: apagar
 *   cookies, trocar de aparelho ou de IP dentro da mesma rede não zera nada. Tentativa
 *   durante o bloqueio é recusada antes de olhar a senha e não prorroga o bloqueio.
 * - chave global por CONTA (ataque distribuído, várias redes): 10 erros em 1 h → 15 min de
 *   bloqueio, renovado a cada novo erro. O teto curto impede que um terceiro tranque a
 *   conta de alguém por horas errando a senha de propósito.
 * - acerto zera contadores e ciclo; redefinir a senha pelo código do e-mail libera a conta.
 * - as chaves são sha256 — nem e-mail nem IP ficam em claro na tabela.
 */
export const LOGIN_MAX_ERRORS = 3;
export const LOGIN_LOCK_HOURS = [2, 9, 24] as const;
const GLOBAL_WINDOW_MS = 60 * 60_000;
const GLOBAL_THRESHOLD = 10;
const GLOBAL_LOCK_MS = 15 * 60_000;
/** Erros antigos deixam de contar para o ciclo depois deste prazo sem nova tentativa. */
const STALE_MS = 30 * 24 * 60 * 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Rede de quem tenta: /24 (IPv4) ou /64 (IPv6). Trocar de IP dentro dela não muda a chave. */
export function originNetwork(ip: string): string {
  const raw = ip.trim().toLowerCase().replace(/^::ffff:/, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(raw);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (raw.includes(':')) {
    const [head = '', tail = ''] = raw.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const full = raw.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
    return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  return raw || 'unknown';
}

export interface LockInfo {
  /** Ciclo de bloqueio aplicado (1 = 2 h, 2 = 9 h, 3 = 24 h). */
  stage: number;
  hours: number;
  lockedUntil: Date;
}

export class AuthThrottleService {
  constructor(
    private readonly db: Database,
    private readonly enabled: boolean,
  ) {}

  private keys(email: string, ip: string): { pair: string; global: string } {
    const e = email.trim().toLowerCase();
    return { pair: sha256(`${e}|${originNetwork(ip)}`), global: sha256(e) };
  }

  /** Lança 429 genérico se a conta/origem estiver bloqueada. Chamar ANTES de verificar a senha. */
  async assertAllowed(email: string, ip: string): Promise<void> {
    if (!this.enabled) return;
    const { pair, global } = this.keys(email, ip);
    const rows = await this.db.select().from(authThrottle).where(sql`${authThrottle.key} in (${pair}, ${global})`);
    const now = Date.now();
    for (const row of rows) {
      if (row.lockedUntil && row.lockedUntil.getTime() > now) {
        const retryAfterSeconds = Math.ceil((row.lockedUntil.getTime() - now) / 1000);
        throw tooManyRequests(
          'TOO_MANY_ATTEMPTS',
          'Acesso temporariamente bloqueado por excesso de tentativas. Tente mais tarde ou redefina a senha em "Esqueci minha senha".',
          { retryAfterSeconds },
        );
      }
    }
  }

  /**
   * Registra um erro de login. Devolve os dados do bloqueio quando ESTE erro fechou um
   * ciclo de 3 (para auditoria e aviso ao titular); null nos demais casos.
   */
  async onFailure(email: string, ip: string): Promise<LockInfo | null> {
    if (!this.enabled) return null;
    const { pair, global } = this.keys(email, ip);
    const lock = await this.bumpPair(pair);
    await this.bumpGlobal(global);
    return lock;
  }

  /** Acerto zera contadores e ciclo. */
  async onSuccess(email: string, ip: string): Promise<void> {
    if (!this.enabled) return;
    const { pair, global } = this.keys(email, ip);
    await this.db.delete(authThrottle).where(sql`${authThrottle.key} in (${pair}, ${global})`);
  }

  /** Redefinição de senha comprovada por e-mail libera a conta para quem redefiniu. */
  async release(email: string, ip: string): Promise<void> {
    await this.onSuccess(email, ip);
  }

  private async bumpPair(key: string): Promise<LockInfo | null> {
    const [row] = await this.db.select().from(authThrottle).where(eq(authThrottle.key, key)).limit(1);
    const now = new Date();
    const stale = !row || now.getTime() - row.updatedAt.getTime() > STALE_MS;
    const failures = stale ? 1 : row.failures + 1;
    let lock: LockInfo | null = null;
    if (failures % LOGIN_MAX_ERRORS === 0) {
      const stage = Math.min(failures / LOGIN_MAX_ERRORS, LOGIN_LOCK_HOURS.length);
      const hours = LOGIN_LOCK_HOURS[stage - 1]!;
      lock = { stage, hours, lockedUntil: new Date(now.getTime() + hours * 60 * 60_000) };
    }
    const values = { failures, windowStartedAt: stale ? now : row!.windowStartedAt, lockedUntil: lock?.lockedUntil ?? null, updatedAt: now };
    await this.db.insert(authThrottle).values({ key, ...values }).onConflictDoUpdate({ target: authThrottle.key, set: values });
    return lock;
  }

  private async bumpGlobal(key: string): Promise<void> {
    const [row] = await this.db.select().from(authThrottle).where(eq(authThrottle.key, key)).limit(1);
    const now = new Date();
    const windowExpired = !row || now.getTime() - row.windowStartedAt.getTime() > GLOBAL_WINDOW_MS;
    const failures = windowExpired ? 1 : row.failures + 1;
    const lockedUntil = failures >= GLOBAL_THRESHOLD ? new Date(now.getTime() + GLOBAL_LOCK_MS) : null;
    const values = { failures, windowStartedAt: windowExpired ? now : row!.windowStartedAt, lockedUntil, updatedAt: now };
    await this.db.insert(authThrottle).values({ key, ...values }).onConflictDoUpdate({ target: authThrottle.key, set: values });
  }
}
