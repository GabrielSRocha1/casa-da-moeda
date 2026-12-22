import { ChainIntelError, isChainError } from '../model/errors.ts';
import { redactUrl, type Transport } from '../transport/http.ts';
import { parseJsonLossless } from '../util/json.ts';
import { RpcError } from '../transport/http.ts';
import { realClock, type Clock } from '../providers/resilience.ts';
import type { EndpointHealth, EndpointState } from './types.ts';

export interface RpcEndpointConfig {
  id: string;
  url: string;
  role?: 'primary' | 'secondary' | 'archive';
  enabled?: boolean;
  headers?: Record<string, string>;
}
export interface RpcManagerOptions {
  endpoints: RpcEndpointConfig[];
  transport: Transport;
  clock?: Clock;
  timeoutMs?: number;
  maxBytes?: number;
  /** Alturas de atraso em relação ao melhor nó a partir das quais um nó é "lagging". */
  lagTolerance?: number;
  /** Falhas seguidas para marcar "down". */
  failThreshold?: number;
  /** Quanto tempo um nó "down" fica fora antes de nova tentativa (meia-abertura). */
  cooldownMs?: number;
  /** Como medir a altura de um nó (para detectar atraso). */
  heightProbe?: { method: string; params?: unknown[] };
}
interface Ep {
  cfg: Required<Pick<RpcEndpointConfig, 'id' | 'url'>> & { role: 'primary' | 'secondary' | 'archive'; enabled: boolean; headers: Record<string, string> };
  fails: number;
  downUntil: number;
  ewma: number | null;
  recent: boolean[];
  height: number | null;
  lastOk: number | null;
  lastErr: string | null;
}
const ROLE_RANK = { primary: 0, secondary: 1, archive: 2 } as const;
/** Códigos JSON-RPC que indicam problema do NÓ (não da consulta): vale tentar outro endpoint. */
const NODE_FAULT_CODES = new Set([-32005, -32015, -32016, -32603]);

/**
 * Conjunto de endpoints RPC com saúde, atraso, failover e redundância. Erros de aplicação (consulta inválida)
 * voltam ao chamador; falhas do nó (rede, 5xx, 429, timeout, atrasado, "node unhealthy") levam ao próximo.
 */
export class RpcManager {
  private readonly eps = new Map<string, Ep>();
  private readonly o: Required<Omit<RpcManagerOptions, 'endpoints' | 'heightProbe'>> & { heightProbe: { method: string; params: unknown[] } };
  private id = 0;
  constructor(o: RpcManagerOptions) {
    this.o = { transport: o.transport, clock: o.clock ?? realClock, timeoutMs: o.timeoutMs ?? 15_000, maxBytes: o.maxBytes ?? 64 * 1024 * 1024, lagTolerance: o.lagTolerance ?? 50, failThreshold: o.failThreshold ?? 3, cooldownMs: o.cooldownMs ?? 30_000, heightProbe: { method: o.heightProbe?.method ?? 'getSlot', params: o.heightProbe?.params ?? [{ commitment: 'confirmed' }] } };
    for (const e of o.endpoints) this.add(e);
  }
  add(c: RpcEndpointConfig): void {
    if (this.eps.has(c.id)) throw new ChainIntelError('invalid_input', `endpoint ${c.id} already exists`);
    const u = new URL(c.url);
    if (u.username || u.password) throw new ChainIntelError('invalid_input', 'credentials in the URL are not allowed; use headers');
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) throw new ChainIntelError('invalid_input', 'endpoint must be https (http only for localhost)');
    this.eps.set(c.id, { cfg: { id: c.id, url: c.url, role: c.role ?? 'primary', enabled: c.enabled ?? true, headers: c.headers ?? {} }, fails: 0, downUntil: 0, ewma: null, recent: [], height: null, lastOk: null, lastErr: null });
  }
  remove(id: string): boolean { return this.eps.delete(id); }
  setEnabled(id: string, enabled: boolean): void {
    const e = this.eps.get(id);
    if (!e) throw new ChainIntelError('not_found', `endpoint ${id} not found`);
    e.cfg.enabled = enabled;
  }
  private bestHeight(): number | null {
    let b: number | null = null;
    for (const e of this.eps.values()) if (e.cfg.enabled && e.height !== null && (b === null || e.height > b)) b = e.height;
    return b;
  }
  private stateOf(e: Ep): EndpointState {
    const now = this.o.clock.now();
    if (!e.cfg.enabled) return 'disabled';
    if (e.downUntil > now) return 'down';
    const best = this.bestHeight();
    if (best !== null && e.height !== null && best - e.height > this.o.lagTolerance) return 'lagging';
    const rate = e.recent.length ? e.recent.filter(Boolean).length / e.recent.length : 1;
    if (e.fails > 0 || rate < 0.8) return 'degraded';
    return 'healthy';
  }
  health(): EndpointHealth[] {
    const best = this.bestHeight();
    return [...this.eps.values()].map((e): EndpointHealth => ({
      id: e.cfg.id, origin: redactUrl(e.cfg.url), role: e.cfg.role, enabled: e.cfg.enabled, state: this.stateOf(e), height: e.height,
      lagSlots: best !== null && e.height !== null ? best - e.height : null, latencyMs: e.ewma === null ? null : Math.round(e.ewma),
      successRatePct: e.recent.length ? Math.round((e.recent.filter(Boolean).length / e.recent.length) * 1000) / 10 : null,
      consecutiveFailures: e.fails, lastOkAt: e.lastOk === null ? null : new Date(e.lastOk).toISOString(), lastError: e.lastErr,
      downUntil: e.downUntil > this.o.clock.now() ? new Date(e.downUntil).toISOString() : null,
    }));
  }
  /** Ordem de preferência: saudáveis primeiro, depois degradados, atrasados, "down" por último (meia-abertura); dentro disso, papel e latência. */
  private order(opts: { archiveOnly?: boolean; exclude?: Set<string> } = {}): Ep[] {
    const rank: Record<EndpointState, number> = { healthy: 0, degraded: 1, lagging: 2, down: 3, disabled: 9 };
    const now = this.o.clock.now();
    return [...this.eps.values()]
      .filter((e) => e.cfg.enabled && !opts.exclude?.has(e.cfg.id) && (!opts.archiveOnly || e.cfg.role === 'archive'))
      // "down" só entra se o resfriamento já terminou (sondagem) ou se não há mais nada
      .map((e) => ({ e, st: this.stateOf(e), cooled: e.downUntil <= now }))
      .sort((a, b) => rank[a.st] - rank[b.st] || ROLE_RANK[a.e.cfg.role] - ROLE_RANK[b.e.cfg.role] || (a.e.ewma ?? 0) - (b.e.ewma ?? 0))
      .map((x) => x.e);
  }
  private note(e: Ep, ok: boolean, latency: number | null, err?: string): void {
    e.recent.push(ok);
    if (e.recent.length > 50) e.recent.shift();
    if (ok) {
      e.fails = 0;
      e.downUntil = 0;
      e.lastOk = this.o.clock.now();
      if (latency !== null) e.ewma = e.ewma === null ? latency : e.ewma * 0.8 + latency * 0.2;
    } else {
      e.fails++;
      e.lastErr = (err ?? 'error').slice(0, 200);
      if (e.fails >= this.o.failThreshold) e.downUntil = this.o.clock.now() + this.o.cooldownMs;
    }
  }
  /** Uma chamada num endpoint específico. Lança RpcError (aplicação) ou ChainIntelError (nó/rede). */
  private async one<T>(e: Ep, method: string, params: unknown[]): Promise<{ result: T; latency: number }> {
    const t0 = this.o.clock.now();
    let res;
    try {
      res = await this.o.transport.send({ method: 'POST', url: e.cfg.url, headers: { accept: 'application/json', 'content-type': 'application/json', ...e.cfg.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }), timeoutMs: this.o.timeoutMs, maxBytes: this.o.maxBytes });
    } catch (err) {
      throw new ChainIntelError('upstream_unavailable', `endpoint ${e.cfg.id} unreachable: ${isChainError(err) ? err.message : 'network error'}`, { retriable: true });
    }
    const latency = this.o.clock.now() - t0;
    if (res.status === 429) throw new ChainIntelError('rate_limited', `endpoint ${e.cfg.id} rate limited`, { retriable: true });
    if (res.status >= 500) throw new ChainIntelError('upstream_unavailable', `endpoint ${e.cfg.id} returned HTTP ${res.status}`, { retriable: true });
    let j: any;
    try { j = parseJsonLossless(res.body); } catch { throw new ChainIntelError('upstream_error', `endpoint ${e.cfg.id} returned invalid JSON`, { retriable: true }); }
    if (j && j.error) {
      const code = Number(j.error.code);
      throw new RpcError(String(j.error.message ?? 'rpc error').slice(0, 300), Number.isFinite(code) ? code : null);
    }
    if (res.status >= 400 || !j || !('result' in j)) throw new ChainIntelError('upstream_error', `endpoint ${e.cfg.id} returned an unexpected response (${res.status})`, { retriable: true });
    return { result: j.result as T, latency };
  }
  /**
   * Chamada com failover. `appFailover`: códigos de erro de aplicação que, para esta consulta, indicam "este nó não tem o dado"
   * (ex.: bloco ainda indisponível num nó atrasado) e justificam tentar outro; se todos disserem o mesmo, o último erro volta.
   */
  async call<T = unknown>(method: string, params: unknown[] = [], o: { appFailover?: number[]; archiveOnly?: boolean; exclude?: Set<string> } = {}): Promise<{ result: T; endpointId: string }> {
    const list = this.order(o);
    if (list.length === 0) throw new ChainIntelError('upstream_unavailable', 'no enabled RPC endpoint', { retriable: true });
    let last: unknown = null;
    const tried: string[] = [];
    for (const e of list) {
      if (e.downUntil > this.o.clock.now() && list.some((x) => x !== e && x.downUntil <= this.o.clock.now())) continue;
      tried.push(e.cfg.id);
      try {
        const { result, latency } = await this.one<T>(e, method, params);
        this.note(e, true, latency);
        return { result, endpointId: e.cfg.id };
      } catch (err) {
        last = err;
        if (err instanceof RpcError) {
          if (err.rpcCode !== null && NODE_FAULT_CODES.has(err.rpcCode)) { this.note(e, false, null, err.message); continue; }
          if (err.rpcCode !== null && o.appFailover?.includes(err.rpcCode)) { this.note(e, true, null); continue; }
          this.note(e, true, null);
          throw err; // consulta inválida: outro nó diria o mesmo
        }
        this.note(e, false, null, isChainError(err) ? err.message : 'error');
      }
    }
    if (last instanceof RpcError) throw last;
    throw new ChainIntelError('upstream_unavailable', 'all RPC endpoints failed', { retriable: true, details: { tried } });
  }
  /** Atualiza altura/saúde de todos os nós (inclusive os "down" cujo resfriamento terminou). */
  async probe(): Promise<EndpointHealth[]> {
    await Promise.all([...this.eps.values()].filter((e) => e.cfg.enabled && e.downUntil <= this.o.clock.now()).map(async (e) => {
      try {
        const { result, latency } = await this.one<unknown>(e, this.o.heightProbe.method, this.o.heightProbe.params);
        const h = typeof result === 'number' ? result : Number(String((result as { toString(): string }).toString()));
        e.height = Number.isFinite(h) ? h : e.height;
        this.note(e, true, latency);
      } catch (err) {
        this.note(e, false, null, err instanceof Error ? err.message : 'error');
      }
    }));
    return this.health();
  }
  /** Mesma consulta em `n` endpoints distintos; devolve as respostas projetadas por `key` e se concordam. */
  async quorum<T>(method: string, params: unknown[], n: number, key: (r: T) => string): Promise<{ agreed: boolean; answers: { endpointId: string; key: string }[]; result: T }> {
    const answers: { endpointId: string; key: string }[] = [];
    let first: T | undefined;
    const used = new Set<string>();
    for (let i = 0; i < n; i++) {
      try {
        const r = await this.call<T>(method, params, { exclude: used });
        used.add(r.endpointId);
        if (first === undefined) first = r.result;
        answers.push({ endpointId: r.endpointId, key: key(r.result) });
      } catch (e) {
        if (answers.length === 0) throw e;
        break;
      }
    }
    return { agreed: answers.length >= 2 && answers.every((a) => a.key === answers[0]!.key), answers, result: first as T };
  }
}
