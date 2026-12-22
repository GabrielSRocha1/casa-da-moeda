import type { Amount } from './amount.ts';

/** Família de protocolo (cadeia de adaptação). Aberta: novas famílias podem ser registradas em runtime. */
export type Family = 'evm' | 'bitcoin' | 'solana' | 'tron' | 'xrpl' | 'ton' | 'sui' | 'aptos' | 'cardano' | 'stellar' | 'polkadot' | (string & {});

// ───────────── capacidades ─────────────
export const FEATURES = ['block', 'transaction', 'wallet', 'balance', 'tokenBalances', 'token', 'contract', 'transfers', 'nft', 'events', 'fees', 'history', 'monitoring'] as const;
export type Feature = (typeof FEATURES)[number];
/** supported: funciona por completo · partial: funciona com restrições descritas em `reason` · unsupported: indisponível. */
export type CapabilityLevel = 'supported' | 'partial' | 'unsupported';
export interface Capability {
  level: CapabilityLevel;
  /** Obrigatório para partial/unsupported: o que falta e por quê. */
  reason?: string;
  /** O que habilitaria o recurso (indexador, chave de API, opção do nó…). */
  requires?: string;
}
export type CapabilityMatrix = Record<Feature, Capability>;
/** Grau de validação do adaptador. Nunca declare 'live' sem ter rodado contra um nó real. */
export type Verification = 'fixture' | 'live';

// ───────────── rede ─────────────
export interface NetworkDescriptor {
  /** Identificador único e estável (ex.: "ethereum", "arbitrum-one", "solana"). */
  networkId: string;
  /** Blockchain lógica (ex.: "ethereum", "bnb-chain"). */
  blockchain: string;
  family: Family;
  name: string;
  environment: 'mainnet' | 'testnet' | 'devnet';
  /** Identificador CAIP-2 quando existe (informativo). */
  caip2?: string;
  nativeAsset: { symbol: string; name: string; decimals: number };
  finality: {
    model: 'probabilistic' | 'instant' | 'checkpoint' | 'bft';
    /** Confirmações sugeridas quando o nó não expõe um marcador de finalização. */
    recommendedConfirmations: number | null;
    /** O nó aceita tag "finalized" (EVM)? */
    finalizedTag?: boolean;
  };
  /** Identidade esperada do endpoint (chainId, hash de gênese…), conferida antes de servir dados. */
  identity: { kind: string; value: string } | null;
  /** Parâmetros específicos da família (ex.: chainId numérico). */
  params: Record<string, unknown>;
}

// ───────────── entidades normalizadas ─────────────
export interface Timestamp {
  unixMs: number;
  iso: string;
}
export type TxStatus = 'success' | 'failed' | 'pending' | 'unknown';
export type Finality = 'pending' | 'unconfirmed' | 'confirmed' | 'finalized' | 'unknown';

export interface AddressInfo {
  /** Texto exatamente como recebido. */
  original: string;
  /** Forma normalizada para comparação/armazenamento. */
  canonical: string;
  format: string;
  family: Family;
}

export interface AssetRef {
  kind: 'native' | 'token' | 'nft';
  /** Contrato/mint/coinType/asset id; null para o ativo nativo. */
  id: string | null;
  symbol: string | null;
  decimals: number | null;
  standard: string | null;
}

export type BlockRef = { number: string } | { hash: string } | 'latest' | 'finalized';

export interface Block {
  network: string;
  /** Altura/slot/checkpoint/ledger/seqno, como inteiro decimal em texto. */
  number: string | null;
  hash: string | null;
  parentHash: string | null;
  timestamp: Timestamp | null;
  transactionCount: number | null;
  transactionHashes: string[] | null;
  finality: Finality;
  native: unknown;
}

export interface UtxoIo {
  index: number;
  address: string | null;
  asset: AssetRef;
  amount: Amount | null;
  ref?: { txHash: string; index: number };
}

export interface Transaction {
  network: string;
  hash: string;
  status: TxStatus;
  /** Status exatamente como a rede informa (ex.: "tesSUCCESS", "0x1", "SUCCESS"). */
  nativeStatus: string | null;
  finality: Finality;
  block: { number: string | null; hash: string | null } | null;
  index: number | null;
  timestamp: Timestamp | null;
  from: string | null;
  to: string | null;
  value: Amount | null;
  fee: Amount | null;
  inputs?: UtxoIo[];
  outputs?: UtxoIo[];
  /** Tipo nativo da transação (ex.: "Payment", "user_transaction", "ProgrammableTransaction"). */
  kind: string | null;
  native: unknown;
}

export interface Token {
  network: string;
  id: string;
  standard: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  totalSupply: Amount | null;
  native: unknown;
}

export interface Balance {
  network: string;
  address: string;
  asset: AssetRef;
  amount: Amount;
  /** Componentes quando a rede separa saldos (ex.: free/reserved/frozen no Polkadot). */
  breakdown?: Record<string, Amount>;
  atBlock: string | null;
  native: unknown;
}

export interface Wallet {
  network: string;
  address: string;
  /** Existe/foi ativada na cadeia? (Solana/XRPL/Stellar/TON/Cardano: contas inexistentes têm saldo 0 mas não "existem".) */
  exists: boolean | null;
  isContract: boolean | null;
  nativeBalance: Amount | null;
  /** nonce/sequence quando existe. */
  sequence: string | null;
  native: unknown;
}

export interface Transfer {
  network: string;
  txHash: string;
  /** Posição estável dentro da tx (log index, instrução, operação…). */
  index: string;
  /**
   * transfer: evento/instrução explícito da rede · balance-change: derivado de variação de saldo ·
   * payload-derived: derivado do payload da tx (sem confirmação por evento) · utxo-output: saída UTXO.
   */
  kind: 'transfer' | 'balance-change' | 'payload-derived' | 'utxo-output';
  from: string | null;
  to: string | null;
  asset: AssetRef;
  amount: Amount;
  /** NFT: id do item. */
  tokenId?: string;
  block: { number: string | null; hash: string | null } | null;
  timestamp: Timestamp | null;
  native: unknown;
}

export interface Contract {
  network: string;
  address: string;
  /** contract (EVM/TRON), program (Solana), package (Sui), account-with-modules (Aptos), script (Cardano)… */
  kind: string;
  isContract: boolean;
  codeSize: number | null;
  codeHash: string | null;
  /** Padrões detectados por sondagem on-chain (ex.: erc20, erc721, erc1155, eip1967-proxy). */
  standards: string[];
  implementation: string | null;
  native: unknown;
}

export interface Nft {
  network: string;
  collection: string | null;
  tokenId: string;
  standard: string;
  owner: string | null;
  uri: string | null;
  balance: Amount | null;
  native: unknown;
}

export interface ChainEvent {
  network: string;
  txHash: string | null;
  index: string;
  emitter: string | null;
  /** Nome/tipo quando conhecido (ex.: "Transfer", "0x1::coin::DepositEvent"). */
  name: string | null;
  /** Campos decodificados (apenas o que é inequívoco); o restante fica em `native`. */
  fields: Record<string, unknown>;
  block: { number: string | null; hash: string | null } | null;
  timestamp: Timestamp | null;
  native: unknown;
}

export interface FeeTier {
  label: string;
  /** Preço por unidade de recurso (gas, byte, vbyte, compute unit…). */
  price: Amount;
  unit: string;
}
export interface FeeEstimate {
  network: string;
  model: string;
  asOf: string | null;
  tiers: FeeTier[];
  /** Custos fixos/parâmetros úteis (ex.: reserva base, taxa base por assinatura). */
  parameters: Record<string, Amount | string>;
  native: unknown;
}

export interface TransactionSummary {
  network: string;
  hash: string;
  status: TxStatus;
  block: { number: string | null; hash: string | null } | null;
  timestamp: Timestamp | null;
  cursor: string | null;
  native: unknown;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  /** Avisos sobre completude/aproximações (ex.: janela de blocos limitada). */
  warnings: string[];
}
export interface PageQuery {
  cursor?: string | undefined;
  limit?: number | undefined;
}
export interface TransferQuery extends PageQuery {
  txHash?: string;
  address?: string;
  fromBlock?: string;
  toBlock?: string;
  blockNumber?: string;
  /** id do token/contrato para filtrar. */
  asset?: string;
}
export interface EventQuery extends PageQuery {
  txHash?: string;
  emitter?: string;
  fromBlock?: string;
  toBlock?: string;
  blockNumber?: string;
  /** Filtros nativos (ex.: topics EVM, tipo de evento Sui). */
  native?: Record<string, unknown>;
}
export interface AssetQuery {
  /** Ausente = ativo nativo. */
  token?: string;
}
