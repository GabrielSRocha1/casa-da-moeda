import { ChainIntelError } from '../model/errors.ts';

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
/**
 * Detecta entradas que parecem SEGREDOS (seed phrase, chave privada). O Kiryat só aceita endereços públicos.
 * Heurística deliberadamente conservadora; um falso positivo só pede que o usuário confira o valor.
 */
export function looksLikeSecret(text: string): boolean {
  const t = text.trim();
  if (/\s/.test(t)) {
    const w = t.split(/\s+/);
    if ([12, 15, 18, 21, 24].includes(w.length) && w.every((x) => /^[a-z]{3,8}$/.test(x))) return true; // frase mnemônica BIP-39
    if (w.length >= 11 && w.every((x) => /^[a-zA-Z]{2,12}$/.test(x))) return true;
    return false;
  }
  if (/^[0-9a-fA-F]{64}$/.test(t)) return true; // 32 bytes em hex SEM prefixo 0x (chave privada EVM)
  if ((t.length === 51 || t.length === 52) && /^[5KLc9]/.test(t) && B58.test(t)) return true; // WIF
  if (/^(xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]{100,120}$/.test(t)) return true; // chave estendida privada
  return false;
}
export const SECRET_MESSAGE = 'O valor informado parece ser uma seed phrase ou chave privada. O Kiryat só aceita ENDEREÇOS PÚBLICOS e nunca pede segredos: o valor não foi processado nem armazenado. Se isso era um segredo real, considere-o comprometido e transfira seus fundos para uma carteira nova.';
/** Lança sem repetir o valor na mensagem (a entrada pode ser um segredo). */
export function rejectSecrets(values: string[]): void {
  for (const v of values) if (looksLikeSecret(v)) throw new ChainIntelError('invalid_input', SECRET_MESSAGE);
}
