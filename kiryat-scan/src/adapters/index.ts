import type { AdapterFactory } from '../core/adapter.ts';
import { bitcoinFactory } from './bitcoin.ts';
import { AptosAdapter } from './aptos.ts';
import { CardanoAdapter } from './cardano.ts';
import { EvmAdapter } from './evm.ts';
import { PolkadotAdapter } from './polkadot.ts';
import { SolanaAdapter } from './solana.ts';
import { StellarAdapter } from './stellar.ts';
import { SuiAdapter } from './sui.ts';
import { TonAdapter } from './ton.ts';
import { TronAdapter } from './tron.ts';
import { XrplAdapter } from './xrpl.ts';

/** Fábricas de adaptadores por família. Uma família nova entra aqui (ou via registry.registerFamily em runtime). */
export const ADAPTER_FACTORIES: Record<string, AdapterFactory> = {
  evm: (d, c) => new EvmAdapter(d, c),
  bitcoin: bitcoinFactory,
  solana: (d, c) => new SolanaAdapter(d, c),
  tron: (d, c) => new TronAdapter(d, c),
  xrpl: (d, c) => new XrplAdapter(d, c),
  ton: (d, c) => new TonAdapter(d, c),
  sui: (d, c) => new SuiAdapter(d, c),
  aptos: (d, c) => new AptosAdapter(d, c),
  cardano: (d, c) => new CardanoAdapter(d, c),
  stellar: (d, c) => new StellarAdapter(d, c),
  polkadot: (d, c) => new PolkadotAdapter(d, c),
};

export { EvmAdapter, SolanaAdapter, TronAdapter, XrplAdapter, TonAdapter, SuiAdapter, AptosAdapter, CardanoAdapter, StellarAdapter, PolkadotAdapter };
export { BitcoinCoreAdapter, BitcoinEsploraAdapter, bitcoinFactory } from './bitcoin.ts';
