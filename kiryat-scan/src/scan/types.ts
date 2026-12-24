import type { Block, ChainEvent, Contract, Finality, Transaction, Transfer } from '../model/types.ts';

/**
 * Estado de disponibilidade de cada seção de uma página. Nunca se preenche o que não existe:
 *  ok          dado obtido de uma fonte e com a cobertura indicada
 *  partial     dado obtido, mas incompleto ou aproximado (ver reason/warnings)
 *  unverified  existe uma resposta, porém ela não foi verificada (ex.: contrato sem fonte de verificação)
 *  unsupported a rede/adaptador não oferece este dado (ver reason/requires)
 *  unavailable o dado não foi encontrado ou nenhuma fonte configurada o entrega
 *  error       falha ao consultar (temporária quando retriable)
 */
export type SectionState = 'ok' | 'partial' | 'unverified' | 'unsupported' | 'unavailable' | 'error';
export interface Section<T> {
  state: SectionState;
  data: T | null;
  /** Por que não há dado, ou o que limita o dado. */
  reason?: string;
  /** O que habilitaria o dado (índice, chave de API, fonte de verificação…). */
  requires?: string;
  /** Origem: "rpc", "kiryat-index", "provider:<id>" ou nome de uma fonte configurada. */
  source: string | null;
  warnings?: string[];
  retriable?: boolean;
}

export type QueryKind = 'transaction' | 'address' | 'contract' | 'block' | 'token' | 'network';
export interface Interpretation {
  kind: QueryKind;
  network: string;
  networkName: string;
  /** Valor canônico a usar na URL. */
  value: string;
  href: string;
  /** exact: o formato só cabe nesta interpretação · candidate: o formato é compartilhado (ex.: endereço EVM em várias redes). */
  confidence: 'exact' | 'candidate';
  /** true/false se foi consultado na rede; null se não foi verificado. */
  exists: boolean | null;
  note?: string;
}
export interface TokenMatch {
  network: string;
  networkName: string;
  id: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  /** native: ativo nativo da rede (vem do catálogo de redes) · directory: diretório configurado pelo operador · index: visto pelo indexador (somente id). */
  origin: 'native' | 'directory' | 'index';
  href: string;
}
export interface SearchResponse {
  query: string;
  interpretations: Interpretation[];
  tokens: TokenMatch[];
  networks: { networkId: string; name: string; href: string }[];
  /** Redes que não foram consultadas para confirmar existência (limite de sondagem) ou não estão configuradas. */
  notes: string[];
}

/** Diretório de tokens fornecido pelo operador. O Kiryat Scan NÃO traz lista própria de tokens (não se inventa símbolo). */
export interface TokenDirectory {
  search(query: string, network?: string): Promise<{ network: string; id: string; symbol: string | null; name: string | null; decimals: number | null }[]>;
}
/** Resultado de verificação de código-fonte, vindo de uma fonte configurada (ex.: Sourcify, Etherscan-compatível). */
export interface VerifiedContract {
  verified: true;
  provider: string;
  name: string | null;
  compiler: string | null;
  license: string | null;
  matchType: 'full' | 'partial' | null;
  checkedAt: string;
  files: { path: string; content: string }[];
  abi: unknown[] | null;
}
export interface ContractVerificationSource {
  readonly id: string;
  get(network: string, address: string): Promise<VerifiedContract | null>;
}
export type PriceKind = 'market' | 'reference';
/** Preço em USD de um ativo (operador-fornecido). Sem isto, a distribuição por valor fica indisponível. */
export interface PriceSource {
  readonly id: string;
  /**
   * `source`: de onde saiu este preço (quando a fonte tem mais de uma origem). `kind`: 'market' = preço observado em
   * mercado; 'reference' = preço de referência (política do cofre), que a tela nunca mostra como preço de mercado.
   */
  usd(network: string, assetId: string | null): Promise<{ usd: string; asOf: string; source?: string; kind?: PriceKind } | null>;
}

export interface NetworkCard {
  networkId: string;
  name: string;
  blockchain: string;
  family: string;
  environment: string;
  nativeSymbol: string;
  configured: boolean;
  status: string;
  /** fixture: o adaptador só foi testado com respostas simuladas · live: validado em nó real. */
  verification: 'fixture' | 'live' | null;
  finalityModel: string;
  localIndex: boolean;
  /** Seções suportadas (derivado da matriz de capacidades). */
  features: Record<string, string> | null;
  notices: string[];
}

export interface FinalityInfo {
  state: Finality;
  model: string;
  confirmations: number | null;
  recommended: number | null;
  latestBlock: string | null;
  basis: string;
}

export interface BlockSummary { number: string | null; hash: string | null; time: string | null; txCount: number | null; finality: Finality }
export interface TxSummaryLite { hash: string; status: string; block: string | null; time: string | null; from: string | null; to: string | null; fee: string | null; finality: Finality | null }
export interface HomeData {
  networks: NetworkCard[];
  selected: string | null;
  blocks: Section<BlockSummary[]>;
  transactions: Section<TxSummaryLite[]>;
  activity: Section<{ sampleBlocks: number; avgBlockTimeSeconds: number | null; avgTxPerBlock: number | null; estimatedTps: number | null; latestBlock: string | null; fee: { label: string; value: string; unit: string }[]; basis: string }>;
  services: Section<{ networkStatus: string; verification: string | null; indexer: { state: string; lagHeights: number | null; finalizedLagHeights: number | null; alerts: string[]; healthyEndpoints: number } | null; sections: Record<string, string> }>;
}

export interface TxPage { network: string; hash: string; tx: Section<Transaction>; finality: FinalityInfo | null; transfers: Section<Transfer[]>; events: Section<ChainEvent[]> }
export interface BlockPage { network: string; block: Section<Block>; producer: Section<{ address: string; role: string }>; networkSpecific: Section<Record<string, string | number | boolean | null>>; finality: FinalityInfo | null; transactions: Section<{ hashes: string[]; total: number | null }>; previous: string | null; next: string | null }
export interface ContractPage {
  network: string;
  address: string;
  contract: Section<Contract>;
  verification: Section<VerifiedContract>;
  /** ABI de fonte verificada OU interface padrão derivada do padrão detectado (rotulada como tal). */
  abi: Section<{ origin: 'verified-source' | 'detected-standard'; standard: string | null; abi: unknown[] }>;
  events: Section<ChainEvent[]>;
  transactions: Section<unknown>;
  tokens: Section<unknown>;
}
