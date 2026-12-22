import { ChainIntelError, isChainError } from '../model/errors.ts';
import { CircuitBreaker, MemoryQuotaStore, QuotaTracker, RateLimiter, realClock, type Clock, type QuotaStore } from '../providers/resilience.ts';
import type { ProviderInstanceConfig } from '../providers/types.ts';
import type { HttpRequest, HttpResponse, Transport } from '../transport/http.ts';

export type AdapterOutcome = 'ok' | 'cached' | 'retry' | 'rate_limited' | 'auth_invalid' | 'unavailable' | 'client_error' | 'invalid_json' | 'invalid_data' | 'circuit_open' | 'auth_locked' | 'quota_exhausted' | 'local_rate_limit';
/** Uma linha de log. Nunca contém chave, cabeçalho nem a query da URL: só o caminho. */
export interface AdapterLogEntry { at: string; provider: string; method: string; path: string; status: number | null; ms: number; attempt: number; outcome: AdapterOutcome }
export type AdapterHealth = 'unused' | 'ok' | 'degraded' | 'down' | 'auth_invalid' | 'rate_limited';

export interface ExternalAdapterOptions {
  id: string;
  name: string;
  transport: Transport;
  clock?: Clock;
  /** Chave do operador, enviada SÓ em cabeçalho. Ausente = API pública. */
  auth?: { header: string; value: string } | null;
  /** Cabeçalhos fixos sem segredo (ex.: x-chain). */
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Repetições controladas: só falha de rede, 5xx e 429 com espera curta. */
  retry?: { max: number; baseMs: number; maxMs: number };
  rateLimit?: ProviderInstanceConfig['rateLimit'];
  /** Orçamento do plano (ex.: créditos por mês). Esgotado, o adaptador para de chamar. */
  quota?: NonNullable<ProviderInstanceConfig['quota']> | null;
  quotaStore?: QuotaStore;
  /** Custo de uma chamada na unidade da cota (padrão 1). */
  cost?: (req: HttpRequest) => number;
  /** Limitador compartilhado (provedores que dividem um mesmo balde de requisições). */
  limiter?: RateLimiter;
  /** Validade do cache por caminho; sem retorno, vale `cacheTtlMs`. */
  cacheTtlFor?: (path: string) => number | undefined;
  /** Confere o formato mínimo do corpo 2xx. Falso = dado inválido: é contado, não entra no cache. */
  validate?: (path: string, json: unknown) => boolean;
  /** Validade do cache de respostas 2xx de GET. 0 desliga. */
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  breaker?: ProviderInstanceConfig['breaker'];
  /** Espera máxima aceita de um Retry-After; acima disso a chamada falha na hora. */
  maxRetryAfterMs?: number;
  /** Depois de uma chave recusada, o adaptador fica este tempo sem chamar (não insiste com chave inválida). */
  authLockMs?: number;
  log?: (e: AdapterLogEntry) => void;
  /** Sorteio do jitter (injetável nos testes). */
  random?: () => number;
}
export interface AdapterStatus {
  id: string; name: string; auth: 'none' | 'key-configured'; health: AdapterHealth; breaker: string;
  counters: Record<'requests' | 'ok' | 'cached' | 'retries' | 'rateLimited' | 'authErrors' | 'unavailable' | 'clientErrors' | 'invalidData', number>;
  lastOkAt: string | null;
  lastError: { at: string; outcome: AdapterOutcome; status: number | null } | null;
  limits: { requestsPerSecond: number; burst: number; timeoutMs: number; retries: number; cacheTtlMs: number };
  quota: ReturnType<QuotaTracker['snapshot']> | null;
  cacheEntries: number;
}

/**
 * Adaptador de um provedor externo: autenticação por cabeçalho, timeout, repetição controlada, limite de taxa, cota do
 * plano, cache, disjuntor e log. Implementa `Transport`, então cada fonte existente passa a falar com o seu provedor por aqui
 * sem mudar de código. Um adaptador por provedor: a falha de um não toca nos outros.
 * Resposta velha NUNCA é servida no lugar de uma falha — um preço antigo não pode aparecer como atual.
 */
export class ExternalAdapter implements Transport {
  readonly id: string;
  readonly name: string;
  private readonly o: Required<Pick<ExternalAdapterOptions, 'timeoutMs' | 'retry' | 'rateLimit' | 'cacheTtlMs' | 'maxCacheEntries' | 'breaker' | 'maxRetryAfterMs' | 'authLockMs'>>;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly auth: { header: string; value: string } | null;
  private readonly headers: Record<string, string>;
  private readonly limiter: RateLimiter;
  private readonly quota: QuotaTracker | null;
  private readonly breaker: CircuitBreaker;
  private readonly cost: (req: HttpRequest) => number;
  private readonly ttlFor: (path: string) => number;
  private readonly validate: (path: string, json: unknown) => boolean;
  private readonly sink: ((e: AdapterLogEntry) => void) | undefined;
  private readonly random: () => number;
  private readonly cache = new Map<string, { at: number; res: HttpResponse }>();
  private readonly ring: AdapterLogEntry[] = [];
  private readonly c: AdapterStatus['counters'] = { requests: 0, ok: 0, cached: 0, retries: 0, rateLimited: 0, authErrors: 0, unavailable: 0, clientErrors: 0, invalidData: 0 };
  private lastOkAt: number | null = null;
  private lastError: AdapterStatus['lastError'] = null;
  private authLockedUntil = 0;
  private lastOutcome: AdapterOutcome | null = null;

  constructor(o: ExternalAdapterOptions) {
    if (o.auth && (!o.auth.value || /\s/.test(o.auth.value))) throw new Error(`${o.id}: chave de API vazia ou com espaços`);
    this.id = o.id; this.name = o.name; this.transport = o.transport; this.clock = o.clock ?? realClock;
    this.auth = o.auth ?? null; this.headers = o.headers ?? {};
    this.o = {
      timeoutMs: o.timeoutMs ?? 10_000, retry: o.retry ?? { max: 2, baseMs: 400, maxMs: 4_000 }, rateLimit: o.rateLimit ?? { requestsPerSecond: 1, burst: 2, maxWaitMs: 15_000 },
      cacheTtlMs: o.cacheTtlMs ?? 10_000, maxCacheEntries: o.maxCacheEntries ?? 500, breaker: o.breaker ?? { failureThreshold: 5, windowMs: 60_000, openMs: 30_000, halfOpenProbes: 1 },
      maxRetryAfterMs: o.maxRetryAfterMs ?? 5_000, authLockMs: o.authLockMs ?? 10 * 60_000,
    };
    this.limiter = o.limiter ?? new RateLimiter(this.o.rateLimit, this.clock);
    this.ttlFor = (p) => o.cacheTtlFor?.(p) ?? this.o.cacheTtlMs;
    this.validate = o.validate ?? (() => true);
    this.quota = o.quota ? new QuotaTracker(o.id, o.quota, o.quotaStore ?? new MemoryQuotaStore(), this.clock) : null;
    this.breaker = new CircuitBreaker(this.o.breaker, this.clock);
    this.cost = o.cost ?? (() => 1);
    this.sink = o.log; this.random = o.random ?? Math.random;
  }

  private note(req: HttpRequest, path: string, status: number | null, started: number, attempt: number, outcome: AdapterOutcome): void {
    const e: AdapterLogEntry = { at: new Date(this.clock.now()).toISOString(), provider: this.id, method: req.method, path, status, ms: Math.max(0, this.clock.now() - started), attempt, outcome };
    this.ring.push(e); if (this.ring.length > 200) this.ring.shift();
    this.lastOutcome = outcome;
    if (outcome !== 'ok' && outcome !== 'cached' && outcome !== 'retry') this.lastError = { at: e.at, outcome, status };
    try { this.sink?.(e); } catch { /* o log nunca derruba a chamada */ }
  }
  /** A resposta veio, mas o conteúdo não tem o formato esperado (quem valida é a fonte que usa o adaptador). */
  noteInvalidData(path = '(validation)'): void {
    this.c.invalidData++;
    this.note({ method: 'GET', url: '', headers: {}, timeoutMs: 0, maxBytes: 0 }, path, 200, this.clock.now(), 1, 'invalid_data');
  }

  async send(req: HttpRequest): Promise<HttpResponse> {
    const u = new URL(req.url);
    const path = u.pathname;
    const started = this.clock.now();
    const key = `${req.method} ${req.url}`;
    const ttl = this.ttlFor(path);
    const cacheable = req.method === 'GET' && ttl > 0;
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit && started - hit.at < ttl) { this.c.cached++; this.note(req, path, hit.res.status, started, 0, 'cached'); return hit.res; }
      if (hit) this.cache.delete(key);
    }
    if (this.authLockedUntil > started) { this.note(req, path, null, started, 0, 'auth_locked'); throw new ChainIntelError('upstream_error', `${this.name} rejected the API key; not calling again for now`, { retriable: false, details: { provider: this.id, reason: 'auth_invalid' } }); }
    if (!this.breaker.allow()) { this.note(req, path, null, started, 0, 'circuit_open'); throw new ChainIntelError('upstream_unavailable', `${this.name} is temporarily disabled after repeated failures`, { retriable: true, details: { provider: this.id, retryInMs: this.breaker.retryInMs() } }); }

    for (let attempt = 1; ; attempt++) {
      const last = attempt > this.o.retry.max;
      if (this.quota) { const q = this.quota.reserve(this.cost(req)); if (!q.ok) { this.note(req, path, null, started, attempt, 'quota_exhausted'); throw new ChainIntelError('rate_limited', `${this.name}: plan budget exhausted (${q.reason})`, { retriable: false, details: { provider: this.id, reason: 'quota_exhausted' } }); } }
      try { await this.limiter.acquire(); } catch (e) { this.quota?.adjust(-this.cost(req)); this.note(req, path, null, started, attempt, 'local_rate_limit'); throw e; }
      this.c.requests++;
      let res: HttpResponse;
      try {
        res = await this.transport.send({ ...req, headers: { ...req.headers, ...this.headers, ...(this.auth ? { [this.auth.header]: this.auth.value } : {}) }, timeoutMs: Math.min(req.timeoutMs, this.o.timeoutMs) });
      } catch (e) {
        if (!isChainError(e)) throw e;
        this.c.unavailable++; this.breaker.failure();
        if (last || !e.retriable) { this.note(req, path, null, started, attempt, 'unavailable'); throw e; }
        this.c.retries++; this.note(req, path, null, started, attempt, 'retry');
        await this.backoff(attempt);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        // chave inválida/sem permissão: não repete e não insiste; o chamador recebe a resposta e os outros provedores seguem
        this.c.authErrors++; this.authLockedUntil = this.clock.now() + this.o.authLockMs;
        this.note(req, path, res.status, started, attempt, 'auth_invalid');
        return res;
      }
      if (res.status === 429) {
        this.c.rateLimited++;
        const ra = Number(res.headers['retry-after']);
        const wait = Number.isFinite(ra) && ra >= 0 ? ra * 1000 : this.delay(attempt);
        if (last || wait > this.o.maxRetryAfterMs) { this.note(req, path, 429, started, attempt, 'rate_limited'); return res; }
        this.c.retries++; this.note(req, path, 429, started, attempt, 'retry');
        await this.clock.sleep(wait);
        continue;
      }
      if (res.status >= 500) {
        this.c.unavailable++; this.breaker.failure();
        if (last) { this.note(req, path, res.status, started, attempt, 'unavailable'); return res; }
        this.c.retries++; this.note(req, path, res.status, started, attempt, 'retry');
        await this.backoff(attempt);
        continue;
      }
      this.breaker.success();
      if (res.status >= 400) { this.c.clientErrors++; this.note(req, path, res.status, started, attempt, 'client_error'); return res; }
      let json = true;
      try { json = this.validate(path, JSON.parse(res.body)); } catch { json = false; }
      if (!json) { this.c.invalidData++; this.note(req, path, res.status, started, attempt, 'invalid_json'); return res; }
      this.c.ok++; this.lastOkAt = this.clock.now();
      if (cacheable) { if (this.cache.size >= this.o.maxCacheEntries) this.cache.delete(this.cache.keys().next().value as string); this.cache.set(key, { at: this.clock.now(), res }); }
      this.note(req, path, res.status, started, attempt, 'ok');
      return res;
    }
  }
  private delay(attempt: number): number { return Math.min(this.o.retry.maxMs, this.o.retry.baseMs * 2 ** (attempt - 1)) * (0.5 + this.random() / 2); }
  private backoff(attempt: number): Promise<void> { return this.clock.sleep(Math.ceil(this.delay(attempt))); }

  status(): AdapterStatus {
    const now = this.clock.now();
    const br = this.breaker.state();
    const health: AdapterHealth = this.authLockedUntil > now ? 'auth_invalid' : br === 'open' ? 'down'
      : this.lastOutcome === null ? 'unused' : this.lastOutcome === 'rate_limited' || this.lastOutcome === 'quota_exhausted' || this.lastOutcome === 'local_rate_limit' ? 'rate_limited'
        : this.lastOutcome === 'ok' || this.lastOutcome === 'cached' || this.lastOutcome === 'client_error' ? 'ok' : 'degraded';
    return {
      id: this.id, name: this.name, auth: this.auth ? 'key-configured' : 'none', health, breaker: br, counters: { ...this.c },
      lastOkAt: this.lastOkAt === null ? null : new Date(this.lastOkAt).toISOString(), lastError: this.lastError,
      limits: { requestsPerSecond: this.o.rateLimit.requestsPerSecond, burst: this.o.rateLimit.burst, timeoutMs: this.o.timeoutMs, retries: this.o.retry.max, cacheTtlMs: this.o.cacheTtlMs },
      quota: this.quota?.snapshot() ?? null, cacheEntries: this.cache.size,
    };
  }
  recentLog(limit = 50): AdapterLogEntry[] { return this.ring.slice(-limit).reverse(); }
}
