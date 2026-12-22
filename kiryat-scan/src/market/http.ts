import { ChainIntelError } from '../model/errors.ts';
import type { Transport } from '../transport/http.ts';

export interface MarketHttpOptions { transport: Transport; timeoutMs?: number; maxBytes?: number }
/** Cliente HTTP somente GET para APIs públicas de mercado. Credenciais nunca passam por aqui (ver accounts.ts). */
export class MarketHttp {
  private readonly o: Required<MarketHttpOptions>;
  constructor(o: MarketHttpOptions) { this.o = { timeoutMs: 8000, maxBytes: 2_000_000, ...o }; }
  async get(base: string, path: string, query: Record<string, string | number | undefined> = {}, headers: Record<string, string> = {}): Promise<unknown> {
    const u = new URL(path, base.endsWith('/') ? base : base + '/');
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    const res = await this.o.transport.send({ method: 'GET', url: u.toString(), headers: { accept: 'application/json', ...headers }, timeoutMs: this.o.timeoutMs, maxBytes: this.o.maxBytes });
    let json: unknown = null;
    try { json = res.body ? JSON.parse(res.body) : null; } catch { json = null; }
    if (res.status === 429 || res.status === 418) throw new ChainIntelError('rate_limited', 'market source rate limit reached', { retriable: true });
    if (res.status >= 500) throw new ChainIntelError('upstream_unavailable', `market source error (HTTP ${res.status})`, { retriable: true });
    if (res.status >= 400) {
      const msg = json && typeof json === 'object' ? String((json as Record<string, unknown>).msg ?? (json as Record<string, unknown>).message ?? '') : '';
      throw new ChainIntelError(/invalid symbol|unknown asset pair|instrument id doesn't exist|not found/i.test(msg) ? 'not_found' : 'upstream_error', `market source rejected the request (HTTP ${res.status})${msg ? ': ' + msg.slice(0, 120) : ''}`, { retriable: false });
    }
    if (json === null) throw new ChainIntelError('upstream_error', 'market source returned an invalid response', { retriable: false });
    return json;
  }
}
