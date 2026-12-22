import { createHash, createHmac } from 'node:crypto';
import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import type { Transport } from '../transport/http.ts';
import { cmp, isDec, parse, ZERO } from '../util/decimal.ts';
import type { SourceResult } from './types.ts';

/**
 * DOMÍNIO CONTA AUTORIZADA — somente biblioteca do operador. NUNCA exposto na API pública do Scan.
 * Regras: autorização expressa do titular da conta; chave somente-leitura; nenhuma permissão de saque (a chave é RECUSADA se tiver);
 * credenciais só em memória (nunca em arquivo, URL, log, erro ou resposta); nenhuma operação de escrita (sem ordens, transferências ou saques).
 */
export interface ExchangeCredentials { keyId: string; secret: string; passphrase?: string }
export interface PermissionAudit {
  venue: string;
  /** true quando as permissões foram lidas da própria exchange; false quando não há como verificar (Kraken). */
  verified: boolean;
  read: boolean | null;
  trade: boolean | null;
  withdraw: boolean | null;
  transfer: boolean | null;
  ipRestricted: boolean | null;
  detail: string[];
}
export interface PermissionPolicy { /** Aceita chaves com permissão de negociação (padrão: não). */ allowTrading?: boolean; /** Aceita chave cujas permissões não puderam ser verificadas (padrão: não). */ acceptUnverified?: boolean }
export function evaluatePermissions(a: PermissionAudit, p: PermissionPolicy = {}): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (a.withdraw === true) reasons.push('a chave tem permissão de SAQUE: recuse-a e crie outra somente-leitura');
  if (a.transfer === true) reasons.push('a chave tem permissão de transferência: recuse-a e crie outra somente-leitura');
  if (a.trade === true && !p.allowTrading) reasons.push('a chave tem permissão de negociação: crie uma chave somente-leitura (permissões mínimas)');
  if (a.read === false) reasons.push('a chave não tem permissão de leitura');
  if (!a.verified && !p.acceptUnverified) reasons.push('as permissões desta chave não podem ser verificadas pela API da exchange: confirme manualmente que ela é somente-leitura e habilite acceptUnverified');
  if (a.verified && (a.withdraw === null || a.trade === null)) reasons.push('a exchange não informou todas as permissões');
  return { allowed: reasons.length === 0, reasons };
}
export interface AccountBalance { asset: string; free: string; locked: string }
export interface AccountBalances { venue: string; balances: AccountBalance[]; note: string }
export interface AccountSource { readonly venue: string; audit(): Promise<PermissionAudit>; balances(): Promise<AccountBalances> }
const NOTE = 'Dados privados de conta autorizada (somente leitura). Não misturar com dados de mercado nem tratar como prova de reservas da exchange.';
const mask = (k: string): string => (k.length > 8 ? `${k.slice(0, 4)}…${k.slice(-2)}` : '***');
const hmac = (alg: 'sha256' | 'sha512', key: string | Buffer, data: string | Buffer): Buffer => createHmac(alg, key).update(data).digest();
const nz = (x: unknown): string => (typeof x === 'string' && isDec(x) ? x : '0');
const keep = (b: AccountBalance): boolean => cmp(parse(b.free), ZERO) > 0 || cmp(parse(b.locked), ZERO) > 0;
const bad = (m: string): ChainIntelError => new ChainIntelError('upstream_error', m, { retriable: false });
function checkCreds(c: ExchangeCredentials, needPass = false): void {
  if (!c || typeof c.keyId !== 'string' || typeof c.secret !== 'string' || !c.keyId || !c.secret || (needPass && !c.passphrase)) throw new ChainIntelError('invalid_input', 'credentials are incomplete');
}
interface Opts { transport: Transport; credentials: ExchangeCredentials; baseUrl?: string; now?: () => number; timeoutMs?: number }
abstract class Base {
  abstract readonly venue: string;
  protected readonly t: Transport;
  readonly #c: ExchangeCredentials;
  protected readonly now: () => number;
  protected readonly timeoutMs: number;
  protected readonly base: string;
  constructor(o: Opts, base: string, needPass = false) { checkCreds(o.credentials, needPass); this.t = o.transport; this.#c = { ...o.credentials }; this.now = o.now ?? Date.now; this.timeoutMs = o.timeoutMs ?? 8000; this.base = o.baseUrl ?? base; }
  protected get c(): ExchangeCredentials { return this.#c; }
  /** Nunca serializa a chave nem o segredo. */
  toJSON(): { venue: string; keyId: string } { return { venue: this.venue, keyId: mask(this.#c.keyId) }; }
  protected async call(method: 'GET' | 'POST', path: string, query: string, headers: Record<string, string>, body?: string): Promise<unknown> {
    const url = this.base.replace(/\/$/, '') + path + (query ? `?${query}` : '');
    const res = await this.t.send({ method, url, headers: { accept: 'application/json', ...headers }, ...(body !== undefined ? { body } : {}), timeoutMs: this.timeoutMs, maxBytes: 1_000_000 });
    let j: unknown = null;
    try { j = JSON.parse(res.body); } catch { j = null; }
    // mensagens de erro nunca repetem cabeçalhos, chaves ou o corpo inteiro
    if (res.status === 401 || res.status === 403) throw new ChainIntelError('upstream_error', `${this.venue} rejected the credentials or permissions (HTTP ${res.status})`, { retriable: false });
    if (res.status === 429) throw new ChainIntelError('rate_limited', `${this.venue} rate limit`, { retriable: true });
    if (res.status >= 500) throw new ChainIntelError('upstream_unavailable', `${this.venue} unavailable`, { retriable: true });
    if (res.status >= 400 || j === null || typeof j !== 'object') throw bad(`${this.venue} returned an error (HTTP ${res.status})`);
    return j;
  }
}

export class BinanceAccount extends Base implements AccountSource {
  readonly venue = 'binance';
  constructor(o: Opts) { super(o, MARKET_ENDPOINTS.binance); }
  private async signed(path: string): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ timestamp: String(this.now()), recvWindow: '5000' }).toString();
    const sig = hmac('sha256', this.c.secret, qs).toString('hex');
    return (await this.call('GET', path, `${qs}&signature=${sig}`, { 'X-MBX-APIKEY': this.c.keyId })) as Record<string, unknown>;
  }
  async audit(): Promise<PermissionAudit> {
    const j = await this.signed('/sapi/v1/account/apiRestrictions');
    const b = (k: string): boolean | null => (typeof j[k] === 'boolean' ? (j[k] as boolean) : null);
    return { venue: this.venue, verified: true, read: b('enableReading'), trade: b('enableSpotAndMarginTrading') === null && b('enableFutures') === null ? null : !!(b('enableSpotAndMarginTrading') || b('enableFutures') || b('enableMargin')), withdraw: b('enableWithdrawals'), transfer: b('permitsUniversalTransfer') === null && b('enableInternalTransfer') === null ? null : !!(b('permitsUniversalTransfer') || b('enableInternalTransfer')), ipRestricted: b('ipRestrict'), detail: ['permissões lidas de apiRestrictions'] };
  }
  async balances(): Promise<AccountBalances> {
    const j = await this.signed('/api/v3/account');
    const list = Array.isArray(j.balances) ? (j.balances as Record<string, unknown>[]) : [];
    return { venue: this.venue, balances: list.filter((x) => typeof x.asset === 'string').map((x) => ({ asset: String(x.asset), free: nz(x.free), locked: nz(x.locked) })).filter(keep), note: NOTE };
  }
}

export class KrakenAccount extends Base implements AccountSource {
  readonly venue = 'kraken';
  private nonce = 0;
  constructor(o: Opts) { super(o, MARKET_ENDPOINTS.kraken); }
  async audit(): Promise<PermissionAudit> {
    return { venue: this.venue, verified: false, read: null, trade: null, withdraw: null, transfer: null, ipRestricted: null, detail: ['a API da Kraken não expõe as permissões da chave: o operador deve confirmar manualmente que ela é somente-leitura (Query Funds) e sem saque'] };
  }
  async balances(): Promise<AccountBalances> {
    const path = '/0/private/Balance';
    this.nonce = Math.max(this.nonce + 1, this.now() * 1000);
    const body = new URLSearchParams({ nonce: String(this.nonce) }).toString();
    const digest = createHash('sha256').update(String(this.nonce) + body).digest();
    const sig = hmac('sha512', Buffer.from(this.c.secret, 'base64'), Buffer.concat([Buffer.from(path), digest])).toString('base64');
    const j = (await this.call('POST', path, '', { 'API-Key': this.c.keyId, 'API-Sign': sig, 'content-type': 'application/x-www-form-urlencoded' }, body)) as Record<string, unknown>;
    if (Array.isArray(j.error) && j.error.length) throw bad(`Kraken: ${String(j.error[0]).slice(0, 80)}`);
    const r = (j.result ?? {}) as Record<string, unknown>;
    return { venue: this.venue, balances: Object.entries(r).map(([asset, v]) => ({ asset, free: nz(v), locked: '0' })).filter(keep), note: NOTE + ' (a Kraken informa o saldo total por ativo, sem separar o bloqueado)' };
  }
}

export class OkxAccount extends Base implements AccountSource {
  readonly venue = 'okx';
  constructor(o: Opts) { super(o, MARKET_ENDPOINTS.okx, true); }
  private async signed(path: string): Promise<Record<string, unknown>> {
    const ts = new Date(this.now()).toISOString();
    const sig = hmac('sha256', this.c.secret, `${ts}GET${path}`).toString('base64');
    const j = (await this.call('GET', path, '', { 'OK-ACCESS-KEY': this.c.keyId, 'OK-ACCESS-SIGN': sig, 'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-PASSPHRASE': this.c.passphrase ?? '' })) as Record<string, unknown>;
    if (String(j.code) !== '0') throw bad(`OKX: ${String(j.msg ?? 'error').slice(0, 80)}`);
    return j;
  }
  async audit(): Promise<PermissionAudit> {
    const j = await this.signed('/api/v5/account/config');
    const row = (Array.isArray(j.data) ? j.data[0] : null) as Record<string, unknown> | null;
    const perm = typeof row?.perm === 'string' ? row.perm.split(',').map((s) => s.trim()) : null;
    return { venue: this.venue, verified: perm !== null, read: perm ? perm.includes('read_only') || perm.includes('trade') || perm.includes('withdraw') : null, trade: perm ? perm.includes('trade') : null, withdraw: perm ? perm.includes('withdraw') : null, transfer: perm ? perm.includes('withdraw') : null, ipRestricted: null, detail: [perm ? `perm=${perm.join(',')}` : 'a OKX não informou o campo perm'] };
  }
  async balances(): Promise<AccountBalances> {
    const j = await this.signed('/api/v5/account/balance');
    const row = (Array.isArray(j.data) ? j.data[0] : null) as { details?: Record<string, unknown>[] } | null;
    const det = Array.isArray(row?.details) ? row!.details! : [];
    return { venue: this.venue, balances: det.filter((x) => typeof x.ccy === 'string').map((x) => ({ asset: String(x.ccy), free: nz(x.availBal), locked: nz(x.frozenBal) })).filter(keep), note: NOTE + ' (conta de negociação; a conta de financiamento não é consultada)' };
  }
}

/** Orquestra: audita as permissões ANTES de ler qualquer saldo; recusa chaves com saque/transferência. */
export class AccountService {
  private readonly sources = new Map<string, AccountSource>();
  private readonly policy: PermissionPolicy;
  private readonly now: () => number;
  constructor(o: { sources: AccountSource[]; policy?: PermissionPolicy; now?: () => number }) { for (const s of o.sources) this.sources.set(s.venue, s); this.policy = o.policy ?? {}; this.now = o.now ?? Date.now; }
  venues(): string[] { return [...this.sources.keys()]; }
  private res<T>(venue: string, state: SourceResult<T>['state'], data: T | null, reason?: string): SourceResult<T> {
    const at = new Date(this.now()).toISOString();
    return { state, domain: 'account', source: venue, asOf: data ? at : null, asOfBasis: data ? 'fetch' : null, fetchedAt: at, data, ...(reason ? { reason } : {}) };
  }
  async permissions(venue: string): Promise<SourceResult<PermissionAudit & { verdict: { allowed: boolean; reasons: string[] } }>> {
    const s = this.sources.get(venue);
    if (!s) throw new ChainIntelError('not_found', 'account source not configured');
    try { const a = await s.audit(); return this.res(venue, 'ok', { ...a, verdict: evaluatePermissions(a, this.policy) }); } catch (e) { return this.res<PermissionAudit & { verdict: { allowed: boolean; reasons: string[] } }>(venue, 'error', null, e instanceof Error ? e.message.slice(0, 160) : 'falha'); }
  }
  async balances(venue: string): Promise<SourceResult<AccountBalances>> {
    const s = this.sources.get(venue);
    if (!s) throw new ChainIntelError('not_found', 'account source not configured');
    try {
      const a = await s.audit();
      const v = evaluatePermissions(a, this.policy);
      if (!v.allowed) return this.res<AccountBalances>(venue, 'unavailable', null, `chave recusada: ${v.reasons.join('; ')}`);
      return this.res(venue, 'ok', await s.balances());
    } catch (e) { return this.res<AccountBalances>(venue, 'error', null, e instanceof Error ? e.message.slice(0, 160) : 'falha'); }
  }
}
