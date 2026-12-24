import type { Amount } from '../model/amount.ts';
import type { Fact } from '../token/types.ts';

export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'none';
export interface Confidence { level: ConfidenceLevel; reasons: string[] }
/** Dado com origem (Fact) + nível de confiabilidade e horário da leitura. */
export type PFact<T> = Fact<T> & { confidence: Confidence };

export interface PortfolioEntry { network: string; address: string; label?: string; tokens?: string[] }

/** Cotação fiat por USD (operador-fornecida). `rate('BRL')` = quantos BRL valem 1 USD. */
export interface FxSource {
  readonly id: string;
  rate(quote: string): Promise<{ rate: string; asOf: string | null } | null>;
}

export interface Holding {
  /** network|address|asset — chave estável da posição. */
  key: string;
  assetKey: string;
  network: string;
  address: string;
  kind: 'native' | 'token';
  id: string | null;
  symbol: string | null;
  /** Nome do token no registro Kiryat (só para mints registrados e conferidos na rede); null nos demais. */
  name: string | null;
  /** Situação de identidade no registro Kiryat (ex.: VERIFIED_BY_KIRYAT); null para ativo fora do registro. */
  identityStatus: string | null;
  decimals: number | null;
  amount: Amount;
  atBlock: string | null;
  priceUsd: string | null;
  priceSource: string | null;
  /** 'market' = preço observado em mercado; 'reference' = preço de referência do cofre; null = sem preço ou fonte que não informa. */
  priceKind: 'market' | 'reference' | null;
  priceAsOf: string | null;
  valueUsd: string | null;
  valueFiat: string | null;
}
export interface WalletInfo { exists: boolean | null; isContract: boolean | null; sequence: string | null }
export type TokenListing = 'complete' | 'explicit-only';
export interface EntrySnapshot {
  key: string;
  network: string;
  networkName: string;
  address: string;
  label: string | null;
  nativeSymbol: string;
  verification: 'fixture' | 'live' | null;
  readAt: string | null;
  wallet: PFact<WalletInfo>;
  tokens: PFact<{ listing: TokenListing; trackedTokens: string[]; truncated: boolean }>;
  holdings: Holding[];
}
export interface DistItem { key: string; label: string; valueUsd: string; valueFiat: string | null; sharePct: number | null; holdings: number }
export interface PortfolioMoney { usd: string; fiat: { currency: string; value: string } | null }
export interface PortfolioSnapshot {
  generatedAt: string;
  freshness: { cached: boolean; ageMs: number; notice: string };
  fiat: { requested: string; applied: string; rate: string | null; source: string | null; note: string | null };
  entries: EntrySnapshot[];
  totals: PFact<PortfolioMoney>;
  coverage: { holdings: number; priced: number; unpriced: { network: string; id: string | null; symbol: string | null }[]; entriesOk: number; entriesFailed: number };
  byNetwork: PFact<DistItem[]>;
  byAsset: PFact<DistItem[]>;
  notices: string[];
}

export interface Movement {
  network: string;
  /** Endereço do portfólio ao qual o movimento se refere. */
  address: string;
  txHash: string;
  index: string;
  time: string | null;
  block: string | null;
  direction: 'in' | 'out' | 'self';
  kind: 'native' | 'token';
  assetId: string | null;
  symbol: string | null;
  amount: string;
  counterparty: string | null;
}
export interface TxRow { network: string; address: string; hash: string; status: string; block: string | null; time: string | null }
export interface ListResult<T> { items: T[]; perAddress: { key: string; state: 'ok' | 'partial' | 'unavailable'; reason?: string; source: string | null }[]; shownPerAddress: number }

// ── snapshots leves (séries, variação, alertas) ──
export interface HoldingLite { key: string; assetKey: string; network: string; address: string; symbol: string | null; qty: string; priceUsd: string | null }
export interface SnapshotLite {
  t: number;
  holdings: HoldingLite[];
  totalUsd: string | null;
  complete: boolean;
  /** Endereços (rede|endereço) lidos com sucesso, incluindo a lista de tokens. Só estes são comparáveis entre leituras. */
  ok?: string[];
}
export interface Variation {
  from: number; to: number;
  totalFromUsd: string | null; totalToUsd: string | null;
  absoluteUsd: string | null; pct: number | null;
  /** Efeito de variação de preço sobre as posições finais (qtd_nova × Δpreço). */
  priceEffectUsd: string; 
  /** Efeito de variação de quantidade (Δqtd × preço anterior). Inclui entradas, saídas e novas posições. */
  balanceEffectUsd: string;
  /** Parte da variação que não pôde ser atribuída (posições sem preço em um dos extremos). */
  unattributedUsd: string;
  comparable: boolean;
  notes: string[];
}

export type AlertKind = 'movement' | 'balance' | 'new-asset' | 'value-change';
export interface AlertRule {
  id: string;
  name?: string;
  enabled?: boolean;
  kind: AlertKind;
  network?: string;
  address?: string;
  /** movement */
  direction?: 'in' | 'out' | 'any';
  /** movement/balance: assetKey (network|id ou network|native). */
  asset?: string;
  /** movement: quantidade mínima (unidades do ativo). balance: limite. */
  threshold?: string;
  /** balance */
  op?: 'below' | 'above';
  /** value-change: variação mínima em % entre duas leituras consecutivas. */
  pct?: number;
}
export interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName: string | null;
  kind: AlertKind;
  network: string;
  address: string;
  label: string | null;
  at: string;
  severity: 'info' | 'attention';
  message: string;
  evidence: Record<string, string | number | null>;
  note: string;
}
