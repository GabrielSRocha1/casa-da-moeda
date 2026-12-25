// Leitura do cofre (venda e recompra a preço fixo) que o Kiryat Scan informa para um token.
// O Scan continua somente leitura e serve de INDICAÇÃO: diz qual é a conta de reserva, o preço que o contrato pratica, a
// taxa de venda e a cotação em dólar do ativo de reserva. Endereço do cofre, estoque e saldo da reserva são conferidos e
// lidos de novo pelo Ident na rede (ver LiquidityService.refreshVault). Nenhum valor é presumido: dado ausente ou
// malformado vira erro ou "sem cofre".
import { err } from '../core/errors.js';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DEC = /^\d+(\.\d+)?$/;

export function createScanVaultFeed({ baseUrl, fetchFn = globalThis.fetch, timeoutMs = 20_000 }) {
  const u = new URL(baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('KIRYAT_SCAN_URL deve usar https (http só para 127.0.0.1/localhost)');
  if (u.username || u.password) throw new Error('KIRYAT_SCAN_URL não pode conter credenciais');
  const root = baseUrl.replace(/\/+$/, '');
  return {
    name: 'kiryat-scan',
    /** Devolve { status: 'VAULT_FOUND' | 'NO_VAULT' | 'NOT_TRACKED', vault } só com campos validados no formato. */
    async forToken(mint) {
      if (!B58.test(mint)) throw err('INVALID_ADDRESS', 'Mint inválido.', 400);
      let res; let j;
      try {
        res = await fetchFn(`${root}/api/v1/price/tokens/${mint}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
        j = await res.json();
      } catch { throw err('SCAN_UNAVAILABLE', 'Kiryat Scan indisponível.', 502); }
      if (res.status === 404) return { status: 'NOT_TRACKED', vault: null };
      const d = j?.data;
      if (res.status !== 200 || !d || d.mint !== mint) throw err('SCAN_BAD_RESPONSE', 'Resposta inesperada do Kiryat Scan.', 502);
      const r = d.referencePrice; const rv = d.reserveValue;
      if (!r || r.usd == null || r.source !== 'onchain:vault-policy') return { status: 'NO_VAULT', vault: null };
      const q = r.inQuoteAsset;
      const asOf = Date.parse(r.timestamp ?? '');
      const ok = r.mint === mint && B58.test(r.pool ?? '') && q && B58.test(q.mint ?? '') && DEC.test(q.value ?? '') && Number(q.value) > 0
        && DEC.test(q.usdPerUnit ?? '') && Number(q.usdPerUnit) > 0 && Number.isFinite(asOf) && r.reliability !== 'none'
        && rv && B58.test(rv.vault ?? '') && rv.mint === q.mint && rv.pool === r.pool;
      if (!ok) throw err('SCAN_BAD_RESPONSE', 'Cofre em formato inesperado na resposta do Kiryat Scan.', 502);
      return { status: 'VAULT_FOUND', vault: {
        address: r.pool, programId: B58.test(r.programId ?? '') ? r.programId : null, phase: r.phase === 1 || r.phase === 2 ? r.phase : null, paused: r.paused === true,
        feeBps: Number.isInteger(r.feeBps) && r.feeBps >= 0 && r.feeBps <= 10_000 ? r.feeBps : null,
        priceInQuote: q.value, quoteMint: q.mint, quoteUsdPerUnit: q.usdPerUnit, reserveAccount: rv.vault, asOf,
      } };
    },
  };
}
