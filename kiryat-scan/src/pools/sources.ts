import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import type { Transport } from '../transport/http.ts';
import { div, fmt, parse, isDec } from '../util/decimal.ts';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Um pool que uma fonte EXTERNA diz existir. É só uma pista: nada daqui é exibido como fato antes de o Scan conferir a conta
 * do pool, o programa dono dela e os saldos dos cofres na própria rede.
 */
export interface PoolCandidate {
  poolId: string;
  source: string;
  /** Os dois mints do par segundo a fonte (ordem da fonte). */
  mints: [string, string];
  /** Programa que a fonte afirma ser o dono do pool, se ela informa. */
  claimedProgram: string | null;
  /** Nome do DEX segundo a fonte (ex.: "raydium", "orca"). */
  dex: string | null;
  external: { priceCounterPerToken: string | null; priceUsd: string | null; liquidityUsd: string | null; volume24hUsd: string | null };
  /** Taxa de negociação do pool em pontos-base, quando a fonte informa. */
  feeBps?: number | null;
}
export interface PoolLeadSource { readonly id: string; find(mint: string): Promise<PoolCandidate[]> }

export const num = (x: unknown): string | null => {
  const s = typeof x === 'number' && Number.isFinite(x) ? String(x) : typeof x === 'string' ? x : null;
  if (s === null) return null;
  const plain = /e/i.test(s) ? Number(s).toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : s;
  return isDec(plain) && !plain.startsWith('-') ? plain : null;
};
const trim = (s: string): string => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
/** 1/x em texto decimal, sem ponto flutuante. */
export const invert = (x: string | null): string | null => {
  if (x === null) return null;
  const d = parse(x);
  if (d.n <= 0n) return null;
  const r = div(parse('1'), d, 18);
  return r ? trim(fmt(r, 18)) : null;
};

export async function getJson(transport: Transport, url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  let res;
  try { res = await transport.send({ method: 'GET', url, headers: { accept: 'application/json', ...headers }, timeoutMs, maxBytes: 2_000_000 }); } catch (e) { if (e instanceof ChainIntelError) throw e; throw new ChainIntelError('upstream_unavailable', 'pool source unreachable', { retriable: true }); }
  if (res.status === 429) throw new ChainIntelError('rate_limited', 'pool source rate limit reached', { retriable: true });
  if (res.status >= 500) throw new ChainIntelError('upstream_unavailable', `pool source error (HTTP ${res.status})`, { retriable: true });
  let json: unknown = null;
  try { json = res.body ? JSON.parse(res.body) : null; } catch { json = null; }
  return { status: res.status, json };
}
const obj = (x: unknown): Record<string, any> => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : {});
const bad = (m: string): ChainIntelError => new ChainIntelError('upstream_error', m, { retriable: false });
interface SourceOptions { transport: Transport; baseUrl?: string; timeoutMs?: number }

/** Raydium (API pública v3): pools do próprio protocolo que contêm o mint. */
export class RaydiumPoolSource implements PoolLeadSource {
  readonly id = 'raydium';
  private readonly o: Required<SourceOptions>;
  constructor(o: SourceOptions) { this.o = { baseUrl: MARKET_ENDPOINTS.raydium, timeoutMs: 10_000, ...o }; }
  async find(mint: string): Promise<PoolCandidate[]> {
    const u = new URL('/pools/info/mint', this.o.baseUrl);
    for (const [k, v] of Object.entries({ mint1: mint, poolType: 'all', poolSortField: 'liquidity', sortType: 'desc', pageSize: '50', page: '1' })) u.searchParams.set(k, v);
    const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs);
    const rows = obj(obj(json).data).data;
    if (status !== 200 || obj(json).success !== true || !Array.isArray(rows)) throw bad('unexpected Raydium response');
    const out: PoolCandidate[] = [];
    for (const r of rows) {
      const p = obj(r), a = obj(p.mintA).address, b = obj(p.mintB).address;
      if (typeof p.id !== 'string' || !B58.test(p.id) || typeof a !== 'string' || typeof b !== 'string' || !B58.test(a) || !B58.test(b)) throw bad('malformed Raydium pool entry');
      if (a !== mint && b !== mint) continue;
      const price = num(p.price); // unidades de mintB por 1 mintA
      const fee = typeof p.feeRate === 'number' && p.feeRate >= 0 && p.feeRate < 0.1 ? Math.round(p.feeRate * 10000) : null;
      out.push({ poolId: p.id, source: this.id, mints: [a, b], claimedProgram: typeof p.programId === 'string' && B58.test(p.programId) ? p.programId : null, dex: 'raydium', feeBps: fee,
        external: { priceCounterPerToken: a === mint ? price : invert(price), priceUsd: null, liquidityUsd: num(p.tvl), volume24hUsd: num(obj(p.day).volume) } });
    }
    return out;
  }
}

/** DexScreener (API pública): pares de qualquer DEX da Solana que contêm o mint. */
export class DexScreenerPoolSource implements PoolLeadSource {
  readonly id = 'dexscreener';
  private readonly o: Required<SourceOptions>;
  constructor(o: SourceOptions) { this.o = { baseUrl: MARKET_ENDPOINTS.dexscreener, timeoutMs: 10_000, ...o }; }
  async find(mint: string): Promise<PoolCandidate[]> {
    const { status, json } = await getJson(this.o.transport, new URL(`/token-pairs/v1/solana/${mint}`, this.o.baseUrl).toString(), this.o.timeoutMs);
    if (status !== 200 || !Array.isArray(json)) throw bad('unexpected DexScreener response');
    const out: PoolCandidate[] = [];
    for (const r of json) {
      const p = obj(r), a = obj(p.baseToken).address, b = obj(p.quoteToken).address;
      if (p.chainId !== 'solana' || typeof p.pairAddress !== 'string' || !B58.test(p.pairAddress) || typeof a !== 'string' || typeof b !== 'string' || !B58.test(a) || !B58.test(b)) continue;
      if (a !== mint && b !== mint) continue;
      const native = num(p.priceNative); // quote por 1 base
      out.push({ poolId: p.pairAddress, source: this.id, mints: [a, b], claimedProgram: null, dex: typeof p.dexId === 'string' ? p.dexId.slice(0, 40) : null,
        external: { priceCounterPerToken: a === mint ? native : invert(native), priceUsd: a === mint ? num(p.priceUsd) : null, liquidityUsd: num(obj(p.liquidity).usd), volume24hUsd: num(obj(p.volume).h24) } });
    }
    return out;
  }
}

/** Jupiter (cotação pública): os pools por onde o agregador roteia uma compra pequena do token. Só consulta; nada é executado. */
export class JupiterRouteSource implements PoolLeadSource {
  readonly id = 'jupiter';
  private readonly o: Required<SourceOptions>;
  constructor(o: SourceOptions) { this.o = { baseUrl: MARKET_ENDPOINTS.jupiter, timeoutMs: 10_000, ...o }; }
  async find(mint: string): Promise<PoolCandidate[]> {
    const out = new Map<string, PoolCandidate>();
    for (const [from, amount] of [[USDC_MINT, '1000000'], [WSOL_MINT, '10000000']] as const) {
      if (from === mint) continue;
      const u = new URL(this.o.baseUrl.replace(/\/+$/, '') + '/quote');
      for (const [k, v] of Object.entries({ inputMint: from, outputMint: mint, amount, slippageBps: '100', swapMode: 'ExactIn' })) u.searchParams.set(k, v);
      const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs);
      // "sem rota" / "não negociável" é uma RESPOSTA (nenhum pool por este caminho), não uma falha da fonte
      if (status === 400 && /TOKEN_NOT_TRADABLE|COULD_NOT_FIND_ANY_ROUTE|NO_ROUTES_FOUND/.test(String(obj(json).errorCode ?? ''))) continue;
      if (status !== 200 || !Array.isArray(obj(json).routePlan)) throw bad('unexpected Jupiter response');
      for (const leg of obj(json).routePlan) {
        const s = obj(obj(leg).swapInfo);
        if (typeof s.ammKey !== 'string' || !B58.test(s.ammKey) || typeof s.inputMint !== 'string' || typeof s.outputMint !== 'string' || !B58.test(s.inputMint) || !B58.test(s.outputMint)) throw bad('malformed Jupiter route leg');
        if (s.inputMint !== mint && s.outputMint !== mint) continue; // perna intermediária da rota: não é um pool deste token
        if (!out.has(s.ammKey)) out.set(s.ammKey, { poolId: s.ammKey, source: this.id, mints: [s.inputMint, s.outputMint], claimedProgram: null, dex: typeof s.label === 'string' ? s.label.slice(0, 40) : null, external: { priceCounterPerToken: null, priceUsd: null, liquidityUsd: null, volume24hUsd: null } });
      }
    }
    return [...out.values()];
  }
}
