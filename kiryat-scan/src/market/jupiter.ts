import { ChainIntelError } from '../model/errors.ts';
import { MARKET_ENDPOINTS } from '../providers/modules/market-endpoints.ts';
import type { ChainIntelligence } from '../core/service.ts';
import { add, cmp, div, fmt, parse, pct, sub, ZERO } from '../util/decimal.ts';
import { MarketHttp } from './http.ts';
import type { AggregatorSource, RouteLeg, SwapQuote } from './types.ts';

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INT = /^\d{1,30}$/;
export const WSOL = 'So11111111111111111111111111111111111111112';
const bad = (m: string): ChainIntelError => new ChainIntelError('upstream_error', m, { retriable: false });
const intStr = (x: unknown): string | null => (typeof x === 'string' && INT.test(x) ? x : typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? String(x) : null);
export const EXECUTION_NOTE = 'O Kiryat só consulta cotações: não monta, assina nem envia swaps. Esta é uma COTAÇÃO indicativa com a ROTA proposta; o resultado efetivo só existe numa transação executada na cadeia (veja a análise de execução) e pode diferir por mudança de preço, de rota ou de slippage.';

/** Converte raw → unidades de exibição, exato. */
export function toUnits(raw: string, decimals: number | null): string | null {
  if (decimals === null) return null;
  const d = div(parse(raw), { n: 10n ** BigInt(decimals), s: 0 }, decimals);
  return d ? fmt(d, decimals).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : null;
}
function unitPrice(inRaw: string, inDec: number | null, outRaw: string, outDec: number | null): string | null {
  if (inDec === null || outDec === null || cmp(parse(inRaw), ZERO) <= 0) return null;
  const o = div(parse(outRaw), { n: 10n ** BigInt(outDec), s: 0 }, 18), i = div(parse(inRaw), { n: 10n ** BigInt(inDec), s: 0 }, 18);
  const r = o && i ? div(o, i, 12) : null;
  return r ? fmt(r, 12).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : null;
}

export class JupiterSource implements AggregatorSource {
  readonly id = 'jupiter';
  private readonly http: MarketHttp;
  private readonly base: string;
  constructor(o: { http: MarketHttp; baseUrl?: string }) { this.http = o.http; this.base = o.baseUrl ?? MARKET_ENDPOINTS.jupiter; }
  async quote(q: { inputMint: string; outputMint: string; amount: string; slippageBps: number; inDecimals?: number | null; outDecimals?: number | null }) {
    if (!MINT.test(q.inputMint) || !MINT.test(q.outputMint)) throw new ChainIntelError('invalid_input', 'inputMint/outputMint must be Solana mint addresses');
    if (q.inputMint === q.outputMint) throw new ChainIntelError('invalid_input', 'input and output mint must differ');
    if (!INT.test(q.amount) || cmp(parse(q.amount), ZERO) <= 0) throw new ChainIntelError('invalid_input', 'amount must be a positive integer in the smallest unit');
    if (!Number.isInteger(q.slippageBps) || q.slippageBps < 0 || q.slippageBps > 5000) throw new ChainIntelError('invalid_input', 'slippageBps must be an integer 0–5000');
    const j = await this.http.get(this.base, 'quote', { inputMint: q.inputMint, outputMint: q.outputMint, amount: q.amount, slippageBps: q.slippageBps, swapMode: 'ExactIn' });
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw bad('invalid Jupiter quote');
    const r = j as Record<string, unknown>;
    const inAmount = intStr(r.inAmount), outAmount = intStr(r.outAmount);
    if (!inAmount || !outAmount) throw bad('Jupiter quote without valid inAmount/outAmount');
    if (r.inputMint !== q.inputMint || r.outputMint !== q.outputMint) throw bad('Jupiter quote does not match the requested mints');
    const warnings: string[] = ['cotação indicativa do agregador: não é preço executado nem garantia de liquidez'];
    if (inAmount !== q.amount) warnings.push(`o agregador cotou ${inAmount} em vez de ${q.amount}`);
    const legs: RouteLeg[] = [];
    for (const p of Array.isArray(r.routePlan) ? (r.routePlan as Record<string, unknown>[]) : []) {
      const s = (p.swapInfo ?? {}) as Record<string, unknown>;
      const li = intStr(s.inAmount), lo = intStr(s.outAmount);
      if (typeof s.inputMint !== 'string' || typeof s.outputMint !== 'string' || !li || !lo) continue;
      legs.push({ venue: typeof s.label === 'string' ? s.label.slice(0, 60) : null, pool: typeof s.ammKey === 'string' ? s.ammKey : null, inputMint: s.inputMint, outputMint: s.outputMint, inAmount: li, outAmount: lo, feeAmount: intStr(s.feeAmount), feeMint: typeof s.feeMint === 'string' ? s.feeMint : null, percent: typeof p.percent === 'number' ? p.percent : 100 });
    }
    if (!legs.length) warnings.push('o agregador não informou a rota detalhada');
    const inDec = q.inDecimals ?? null, outDec = q.outDecimals ?? null;
    const data: SwapQuote = {
      quote: { inputMint: q.inputMint, outputMint: q.outputMint, inAmount, outAmount, minOutAmount: intStr(r.otherAmountThreshold), slippageBps: typeof r.slippageBps === 'number' ? r.slippageBps : q.slippageBps, inDecimals: inDec, outDecimals: outDec, price: unitPrice(inAmount, inDec, outAmount, outDec), priceImpactReported: typeof r.priceImpactPct === 'string' || typeof r.priceImpactPct === 'number' ? String(r.priceImpactPct) : null, contextSlot: typeof r.contextSlot === 'number' ? r.contextSlot : null },
      route: { legs, hops: legs.length, venues: [...new Set(legs.map((l) => l.venue).filter((x): x is string => !!x))] },
      execution: { state: 'not-executed', note: EXECUTION_NOTE },
    };
    return { data, warnings };
  }
}

// ───────── execução efetiva: evidência on-chain ─────────
export interface ExecutionReport {
  network: 'solana';
  txHash: string;
  wallet: string;
  /** O que de fato saiu e entrou na carteira nessa transação (unidades de exibição). */
  executed: { inputMint: string; outputMint: string; spent: string; received: string; effectivePrice: string | null };
  versusQuote: { quotedOut: string | null; deltaOutPct: number | null; minOutRespected: boolean | null } | null;
  notes: string[];
}
export type ExecBackend = Pick<ChainIntelligence, 'getTransfers'>;
/**
 * Analisa uma transação JÁ executada (fornecida pelo usuário) a partir das transferências on-chain da carteira.
 * É leitura: não executa nada. Compara com a cotação apenas se os valores cotados forem informados.
 */
export async function analyzeExecution(backend: ExecBackend, q: { txHash: string; wallet: string; inputMint: string; outputMint: string; quotedOutUi?: string; minOutUi?: string }): Promise<ExecutionReport> {
  if (!MINT.test(q.inputMint) || !MINT.test(q.outputMint) || !MINT.test(q.wallet)) throw new ChainIntelError('invalid_input', 'wallet and mints must be Solana addresses');
  const page = await backend.getTransfers('solana', { txHash: q.txHash, limit: 100 });
  const mintOf = (t: { asset: { kind: string; id: string | null } }): string | null => (t.asset.kind === 'native' ? WSOL : t.asset.id);
  let spent = ZERO, got = ZERO;
  for (const t of page.items) {
    const m = mintOf(t);
    if (t.from === q.wallet && m === q.inputMint) spent = add(spent, parse(t.amount.value));
    if (t.to === q.wallet && m === q.outputMint) got = add(got, parse(t.amount.value));
  }
  const notes = ['Evidência on-chain da transação informada; somas de transferências da carteira com os ativos de entrada e saída. Taxas, contas temporárias e embrulho de SOL podem alterar os números.', ...page.warnings];
  if (cmp(spent, ZERO) === 0 || cmp(got, ZERO) === 0) notes.push('Não foram encontradas transferências da carteira com esses ativos nesta transação (ou o nó não expôs todas): a execução efetiva não pôde ser medida.');
  const eff = cmp(spent, ZERO) > 0 && cmp(got, ZERO) > 0 ? div(got, spent, 12) : null;
  let vs: ExecutionReport['versusQuote'] = null;
  if (q.quotedOutUi && cmp(got, ZERO) > 0) {
    const quoted = parse(q.quotedOutUi);
    vs = { quotedOut: q.quotedOutUi, deltaOutPct: cmp(quoted, ZERO) > 0 ? pct(sub(got, quoted), quoted) : null, minOutRespected: q.minOutUi ? cmp(got, parse(q.minOutUi)) >= 0 : null };
  }
  return { network: 'solana', txHash: q.txHash, wallet: q.wallet, executed: { inputMint: q.inputMint, outputMint: q.outputMint, spent: fmt(spent, spent.s), received: fmt(got, got.s), effectivePrice: eff ? fmt(eff, 12).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : null }, versusQuote: vs, notes };
}
