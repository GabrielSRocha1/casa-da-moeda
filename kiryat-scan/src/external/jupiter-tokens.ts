import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import { getJson, num } from '../pools/sources.ts';
import type { Transport } from '../transport/http.ts';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const obj = (x: unknown): Record<string, any> => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : {});
const str = (x: unknown): string | null => (typeof x === 'string' && x.length > 0 && x.length <= 200 ? x : null);
const int = (x: unknown): number | null => (typeof x === 'number' && Number.isInteger(x) && x >= 0 ? x : null);
const bool = (x: unknown): boolean | null => (typeof x === 'boolean' ? x : null);

/** O que a Jupiter DECLARA sobre um token. Não é verificação do Kiryat nem preço de mercado. */
export interface ExternalListing {
  source: 'jupiter-tokens';
  /** false = a Jupiter não conhece este mint (resposta vazia). Não é erro. */
  known: boolean;
  fetchedAt: string;
  name: string | null; symbol: string | null; decimals: number | null;
  isVerified: boolean | null; tags: string[]; organicScoreLabel: string | null;
  holderCount: number | null; usdPrice: string | null; liquidityUsd: string | null;
  firstPool: string | null;
  audit: { mintAuthorityDisabled: boolean | null; freezeAuthorityDisabled: boolean | null; topHoldersPercentage: number | null } | null;
}
export interface ExternalListingSource { readonly id: string; get(mint: string, now: number): Promise<ExternalListing> }

/** Jupiter Token API v2: `GET /tokens/v2/search?query=<mint>`. Mint desconhecido responde lista vazia. */
export class JupiterTokenSource implements ExternalListingSource {
  readonly id = 'jupiter-tokens';
  private readonly o: { transport: Transport; baseUrl: string; timeoutMs: number };
  constructor(o: { transport: Transport; baseUrl?: string; timeoutMs?: number }) { this.o = { baseUrl: MARKET_ENDPOINTS.jupiterTokens, timeoutMs: 10_000, ...o }; }
  async get(mint: string, now: number): Promise<ExternalListing> {
    if (!B58.test(mint)) throw new ChainIntelError('invalid_input', 'mint must be a Solana address');
    const u = new URL(this.o.baseUrl.replace(/\/+$/, '') + '/search');
    u.searchParams.set('query', mint);
    const { status, json } = await getJson(this.o.transport, u.toString(), this.o.timeoutMs);
    if (status === 401 || status === 403) throw new ChainIntelError('upstream_error', 'Jupiter refused the API key', { retriable: false });
    if (status !== 200 || !Array.isArray(json)) throw new ChainIntelError('upstream_error', 'unexpected Jupiter token response', { retriable: false });
    const empty: ExternalListing = { source: 'jupiter-tokens', known: false, fetchedAt: new Date(now).toISOString(), name: null, symbol: null, decimals: null, isVerified: null, tags: [], organicScoreLabel: null, holderCount: null, usdPrice: null, liquidityUsd: null, firstPool: null, audit: null };
    // a busca aceita nome e símbolo: só vale a entrada cujo id é exatamente o mint pedido
    const hit = json.map(obj).find((t) => t.id === mint);
    if (!hit) return empty;
    const dec = int(hit.decimals);
    if (dec === null || dec > 18) throw new ChainIntelError('data_inconsistent', 'Jupiter token entry without valid decimals', { retriable: false });
    const a = hit.audit === undefined || hit.audit === null ? null : obj(hit.audit);
    const price = num(hit.usdPrice), liq = num(hit.liquidity), top = Number(a?.topHoldersPercentage);
    return {
      ...empty, known: true, name: str(hit.name), symbol: str(hit.symbol), decimals: dec, isVerified: bool(hit.isVerified),
      tags: Array.isArray(hit.tags) ? hit.tags.filter((x: unknown): x is string => typeof x === 'string').slice(0, 20) : [],
      organicScoreLabel: str(hit.organicScoreLabel), holderCount: int(hit.holderCount),
      usdPrice: price !== null && Number(price) > 0 ? price : null, liquidityUsd: liq !== null && Number(liq) >= 0 ? liq : null,
      firstPool: str(obj(hit.firstPool).id),
      audit: a ? { mintAuthorityDisabled: bool(a.mintAuthorityDisabled), freezeAuthorityDisabled: bool(a.freezeAuthorityDisabled), topHoldersPercentage: Number.isFinite(top) && top >= 0 && top <= 100 ? top : null } : null,
    };
  }
}
