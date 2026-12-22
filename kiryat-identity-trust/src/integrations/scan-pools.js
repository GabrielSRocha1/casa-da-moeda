// Leitura dos pools AMM que o Kiryat Scan descobriu e conferiu na rede.
// O Scan continua somente leitura: é o Ident que BUSCA na API pública do Scan. O que vem de lá é uma indicação —
// o Ident confere por conta própria (conta do pool, programa dono, saldo dos cofres) antes de registrar.
import { err } from '../core/errors.js';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INT = /^\d+$/;

export function createScanPoolFeed({ baseUrl, fetchFn = globalThis.fetch, timeoutMs = 20_000 }) {
  const u = new URL(baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('KIRYAT_SCAN_URL deve usar https (http só para 127.0.0.1/localhost)');
  if (u.username || u.password) throw new Error('KIRYAT_SCAN_URL não pode conter credenciais');
  const root = baseUrl.replace(/\/+$/, '');
  return {
    name: 'kiryat-scan',
    /** Pools de um mint segundo o Scan. Devolve só campos validados no formato. */
    async forToken(mint) {
      if (!B58.test(mint)) throw err('INVALID_ADDRESS', 'Mint inválido.', 400);
      let res; let j;
      try {
        res = await fetchFn(`${root}/api/v1/pools/tokens/${mint}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
        j = await res.json();
      } catch { throw err('SCAN_UNAVAILABLE', 'Kiryat Scan indisponível.', 502); }
      if (res.status === 404) return { status: j?.error?.code === 'not_configured' ? 'NOT_CONFIGURED' : 'NOT_TRACKED', checkedAt: null, pools: [] };
      const d = j?.data;
      if (res.status !== 200 || !d || d.mint !== mint || !['POOLS_FOUND', 'POOL_NOT_FOUND', 'UNAVAILABLE'].includes(d.status) || !Array.isArray(d.pools)) throw err('SCAN_BAD_RESPONSE', 'Resposta inesperada do Kiryat Scan.', 502);
      const pools = [];
      for (const p of d.pools) {
        const t = p?.reserves?.token; const c = p?.reserves?.counter;
        const ok = B58.test(p?.poolId ?? '') && B58.test(p?.programId ?? '') && typeof p?.protocol === 'string' && t && c
          && [t, c].every((s) => B58.test(s.mint ?? '') && B58.test(s.vault ?? '') && INT.test(s.raw ?? '') && Number.isInteger(s.decimals) && s.decimals >= 0 && s.decimals <= 18)
          && t.mint === mint && c.mint !== mint;
        if (!ok) throw err('SCAN_BAD_RESPONSE', 'Pool em formato inesperado na resposta do Kiryat Scan.', 502);
        pools.push({ poolId: p.poolId, programId: p.programId, protocol: p.protocol.slice(0, 60), model: p.model === 'constant-product' ? 'constant_product' : 'other', stale: p?.validation?.stale === true,
          token: { mint: t.mint, vault: t.vault, raw: t.raw, decimals: t.decimals }, counter: { mint: c.mint, vault: c.vault, raw: c.raw, decimals: c.decimals, kind: typeof c.kind === 'string' ? c.kind : 'unknown' } });
      }
      return { status: d.status, checkedAt: typeof d.checkedAt === 'string' ? d.checkedAt : null, pools };
    },
  };
}
