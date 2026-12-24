import type { PriceSource } from '../scan/types.ts';
import { cmp, isDec, parse, ZERO } from '../util/decimal.ts';

/** O que este adaptador precisa do motor de preço (um relatório por mint acompanhado). */
export interface PriceReportReader { report(mint: string, o?: { refresh?: boolean }): Promise<Record<string, unknown>> }
export interface EnginePriceSourceOptions {
  engine: PriceReportReader;
  /** Mints acompanhados pelo motor. Os demais não são consultados (nenhuma leitura de rede por mint desconhecido). */
  tracked: () => string[];
  network?: string;
}

const obj = (x: unknown): Record<string, unknown> | null => (x !== null && typeof x === 'object' ? (x as Record<string, unknown>) : null);
const positive = (x: unknown): string | null => (typeof x === 'string' && isDec(x) && cmp(parse(x), ZERO) > 0 ? x : null);
const time = (x: unknown): string | null => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : null);

/**
 * Fonte de preço do portfólio a partir do motor de preço do próprio Scan.
 * 1. Preço de mercado, só quando o motor o declara PRICE_AVAILABLE (pool conferido na rede, líquido, recente, sem disputa).
 * 2. Senão, o preço de referência do cofre (a política que o contrato pratica, lida na rede), marcado `kind: 'reference'`
 *    para a tela nunca o apresentar como preço de mercado. Cofre pausado não pratica preço: fica sem valor.
 * Qualquer outro caso devolve null: o saldo aparece sem valor. Nenhum preço é presumido.
 */
export function enginePriceSource(o: EnginePriceSourceOptions): PriceSource {
  const network = o.network ?? 'solana';
  return {
    id: 'kiryat-scan-price',
    async usd(net, assetId) {
      if (net !== network || !assetId || !o.tracked().includes(assetId)) return null;
      const r = await o.engine.report(assetId, { refresh: false });
      if (r.mint !== assetId) return null;
      const m = obj(r.marketPrice), mUsd = positive(m?.usd), mAt = time(m?.timestamp);
      if (r.state === 'PRICE_AVAILABLE' && mUsd && mAt) return { usd: mUsd, asOf: mAt, source: typeof m?.source === 'string' ? m.source : 'kiryat-scan:market', kind: 'market' };
      const ref = obj(r.referencePrice), rUsd = positive(ref?.usd), rAt = time(ref?.timestamp);
      if (ref && rUsd && rAt && ref.paused !== true && ref.reliability !== 'none') return { usd: rUsd, asOf: rAt, source: typeof ref.source === 'string' ? ref.source : 'onchain:vault-policy', kind: 'reference' };
      return null;
    },
  };
}
