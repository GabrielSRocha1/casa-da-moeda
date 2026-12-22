import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { gdApiKeys, gdWebhookDeliveries, gdWebhooks } from '../../db/globaldata-schema.js';
import type { Logger } from '../../shared/logger.js';
import { decryptSecret, encryptSecret } from '../auth/totp.js';
import { percent, units } from './core.js';
import type { Observation, TokenChange } from './service.js';

// ───────────────────────── chaves de parceiro ─────────────────────────
export const SCOPES = ['read', 'webhooks'] as const;
export type Scope = (typeof SCOPES)[number];
export interface PartnerKey { id: string; partner: string; scopes: Scope[]; limitPerMinute: number }
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Chaves por parceiro. A chave aparece em claro UMA vez (na criação); no banco fica só o SHA-256. */
export class PartnerKeys {
  constructor(private readonly db: Database) {}
  async create(input: { partner: string; scopes: Scope[]; limitPerMinute?: number }): Promise<{ id: string; key: string }> {
    const key = `kgd_${randomBytes(32).toString('base64url')}`;
    const [row] = await this.db.insert(gdApiKeys).values({ partner: input.partner.slice(0, 80), keyHash: sha256(key), keyPrefix: key.slice(0, 10), scopes: input.scopes.join(' '), limitPerMinute: input.limitPerMinute ?? 600 }).returning();
    return { id: row!.id, key };
  }
  async revoke(id: string): Promise<boolean> {
    const rows = await this.db.update(gdApiKeys).set({ revokedAt: new Date() }).where(and(eq(gdApiKeys.id, id), isNull(gdApiKeys.revokedAt))).returning();
    return rows.length > 0;
  }
  async list(): Promise<{ id: string; partner: string; keyPrefix: string; scopes: string; limitPerMinute: number; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null }[]> {
    const rows = await this.db.select().from(gdApiKeys).orderBy(asc(gdApiKeys.createdAt));
    return rows.map(({ keyHash: _h, ...r }) => r);
  }
  /** null = chave desconhecida ou revogada (a resposta não distingue os dois casos). */
  async verify(key: string): Promise<PartnerKey | null> {
    if (!/^kgd_[A-Za-z0-9_-]{43}$/.test(key)) return null;
    const [row] = await this.db.select().from(gdApiKeys).where(eq(gdApiKeys.keyHash, sha256(key))).limit(1);
    if (!row || row.revokedAt) return null;
    // marca de uso no máximo uma vez por minuto, para não escrever a cada requisição
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await this.db.update(gdApiKeys).set({ lastUsedAt: new Date() }).where(eq(gdApiKeys.id, row.id));
    return { id: row.id, partner: row.partner, scopes: row.scopes.split(' ').filter((s): s is Scope => (SCOPES as readonly string[]).includes(s)), limitPerMinute: row.limitPerMinute };
  }
}

// ───────────────────────── webhooks ─────────────────────────
export const EVENT_TYPES = ['token.status_changed', 'token.issuance_released', 'token.redeemed', 'token.reserve_changed'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const SIGNATURE_VERSION = 'v1';
/** Assinatura: HMAC-SHA256(segredo, "<timestamp>.<corpo>") em hex, com prefixo de versão. */
export const signPayload = (secret: string, timestamp: number, body: string): string => `${SIGNATURE_VERSION}=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^(22[4-9]|2[3-5]\d)\./];
const isPrivate = (ip: string): boolean => (isIP(ip) === 4 ? PRIVATE_V4.some((r) => r.test(ip)) : /^(::1?$|f[cd]|fe[89ab]|::ffff:)/i.test(ip));

export type WebhookSender = (url: string, init: { headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<{ status: number }>;
const fetchSender: WebhookSender = async (url, init) => {
  const r = await fetch(url, { method: 'POST', headers: init.headers, body: init.body, redirect: 'error', signal: AbortSignal.timeout(init.timeoutMs) });
  return { status: r.status };
};
export interface WebhookOptions {
  /** Chave AES-256 (32 bytes) que cifra os segredos dos webhooks no banco. */
  secretKey: Buffer;
  /** Em produção só https para host público. Fora dela (testes, sandbox local) aceita http em 127.0.0.1/localhost. */
  allowLocal: boolean;
  sender?: WebhookSender;
  resolve?: (host: string) => Promise<string[]>;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxPerKey?: number;
}
export class WebhookError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const snapshot = (o: Observation) => {
  const d = o.decimals, r = o.raw;
  const u = (v: string | undefined): string | null => (v === undefined || d === null ? null : units(BigInt(v), d));
  return {
    status: o.status, statusReason: o.statusReason, totalSupply: u(r?.totalSupply), lockedInPool: u(r?.lockedInPool), availableForSale: u(r?.availableForSale), circulating: u(r?.circulating),
    reserveUsd: r && o.reserveAsset && o.reserveDecimals !== null ? units(BigInt(r.reserve), o.reserveDecimals) : null, coveragePercent: o.coverageBps === null ? null : percent(BigInt(o.coverageBps)), slot: o.slot,
  };
};

export class Webhooks {
  private readonly send: WebhookSender;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxPerKey: number;
  private busy = false;
  constructor(private readonly db: Database, private readonly logger: Logger, private readonly o: WebhookOptions) {
    this.send = o.sender ?? fetchSender; this.maxAttempts = o.maxAttempts ?? 8; this.baseDelayMs = o.baseDelayMs ?? 30_000; this.maxPerKey = o.maxPerKey ?? 10;
  }

  /** O destino precisa ser https e público. Checado na criação E a cada envio (o DNS pode mudar). */
  private async checkUrl(raw: string): Promise<URL> {
    let u: URL;
    try { u = new URL(raw); } catch { throw new WebhookError(400, 'INVALID_URL', 'url inválida.'); }
    if (u.username || u.password) throw new WebhookError(400, 'INVALID_URL', 'url não pode conter credenciais.');
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if (local && this.o.allowLocal && (u.protocol === 'http:' || u.protocol === 'https:')) return u;
    if (u.protocol !== 'https:') throw new WebhookError(400, 'INVALID_URL', 'url deve usar https.');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : await (this.o.resolve ?? (async (h) => (await lookup(h, { all: true })).map((a) => a.address)))(host).catch(() => [] as string[]);
    if (!ips.length || ips.some(isPrivate)) throw new WebhookError(400, 'INVALID_URL', 'url deve apontar para um endereço público.');
    return u;
  }

  async create(keyId: string, input: { url: unknown; events: unknown }): Promise<{ id: string; url: string; events: EventType[]; secret: string; createdAt: string }> {
    if (typeof input.url !== 'string' || input.url.length > 500) throw new WebhookError(400, 'INVALID_URL', 'url é obrigatória (até 500 caracteres).');
    const events = Array.isArray(input.events) ? [...new Set(input.events)] : [];
    if (!events.length || !events.every((e): e is EventType => (EVENT_TYPES as readonly unknown[]).includes(e))) throw new WebhookError(400, 'INVALID_EVENTS', `events deve listar um ou mais de: ${EVENT_TYPES.join(', ')}.`);
    const u = await this.checkUrl(input.url);
    const active = await this.db.select({ id: gdWebhooks.id }).from(gdWebhooks).where(and(eq(gdWebhooks.keyId, keyId), isNull(gdWebhooks.deletedAt)));
    if (active.length >= this.maxPerKey) throw new WebhookError(400, 'WEBHOOK_LIMIT', `limite de ${this.maxPerKey} webhooks por chave.`);
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const [row] = await this.db.insert(gdWebhooks).values({ keyId, url: u.toString(), events: events.join(' '), secretEnc: encryptSecret(secret, this.o.secretKey) }).returning();
    return { id: row!.id, url: row!.url, events, secret, createdAt: row!.createdAt.toISOString() };
  }
  /** Só o dono remove. false = não existe para esta chave. */
  async remove(keyId: string, id: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
    const rows = await this.db.update(gdWebhooks).set({ deletedAt: new Date() }).where(and(eq(gdWebhooks.id, id), eq(gdWebhooks.keyId, keyId), isNull(gdWebhooks.deletedAt))).returning();
    return rows.length > 0;
  }

  /** Traduz uma mudança lida na rede em eventos e os grava na fila (um por webhook assinante). Idempotente por (webhook, evento). */
  async enqueue(c: TokenChange): Promise<number> {
    const { previous: p, current: n, mint } = c;
    if (!p) return 0; // primeira leitura não é mudança
    const types: EventType[] = [];
    if (p.status !== n.status) types.push('token.status_changed');
    if (p.raw && n.raw) {
      const dc = BigInt(n.raw.circulating) - BigInt(p.raw.circulating);
      if (dc > 0n) types.push('token.issuance_released');
      if (dc < 0n) types.push('token.redeemed');
      if (p.raw.reserve !== n.raw.reserve) types.push('token.reserve_changed');
    }
    if (!types.length) return 0;
    const hooks = await this.db.select().from(gdWebhooks).where(isNull(gdWebhooks.deletedAt));
    let n0 = 0;
    for (const type of types) {
      const eventId = `${type}:${mint}:${n.slot}`;
      const payload = { id: eventId, type, createdAt: new Date(n.observedAt).toISOString(), data: { mint, current: snapshot(n), previous: snapshot(p) } };
      for (const h of hooks) {
        if (!h.events.split(' ').includes(type)) continue;
        const r = await this.db.insert(gdWebhookDeliveries).values({ webhookId: h.id, eventId, eventType: type, payload }).onConflictDoNothing({ target: [gdWebhookDeliveries.webhookId, gdWebhookDeliveries.eventId] }).returning();
        n0 += r.length;
      }
    }
    return n0;
  }

  /** Entrega o que está vencido. Falha → nova tentativa com espera crescente; esgotou → `dead`. */
  async processDue(limit = 20): Promise<{ delivered: number; failed: number }> {
    if (this.busy) return { delivered: 0, failed: 0 };
    this.busy = true;
    let delivered = 0, failed = 0;
    try {
      const due = await this.db.select().from(gdWebhookDeliveries).where(and(eq(gdWebhookDeliveries.status, 'pending'), lte(gdWebhookDeliveries.nextAttemptAt, new Date()))).orderBy(asc(gdWebhookDeliveries.nextAttemptAt)).limit(limit);
      for (const d of due) {
        const [h] = await this.db.select().from(gdWebhooks).where(eq(gdWebhooks.id, d.webhookId)).limit(1);
        if (!h || h.deletedAt) { await this.db.update(gdWebhookDeliveries).set({ status: 'dead', lastError: 'webhook_removed' }).where(eq(gdWebhookDeliveries.id, d.id)); continue; }
        const body = JSON.stringify(d.payload), ts = Math.floor(Date.now() / 1000);
        let error: string | null = null;
        try {
          const u = await this.checkUrl(h.url);
          const r = await this.send(u.toString(), { timeoutMs: 10_000, body, headers: {
            'content-type': 'application/json', 'user-agent': 'Kiryat-Global-Data-Webhooks/1', 'x-kiryat-event': d.eventType, 'x-kiryat-event-id': d.eventId,
            'x-kiryat-timestamp': String(ts), 'x-kiryat-signature': signPayload(decryptSecret(h.secretEnc, this.o.secretKey), ts, body),
          } });
          if (r.status < 200 || r.status >= 300) error = `http_${r.status}`;
        } catch (e) { error = e instanceof WebhookError ? e.code.toLowerCase() : 'unreachable'; }
        if (!error) { delivered++; await this.db.update(gdWebhookDeliveries).set({ status: 'delivered', deliveredAt: new Date(), attempts: sql`${gdWebhookDeliveries.attempts} + 1`, lastError: null }).where(eq(gdWebhookDeliveries.id, d.id)); continue; }
        failed++;
        const attempts = d.attempts + 1, dead = attempts >= this.maxAttempts;
        const wait = Math.min(this.baseDelayMs * 2 ** (attempts - 1), 3_600_000);
        await this.db.update(gdWebhookDeliveries).set({ attempts, lastError: error, status: dead ? 'dead' : 'pending', nextAttemptAt: new Date(Date.now() + wait) }).where(eq(gdWebhookDeliveries.id, d.id));
        if (dead) this.logger.warn({ webhookId: h.id, eventId: d.eventId, error }, 'Global Data: entrega de webhook esgotou as tentativas');
      }
    } finally { this.busy = false; }
    return { delivered, failed };
  }
}
