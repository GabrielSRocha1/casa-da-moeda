import { ChainIntelError } from '../model/errors.ts';
import { RawNumber } from '../model/amount.ts';

/**
 * Parse de JSON sem perda numérica: todo número que não seja inteiro seguro vira `RawNumber` (texto original).
 * Evita corromper saldos/supplies acima de 2^53 e decimais (ex.: BTC "0.00000001") — requisito de precisão.
 */
export function parseJsonLossless(text: string): unknown {
  return JSON.parse(text, function (_k: string, v: unknown, ctx?: { source?: string }) {
    if (typeof v === 'number' && ctx?.source !== undefined) {
      if (Number.isSafeInteger(v) && /^-?\d+$/.test(ctx.source)) return v;
      return new RawNumber(ctx.source);
    }
    return v;
  } as never);
}

export type Json = Record<string, any>;
/** Acesso defensivo a campos de respostas externas. */
export const asObj = (x: unknown): Json => (x !== null && typeof x === 'object' && !Array.isArray(x) && !(x instanceof RawNumber) ? (x as Json) : {});
export const asArr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
export const str = (x: unknown): string | null => (typeof x === 'string' ? x : x instanceof RawNumber ? x.text : typeof x === 'number' ? String(x) : null);
export function toInt(x: unknown): number | null {
  if (typeof x === 'number' && Number.isSafeInteger(x)) return x;
  const s = str(x);
  if (s !== null && /^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** Como asObj, mas uma resposta primária que não é objeto é dado inconsistente — nunca vira um registro "vazio". */
export function strictObj(x: unknown, what = 'response'): Json {
  if (x !== null && typeof x === 'object' && !Array.isArray(x) && !(x instanceof RawNumber)) return x as Json;
  throw new ChainIntelError('data_inconsistent', `unexpected upstream data shape (${what})`, { retriable: false });
}
