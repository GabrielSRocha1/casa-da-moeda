import type { Confidence, ConfidenceLevel } from './types.ts';

const ORDER: ConfidenceLevel[] = ['none', 'low', 'medium', 'high'];
export const minLevel = (...l: ConfidenceLevel[]): ConfidenceLevel => l.reduce((a, b) => (ORDER.indexOf(b) < ORDER.indexOf(a) ? b : a), 'high' as ConfidenceLevel);
export const capLevel = (l: ConfidenceLevel, cap: ConfidenceLevel): ConfidenceLevel => minLevel(l, cap);

export interface ChainReadInfo {
  status: string | null;
  verification: 'fixture' | 'live' | null;
  /** A listagem de tokens é completa ou depende de lista explícita? */
  listing?: 'complete' | 'explicit-only';
  truncated?: boolean;
}
/** Confiabilidade de uma leitura on-chain via RPC/adaptador. Nunca é "tempo real". */
export function chainConfidence(i: ChainReadInfo): Confidence {
  const reasons: string[] = ['leitura pontual via RPC: pode estar atrasada em relação ao último bloco'];
  let level: ConfidenceLevel = 'high';
  if (i.status !== 'ready') { level = capLevel(level, 'medium'); reasons.push(`rede com status "${i.status ?? 'desconhecido'}": a identidade da rede não foi confirmada`); }
  if (i.verification !== 'live') { level = capLevel(level, 'low'); reasons.push('adaptador validado apenas com respostas simuladas (fixtures), nunca contra um nó real'); }
  if (i.listing === 'explicit-only') { level = capLevel(level, 'medium'); reasons.push('lista de tokens limitada aos tokens informados: outros tokens podem existir'); }
  if (i.truncated) { level = capLevel(level, 'medium'); reasons.push('lista truncada pelo limite de páginas'); }
  return { level, reasons };
}
/** Preço de terceiros: fresco → medium (nunca "high"; preço não é fato on-chain); antigo → low. */
export function priceConfidence(asOfMs: number | null, nowMs: number, freshMs: number): Confidence {
  if (asOfMs === null || !Number.isFinite(asOfMs)) return { level: 'low', reasons: ['preço sem horário de referência'] };
  const age = nowMs - asOfMs;
  if (age < 0) return { level: 'low', reasons: ['horário do preço está no futuro'] };
  if (age > freshMs) return { level: 'low', reasons: [`preço com ${Math.round(age / 60000)} min de idade (limite ${Math.round(freshMs / 60000)} min)`] };
  return { level: 'medium', reasons: ['preço informado por fonte de terceiros, dentro do prazo de atualização'] };
}
export function combine(parts: Confidence[], extra: string[] = [], cap: ConfidenceLevel = 'medium'): Confidence {
  if (!parts.length) return { level: 'none', reasons: ['sem dados'] };
  const level = capLevel(minLevel(...parts.map((p) => p.level)), cap);
  const reasons = [...new Set([...parts.flatMap((p) => p.reasons), ...extra])];
  return { level, reasons };
}
export const NONE: Confidence = { level: 'none', reasons: ['dado indisponível'] };
