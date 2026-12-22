import type { Amount } from '../model/amount.ts';

/**
 * Origem de cada dado:
 *  onchain     — lido da blockchain (RPC/adaptador) ou reconstruído do índice próprio com verificação cruzada
 *  third-party — informado por uma fonte externa configurada pelo operador (nome em `source`)
 *  estimated   — calculado/derivado pelo Kiryat; `basis` explica o método e seus limites
 *  unavailable — não há dado; `reason`/`requires` explicam
 */
export type Origin = 'onchain' | 'third-party' | 'estimated' | 'unavailable';

export interface Fact<T> {
  origin: Origin;
  value: T | null;
  source: string | null;
  asOf: string | null;
  /** Como o dado foi obtido/calculado e quais são seus limites. */
  basis?: string;
  reason?: string;
  requires?: string;
  warnings?: string[];
  retriable?: boolean;
}

export type RiskLevel = 'info' | 'caution' | 'elevated';

export interface Money { value: string; unit: 'USD' }

// ── fontes de terceiros (todas opcionais; nada vem embutido) ──
export interface HolderRow { address: string; raw: string; label?: string | null }
export interface HolderSource {
  readonly id: string;
  holders(network: string, tokenId: string, o: { limit: number }): Promise<{ count: number | null; items: HolderRow[]; asOf: string | null }>;
}
export interface PoolRow {
  address: string;
  dex: string | null;
  pair: string | null;
  liquidityUsd: string | null;
  volume24hUsd: string | null;
  createdAt: string | null;
}
export interface TradeActivity { window: '24h'; buys: number | null; sells: number | null; buyVolumeUsd: string | null; sellVolumeUsd: string | null }
export interface PoolSource {
  readonly id: string;
  pools(network: string, tokenId: string): Promise<{ items: PoolRow[]; asOf: string | null }>;
  activity?(network: string, tokenId: string): Promise<{ data: TradeActivity; asOf: string | null } | null>;
}
export interface PricePoint { t: number; usd: string }
export interface PriceHistorySource {
  readonly id: string;
  current(network: string, tokenId: string): Promise<{ usd: string; asOf: string } | null>;
  history(network: string, tokenId: string, o: { days: number }): Promise<{ points: PricePoint[]; asOf: string | null }>;
}
/** Supply circulante informado por terceiros (ex.: emissor, agregador). */
export interface SupplySource {
  readonly id: string;
  circulating(network: string, tokenId: string): Promise<{ raw: string; asOf: string | null } | null>;
}
/** Rótulos de endereços fornecidos pelo operador (tesouraria, bloqueios, corretoras, pools). */
export interface AddressLabel { label: string; kind: 'burn' | 'locked' | 'treasury' | 'exchange' | 'pool' | 'contract' | 'other'; source: string }
export interface AddressLabelEntry extends AddressLabel { address: string }
export interface AddressLabels {
  readonly id: string;
  list(network: string): AddressLabelEntry[];
}

// ── resultado ──
export interface Identity {
  network: string;
  contract: string;
  standard: Fact<string>;
  name: Fact<string>;
  symbol: Fact<string>;
  decimals: Fact<number>;
}
export interface SupplyInfo {
  total: Fact<Amount>;
  burned: Fact<Amount>;
  circulating: Fact<{ amount: Amount; method: 'third-party' | 'total-minus-burned-and-locked' | 'upper-bound' }>;
}
export interface HolderEntry {
  rank: number;
  address: string;
  balance: Amount;
  sharePct: number | null;
  label: AddressLabel | { label: string; kind: 'burn'; source: 'convention' } | null;
}
export interface Concentration {
  /** Participações sobre o supply total; só entram carteiras listadas. */
  top1Pct: number | null;
  top5Pct: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  /** Índice Herfindahl–Hirschman sobre o supply (0–10000), considerando só as carteiras listadas. */
  hhi: number | null;
  /** Menor número de carteiras que somam > 50% do supply (null se não alcançado na lista). */
  holdersFor50Pct: number | null;
  listedSharePct: number | null;
  excludingLabeled: { top1Pct: number | null; top10Pct: number | null } | null;
}
export interface HoldersInfo {
  count: Fact<number>;
  top: Fact<HolderEntry[]>;
  concentration: Fact<Concentration>;
  buckets: Fact<{ label: string; holders: number; sharePct: number }[]>;
}
export interface TransferStats { sampleSize: number; uniqueAddresses: number; largest: { txHash: string; amount: string } | null; volume: string; windowFrom: string | null; windowTo: string | null }
export interface TransferRow { txHash: string; index: string; from: string | null; to: string | null; amount: string; block: string | null; time: string | null; kind: 'mint' | 'burn' | 'transfer' }
export interface IssuanceInfo {
  events: Fact<TransferRow[]>;
  mintedInWindow: Fact<string>;
  burnedInWindow: Fact<string>;
}
export interface MarketInfo {
  price: Fact<Money>;
  priceHistory: Fact<{ points: PricePoint[]; changePct: number | null; min: string | null; max: string | null; days: number }>;
  marketCap: Fact<Money & { basis: 'circulating' }>;
  fullyDilutedValue: Fact<Money>;
  liquidity: Fact<Money>;
  pools: Fact<PoolRow[]>;
  tradeActivity: Fact<TradeActivity>;
}

export type CapabilityId = 'mint' | 'freeze' | 'pause' | 'blacklist' | 'upgrade' | 'ownership' | 'fees' | 'trading-restriction' | 'permanent-delegate' | 'transfer-hook' | 'close' | 'other';
export type CapabilityStatus = 'active' | 'present' | 'renounced' | 'not-detected' | 'unknown';
export interface PermissionFinding {
  capability: CapabilityId;
  status: CapabilityStatus;
  /** Quem detém o controle, quando a rede informa. */
  holder: string | null;
  evidence: string;
  origin: Origin;
  /** Limites do método de detecção. */
  caveat: string | null;
}
export interface PermissionsInfo { findings: PermissionFinding[]; method: string }
export interface RiskIndicator { id: string; level: RiskLevel; title: string; detail: string; origin: Origin; evidence: string | null }
export interface RiskInfo {
  indicators: RiskIndicator[];
  /** O que NÃO foi avaliado — sempre presente. */
  notEvaluated: string[];
  summary: string;
  disclaimer: string;
}
export interface TokenProfile {
  network: string;
  id: string;
  generatedAt: string;
  identity: Identity;
  supply: SupplyInfo;
  holders: HoldersInfo;
  transfers: { recent: Fact<TransferRow[]>; stats: Fact<TransferStats> };
  issuance: IssuanceInfo;
  market: MarketInfo;
  permissions: Fact<PermissionsInfo>;
  risk: Fact<RiskInfo>;
  provenance: { legend: Record<Origin, string>; sourcesUsed: string[] };
}

export interface CompareCell { origin: Origin; text: string | null; source: string | null }
export interface CompareRow { key: string; label: string; group: string; cells: CompareCell[]; differs: boolean }
export interface Comparison {
  generatedAt: string;
  tokens: { network: string; id: string; symbol: string | null; name: string | null; error: { code: string; message: string } | null }[];
  rows: CompareRow[];
  notes: string[];
}
