// Fonte de preço "kiryat-scan" para o Price Intelligence do Ident.
// O Ident LÊ o relatório público do motor de preço do Scan. Só aceita o preço de mercado quando o Scan o declara
// PRICE_AVAILABLE (calculado em pool conferido na rede, líquido, recente e sem disputa). Qualquer outro estado vira
// "fonte sem preço", com o estado no código do erro. O preço de referência do cofre NÃO entra como preço de mercado:
// ele sai por `vaultQuote`, numa categoria à parte (preço do cofre), lido do mesmo relatório.
import { err } from '../core/errors.js';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DEC = /^\d+(\.\d+)?$/;

export function kiryatScanSource({ baseUrl, fetchFn = globalThis.fetch, timeoutMs = 20_000 }) {
  const u = new URL(baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('KIRYAT_SCAN_URL deve usar https (http só para 127.0.0.1/localhost)');
  if (u.username || u.password) throw new Error('KIRYAT_SCAN_URL não pode conter credenciais');
  const root = baseUrl.replace(/\/+$/, '');
  // Mercado e cofre saem do mesmo relatório: pedidos simultâneos do mesmo mint compartilham uma única chamada ao Scan.
  const pending = new Map();
  function report({ network, address }) {
    if (network !== 'solana') return Promise.reject(err('SOURCE_UNSUPPORTED_NETWORK', network));
    if (!B58.test(address)) return Promise.reject(err('INVALID_ADDRESS', 'Mint inválido.', 400));
    let p = pending.get(address);
    if (!p) {
      p = (async () => {
        const url = `${root}/api/v1/price/tokens/${address}`;
        let res; let j;
        try { res = await fetchFn(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }); j = await res.json(); } catch { throw err('SCAN_UNAVAILABLE', 'Kiryat Scan indisponível.', 502); }
        if (res.status === 404) throw err('SOURCE_NO_PRICE', 'O Scan não acompanha este token ou o motor de preço está desligado.');
        const d = j?.data;
        if (res.status !== 200 || !d || d.mint !== address || typeof d.state !== 'string') throw err('SCAN_BAD_RESPONSE', 'Resposta inesperada do Kiryat Scan.', 502);
        return { d, url };
      })().finally(() => pending.delete(address));
      pending.set(address, p);
    }
    return p;
  }
  return {
    id: 'kiryat-scan', name: 'Kiryat Scan (pools conferidos on-chain)', kind: 'onchain_pool_engine',
    // O primeiro cálculo do Scan lê a rede e pode passar do limite padrão por fonte; esta fonte espera o próprio prazo (ERR-021).
    timeoutMs,
    async quote({ network, address }) {
      const { d, url } = await report({ network, address });
      const m = d.marketPrice;
      if (d.state !== 'PRICE_AVAILABLE') throw err(`SCAN_${d.state}`, 'O Scan não declara preço de mercado confiável para este token.');
      const asOf = Date.parse(m?.timestamp ?? '');
      if (!m || !DEC.test(m.usd ?? '') || !(Number(m.usd) > 0) || !Number.isFinite(asOf) || !B58.test(m.pool ?? '') || m.mint !== address) throw err('SCAN_BAD_RESPONSE', 'Preço em formato inesperado na resposta do Kiryat Scan.', 502);
      const liq = DEC.test(d.poolLiquidity?.usd ?? '') ? Number(d.poolLiquidity.usd) : undefined;
      return { price: Number(m.usd), currency: 'USD', asOf, asOfBasis: 'onchain_pool_read_time', liquidityUsd: liq, poolAddress: m.pool, url };
    },
    /**
     * Preço que o CONTRATO do cofre pratica (política do ativo, lida na rede pelo Scan). Não é preço de mercado.
     * Lança erro quando o token não tem cofre, o cofre está pausado ou o dado vem malformado — nunca devolve um número presumido.
     */
    async vaultQuote({ network, address }) {
      const { d, url } = await report({ network, address });
      const r = d.referencePrice;
      if (!r || r.usd == null) throw err('SCAN_NO_VAULT_PRICE', 'O Scan não tem preço de cofre para este token.');
      const asOf = Date.parse(r.timestamp ?? '');
      if (!DEC.test(r.usd) || !(Number(r.usd) > 0) || !Number.isFinite(asOf) || r.mint !== address || !B58.test(r.pool ?? '') || r.reliability === 'none') throw err('SCAN_BAD_RESPONSE', 'Preço do cofre em formato inesperado na resposta do Kiryat Scan.', 502);
      if (r.paused === true) throw err('SCAN_VAULT_PAUSED', 'O cofre está pausado: não pratica preço agora.');
      const feeBps = Number.isInteger(r.feeBps) && r.feeBps >= 0 && r.feeBps <= 10_000 ? r.feeBps : null;
      return { price: r.usd, currency: 'USD', asOf, asOfBasis: 'onchain_vault_read_time', vaultAddress: r.pool, programId: B58.test(r.programId ?? '') ? r.programId : null, phase: r.phase === 1 || r.phase === 2 ? r.phase : null, feeBps, method: typeof r.method === 'string' ? r.method.slice(0, 120) : null, url };
    },
  };
}
