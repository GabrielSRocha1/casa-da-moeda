// Situação das submissões a plataformas externas (Fase 7). O serviço NÃO consulta nem submete nada a plataforma
// alguma: lê um arquivo mantido pelo responsável, com o que foi de fato feito e a prova de cada passo.
// Sem arquivo, toda plataforma aparece como NOT_STARTED. Nada é presumido.
import { readFileSync } from 'node:fs';
import { isAddress } from '../solana/keys.js';

export const PLATFORMS = ['jupiter', 'birdeye', 'dexscreener', 'geckoterminal', 'coingecko', 'coinmarketcap', 'solscan', 'phantom', 'okx-web3', 'solflare'];
export const STATES = ['NOT_STARTED', 'SUBMITTED', 'INDEXED', 'PRICE_AVAILABLE', 'VERIFIED_BY_PROVIDER', 'REJECTED'];
// Estados que só valem com prova: o comprovante do envio, ou a página/consulta pública que mostra o resultado.
const NEEDS_EVIDENCE = new Set(['SUBMITTED', 'INDEXED', 'PRICE_AVAILABLE', 'VERIFIED_BY_PROVIDER', 'REJECTED']);
// "Integrada" = a plataforma publica preço ou selo para o token, com prova. Constar no índice não é integração.
const INTEGRATED = new Set(['PRICE_AVAILABLE', 'VERIFIED_BY_PROVIDER']);

/**
 * Formato do arquivo: [{ platform, mint, state, evidence, checkedAt, note? }].
 * Lança se o arquivo existir e estiver fora do formato: um estado sem prova não entra em silêncio.
 */
export function loadIntegrations(file) {
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(err?.code === 'ENOENT' || err?.code === 'EACCES' ? `arquivo de integrações: não foi possível ler (${err.code})` : 'arquivo de integrações: não é JSON válido'); }
  if (!Array.isArray(raw)) throw new Error('arquivo de integrações: precisa ser uma lista');
  const seen = new Set();
  return raw.map((e, i) => {
    const where = `arquivo de integrações, item ${i + 1}`;
    if (!e || !PLATFORMS.includes(e.platform)) throw new Error(`${where}: platform desconhecida`);
    if (!isAddress(e.mint)) throw new Error(`${where}: mint inválido`);
    if (!STATES.includes(e.state)) throw new Error(`${where}: state desconhecido`);
    if (seen.has(e.platform + e.mint)) throw new Error(`${where}: plataforma e mint repetidos`);
    seen.add(e.platform + e.mint);
    const evidence = typeof e.evidence === 'string' && e.evidence.length <= 500 ? e.evidence.trim() : '';
    if (NEEDS_EVIDENCE.has(e.state) && !evidence) throw new Error(`${where}: o estado ${e.state} exige o campo evidence (comprovante ou consulta que o prova)`);
    if (typeof e.checkedAt !== 'string' || Number.isNaN(Date.parse(e.checkedAt))) throw new Error(`${where}: checkedAt deve ser data ISO 8601`);
    return { platform: e.platform, mint: e.mint, state: e.state, evidence: evidence || null, checkedAt: new Date(e.checkedAt).toISOString(), note: typeof e.note === 'string' ? e.note.slice(0, 300) : null };
  });
}

/** Resumo para o painel. `entries` vem de loadIntegrations (ou [] sem arquivo). */
export function integrationsView(entries, configured) {
  const byPlatform = PLATFORMS.map((platform) => {
    const mine = entries.filter((e) => e.platform === platform);
    return { platform, tokens: mine, integrated: mine.filter((e) => INTEGRATED.has(e.state)).length, submitted: mine.filter((e) => e.state === 'SUBMITTED').length, rejected: mine.filter((e) => e.state === 'REJECTED').length };
  });
  return {
    configured, source: 'arquivo mantido pelo responsável; o serviço não consulta as plataformas',
    integratedPlatforms: byPlatform.filter((p) => p.integrated > 0).length,
    submissionsOpen: entries.filter((e) => e.state === 'SUBMITTED').length,
    platforms: byPlatform,
  };
}
