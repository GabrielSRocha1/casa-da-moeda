import { ChainIntelError, isChainError } from '../model/errors.ts';
import type { ProviderInstanceConfig } from './types.ts';

export interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Balde de fichas: `requestsPerSecond` com rajada `burst`. Espera até `maxWaitMs`; acima disso recusa (rate_limited local). */
export class RateLimiter {
  private tokens: number;
  private last: number;
  private readonly rps: number;
  private readonly burst: number;
  private readonly maxWaitMs: number;
  private readonly clock: Clock;
  constructor(cfg: ProviderInstanceConfig['rateLimit'], clock: Clock) {
    this.rps = Math.max(0.001, cfg.requestsPerSecond);
    this.burst = Math.max(1, cfg.burst);
    this.maxWaitMs = cfg.maxWaitMs;
    this.clock = clock;
    this.tokens = this.burst;
    this.last = clock.now();
  }
  private refill(): void {
    const t = this.clock.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rps);
    this.last = t;
  }
  async acquire(): Promise<void> {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }
    const waitMs = Math.ceil(((1 - this.tokens) / this.rps) * 1000);
    if (waitMs > this.maxWaitMs) throw new ChainIntelError('rate_limited', 'local rate limit reached', { retriable: true, details: { waitMs } });
    this.tokens -= 1; // reserva a ficha (saldo negativo = fila)
    await this.clock.sleep(waitMs);
  }
}

export interface QuotaState {
  periodKey: string;
  used: number;
}
export interface QuotaStore {
  load(providerId: string): QuotaState | null;
  save(providerId: string, s: QuotaState): void;
}
export class MemoryQuotaStore implements QuotaStore {
  private readonly m = new Map<string, QuotaState>();
  load(id: string): QuotaState | null {
    return this.m.get(id) ?? null;
  }
  save(id: string, s: QuotaState): void {
    this.m.set(id, { ...s });
  }
}

export type QuotaDecision = { ok: true; warn: string | null } | { ok: false; reason: string };
/** Controle de quota por período UTC. Reserva antes de chamar; devolve a diferença se o custo real for menor. */
export class QuotaTracker {
  private state: QuotaState;
  private readonly cfg: NonNullable<ProviderInstanceConfig['quota']>;
  private readonly id: string;
  private readonly store: QuotaStore;
  private readonly clock: Clock;
  constructor(id: string, cfg: NonNullable<ProviderInstanceConfig['quota']>, store: QuotaStore, clock: Clock) {
    this.id = id;
    this.cfg = cfg;
    this.store = store;
    this.clock = clock;
    this.state = store.load(id) ?? { periodKey: this.key(), used: 0 };
  }
  private key(): string {
    const d = new Date(this.clock.now());
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    return this.cfg.period === 'month' ? `${y}-${m}` : `${y}-${m}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  private roll(): void {
    const k = this.key();
    if (k !== this.state.periodKey) this.state = { periodKey: k, used: 0 };
  }
  reserve(cost: number): QuotaDecision {
    this.roll();
    if (this.state.used + cost > this.cfg.limit) return { ok: false, reason: `quota exhausted (${this.state.used}/${this.cfg.limit} ${this.cfg.unit} this ${this.cfg.period})` };
    this.state.used += cost;
    this.store.save(this.id, this.state);
    const pct = (this.state.used / this.cfg.limit) * 100;
    return { ok: true, warn: pct >= this.cfg.softPct ? `quota at ${pct.toFixed(0)}% of ${this.cfg.limit} ${this.cfg.unit}/${this.cfg.period}` : null };
  }
  /** Ajusta o consumo quando o custo real difere do reservado (ou devolve a reserva se a chamada não foi cobrada). */
  adjust(delta: number): void {
    this.roll();
    this.state.used = Math.max(0, this.state.used + delta);
    this.store.save(this.id, this.state);
  }
  snapshot(): { unit: string; period: string; periodKey: string; used: number; limit: number; pct: number } {
    this.roll();
    return { unit: this.cfg.unit, period: this.cfg.period, periodKey: this.state.periodKey, used: this.state.used, limit: this.cfg.limit, pct: Math.round((this.state.used / this.cfg.limit) * 1000) / 10 };
  }
}

export type BreakerState = 'closed' | 'open' | 'half-open';
/** Disjuntor: abre após N falhas na janela; depois de `openMs` admite poucas sondagens (half-open). */
export class CircuitBreaker {
  private st: BreakerState = 'closed';
  private failures: number[] = [];
  private openedAt = 0;
  private probes = 0;
  private readonly cfg: ProviderInstanceConfig['breaker'];
  private readonly clock: Clock;
  constructor(cfg: ProviderInstanceConfig['breaker'], clock: Clock) {
    this.cfg = cfg;
    this.clock = clock;
  }
  state(): BreakerState {
    if (this.st === 'open' && this.clock.now() - this.openedAt >= this.cfg.openMs) {
      this.st = 'half-open';
      this.probes = 0;
    }
    return this.st;
  }
  /** Pode tentar agora? Em half-open, só `halfOpenProbes` sondagens simultâneas. */
  allow(): boolean {
    const s = this.state();
    if (s === 'closed') return true;
    if (s === 'open') return false;
    if (this.probes >= this.cfg.halfOpenProbes) return false;
    this.probes++;
    return true;
  }
  success(): void {
    this.st = 'closed';
    this.failures = [];
    this.probes = 0;
  }
  failure(): void {
    const t = this.clock.now();
    if (this.state() === 'half-open') {
      this.trip(t);
      return;
    }
    this.failures = this.failures.filter((x) => t - x < this.cfg.windowMs);
    this.failures.push(t);
    if (this.failures.length >= this.cfg.failureThreshold) this.trip(t);
  }
  private trip(t: number): void {
    this.st = 'open';
    this.openedAt = t;
    this.failures = [];
  }
  reset(): void {
    this.success();
  }
  retryInMs(): number {
    return this.state() === 'open' ? Math.max(0, this.cfg.openMs - (this.clock.now() - this.openedAt)) : 0;
  }
}

/** Erros que indicam problema do FORNECEDOR (contam para o disjuntor e justificam retry/fallback). */
export function isProviderFault(e: unknown): boolean {
  if (!isChainError(e)) return true;
  return ['upstream_unavailable', 'upstream_error', 'rate_limited', 'timeout', 'data_inconsistent', 'network_mismatch'].includes(e.code);
}
/** Vale tentar a MESMA chamada de novo no mesmo fornecedor? */
export const isRetriable = (e: unknown): boolean => isChainError(e) && e.retriable && e.code !== 'data_inconsistent';

export interface RetryOptions {
  max: number;
  baseMs: number;
  maxMs: number;
  timeoutMs: number;
  clock: Clock;
  /** [0,1) — injetável nos testes. */
  random?: () => number;
  onAttempt?: (n: number) => void;
}
/** Timeout por tentativa + retry com backoff exponencial e jitter completo. Só repete erros retentáveis. */
export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions): Promise<{ value: T; attempts: number }> {
  const rnd = o.random ?? Math.random;
  let attempt = 0;
  for (;;) {
    attempt++;
    o.onAttempt?.(attempt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        fn(),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new ChainIntelError('timeout', `provider call exceeded ${o.timeoutMs}ms`, { retriable: true })), o.timeoutMs);
        }),
      ]);
      return { value, attempts: attempt };
    } catch (e) {
      if (attempt > o.max || !isRetriable(e)) {
        if (isChainError(e)) (e as { details: Record<string, unknown> | undefined }).details = { ...(e.details ?? {}), attempts: attempt };
        throw e;
      }
      const cap = Math.min(o.maxMs, o.baseMs * 2 ** (attempt - 1));
      await o.clock.sleep(Math.floor(rnd() * cap));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
