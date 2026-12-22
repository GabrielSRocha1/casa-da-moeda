// Registro de redes e adapters de endereço. Identidade do token = (network, address normalizado).
import { err } from './errors.js';
import { base58Decode, toChecksumAddress } from './crypto.js';

const evmAdapter = {
  family: 'evm',
  looksValid: (a) => /^0x[0-9a-fA-F]{40}$/.test(a),
  normalize(a) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw err('INVALID_ADDRESS', `Endereço EVM inválido: "${a}"`);
    const body = a.slice(2);
    const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
    const checksummed = toChecksumAddress(a);
    if (mixed && checksummed !== a) throw err('INVALID_CHECKSUM', 'Checksum EIP-55 inválido.', 400, { expected: checksummed });
    return checksummed;
  },
};

const solanaAdapter = {
  family: 'solana',
  looksValid(a) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return false;
    return base58Decode(a)?.length === 32;
  },
  normalize(a) {
    if (!this.looksValid(a)) throw err('INVALID_ADDRESS', `Endereço Solana inválido: "${a}"`);
    return a; // base58 diferencia maiúsculas/minúsculas
  },
};

const FAMILIES = { evm: evmAdapter, solana: solanaAdapter };

const BUILTIN = [
  { id: 'solana', name: 'Solana', family: 'solana', networkId: 'mainnet-beta', status: 'supported' },
  { id: 'solana-devnet', name: 'Solana Devnet', family: 'solana', networkId: 'devnet', status: 'supported', testnet: true },
  { id: 'ethereum', name: 'Ethereum', family: 'evm', networkId: '1', chainId: 1, status: 'supported' },
  { id: 'bsc', name: 'BNB Chain', family: 'evm', networkId: '56', chainId: 56, status: 'supported' },
  { id: 'polygon', name: 'Polygon', family: 'evm', networkId: '137', chainId: 137, status: 'supported' },
  { id: 'arbitrum', name: 'Arbitrum One', family: 'evm', networkId: '42161', chainId: 42161, status: 'supported' },
  { id: 'base', name: 'Base', family: 'evm', networkId: '8453', chainId: 8453, status: 'supported' },
  { id: 'optimism', name: 'Optimism', family: 'evm', networkId: '10', chainId: 10, status: 'supported' },
  { id: 'avalanche', name: 'Avalanche C-Chain', family: 'evm', networkId: '43114', chainId: 43114, status: 'supported' },
  // Redes preparadas (adapter ainda não implementado): listadas, mas não aceitam registro.
  ...['tron', 'ton', 'sui', 'aptos', 'cardano', 'stellar', 'xrpl', 'polkadot', 'bitcoin'].map((id) => ({
    id, name: id, family: id, networkId: id, status: 'adapter_pending',
  })),
];

export class NetworkRegistry {
  #nets = new Map();
  #families = new Map(Object.entries(FAMILIES));

  constructor(extraNetworks = [], extraFamilies = {}) {
    for (const n of BUILTIN) this.#nets.set(n.id, { ...n });
    for (const [k, v] of Object.entries(extraFamilies)) this.#families.set(k, v);
    for (const n of extraNetworks) this.#nets.set(n.id, { status: 'supported', ...n });
  }

  /** Extensão: registra um adapter para nova família de rede (ex.: tron) e a rede correspondente. */
  registerFamily(name, adapter) { this.#families.set(name, adapter); }
  registerNetwork(net) { this.#nets.set(net.id, { status: 'supported', ...net }); }

  list() { return [...this.#nets.values()].map((n) => ({ ...n })); }

  get(id) {
    const n = this.#nets.get(id);
    if (!n) throw err('UNKNOWN_NETWORK', `Rede desconhecida: "${id}"`, 404);
    return { ...n };
  }

  /** Normaliza e valida o par (rede, endereço). Detecta divergência de família. */
  normalizeAddress(networkId, address, { requireSupported = true } = {}) {
    const net = this.get(networkId);
    if (requireSupported && net.status !== 'supported') {
      throw err('NETWORK_ADAPTER_PENDING', `A rede "${networkId}" ainda não possui adapter implementado.`, 501);
    }
    if (typeof address !== 'string') throw err('INVALID_ADDRESS', 'Endereço ausente.');
    const adapter = this.#families.get(net.family);
    if (!adapter) throw err('NETWORK_ADAPTER_PENDING', `Sem adapter para a família "${net.family}".`, 501);
    if (!adapter.looksValid(address)) {
      for (const [famName, other] of this.#families) {
        if (famName !== net.family && other.looksValid(address)) {
          throw err('ADDRESS_NETWORK_MISMATCH', `O endereço tem formato ${famName}, mas a rede informada é "${networkId}" (${net.family}).`, 400, { network: networkId, detectedFamily: famName });
        }
      }
    }
    return adapter.normalize(address);
  }

  tokenKey(networkId, address) { return `${networkId}:${this.normalizeAddress(networkId, address)}`; }
}
