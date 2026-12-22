import type { Timestamp } from '../model/types.ts';
import type { NumLike } from '../model/amount.ts';
import { toBigInt } from '../model/amount.ts';

const MAX_MS = 8_640_000_000_000_000;
export function tsFromMs(ms: number | bigint): Timestamp | null {
  const n = typeof ms === 'bigint' ? Number(ms) : ms;
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MS) return null;
  return { unixMs: n, iso: new Date(n).toISOString() };
}
export const tsFromSeconds = (s: NumLike): Timestamp | null => tsFromMs(toBigInt(s) * 1000n);
export const tsFromMillis = (ms: NumLike): Timestamp | null => tsFromMs(toBigInt(ms));
/** Aptos: microssegundos desde a época Unix. */
export const tsFromMicros = (us: NumLike): Timestamp | null => tsFromMs(toBigInt(us) / 1000n);
/** XRP Ledger: segundos desde 2000-01-01T00:00:00Z. */
export const tsFromRippleSeconds = (s: NumLike): Timestamp | null => tsFromMs((toBigInt(s) + 946684800n) * 1000n);
export function tsFromIso(iso: string): Timestamp | null {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : { unixMs: t, iso: new Date(t).toISOString() };
}
