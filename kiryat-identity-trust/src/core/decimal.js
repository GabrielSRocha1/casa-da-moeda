// Aritmética decimal exata com BigInt (sem float para valores financeiros).
import { err } from './errors.js';

export const SCALE = 6; // micro-unidades (1e-6)

export function parseDec(input, scale = SCALE) {
  if (typeof input === 'bigint') return input * 10n ** BigInt(scale);
  if (typeof input !== 'string') throw err('INVALID_DECIMAL', 'Valores monetários devem ser strings decimais.');
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw err('INVALID_DECIMAL', `Decimal inválido: "${input}"`);
  const [i, f = ''] = s.split('.');
  if (f.length > scale && /[1-9]/.test(f.slice(scale))) {
    throw err('DECIMAL_PRECISION', `Mais de ${scale} casas decimais significativas: "${input}"`);
  }
  return BigInt(i + (f + '0'.repeat(scale)).slice(0, scale));
}

export function fmtDec(big, scale = SCALE) {
  const neg = big < 0n;
  let v = neg ? -big : big;
  const base = 10n ** BigInt(scale);
  const i = v / base;
  let f = (v % base).toString().padStart(scale, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + i.toString() + (f ? '.' + f : '');
}

/** Converte quantidade bruta (unidades mínimas, string inteira) em decimal escalado. */
export function rawToScaled(raw, decimals, scale = SCALE) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw err('INVALID_RAW_AMOUNT', 'Quantidade bruta deve ser inteiro em string.');
  return (BigInt(raw) * 10n ** BigInt(scale)) / 10n ** BigInt(decimals);
}

/** a (escalado) * b (escalado) -> escalado */
export function mulScaled(a, b, scale = SCALE) {
  return (a * b) / 10n ** BigInt(scale);
}

/** Razão em basis points (1 bp = 0,01%). Retorna null se divisor <= 0. */
export function ratioBps(num, den) {
  if (den <= 0n) return null;
  return (num * 10000n) / den;
}

export function bpsToPct(bps) {
  if (bps === null || bps === undefined) return null;
  const n = Number(bps);
  return Math.round(n) / 100;
}
