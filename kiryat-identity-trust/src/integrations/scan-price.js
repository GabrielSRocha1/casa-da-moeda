// Fonte de preço "kiryat-scan" para o Price Intelligence do Ident.
// O Ident LÊ o relatório público do motor de preço do Scan. Só aceita o preço de mercado quando o Scan o declara
// PRICE_AVAILABLE (calculado em pool conferido na rede, líquido, recente e sem disputa). Qualquer outro estado vira
// "fonte sem preço", com o estado no código do erro. O preço de referência do cofre NÃO entra como preço de mercado.
import { err } from '../core/errors.js';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DEC = /^\d+(\.\d+)?$/;

export function kiryatScanSource({ baseUrl, fetchFn = globalThis.fetch, timeoutMs = 20_000 }) {
  const u = new URL(baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('KIRYAT_SCAN_URL deve usar https (http só para 127.0.0.1/localhost)');
  if (u.username || u.password) throw new Error('KIRYAT_SCAN_URL não pode conter credenciais');
  const root = baseUrl.replace(/\/+$/, '');
  return {
    id: 'kiryat-scan', name: 'Kiryat Scan (pools conferidos on-chain)', kind: 'onchain_pool_engine',
    // O primeiro cálculo do Scan lê a rede e pode passar do limite padrão por fonte; esta fonte espera o próprio prazo (ERR-021).
    timeoutMs,
    async quote({ network, address }) {
      if (network !== 'solana') throw err('SOURCE_UNSUPPORTED_NETWORK', network);
      if (!B58.test(address)) throw err('INVALID_ADDRESS', 'Mint inválido.', 400);
      const url = `${root}/api/v1/price/tokens/${address}`;
      let res; let j;
      try { res = await fetchFn(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }); j = await res.json(); } catch { throw err('SCAN_UNAVAILABLE', 'Kiryat Scan indisponível.', 502); }
      if (res.status === 404) throw err('SOURCE_NO_PRICE', 'O Scan não acompanha este token ou o motor de preço está desligado.');
      const d = j?.data; const m = d?.marketPrice;
      if (res.status !== 200 || !d || d.mint !== address || typeof d.state !== 'string') throw err('SCAN_BAD_RESPONSE', 'Resposta inesperada do Kiryat Scan.', 502);
      if (d.state !== 'PRICE_AVAILABLE') throw err(`SCAN_${d.state}`, 'O Scan não declara preço de mercado confiável para este token.');
      const asOf = Date.parse(m?.timestamp ?? '');
      if (!m || !DEC.test(m.usd ?? '') || !(Number(m.usd) > 0) || !Number.isFinite(asOf) || !B58.test(m.pool ?? '') || m.mint !== address) throw err('SCAN_BAD_RESPONSE', 'Preço em formato inesperado na resposta do Kiryat Scan.', 502);
      const liq = DEC.test(d.poolLiquidity?.usd ?? '') ? Number(d.poolLiquidity.usd) : undefined;
      return { price: Number(m.usd), currency: 'USD', asOf, asOfBasis: 'onchain_pool_read_time', liquidityUsd: liq, poolAddress: m.pool, url };
    },
  };
}
