import { ChainIntelError } from '../model/errors.ts';
import type { AssetRef, NetworkDescriptor } from '../model/types.ts';
import { RawNumber, type NumLike } from '../model/amount.ts';
import { asObj, str } from '../util/json.ts';

export const nativeRef = (d: NetworkDescriptor): AssetRef => ({ kind: 'native', id: null, symbol: d.nativeAsset.symbol, decimals: d.nativeAsset.decimals, standard: 'native' });
export const tokenRef = (id: string, standard: string, symbol: string | null, decimals: number | null): AssetRef => ({ kind: 'token', id, symbol, decimals, standard });

export const notFound = (d: NetworkDescriptor, what: string): ChainIntelError => new ChainIntelError('not_found', `${what} not found on ${d.networkId}`, { network: d.networkId });
export const inconsistent = (d: NetworkDescriptor, why: string): ChainIntelError => new ChainIntelError('data_inconsistent', `unexpected data from ${d.networkId}: ${why}`, { network: d.networkId, retriable: false });

/** Quantidade hexadecimal "0x…" (ou decimal) → bigint. */
export function qty(x: unknown): bigint {
  const s = str(x);
  if (s === null) throw new RangeError('missing quantity');
  return BigInt(s.startsWith('0x') && s.length === 2 ? '0x0' : s);
}
export const qtyOrNull = (x: unknown): bigint | null => (x === null || x === undefined ? null : qty(x));
export const decStr = (x: unknown): string | null => {
  const q = qtyOrNull(x);
  return q === null ? null : q.toString();
};

/** Ajuda para respostas que alternam entre string/number/RawNumber. */
export const numLike = (x: unknown): NumLike => {
  if (typeof x === 'number' || typeof x === 'string' || typeof x === 'bigint' || x instanceof RawNumber) return x;
  throw new RangeError('expected a numeric value');
};

export const cursorEncode = (o: Record<string, string | number | null>): string => Buffer.from(JSON.stringify(o)).toString('base64url');
export function cursorDecode(c: string | undefined): Record<string, any> | null {
  if (!c) return null;
  try {
    const o = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
    return asObj(o);
  } catch {
    throw new ChainIntelError('invalid_input', 'invalid cursor');
  }
}
export const pickDefined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

import type { EndpointPool } from '../transport/http.ts';

/** GET JSON de uma API REST: 404 → not_found; demais 4xx → upstream_error (sem vazar o corpo). */
export async function getJson(pool: EndpointPool, d: NetworkDescriptor, path: string, query?: Record<string, string | number | undefined>, what = 'resource'): Promise<unknown> {
  const r = await pool.json('GET', path, query ? { query } : {});
  if (r.status === 404) throw notFound(d, what);
  if (r.status >= 400) throw new ChainIntelError('upstream_error', `${d.networkId} API returned ${r.status} for ${what}`, { network: d.networkId, retriable: false });
  return r.json;
}
export async function postJson(pool: EndpointPool, d: NetworkDescriptor, path: string, body: unknown, what = 'resource'): Promise<unknown> {
  const r = await pool.json('POST', path, { body });
  if (r.status === 404) throw notFound(d, what);
  if (r.status >= 400) throw new ChainIntelError('upstream_error', `${d.networkId} API returned ${r.status} for ${what}`, { network: d.networkId, retriable: false });
  return r.json;
}
