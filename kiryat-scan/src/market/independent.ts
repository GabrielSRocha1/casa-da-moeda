import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import { toDecimalString } from '../model/amount.ts';
import { isDec } from '../util/decimal.ts';
import { MarketHttp } from './http.ts';
import type { OnchainMarketSource, OnchainPool, ReferencePrice, ReferenceSource } from './types.ts';

const dec = (x: unknown): string | null => { try { if (typeof x !== 'number' && typeof x !== 'string') return null; const s = toDecimalString(x as number | string); return isDec(s) ? s : null; } catch { return null; } };

/** Fonte independente de referência (CoinGecko, API pública). Usada só para validação cruzada — não é uma exchange. */
export class CoinGeckoSource implements ReferenceSource {
  readonly id = 'coingecko';
  private readonly http: MarketHttp;
  private readonly base: string;
  private readonly headers: Record<string, string>;
  /** `headers` permite a chave de API do operador (cabeçalho), nunca na URL. */
  constructor(o: { http: MarketHttp; baseUrl?: string; headers?: Record<string, string> }) { this.http = o.http; this.base = o.baseUrl ?? MARKET_ENDPOINTS.coingecko; this.headers = o.headers ?? {}; }
  async prices(ids: string[], vs: string) {
    if (!ids.length || ids.length > 20 || ids.some((i) => !/^[a-z0-9._-]{1,60}$/.test(i))) throw new ChainIntelError('invalid_input', 'ids must be 1–20 CoinGecko ids (lowercase)');
    if (!/^[a-z]{3,10}$/.test(vs)) throw new ChainIntelError('invalid_input', 'vs must be a currency code');
    const j = await this.http.get(this.base, 'simple/price', { ids: ids.join(','), vs_currencies: vs, include_24hr_change: 'true', include_24hr_vol: 'true', include_last_updated_at: 'true' }, this.headers);
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new ChainIntelError('upstream_error', 'invalid CoinGecko response', { retriable: false });
    const items: ReferencePrice[] = [];
    for (const [id, v] of Object.entries(j as Record<string, Record<string, unknown>>)) {
      const price = dec(v?.[vs]);
      if (!price) continue;
      const ch = v[`${vs}_24h_change`];
      const up = v.last_updated_at;
      items.push({ id, vs, price, changePct24h: typeof ch === 'number' && Number.isFinite(ch) ? Math.round(ch * 100) / 100 : null, volume24h: dec(v[`${vs}_24h_vol`]), updatedAt: typeof up === 'number' && up > 0 ? new Date(up * 1000).toISOString() : null });
    }
    return { items };
  }
}

/** Adapta o PoolSource do Token Intelligence (PROMPT 08) como fonte on-chain de mercado. */
export function onchainFromPools(id: string, src: { pools(network: string, tokenId: string): Promise<{ items: { address: string; dex: string | null; pair: string | null; liquidityUsd: string | null; volume24hUsd: string | null; createdAt: string | null }[]; asOf: string | null }> }): OnchainMarketSource {
  return {
    id,
    async pools(network, token) {
      const r = await src.pools(network, token);
      const items: OnchainPool[] = r.items.map((p) => ({ network, pool: p.address, dex: p.dex, pair: p.pair, priceUsd: null, liquidityUsd: p.liquidityUsd, volume24hUsd: p.volume24hUsd, createdAt: p.createdAt }));
      return { items, asOf: r.asOf };
    },
  };
}
