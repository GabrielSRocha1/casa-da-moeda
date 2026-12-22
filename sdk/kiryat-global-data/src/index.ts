/**
 * @kiryat/global-data — SDK da Kiryat Global Data API.
 *
 *  - `KiryatGlobalData`: cliente HTTP tipado (leituras públicas; webhooks com chave).
 *  - `verifyOnChain`: relê as contas do cofre na Solana e compara com o que a API respondeu.
 *  - `verifyWebhookSignature`: confere HMAC e horário de uma entrega de webhook.
 *
 * Funciona em Node 18+ e no navegador. A chave de parceiro só deve ser usada em servidor.
 */
import { Connection, PublicKey } from '@solana/web3.js';
import { compute, deriveAddresses, percent, units, type ChainRead, type GlobalComputation } from './core.js';

import { decodeFeed, effectiveFeedStatus, feedAddress, type FeedStatus, type PriceFeed } from './feed.js';

export * from './core.js';
export * from './feed.js';

export type Status = 'COVERED' | 'UNDERCOVERED' | 'NO_CIRCULATION' | 'UNVERIFIED' | 'STALE' | 'UNAVAILABLE';
export interface ProofAccountsView { program: string; mint: string; pool: string; tokenVault: string; quoteVault: string; metadata: string; reserveMint: string | null }
export interface Token {
  mint: string; symbol: string | null; name: string | null; logo: string | null; decimals: number | null; redemptionValueUsd: string | null;
  totalSupply: string | null; lockedInPool: string | null; availableForSale: string | null; circulating: string | null; reserveUsd: string | null; coveragePercent: string | null;
  status: Status; statusReason: string | null; slot: number | null; updatedAt: string | null; proofAccounts: ProofAccountsView;
}
export type EventType = 'token.status_changed' | 'token.issuance_released' | 'token.redeemed' | 'token.reserve_changed';
export interface WebhookCreated { id: string; url: string; events: EventType[]; secret: string; createdAt: string }
export interface WebhookEvent { id: string; type: EventType; createdAt: string; data: { mint: string; current: Record<string, unknown>; previous: Record<string, unknown> } }

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export class KiryatApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly requestId: string | null, readonly retryAfterSeconds: number | null) { super(message); this.name = 'KiryatApiError'; }
}
export interface ClientOptions {
  /** Base com /v1, ex.: https://api.exemplo.com/v1. Precisa ser https (http só para localhost). */
  baseUrl: string;
  /** Chave de parceiro. Opcional nas leituras. Nunca use no navegador. */
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}
export interface VerifyOptions {
  /** RPC da Solana escolhido por VOCÊ (não pela API): é isso que torna a conferência independente. */
  rpcUrl?: string;
  connection?: Connection;
  programId: string;
  cluster: 'mainnet' | 'devnet' | 'testnet';
  usdMints?: Record<string, 'USDC' | 'USDT'>;
}
export interface Verification {
  /** true quando todos os campos conferidos batem. */
  matches: boolean;
  /** Campos que divergem. Se os slots forem diferentes, uma divergência pode ser só movimento entre as duas leituras. */
  differences: { field: string; api: string | null; onChain: string | null }[];
  apiSlot: number | null;
  onChainSlot: number;
  onChain: { totalSupply: string | null; lockedInPool: string | null; circulating: string | null; reserveUsd: string | null; coveragePercent: string | null; status: GlobalComputation['status']; statusReason: string | null; checks: GlobalComputation['checks'] };
  api: Token;
}


/** Lê as contas do cofre de um mint (um único slot) e refaz o cálculo, sem passar pela API. */
export async function readOnChain(mint: string, o: VerifyOptions): Promise<{ slot: number; computation: GlobalComputation }> {
  const conn = o.connection ?? new Connection(o.rpcUrl ?? '', 'finalized');
  const a = deriveAddresses(o.programId, mint);
  const res = await conn.getMultipleAccountsInfoAndContext([a.mint, a.pool, a.tokenVault, a.quoteVault, a.metadata].map((k) => new PublicKey(k)), 'finalized');
  const acc = (i: number) => { const x = res.value[i]; return x ? { owner: x.owner.toBase58(), data: new Uint8Array(x.data) } : null; };
  const read: ChainRead = { slot: res.context.slot, mint: acc(0), pool: acc(1), tokenVault: acc(2), quoteVault: acc(3), metadata: acc(4) };
  return { slot: read.slot, computation: compute(o.programId, mint, read, { cluster: o.cluster, ...(o.usdMints ? { usdMints: o.usdMints } : {}) }) };
}

export interface FeedReading {
  /** Endereço da PDA ["feed", mint] do programa kiryat_price. */
  address: string;
  /** null = mint não registrado no programa (ou a conta naquele endereço não é um feed válido). */
  feed: PriceFeed | null;
  currentSlot: number;
  /** Status para exibir: o gravado on-chain, ou STALE se passou da idade máxima. */
  status: FeedStatus | 'STALE' | null;
  /** "1.00" somente com COVERED e dado dentro da validade. */
  redemptionValueUsd: string | null;
  totalSupply: string | null; lockedInPool: string | null; availableForSale: string | null; circulating: string | null; reserveUsd: string | null; coveragePercent: string | null;
}

/**
 * Lê o Kiryat Global Price DIRETO da Solana, sem passar por nenhuma API: uma conta, um pedido ao RPC.
 * É o caminho indicado para carteiras (Verum Wallet) e parceiros que não querem depender de servidor.
 */
export async function readPriceFeed(mint: string, o: { rpcUrl?: string; connection?: Connection; priceProgramId: string }): Promise<FeedReading> {
  if (!MINT.test(mint)) throw new Error('mint inválido.');
  const conn = o.connection ?? new Connection(o.rpcUrl ?? '', 'finalized');
  const address = feedAddress(o.priceProgramId, mint);
  const r = await conn.getAccountInfoAndContext(new PublicKey(address), 'finalized');
  const feed = decodeFeed(o.priceProgramId, address, r.value ? { owner: r.value.owner.toBase58(), data: new Uint8Array(r.value.data) } : null);
  const empty = { totalSupply: null, lockedInPool: null, availableForSale: null, circulating: null, reserveUsd: null, coveragePercent: null, redemptionValueUsd: null };
  if (!feed) return { address, feed: null, currentSlot: r.context.slot, status: null, ...empty };
  const status = effectiveFeedStatus(feed, r.context.slot);
  if (status === 'UNAVAILABLE') return { address, feed, currentSlot: r.context.slot, status, ...empty };
  const t = (v: bigint): string => units(v, feed.tokenDecimals);
  return {
    address, feed, currentSlot: r.context.slot, status,
    totalSupply: t(feed.totalSupply), lockedInPool: t(feed.lockedInPool), availableForSale: t(feed.availableForSale), circulating: t(feed.circulating),
    reserveUsd: feed.statusReason === 'RESERVE_NOT_OFFICIAL_USD' ? null : units(feed.reserveUsd, feed.reserveDecimals),
    coveragePercent: feed.coverageBps === null ? null : percent(feed.coverageBps),
    redemptionValueUsd: status === 'COVERED' && feed.redemptionValueUsdMicros !== null ? units(feed.redemptionValueUsdMicros / 10_000n, 2) : null,
  };
}

/** Compara um objeto devolvido pela API com uma leitura on-chain. Pura: útil para testar e para quem já tem a leitura. */
export function compare(api: Token, slot: number, c: GlobalComputation): Verification {
  const d = c.decimals, r = c.raw;
  const u = (v: bigint | undefined): string | null => (v === undefined || d === null ? null : units(v, d));
  const onChain = {
    totalSupply: u(r?.totalSupply), lockedInPool: u(r?.lockedInPool), circulating: u(r?.circulating),
    reserveUsd: r && c.reserveAsset && c.reserveDecimals !== null ? units(r.reserve, c.reserveDecimals) : null,
    coveragePercent: c.coverageBps === null ? null : percent(c.coverageBps), status: c.status, statusReason: c.statusReason, checks: c.checks,
  };
  const differences: Verification['differences'] = [];
  for (const f of ['totalSupply', 'lockedInPool', 'circulating', 'reserveUsd', 'coveragePercent'] as const) if (api[f] !== onChain[f]) differences.push({ field: f, api: api[f], onChain: onChain[f] });
  // STALE/UNAVAILABLE dizem respeito à idade do dado NA API; não há o que comparar com a rede
  if (api.status !== 'STALE' && api.status !== 'UNAVAILABLE' && api.status !== onChain.status) differences.push({ field: 'status', api: api.status, onChain: onChain.status });
  // o valor de resgate nunca pode aparecer sem a rede confirmar COVERED
  if (api.redemptionValueUsd !== null && onChain.status !== 'COVERED') differences.push({ field: 'redemptionValueUsd', api: api.redemptionValueUsd, onChain: null });
  const derived = deriveAddresses(c.proofAccounts.program, api.mint);
  for (const f of ['pool', 'tokenVault', 'quoteVault'] as const) if (api.proofAccounts?.[f] !== derived[f]) differences.push({ field: `proofAccounts.${f}`, api: api.proofAccounts?.[f] ?? null, onChain: derived[f] });
  return { matches: differences.length === 0, differences, apiSlot: api.slot, onChainSlot: slot, onChain, api };
}

export class KiryatGlobalData {
  private readonly base: string;
  private readonly f: typeof fetch;
  constructor(private readonly o: ClientOptions) {
    const u = new URL(o.baseUrl);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('baseUrl deve usar https.');
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
  }
  private async call(method: string, path: string, body?: unknown, needKey = false): Promise<Response> {
    if (needKey && !this.o.apiKey) throw new Error('Esta operação exige apiKey.');
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.o.apiKey) headers.authorization = `Bearer ${this.o.apiKey}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    // redirect "error": a chave nunca segue um redirecionamento para outro endereço
    const res = await this.f(this.base + path, { method, headers, redirect: 'error', signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    if (res.ok) return res;
    let e: { code?: string; message?: string; requestId?: string } = {};
    try { e = (await res.json()) as typeof e; } catch { /* corpo não-JSON */ }
    const ra = Number(res.headers.get('retry-after'));
    throw new KiryatApiError(res.status, e.code ?? `HTTP_${res.status}`, e.message ?? `HTTP ${res.status}`, e.requestId ?? res.headers.get('x-request-id'), Number.isFinite(ra) && ra > 0 ? ra : null);
  }
  private async json<T>(path: string): Promise<T> { return (await (await this.call('GET', path)).json()) as T; }
  private mint(m: string): string { if (!MINT.test(m)) throw new Error('mint inválido.'); return m; }

  async tokens(): Promise<Token[]> { return (await this.json<{ tokens: Token[] }>('/tokens')).tokens; }
  async token(mint: string): Promise<Token> { return this.json(`/tokens/${this.mint(mint)}`); }
  async price(mint: string): Promise<Record<string, unknown>> { return this.json(`/tokens/${this.mint(mint)}/price`); }
  async supply(mint: string): Promise<Record<string, unknown>> { return this.json(`/tokens/${this.mint(mint)}/supply`); }
  async reserves(mint: string): Promise<Record<string, unknown>> { return this.json(`/tokens/${this.mint(mint)}/reserves`); }
  async identity(mint: string): Promise<Record<string, unknown>> { return this.json(`/tokens/${this.mint(mint)}/identity`); }
  async history(mint: string, q: { limit?: number; before?: string } = {}): Promise<{ items: Record<string, unknown>[]; nextBefore: string | null }> {
    const p = new URLSearchParams();
    if (q.limit) p.set('limit', String(q.limit));
    if (q.before) p.set('before', q.before);
    return this.json(`/tokens/${this.mint(mint)}/history${p.size ? `?${p}` : ''}`);
  }
  /** Número em texto puro. Lança KiryatApiError 503 quando não há dado atual. */
  async totalSupply(mint: string): Promise<string> { return (await this.call('GET', `/supply/${this.mint(mint)}/total`)).text(); }
  async circulatingSupply(mint: string): Promise<string> { return (await this.call('GET', `/supply/${this.mint(mint)}/circulating`)).text(); }
  tokenList(): Promise<Record<string, unknown>> { return this.json('/tokenlist.json'); }
  status(): Promise<Record<string, unknown>> { return this.json('/status'); }

  async createWebhook(input: { url: string; events: EventType[] }): Promise<WebhookCreated> { return (await (await this.call('POST', '/webhooks', input, true)).json()) as WebhookCreated; }
  async deleteWebhook(id: string): Promise<void> { await this.call('DELETE', `/webhooks/${encodeURIComponent(id)}`, undefined, true); }

  /** Busca o token na API e confere cada número direto na Solana, pelo RPC que você indicar. */
  async verifyOnChain(mint: string, o: VerifyOptions): Promise<Verification> {
    this.mint(mint);
    const [api, chain] = await Promise.all([this.token(mint), readOnChain(mint, o)]);
    return compare(api, chain.slot, chain.computation);
  }
}

/**
 * Confere uma entrega de webhook. Passe o corpo BRUTO (texto exatamente como chegou), não o JSON reprocessado.
 * Recusa horário fora da tolerância (padrão 5 min). Para idempotência, guarde `X-Kiryat-Event-Id` e ignore repetidos.
 */
export async function verifyWebhookSignature(i: { secret: string; timestamp: string | number; rawBody: string; signature: string; toleranceSeconds?: number; now?: number }): Promise<boolean> {
  const ts = Number(i.timestamp);
  if (!Number.isFinite(ts) || Math.abs((i.now ?? Date.now()) / 1000 - ts) > (i.toleranceSeconds ?? 300)) return false;
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey('raw', enc.encode(i.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${i.rawBody}`)));
  const expected = `v1=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  if (expected.length !== i.signature.length) return false;
  let diff = 0;
  for (let k = 0; k < expected.length; k++) diff |= expected.charCodeAt(k) ^ i.signature.charCodeAt(k);
  return diff === 0;
}
