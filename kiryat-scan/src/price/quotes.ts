import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import { getJson, num } from '../pools/sources.ts';
import type { Transport } from '../transport/http.ts';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const obj = (x: unknown): Record<string, any> => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : {});
const bad = (m: string): ChainIntelError => new ChainIntelError('upstream_error', m, { retriable: false });

/**
 * Cotação em dólar que um PROVEDOR EXTERNO informa para um mint. Serve para duas coisas, sempre com o nome da fonte:
 * converter para dólar o ativo do outro lado do pool (SOL, USDC…) e comparar com o preço que o Scan calculou na rede.
 * Nunca vira "preço de mercado" sozinha.
 */
export interface UsdQuote {
  source: string;
  usd: string;
  /** Momento da cotação (ms). */
  at: number;
  /** provider = horário informado pelo provedor; fetched = horário em que o Scan consultou. */
  basis: 'provider' | 'fetched';
  liquidityUsd: string | null;
}
export interface UsdQuoteSource { readonly id: string; quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> }
interface Options { transport: Transport; baseUrl?: string; timeoutMs?: number }
/** HTTP → erro com a causa certa (chave recusada, limite, fora do ar), para o relatório dizer por que a fonte ficou de fora. */
const gate = (name: string, status: number): void => {
  if (status === 401 || status === 403) throw new ChainIntelError('upstream_error', `${name} refused the API key`, { retriable: false });
  if (status === 429) throw new ChainIntelError('rate_limited', `${name} rate limit reached`, { retriable: true });
  if (status >= 500) throw new ChainIntelError('upstream_unavailable', `${name} unavailable (HTTP ${status})`, { retriable: true });
};
const check = (mints: string[]): void => { if (!mints.length || mints.length > 30 || mints.some((m) => !B58.test(m))) throw new ChainIntelError('invalid_input', 'mints must be 1–30 Solana addresses'); };
const positive = (x: unknown): string | null => { const s = num(x); return s !== null && Number(s) > 0 ? s : null; };

/** Jupiter Price API (pública). */
export class JupiterPriceSource implements UsdQuoteSource {
  readonly id = 'jupiter';
  private readonly o: Required<Options>;
  constructor(o: Options) { this.o = { baseUrl: MARKET_ENDPOINTS.jupiterPrice, timeoutMs: 10_000, ...o }; }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    check(mints);
    const u = new URL(this.o.baseUrl);
    u.searchParams.set('ids', mints.join(','));
    const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs);
    gate('Jupiter', status);
    if (status !== 200 || json === null || typeof json !== 'object' || Array.isArray(json)) throw bad('unexpected Jupiter price response');
    const out = new Map<string, UsdQuote>();
    for (const m of mints) { const r = obj(obj(json)[m]); const usd = positive(r.usdPrice); if (usd) out.set(m, { source: this.id, usd, at: now, basis: 'fetched', liquidityUsd: num(r.liquidity) }); }
    return out;
  }
}

/** Raydium (API pública v3): preço em dólar por mint. */
export class RaydiumPriceSource implements UsdQuoteSource {
  readonly id = 'raydium';
  private readonly o: Required<Options>;
  constructor(o: Options) { this.o = { baseUrl: MARKET_ENDPOINTS.raydium, timeoutMs: 10_000, ...o }; }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    check(mints);
    const u = new URL('/mint/price', this.o.baseUrl);
    u.searchParams.set('mints', mints.join(','));
    const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs);
    const data = obj(json).data;
    gate('Raydium', status);
    if (status !== 200 || obj(json).success !== true || data === null || typeof data !== 'object' || Array.isArray(data)) throw bad('unexpected Raydium price response');
    const out = new Map<string, UsdQuote>();
    for (const m of mints) { const usd = positive(obj(data)[m]); if (usd) out.set(m, { source: this.id, usd, at: now, basis: 'fetched', liquidityUsd: null }); }
    return out;
  }
}

/** DexScreener (API pública): para cada mint, o par de maior liquidez em que ele é o ativo base. */
export class DexScreenerPriceSource implements UsdQuoteSource {
  readonly id = 'dexscreener';
  private readonly o: Required<Options>;
  constructor(o: Options) { this.o = { baseUrl: MARKET_ENDPOINTS.dexscreener, timeoutMs: 10_000, ...o }; }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    check(mints);
    const { status, json } = await getJson(this.o.transport, new URL(`/tokens/v1/solana/${mints.join(',')}`, this.o.baseUrl).toString(), this.o.timeoutMs);
    gate('DexScreener', status);
    if (status !== 200 || !Array.isArray(json)) throw bad('unexpected DexScreener response');
    const best = new Map<string, { usd: string; liq: number }>();
    for (const r of json) {
      const p = obj(r), base = obj(p.baseToken).address, usd = positive(p.priceUsd), liq = Number(obj(p.liquidity).usd);
      if (p.chainId !== 'solana' || typeof base !== 'string' || !mints.includes(base) || !usd || !Number.isFinite(liq) || liq <= 0) continue;
      const cur = best.get(base);
      if (!cur || liq > cur.liq) best.set(base, { usd, liq });
    }
    const out = new Map<string, UsdQuote>();
    for (const [m, b] of best) out.set(m, { source: this.id, usd: b.usd, at: now, basis: 'fetched', liquidityUsd: String(b.liq) });
    return out;
  }
}

/** Birdeye (exige chave do operador, enviada em cabeçalho; nunca na URL). */
export class BirdeyePriceSource implements UsdQuoteSource {
  readonly id = 'birdeye';
  private readonly o: Required<Options>;
  private readonly key: string | null;
  /** `authByTransport`: a chave é posta pelo adaptador do provedor (cabeçalho), e a fonte não a conhece. */
  constructor(o: Options & { apiKey?: string; authByTransport?: boolean }) {
    if (!o.authByTransport && (!o.apiKey || /\s/.test(o.apiKey))) throw new Error('Birdeye: chave de API ausente ou inválida');
    this.key = o.authByTransport ? null : o.apiKey!;
    this.o = { baseUrl: MARKET_ENDPOINTS.birdeye, timeoutMs: 10_000, transport: o.transport, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) };
  }
  async quote(mints: string[], now: number): Promise<Map<string, UsdQuote>> {
    check(mints);
    const out = new Map<string, UsdQuote>();
    let answered = 0;
    for (const m of mints) {
      const u = new URL('/defi/price', this.o.baseUrl);
      u.searchParams.set('address', m);
      u.searchParams.set('include_liquidity', 'true');
      const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs, { ...(this.key ? { 'x-api-key': this.key } : {}), 'x-chain': 'solana' });
      if (status === 401 || status === 403) throw new ChainIntelError('upstream_error', 'Birdeye refused the API key', { retriable: false });
      if (status === 429) throw new ChainIntelError('rate_limited', 'Birdeye rate limit reached', { retriable: true });
      if (status !== 200 || obj(json).success !== true) continue;
      answered++;
      const d = obj(obj(json).data), usd = positive(d.value), t = Number(d.updateUnixTime);
      if (usd) out.set(m, { source: this.id, usd, ...(Number.isFinite(t) && t > 0 ? { at: t * 1000, basis: 'provider' as const } : { at: now, basis: 'fetched' as const }), liquidityUsd: num(d.liquidity) });
    }
    if (answered === 0) throw bad('Birdeye returned no usable answer');
    return out;
  }
}
