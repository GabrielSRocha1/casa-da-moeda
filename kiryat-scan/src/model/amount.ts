/**
 * Valores monetários sem perda de precisão. Nunca usa `number` para quantias.
 *  - `value`: decimal exato em texto ("1.5", "0.00000001"), sem zeros à direita.
 *  - `raw`: inteiro em unidades mínimas (wei, lamports, satoshis…) quando a rede usa inteiros; `null` em redes de
 *    decimal nativo (ex.: IOUs do XRP Ledger, que têm até 16 dígitos significativos e expoente).
 *  - `decimals`: casas decimais da unidade mínima; `null` quando desconhecido (ex.: token sem metadados).
 *    Com `decimals === null`, `value` é igual a `raw` (unidade mínima) — nunca se inventa escala.
 */
export interface Amount {
  raw: string | null;
  decimals: number | null;
  value: string;
}

/** Número JSON preservado como texto original (ver transport/lossless-json.ts). */
export class RawNumber {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  toString(): string {
    return this.text;
  }
  toJSON(): string {
    return this.text;
  }
}
export type NumLike = number | string | bigint | RawNumber;

/** Expande notação científica para decimal exato. Rejeita valores não numéricos. */
export function toDecimalString(x: NumLike): string {
  if (typeof x === 'bigint') return x.toString();
  let s = x instanceof RawNumber ? x.text : typeof x === 'number' ? (Number.isFinite(x) ? String(x) : '') : x.trim();
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) throw new RangeError(`not a decimal number: ${String(s).slice(0, 40)}`);
  const sign = m[1] === '-' ? '-' : '';
  let int = m[2]!;
  let frac = m[3] ?? '';
  const exp = m[4] ? parseInt(m[4], 10) : 0;
  if (Math.abs(exp) > 400) throw new RangeError('exponent out of range');
  if (exp > 0) {
    const take = frac.slice(0, exp);
    int += take.padEnd(exp, '0');
    frac = frac.slice(exp);
  } else if (exp < 0) {
    const pad = int.padStart(-exp + 1, '0');
    frac = pad.slice(pad.length + exp) + frac;
    int = pad.slice(0, pad.length + exp);
  }
  int = int.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  s = frac ? `${int}.${frac}` : int;
  return sign && s !== '0' ? sign + s : s;
}

export function toBigInt(x: NumLike): bigint {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') {
    if (!Number.isSafeInteger(x)) throw new RangeError('unsafe integer: use a string/RawNumber');
    return BigInt(x);
  }
  const s = x instanceof RawNumber ? x.text : x.trim();
  if (/^0x[0-9a-fA-F]+$/.test(s)) return BigInt(s);
  if (!/^[+-]?\d+$/.test(s)) throw new RangeError(`not an integer: ${s.slice(0, 40)}`);
  return BigInt(s);
}

export function formatUnits(raw: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new RangeError('invalid decimals');
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const s = abs.toString().padStart(decimals + 1, '0');
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return (neg ? '-' : '') + (frac ? `${int}.${frac}` : int);
}

/** Converte decimal exato → inteiro de unidades mínimas. Falha (não arredonda) se houver casas a mais. */
export function parseUnits(value: string, decimals: number): bigint {
  const d = toDecimalString(value);
  const neg = d.startsWith('-');
  const [i, f = ''] = (neg ? d.slice(1) : d).split('.');
  if (f.length > decimals) throw new RangeError(`value has more than ${decimals} decimal places`);
  const raw = BigInt(i! + f.padEnd(decimals, '0'));
  return neg ? -raw : raw;
}

export function amountFromRaw(raw: NumLike, decimals: number | null): Amount {
  const r = toBigInt(raw);
  return { raw: r.toString(), decimals, value: decimals === null ? r.toString() : formatUnits(r, decimals) };
}
export function amountFromDecimal(value: NumLike, decimals: number | null = null): Amount {
  const v = toDecimalString(value);
  if (decimals !== null) {
    try {
      return { raw: parseUnits(v, decimals).toString(), decimals, value: v };
    } catch {
      /* mais casas que `decimals`: mantém decimal nativo sem raw inteiro */
    }
  }
  return { raw: null, decimals, value: v };
}
export const ZERO_AMOUNT = (decimals: number | null): Amount => ({ raw: '0', decimals, value: '0' });

export function addAmounts(a: Amount, b: Amount): Amount {
  if (a.raw === null || b.raw === null || a.decimals !== b.decimals) throw new RangeError('cannot add amounts with different scale');
  return amountFromRaw(BigInt(a.raw) + BigInt(b.raw), a.decimals);
}
