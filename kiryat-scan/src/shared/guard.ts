import type { Server } from 'node:http';

/**
 * Controles de acesso e telemetria de segurança comuns a todos os consoles/painéis.
 * Nada aqui guarda token, corpo de requisição ou cabeçalho: eventos têm campos fixos e curtos.
 */

/** Token de operador: ≥24 caracteres, ≥12 distintos e sem repetição trivial. Tokens são segredos de ALTA entropia (gerados), não senhas. */
export function tokenProblem(token: string): string | null {
  if (token.length < 24) return 'precisa de ao menos 24 caracteres';
  if (new Set(token).size < 12) return 'tem poucos caracteres distintos (use um token aleatório, ex.: 32 bytes em base64url)';
  if (/^(.{1,6})\1+.{0,5}$/s.test(token)) return 'tem padrão repetitivo';
  if (/^(token|senha|password|secret|admin|changeme|123456)/i.test(token) && new Set(token).size < 16) return 'parece uma senha previsível';
  return null;
}

export interface SecEvent { at: number; type: string; ip?: string; actor?: string; route?: string; status?: number; note?: string; count?: number }
const clip = (s: string | undefined, n: number): string | undefined => (s === undefined ? undefined : s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n));

export interface SecurityEventsOptions {
  now?: () => number; sink?: (e: SecEvent) => void;
  /** Rajada de falhas de autenticação (todos os IPs) numa janela: gera "anomaly.auth-failure-burst". Padrão 20 / 60 s. */
  authBurst?: { limit: number; windowMs: number };
  /** Rajada de erros 5xx. Padrão 10 / 60 s. */
  errorBurst?: { limit: number; windowMs: number };
}
/** Registro de eventos de segurança (auth negada, origem negada, 403, 429, 5xx) com detecção simples de anomalias. Em memória (últimos 500) + sink opcional. */
export class SecurityEvents {
  private readonly now: () => number; private readonly sink: ((e: SecEvent) => void) | undefined;
  private readonly ring: SecEvent[] = []; private readonly authT: { t: number; ip: string }[] = []; private readonly errT: number[] = [];
  private readonly ab: { limit: number; windowMs: number }; private readonly eb: { limit: number; windowMs: number };
  private lastAuthAnomaly = -Infinity; private lastErrAnomaly = -Infinity; readonly counts: Record<string, number> = {};
  constructor(o: SecurityEventsOptions = {}) { this.now = o.now ?? Date.now; this.sink = o.sink; this.ab = o.authBurst ?? { limit: 20, windowMs: 60_000 }; this.eb = o.errorBurst ?? { limit: 10, windowMs: 60_000 }; }
  private push(e: SecEvent): void {
    this.ring.push(e); if (this.ring.length > 500) this.ring.shift(); this.counts[e.type] = (this.counts[e.type] ?? 0) + 1;
    if (this.sink) { try { this.sink(e); } catch { /* a telemetria nunca derruba o serviço */ } }
  }
  emit(type: string, f: { ip?: string; actor?: string; route?: string; status?: number; note?: string; count?: number } = {}): void {
    const t = this.now(); const ip = clip(f.ip, 64), actor = clip(f.actor, 60), route = clip(f.route, 120), note = clip(f.note, 200);
    this.push({ at: t, type: clip(type, 60)!, ...(ip ? { ip } : {}), ...(actor ? { actor } : {}), ...(route ? { route } : {}), ...(f.status !== undefined ? { status: f.status } : {}), ...(note ? { note } : {}), ...(f.count !== undefined ? { count: f.count } : {}) });
    if (type === 'auth.fail') {
      this.authT.push({ t, ip: ip ?? '?' }); while (this.authT.length && this.authT[0]!.t < t - this.ab.windowMs) this.authT.shift(); if (this.authT.length > 5000) this.authT.shift();
      if (this.authT.length >= this.ab.limit && t - this.lastAuthAnomaly > this.ab.windowMs) { this.lastAuthAnomaly = t; this.push({ at: t, type: 'anomaly.auth-failure-burst', count: this.authT.length, note: `${new Set(this.authT.map((x) => x.ip)).size} IP(s) distintos na janela` }); }
    }
    if (f.status !== undefined && f.status >= 500) {
      this.errT.push(t); while (this.errT.length && this.errT[0]! < t - this.eb.windowMs) this.errT.shift();
      if (this.errT.length >= this.eb.limit && t - this.lastErrAnomaly > this.eb.windowMs) { this.lastErrAnomaly = t; this.push({ at: t, type: 'anomaly.error-burst', count: this.errT.length }); }
    }
  }
  recent(n = 100): SecEvent[] { return structuredClone(this.ring.slice(-n)); }
}

/** Bloqueio por IP após falhas repetidas, com memória LIMITADA (um atacante com muitos IPs não esgota a memória). */
export class AuthGuard {
  private readonly fails = new Map<string, { n: number; first: number; lockedUntil: number }>();
  private readonly now: () => number; private readonly max: number; private readonly cap: number; readonly events: SecurityEvents;
  constructor(o: { now?: () => number; maxFailures?: number; cap?: number; events?: SecurityEvents } = {}) { this.now = o.now ?? Date.now; this.max = o.maxFailures ?? 5; this.cap = o.cap ?? 10_000; this.events = o.events ?? new SecurityEvents({ now: this.now }); }
  locked(ip: string): boolean {
    const f = this.fails.get(ip); const t = this.now();
    if (f && f.lockedUntil > t) { this.events.emit('auth.locked', { ip, status: 429 }); return true; }
    return false;
  }
  ok(ip: string): void { this.fails.delete(ip); }
  fail(ip: string, route?: string): void {
    const t = this.now(); const f = this.fails.get(ip);
    const cur = !f || t - f.first > 300_000 ? { n: 0, first: t, lockedUntil: 0 } : f;
    cur.n++; if (cur.n >= this.max) { cur.lockedUntil = t + 300_000; this.events.emit('auth.lockout', { ip, ...(route ? { route } : {}), count: cur.n }); }
    this.fails.delete(ip); this.fails.set(ip, cur); // reinserir mantém a ordem por recência
    if (this.fails.size > this.cap) { for (const [k, v] of this.fails) { if (v.lockedUntil <= t && t - v.first > 300_000) this.fails.delete(k); if (this.fails.size <= this.cap) break; } while (this.fails.size > this.cap) this.fails.delete(this.fails.keys().next().value as string); }
    this.events.emit('auth.fail', { ip, ...(route ? { route } : {}), status: 401 });
  }
  size(): number { return this.fails.size; }
}

/** Limites de tempo e de cabeçalhos contra conexões lentas (slowloris) e cabeçalhos abusivos. */
export function hardenServer(srv: Server): Server {
  srv.headersTimeout = 15_000; srv.requestTimeout = 30_000; srv.keepAliveTimeout = 5_000; srv.maxHeadersCount = 60; srv.maxRequestsPerSocket = 1000;
  return srv;
}
