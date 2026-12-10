/**
 * Validação de CPF e CNPJ (dígitos verificadores) — sem dependências externas.
 * Aceita entrada com ou sem máscara; valida pelos dígitos.
 */

export type DocKind = 'cpf' | 'cnpj';

export function onlyDigits(v: string): string {
  return String(v || '').replace(/\D/g, '');
}

/** Rejeita sequências de um único dígito (ex.: 000..., 111...), que passam na conta mas são inválidas. */
function allSame(s: string): boolean {
  return /^(\d)\1+$/.test(s);
}

export function isValidCpf(value: string): boolean {
  const d = onlyDigits(value);
  if (d.length !== 11 || allSame(d)) return false;
  const digit = (len: number): number => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

export function isValidCnpj(value: string): boolean {
  const d = onlyDigits(value);
  if (d.length !== 14 || allSame(d)) return false;
  const digit = (len: number): number => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * weights[i]!;
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return digit(12) === Number(d[12]) && digit(13) === Number(d[13]);
}

/** Classifica e valida. Retorna o tipo e os dígitos normalizados, ou null se inválido. */
export function validateCpfCnpj(value: string): { kind: DocKind; digits: string } | null {
  const d = onlyDigits(value);
  if (d.length === 11) return isValidCpf(d) ? { kind: 'cpf', digits: d } : null;
  if (d.length === 14) return isValidCnpj(d) ? { kind: 'cnpj', digits: d } : null;
  return null;
}

/** Máscara parcial para exibição/log, sem vazar o documento completo (mostra início e fim). */
export function maskCpfCnpj(value: string): string {
  const d = onlyDigits(value);
  if (d.length === 11) return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.***.***/****-${d.slice(12)}`;
  return '***';
}
