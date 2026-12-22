import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createChainIntelligence, DEFAULT_NETWORKS, FEATURES } from '../src/index.ts';
import type { ChainAdapter } from '../src/core/adapter.ts';
import { FakeTransport } from './helpers.ts';

const PRIORITY = ['solana', 'ethereum', 'bnb-chain', 'bitcoin', 'tron', 'polygon', 'arbitrum-one', 'base', 'optimism', 'avalanche-c', 'xrp-ledger', 'ton', 'sui', 'aptos', 'cardano', 'stellar', 'polkadot'];
const METHODS: Record<string, string[]> = {
  block: ['getBlock'], transaction: ['getTransaction'], wallet: ['getWallet'], balance: ['getBalance'], tokenBalances: ['getTokenBalances'], token: ['getToken'],
  contract: ['getContract'], transfers: ['getTransfers'], nft: ['getNfts', 'getNft'], events: ['getEvents'], fees: ['getFees'], history: ['getHistory'], monitoring: [],
};

function all() {
  const svc = createChainIntelligence({
    networks: DEFAULT_NETWORKS.map((d) => ({ networkId: d.networkId, endpoints: [{ url: 'https://node.test' }], skipIdentityCheck: true })),
    transport: new FakeTransport(() => undefined),
  });
  const adapters = new Map<string, ChainAdapter>();
  for (const d of DEFAULT_NETWORKS) adapters.set(d.networkId, (svc as any).entry(d.networkId).adapter);
  return { svc, adapters };
}

describe('Matriz de capacidades — todas as 17 redes', () => {
  const { svc, adapters } = all();
  it('as 17 redes prioritárias estão no catálogo, sem duplicatas', () => {
    assert.deepEqual([...DEFAULT_NETWORKS.map((d) => d.networkId)].sort(), [...PRIORITY].sort());
    assert.equal(new Set(DEFAULT_NETWORKS.map((d) => d.networkId)).size, 17);
  });
  it('cada rede declara os 13 recursos; o que não é "supported" explica o motivo', () => {
    for (const [id, a] of adapters) {
      for (const f of FEATURES) {
        const c = a.capabilities[f];
        assert.ok(c, `${id}.${f} não declarado`);
        if (c.level !== 'supported') assert.ok(c.reason && c.reason.length >= 10, `${id}.${f} sem motivo`);
      }
    }
  });
  it('recurso suportado/parcial sempre tem implementação; método sob "unsupported" só se depender de configuração', () => {
    for (const [id, a] of adapters) {
      for (const f of FEATURES) {
        const present = METHODS[f]!.some((m) => typeof (a as any)[m] === 'function');
        if (f === 'monitoring') continue;
        const c = a.capabilities[f];
        if (c.level !== 'unsupported') assert.ok(present, `${id}.${f} prometido sem implementação`);
        // método presente com recurso "unsupported" só é aceitável quando o recurso depende de configuração (requires),
        // pois o serviço bloqueia a chamada pela matriz antes de chegar ao adaptador.
        else if (present) assert.ok(c.requires, `${id}.${f}: método escondido sem explicação`);
      }
    }
  });
  it('monitoring é coerente com transaction/history', () => {
    for (const [id, a] of adapters) {
      const t = a.capabilities.transaction.level !== 'unsupported';
      const h = a.capabilities.history.level !== 'unsupported';
      assert.equal(a.capabilities.monitoring.level !== 'unsupported', t || h, id);
    }
  });
  it('verificação declarada por rede: "live" só onde houve validação em nó real (docs/VERIFICACAO_AO_VIVO.md); o resto segue "fixture"', () => {
    const FIXTURE_ONLY = new Set(['sui', 'cardano', 'polkadot']); // sem nó público utilizável na validação de 2026-12-22
    for (const [id, a] of adapters) assert.equal(a.verification, FIXTURE_ONLY.has(id) ? 'fixture' : 'live', id);
    for (const n of svc.listNetworks()) assert.equal(n.verification, FIXTURE_ONLY.has(n.descriptor.networkId) ? 'fixture' : 'live', n.descriptor.networkId);
  });
  it('capacidades que dependem de configuração dizem o que habilitam (requires)', () => {
    assert.ok(adapters.get('tron')!.capabilities.history.requires);
    assert.ok(adapters.get('polkadot')!.capabilities.transaction.requires);
    assert.ok(adapters.get('aptos')!.capabilities.nft.requires);
  });
  it('as redes NÃO são idênticas: a matriz difere entre famílias (nenhum recurso é presumido)', () => {
    const sig = (id: string) => FEATURES.map((f) => adapters.get(id)!.capabilities[f].level).join(',');
    const sigs = new Set(PRIORITY.map(sig));
    assert.ok(sigs.size >= 6, `apenas ${sigs.size} assinaturas distintas`);
    assert.notEqual(sig('bitcoin'), sig('ethereum'));
    assert.notEqual(sig('polkadot'), sig('solana'));
  });
  it('avisos permanentes: Sui (descontinuação), identidades não verificáveis, L2 declaram', () => {
    const n = (id: string) => svc.listNetworks().find((x) => x.descriptor.networkId === id)!;
    assert.ok(n('sui').notices.some((x) => /DEPRECATED/.test(x)));
    assert.ok(n('tron').notices.some((x) => /identity cannot be verified/.test(x)));
    assert.ok(n('ton').notices.some((x) => /identity cannot be verified/.test(x)));
    assert.ok(!n('ethereum').notices.some((x) => /identity cannot be verified/.test(x)));
  });
  it('descritor preserva o que é específico: decimais nativos e L2 marcados', () => {
    const d = (id: string) => DEFAULT_NETWORKS.find((x) => x.networkId === id)!;
    assert.equal(d('bitcoin').nativeAsset.decimals, 8);
    assert.equal(d('solana').nativeAsset.decimals, 9);
    assert.equal(d('ethereum').nativeAsset.decimals, 18);
    assert.equal(d('xrp-ledger').nativeAsset.decimals, 6);
    assert.equal(d('stellar').nativeAsset.decimals, 7);
    assert.equal(d('polkadot').nativeAsset.decimals, 10);
    for (const l2 of ['arbitrum-one', 'base', 'optimism']) assert.equal((d(l2).params as any).rollup, true, l2);
  });
});
