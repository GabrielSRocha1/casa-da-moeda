import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createChainIntelligence, createDefaultRegistry } from '../src/index.ts';
import { jsonRpc, makeService, rejects, RpcFail, FakeTransport } from './helpers.ts';

const ADDR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';

describe('ChainIntelligence — capacidades e validação', () => {
  it('recurso não suportado é recusado ANTES de qualquer chamada de rede, com o motivo', async () => {
    const { svc, tx } = makeService('ethereum', jsonRpc({}));
    const e = await rejects(svc.getHistory('ethereum', ADDR), 'unsupported_feature', /indexer|Etherscan/i);
    assert.equal(e.feature, 'history');
    assert.equal(e.network, 'ethereum');
    assert.match(e.details.requires, /historyProvider/);
    assert.equal(tx.calls.length, 0);
  });
  it('endereço e hash inválidos são recusados sem rede', async () => {
    const { svc, tx } = makeService('ethereum', jsonRpc({}));
    await rejects(svc.getBalance('ethereum', 'não-é-endereço'), 'invalid_address');
    await rejects(svc.getTransaction('ethereum', '0x12'), 'invalid_hash');
    await rejects(svc.getBlock('ethereum', { number: '-1' }), 'invalid_input');
    await rejects(svc.getTransfers('ethereum', {}), 'invalid_input');
    await rejects(svc.getEvents('ethereum', {}), 'invalid_input');
    await rejects(svc.getHistory('ethereum', ADDR, { limit: 9999 }), 'unsupported_feature');
    assert.equal(tx.calls.length, 0);
  });
  it('rede desconhecida → not_found; registrada sem endpoint → not_configured', async () => {
    const { svc } = makeService('ethereum', jsonRpc({}));
    await rejects(svc.getFees('nao-existe'), 'not_found');
    await rejects(svc.getFees('base'), 'not_configured');
    assert.throws(() => svc.getCapabilities('solana'), (e: any) => e.code === 'not_configured');
  });
  it('configuração duplicada é recusada', () => {
    assert.throws(
      () => createChainIntelligence({ networks: [{ networkId: 'ethereum', endpoints: [{ url: 'https://a.test' }] }, { networkId: 'ethereum', endpoints: [{ url: 'https://b.test' }] }] }),
      (e: any) => e.code === 'invalid_input',
    );
  });
  it('respostas inesperadas do nó viram data_inconsistent sem vazar detalhes internos', async () => {
    const { svc } = makeService('ethereum', jsonRpc({ eth_getBalance: { not: 'a quantity' } }));
    const e = await rejects(svc.getBalance('ethereum', ADDR), 'data_inconsistent');
    assert.ok(!/TypeError|RangeError|at .*\.ts/.test(e.message + (e.stack ?? '').split('\n')[0]));
  });
  it('erro de aplicação do nó vira upstream_error com o código RPC', async () => {
    const { svc } = makeService('ethereum', jsonRpc({ eth_getBalance: () => new RpcFail(-32602, 'invalid argument') }));
    const e = await rejects(svc.getBalance('ethereum', ADDR), 'upstream_error');
    assert.equal(e.details.rpcCode, -32602);
  });
});

describe('ChainIntelligence — identidade da rede', () => {
  it('endpoint de outra rede → network_mismatch e a rede deixa de ser servida', async () => {
    const tx = new FakeTransport(jsonRpc({ eth_chainId: '0x38', eth_getBalance: '0x1' }));
    const svc = createChainIntelligence({ networks: [{ networkId: 'ethereum', endpoints: [{ url: 'https://bsc.test' }] }], transport: tx });
    const e = await rejects(svc.getBalance('ethereum', ADDR), 'network_mismatch');
    assert.deepEqual(e.details, { expected: '1', actual: '56' });
    const calls = tx.calls.length;
    await rejects(svc.getBalance('ethereum', ADDR), 'network_mismatch');
    assert.equal(tx.calls.length, calls, 'sem novas chamadas depois do veredito');
    assert.equal(svc.listNetworks().find((n) => n.descriptor.networkId === 'ethereum')!.status, 'identity-mismatch');
    assert.ok(!tx.calls.some((c) => c.body.method === 'eth_getBalance'), 'nenhum dado foi buscado');
  });
  it('identidade correta é conferida uma vez e depois servida', async () => {
    const tx = new FakeTransport(jsonRpc({ eth_chainId: '0x89', eth_getBalance: '0xde0b6b3a7640000', eth_getCode: '0x' }));
    const svc = createChainIntelligence({ networks: [{ networkId: 'polygon', endpoints: [{ url: 'https://p.test' }] }], transport: tx });
    const b = await svc.getBalance('polygon', ADDR);
    await svc.getBalance('polygon', ADDR);
    assert.equal(b.amount.value, '1');
    assert.equal(b.asset.symbol, 'POL');
    assert.equal(tx.calls.filter((c) => c.body.method === 'eth_chainId').length, 1);
    assert.equal(svc.listNetworks().find((n) => n.descriptor.networkId === 'polygon')!.status, 'ready');
  });
  it('verifyAll nunca lança e resetVerification permite nova tentativa', async () => {
    let id = '0x38';
    const tx = new FakeTransport(jsonRpc({ eth_chainId: () => id, eth_getBalance: '0x0' }));
    const svc = createChainIntelligence({ networks: [{ networkId: 'ethereum', endpoints: [{ url: 'https://x.test' }] }], transport: tx });
    assert.deepEqual(await svc.verifyAll(), { ethereum: 'identity-mismatch' });
    id = '0x1';
    svc.resetVerification('ethereum');
    assert.deepEqual(await svc.verifyAll(), { ethereum: 'ready' });
  });
  it('rede sem identidade conhecida (TRON) é servida mas sinalizada; expectedIdentity do operador ativa a checagem', async () => {
    const tx = new FakeTransport((r) => (r.path === '/wallet/getblockbynum' ? { json: { blockID: 'aa'.repeat(32) } } : r.path === '/wallet/getnowblock' ? { json: { blockID: 'bb'.repeat(32), block_header: { raw_data: { number: 5 } } } } : undefined));
    const svc = createChainIntelligence({ networks: [{ networkId: 'tron', endpoints: [{ url: 'https://t.test' }] }], transport: tx });
    const info = svc.listNetworks().find((n) => n.descriptor.networkId === 'tron')!;
    assert.equal(info.status, 'identity-unchecked');
    assert.ok(info.notices.some((n) => /identity cannot be verified/.test(n)));
    const svc2 = createChainIntelligence({ networks: [{ networkId: 'tron', endpoints: [{ url: 'https://t.test' }], expectedIdentity: { kind: 'genesis_block_id', value: 'cc'.repeat(32) } }], transport: tx });
    await rejects(svc2.getBlock('tron', 'latest'), 'network_mismatch');
  });
});

describe('ChainIntelligence — descoberta', () => {
  it('listNetworks traz as 17 redes prioritárias, com capacidades só das configuradas', () => {
    const { svc } = makeService('ethereum', jsonRpc({}));
    const l = svc.listNetworks();
    assert.equal(l.length, 17);
    assert.deepEqual(l.map((n) => n.descriptor.networkId).sort(), ['aptos', 'arbitrum-one', 'avalanche-c', 'base', 'bitcoin', 'bnb-chain', 'cardano', 'ethereum', 'optimism', 'polkadot', 'polygon', 'solana', 'stellar', 'sui', 'ton', 'tron', 'xrp-ledger']);
    assert.equal(l.filter((n) => n.configured).length, 1);
    assert.equal(l.find((n) => n.descriptor.networkId === 'ethereum')!.verification, 'live');
    assert.equal(l.find((n) => n.descriptor.networkId === 'solana')!.capabilities, null);
  });
  it('detectAddress diz quais redes aceitam o texto', () => {
    const { svc } = makeService('ethereum', jsonRpc({}));
    const evm = svc.detectAddress(ADDR).map((x) => x.networkId).sort();
    // 0x + 40 hex também é um endereço Move válido (preenchido à esquerda): detectAddress devolve candidatas, não uma resposta única.
    assert.deepEqual(evm, ['aptos', 'arbitrum-one', 'avalanche-c', 'base', 'bnb-chain', 'ethereum', 'optimism', 'polygon', 'sui']);
    const sol = svc.detectAddress('11111111111111111111111111111111').map((x) => x.networkId);
    assert.ok(sol.includes('solana') && !sol.includes('ethereum'));
    assert.deepEqual(svc.detectAddress('lixo'), []);
    assert.deepEqual(svc.detectAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t').map((x) => x.networkId), ['tron']);
  });
  it('normalizeAddress devolve a forma canônica sem rede', () => {
    const { svc } = makeService('ethereum', jsonRpc({}));
    assert.equal(svc.normalizeAddress('base', ADDR.toLowerCase()).canonical, ADDR);
  });
});

describe('Registro — extensibilidade', () => {
  it('nova cadeia EVM entra só com um descritor (zero código novo)', async () => {
    const reg = createDefaultRegistry();
    reg.registerNetwork({
      networkId: 'linea', blockchain: 'linea', family: 'evm', name: 'Linea', environment: 'mainnet', nativeAsset: { symbol: 'ETH', name: 'Ether', decimals: 18 },
      finality: { model: 'probabilistic', recommendedConfirmations: 12 }, identity: { kind: 'chain_id', value: '59144' }, params: { chainId: 59144 },
    });
    const tx = new FakeTransport(jsonRpc({ eth_chainId: '0xe708', eth_getBalance: '0x2386f26fc10000' }));
    const svc = createChainIntelligence({ registry: reg, networks: [{ networkId: 'linea', endpoints: [{ url: 'https://l.test' }] }], transport: tx });
    const b = await svc.getBalance('linea', ADDR);
    assert.equal(b.amount.value, '0.01');
    assert.equal(svc.listNetworks().length, 18);
  });
  it('nova família entra com codec + fábrica, em runtime, sem tocar no núcleo', async () => {
    const reg = createDefaultRegistry();
    reg.registerFamily('toy', {
      codec: { address: (s, d) => ({ original: s, canonical: s.toUpperCase(), format: 'toy', family: d.family }), txHash: (s) => s, tokenId: (s) => s },
      factory: (d) => ({
        descriptor: d, verification: 'fixture',
        capabilities: Object.fromEntries(['block', 'transaction', 'wallet', 'balance', 'tokenBalances', 'token', 'contract', 'transfers', 'nft', 'events', 'fees', 'history', 'monitoring'].map((f) => [f, f === 'balance' ? { level: 'supported' } : { level: 'unsupported', reason: 'toy chain' }])) as never,
        async verifyNetwork() { return { ok: true, expected: null, actual: null }; },
        async getLatestBlockNumber() { return '1'; },
        async getBalance(address) {
          return { network: d.networkId, address, asset: { kind: 'native', id: null, symbol: 'TOY', decimals: 2, standard: 'native' }, amount: { raw: '12345', decimals: 2, value: '123.45' }, atBlock: null, native: null };
        },
      }),
    });
    reg.registerNetwork({ networkId: 'toychain', blockchain: 'toy', family: 'toy', name: 'Toy', environment: 'devnet', nativeAsset: { symbol: 'TOY', name: 'Toy', decimals: 2 }, finality: { model: 'instant', recommendedConfirmations: null }, identity: null, params: {} });
    const svc = createChainIntelligence({ registry: reg, networks: [{ networkId: 'toychain', endpoints: [{ url: 'https://toy.test' }] }], transport: new FakeTransport(() => undefined) });
    assert.equal((await svc.getBalance('toychain', 'abc')).address, 'ABC');
    await rejects(svc.getBlock('toychain'), 'unsupported_feature', /toy chain/);
  });
  it('registro rejeita duplicata, família desconhecida e id inválido', () => {
    const reg = createDefaultRegistry();
    const d = reg.descriptor('ethereum');
    assert.throws(() => reg.registerNetwork(d), (e: any) => e.code === 'invalid_input');
    assert.throws(() => reg.registerNetwork({ ...d, networkId: 'x1', family: 'inexistente' }), (e: any) => e.code === 'invalid_input');
    assert.throws(() => reg.registerNetwork({ ...d, networkId: 'Bad Id!' }), (e: any) => e.code === 'invalid_input');
    assert.throws(() => reg.registerNetwork({ ...d, networkId: 'ok1', nativeAsset: { symbol: 'X', name: 'X', decimals: 99 } }), (e: any) => e.code === 'invalid_input');
  });
  it('descritores do registro são cópias: mutar a cópia não altera a rede', () => {
    const reg = createDefaultRegistry();
    const d = reg.descriptor('ethereum');
    d.nativeAsset.decimals = 3;
    assert.equal(createDefaultRegistry().descriptor('ethereum').nativeAsset.decimals, 18);
  });
});
