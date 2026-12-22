import { ChainIntelError } from '../model/errors.ts';
import type { Family, NetworkDescriptor } from '../model/types.ts';
import { FEATURES } from '../model/types.ts';
import type { AdapterFactory } from './adapter.ts';
import { DEFAULT_CODECS, type FamilyCodec } from './codecs.ts';
import { DEFAULT_NETWORKS } from '../networks/catalog.ts';

export interface FamilyDefinition {
  codec: FamilyCodec;
  factory: AdapterFactory;
}

/**
 * Registro de famílias de protocolo e de redes. Adicionar uma rede nova:
 *  - mesma família (ex.: outra cadeia EVM) → `registerNetwork(descritor)`; nenhum código novo;
 *  - família nova → `registerFamily(nome, {codec, factory})` + `registerNetwork(descritor)`.
 */
export class NetworkRegistry {
  private readonly families = new Map<string, FamilyDefinition>();
  private readonly networks = new Map<string, NetworkDescriptor>();

  registerFamily(family: Family, def: FamilyDefinition): this {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(family)) throw new ChainIntelError('invalid_input', 'invalid family name');
    if (this.families.has(family)) throw new ChainIntelError('invalid_input', `family already registered: ${family}`);
    this.families.set(family, def);
    return this;
  }

  registerNetwork(d: NetworkDescriptor): this {
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(d.networkId)) throw new ChainIntelError('invalid_input', `invalid networkId: ${d.networkId}`);
    if (this.networks.has(d.networkId)) throw new ChainIntelError('invalid_input', `network already registered: ${d.networkId}`);
    if (!this.families.has(d.family)) throw new ChainIntelError('invalid_input', `unknown family "${d.family}" for ${d.networkId}`);
    if (!Number.isInteger(d.nativeAsset.decimals) || d.nativeAsset.decimals < 0 || d.nativeAsset.decimals > 36) throw new ChainIntelError('invalid_input', 'invalid native decimals');
    this.networks.set(d.networkId, structuredClone(d));
    return this;
  }

  descriptor(networkId: string): NetworkDescriptor {
    const d = this.networks.get(networkId);
    if (!d) throw new ChainIntelError('not_found', `unknown network: ${networkId}`, { network: networkId });
    return d;
  }
  descriptors(): NetworkDescriptor[] {
    return [...this.networks.values()];
  }
  family(family: string): FamilyDefinition {
    const f = this.families.get(family);
    if (!f) throw new ChainIntelError('invalid_input', `unknown family: ${family}`);
    return f;
  }
  hasNetwork(id: string): boolean {
    return this.networks.has(id);
  }
}

export { FEATURES };

/** Registro com as 11 famílias e as 17 redes prioritárias. Os adaptadores são injetados para evitar ciclos de import. */
export function createRegistry(factories: Record<string, AdapterFactory>, networks: NetworkDescriptor[] = DEFAULT_NETWORKS): NetworkRegistry {
  const r = new NetworkRegistry();
  for (const [family, factory] of Object.entries(factories)) {
    const codec = DEFAULT_CODECS[family];
    if (!codec) throw new Error(`no codec for family ${family}`);
    r.registerFamily(family, { codec, factory });
  }
  for (const n of networks) r.registerNetwork(n);
  return r;
}
