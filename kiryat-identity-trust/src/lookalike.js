// Detecção de tokens falsos que imitam nome, símbolo ou logotipo de tokens oficiais.
// Princípio: identidade é (rede, endereço). Nome/símbolo/logo só servem para ALERTAR semelhança.

// i, l, 1, | e ! formam uma única classe visual ('l'): "Kiryat" ~ "KIRYAT" ~ "K1RYAT" ~ "Klryat".
const CONFUSABLES = {
  '0': 'o', '1': 'l', '|': 'l', '!': 'l', 'i': 'l', '5': 's', '$': 's', '3': 'e', '4': 'a', '@': 'a', '8': 'b', '7': 't', '9': 'g',
  // cirílico / grego / outros visualmente idênticos
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'l', 'ј': 'j', 'ѕ': 's', 'һ': 'h', 'к': 'k', 'м': 'm', 'н': 'h', 'т': 't', 'в': 'b',
  'α': 'a', 'ο': 'o', 'ρ': 'p', 'ν': 'v', 'υ': 'u', 'ι': 'l', 'κ': 'k', 'τ': 't', 'χ': 'x', 'β': 'b', 'η': 'n',
  'ı': 'l', 'ł': 'l', 'ø': 'o', 'đ': 'd',
};

/** Texto "cru" normalizado: NFKC, minúsculas, sem acentos/zero-width/espaços/pontuação. */
export function normalizeRaw(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[​-‏⁠﻿]/g, '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$@|!]/gu, '');
}
/** Dobra caracteres confundíveis para um esqueleto comparável. */
export function skeleton(s) {
  let out = '';
  for (const ch of normalizeRaw(s)) out += CONFUSABLES[ch] ?? ch;
  return out.replace(/[^a-z0-9]/g, '').replace(/rn/g, 'm').replace(/vv/g, 'w');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
export function similarity(a, b) {
  const m = Math.max(a.length, b.length);
  return m === 0 ? 1 : 1 - levenshtein(a, b) / m;
}

/**
 * Compara um candidato com tokens oficiais. Retorna lista de correspondências suspeitas.
 * @param candidate {network,address,name,symbol,logoSha256?}
 * @param officialTokens registros oficiais (qualquer status exceto o próprio candidato)
 */
export function findLookalikes(candidate, officialTokens) {
  const cSymRaw = normalizeRaw(candidate.symbol);
  const cSymSk = skeleton(candidate.symbol);
  const cNameSk = skeleton(candidate.name);
  const matches = [];
  for (const t of officialTokens) {
    if (t.network === candidate.network && t.address === candidate.address) continue;
    const reasons = [];
    const tSymRaw = normalizeRaw(t.symbol);
    const tSymSk = skeleton(t.symbol);
    const tNameSk = skeleton(t.name);
    if (cSymRaw && cSymRaw === tSymRaw) reasons.push({ code: 'SYMBOL_IDENTICAL', severity: 'high' });
    else if (cSymSk && cSymSk === tSymSk) reasons.push({ code: 'SYMBOL_CONFUSABLE', severity: 'high' });
    else if (cSymSk.length >= 3 && tSymSk.length >= 3 && levenshtein(cSymSk, tSymSk) <= 1) reasons.push({ code: 'SYMBOL_NEAR', severity: 'medium' });
    else if (tSymSk.length >= 4 && cSymSk.includes(tSymSk) && cSymSk !== tSymSk) reasons.push({ code: 'SYMBOL_EMBEDS_OFFICIAL', severity: 'medium' });
    if (cNameSk && cNameSk === tNameSk) reasons.push({ code: 'NAME_IDENTICAL', severity: 'high' });
    else if (cNameSk.length >= 5 && tNameSk.length >= 5 && similarity(cNameSk, tNameSk) >= 0.85) reasons.push({ code: 'NAME_SIMILAR', severity: 'medium' });
    if (candidate.logoSha256 && t.logo?.sha256 && candidate.logoSha256 === t.logo.sha256) reasons.push({ code: 'LOGO_IDENTICAL', severity: 'high' });
    if (reasons.length) {
      matches.push({
        officialTokenKey: t.key,
        officialName: t.name, officialSymbol: t.symbol,
        officialNetwork: t.network, officialAddress: t.address,
        officialStatus: t.status,
        reasons,
        severity: reasons.some((r) => r.severity === 'high') ? 'high' : 'medium',
      });
    }
  }
  return matches.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}

/**
 * Veredito sobre um candidato (consulta pública).
 * "unknown_no_match" NÃO significa seguro: apenas que não há semelhança com registros Kiryat.
 */
export function classifyCandidate(candidate, tokensByKey, allTokens, flaggedSuspects = []) {
  const key = `${candidate.network}:${candidate.address}`;
  const known = tokensByKey.get(key);
  if (known) {
    const verdict = known.status === 'verified' ? 'official_verified'
      : known.status === 'revoked' ? 'revoked'
        : known.status === 'suspended' ? 'suspended' : 'registered_unverified';
    return { verdict, tokenKey: key, matches: [], note: verdict === 'official_verified' ? 'Registro oficial Kiryat verificado.' : 'Registro Kiryat existe, mas não está com status verificado.' };
  }
  const matches = findLookalikes(candidate, allTokens);
  const flagged = flaggedSuspects.find((s) => s.key === key);
  if (matches.length || flagged) {
    return {
      verdict: 'suspected_impersonation', matches, flagged: flagged ?? null,
      note: 'Este endereço NÃO é um token oficial Kiryat, mas imita nome, símbolo ou logotipo de um registro oficial.',
    };
  }
  return { verdict: 'unknown_no_match', matches: [], note: 'Não consta no registro Kiryat e não há semelhança detectada. Isto não atesta segurança do token.' };
}
