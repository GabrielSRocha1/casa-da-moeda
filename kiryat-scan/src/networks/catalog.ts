import type { NetworkDescriptor } from '../model/types.ts';

const evm = (o: { networkId: string; blockchain: string; name: string; chainId: number; symbol: string; nativeName: string; finalizedTag: boolean; confirmations: number; model?: 'probabilistic' | 'instant'; rollup?: boolean }): NetworkDescriptor => ({
  networkId: o.networkId,
  blockchain: o.blockchain,
  family: 'evm',
  name: o.name,
  environment: 'mainnet',
  caip2: `eip155:${o.chainId}`,
  nativeAsset: { symbol: o.symbol, name: o.nativeName, decimals: 18 },
  finality: { model: o.model ?? 'probabilistic', recommendedConfirmations: o.confirmations, finalizedTag: o.finalizedTag },
  identity: { kind: 'chain_id', value: String(o.chainId) },
  params: { chainId: o.chainId, ...(o.rollup ? { rollup: true } : {}) },
});

/** Redes prioritárias do PROMPT 04 (mainnets). Testnets/outras redes entram por descritor, sem alterar código. */
export const DEFAULT_NETWORKS: NetworkDescriptor[] = [
  evm({ networkId: 'ethereum', blockchain: 'ethereum', name: 'Ethereum', chainId: 1, symbol: 'ETH', nativeName: 'Ether', finalizedTag: true, confirmations: 12 }),
  evm({ networkId: 'bnb-chain', blockchain: 'bnb-chain', name: 'BNB Smart Chain', chainId: 56, symbol: 'BNB', nativeName: 'BNB', finalizedTag: true, confirmations: 15 }),
  evm({ networkId: 'polygon', blockchain: 'polygon', name: 'Polygon PoS', chainId: 137, symbol: 'POL', nativeName: 'POL (ex-MATIC)', finalizedTag: true, confirmations: 64 }),
  evm({ rollup: true, networkId: 'arbitrum-one', blockchain: 'arbitrum', name: 'Arbitrum One', chainId: 42161, symbol: 'ETH', nativeName: 'Ether', finalizedTag: true, confirmations: 1 }),
  evm({ rollup: true, networkId: 'base', blockchain: 'base', name: 'Base', chainId: 8453, symbol: 'ETH', nativeName: 'Ether', finalizedTag: true, confirmations: 1 }),
  evm({ rollup: true, networkId: 'optimism', blockchain: 'optimism', name: 'OP Mainnet', chainId: 10, symbol: 'ETH', nativeName: 'Ether', finalizedTag: true, confirmations: 1 }),
  evm({ networkId: 'avalanche-c', blockchain: 'avalanche', name: 'Avalanche C-Chain', chainId: 43114, symbol: 'AVAX', nativeName: 'Avalanche', finalizedTag: false, confirmations: 1, model: 'instant' }),
  {
    networkId: 'bitcoin', blockchain: 'bitcoin', family: 'bitcoin', name: 'Bitcoin', environment: 'mainnet', caip2: 'bip122:000000000019d6689c085ae165831e93',
    nativeAsset: { symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    finality: { model: 'probabilistic', recommendedConfirmations: 6 },
    identity: { kind: 'genesis_hash', value: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f' },
    params: { bitcoin: { hrp: 'bc', p2pkh: 0, p2sh: 5 } },
  },
  {
    networkId: 'solana', blockchain: 'solana', family: 'solana', name: 'Solana', environment: 'mainnet', caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    nativeAsset: { symbol: 'SOL', name: 'Solana', decimals: 9 },
    finality: { model: 'bft', recommendedConfirmations: null },
    identity: { kind: 'genesis_hash', value: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' },
    params: {},
  },
  {
    networkId: 'tron', blockchain: 'tron', family: 'tron', name: 'TRON', environment: 'mainnet',
    nativeAsset: { symbol: 'TRX', name: 'TRON', decimals: 6 },
    finality: { model: 'bft', recommendedConfirmations: 19 },
    // Hash de gênese não confirmado em fonte pública nesta entrega: o operador pode fornecer `expectedIdentity` na configuração.
    identity: null,
    params: {},
  },
  {
    networkId: 'xrp-ledger', blockchain: 'xrp-ledger', family: 'xrpl', name: 'XRP Ledger', environment: 'mainnet', caip2: 'xrpl:0',
    nativeAsset: { symbol: 'XRP', name: 'XRP', decimals: 6 },
    finality: { model: 'bft', recommendedConfirmations: null },
    identity: { kind: 'network_id', value: '0' },
    params: {},
  },
  {
    networkId: 'ton', blockchain: 'ton', family: 'ton', name: 'TON', environment: 'mainnet', caip2: 'ton:-239',
    nativeAsset: { symbol: 'TON', name: 'Toncoin', decimals: 9 },
    finality: { model: 'bft', recommendedConfirmations: null },
    identity: null,
    params: {},
  },
  {
    networkId: 'sui', blockchain: 'sui', family: 'sui', name: 'Sui', environment: 'mainnet', caip2: 'sui:mainnet',
    nativeAsset: { symbol: 'SUI', name: 'Sui', decimals: 9 },
    finality: { model: 'checkpoint', recommendedConfirmations: null },
    identity: { kind: 'chain_identifier', value: '35834a8a' },
    params: {},
  },
  {
    networkId: 'aptos', blockchain: 'aptos', family: 'aptos', name: 'Aptos', environment: 'mainnet', caip2: 'aptos:1',
    nativeAsset: { symbol: 'APT', name: 'Aptos', decimals: 8 },
    finality: { model: 'bft', recommendedConfirmations: null },
    identity: { kind: 'chain_id', value: '1' },
    params: {},
  },
  {
    networkId: 'cardano', blockchain: 'cardano', family: 'cardano', name: 'Cardano', environment: 'mainnet', caip2: 'cardano:764824073',
    nativeAsset: { symbol: 'ADA', name: 'Cardano', decimals: 6 },
    finality: { model: 'probabilistic', recommendedConfirmations: 15 },
    identity: { kind: 'network_magic', value: '764824073' },
    params: {},
  },
  {
    networkId: 'stellar', blockchain: 'stellar', family: 'stellar', name: 'Stellar', environment: 'mainnet', caip2: 'stellar:pubnet',
    nativeAsset: { symbol: 'XLM', name: 'Lumen', decimals: 7 },
    finality: { model: 'bft', recommendedConfirmations: null },
    identity: { kind: 'network_passphrase', value: 'Public Global Stellar Network ; September 2015' },
    params: {},
  },
  {
    networkId: 'polkadot', blockchain: 'polkadot', family: 'polkadot', name: 'Polkadot', environment: 'mainnet', caip2: 'polkadot:91b171bb158e2d3848fa23a9f1c25182',
    nativeAsset: { symbol: 'DOT', name: 'Polkadot', decimals: 10 },
    finality: { model: 'bft', recommendedConfirmations: null },
    // CAIP-2 usa os 32 primeiros hex do hash de gênese; comparamos só esse prefixo.
    identity: { kind: 'genesis_hash_prefix', value: '0x91b171bb158e2d3848fa23a9f1c25182' },
    params: { ss58Prefix: 0 },
  },
];
