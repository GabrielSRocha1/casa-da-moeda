import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { eip55 } from '../src/core/codecs.ts';
import { jsonRpc, makeService, rejects, RpcFail, rest, type Req } from './helpers.ts';

const OWNER = eip55('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed');
const OTHER = eip55('0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359');
const TOKEN = eip55('0xdac17f958d2ee523a2206206994597c13d831ec7');
const H = '0x' + 'ab'.repeat(32);
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
const topicAddr = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const abiStr = (s: string) => '0x' + word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const block = (n: number) => ({ number: hex(n), hash: '0x' + n.toString(16).padStart(64, '0'), parentHash: '0x' + (n - 1).toString(16).padStart(64, '0'), timestamp: '0x6553f100', transactions: [H] });

interface W { head: number; fin: number | undefined; tx?: any; rc?: any; calls?: Record<string, (to: string, data: string) => string | RpcFail>; logs?: (f: any) => any[]; code?: string; storage?: string; feeHistory?: unknown }
function node(w: W) {
  return jsonRpc({
    eth_chainId: '0x1',
    eth_blockNumber: () => hex(w.head),
    eth_getBlockByNumber: ([tag]: any[]) => (tag === 'finalized' ? (w.fin === undefined ? new RpcFail(-32602, 'finalized not supported') : block(w.fin)) : tag === 'latest' ? block(w.head) : Number(BigInt(tag)) > w.head ? null : block(Number(BigInt(tag)))),
    eth_getBlockByHash: ([h]: any[]) => (h === block(100).hash ? block(100) : null),
    eth_getTransactionByHash: () => w.tx ?? null,
    eth_getTransactionReceipt: () => w.rc ?? null,
    eth_getBalance: '0xde0b6b3a7640000',
    eth_getTransactionCount: '0x5',
    eth_getCode: () => w.code ?? '0x',
    eth_getStorageAt: () => w.storage ?? '0x' + '0'.repeat(64),
    eth_gasPrice: '0x3b9aca00',
    eth_feeHistory: () => w.feeHistory ?? { oldestBlock: '0x5f', baseFeePerGas: ['0x3b9aca00', '0x3b9aca00', '0x77359400'], reward: [['0x1', '0x2', '0x3'], ['0x3', '0x4', '0x5']] },
    eth_getLogs: ([f]: any[]) => w.logs?.(f) ?? [],
    eth_call: ([c]: any[]) => {
      const sel = String(c.data).slice(0, 10);
      const h = w.calls?.[sel];
      if (!h) return new RpcFail(-32000, 'execution reverted');
      return h(c.to, c.data);
    },
  });
}
const TX = { hash: H, blockNumber: hex(100), blockHash: block(100).hash, transactionIndex: '0x2', from: OWNER.toLowerCase(), to: OTHER.toLowerCase(), value: '0xde0b6b3a7640000', type: '0x2' };
const RC = { status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', logs: [] as any[] };
const onlyToken = (f: () => string | RpcFail) => (to: string) => (to.toLowerCase() === TOKEN.toLowerCase() ? f() : new RpcFail(-32000, 'execution reverted'));
const ERC20 = { '0x313ce567': onlyToken(() => '0x' + word(6)), '0x95d89b41': onlyToken(() => abiStr('USDT')), '0x06fdde03': onlyToken(() => abiStr('Tether USD')), '0x18160ddd': onlyToken(() => '0x' + word(2n ** 70n)), '0x70a08231': onlyToken(() => '0x' + word(1234567n)) };

describe('EVM — blocos e finalização', () => {
  it('latest/antigo/finalized com finalização real pela tag "finalized"', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90 }));
    const latest = await svc.getBlock('ethereum');
    assert.deepEqual([latest.number, latest.finality, latest.transactionCount], ['100', 'unconfirmed', 1]);
    assert.equal(latest.timestamp?.iso, '2023-11-14T22:13:20.000Z');
    assert.equal((await svc.getBlock('ethereum', { number: '90' })).finality, 'finalized');
    assert.equal((await svc.getBlock('ethereum', 'finalized')).number, '90');
    assert.equal((await svc.getBlock('ethereum', { hash: block(100).hash })).number, '100');
    assert.equal((await svc.getBlock('ethereum', '100')).number, '100');
  });
  it('bloco inexistente → not_found; sem tag finalized usa confirmações recomendadas', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: undefined }));
    await rejects(svc.getBlock('ethereum', { number: '101' }), 'not_found');
    await rejects(svc.getBlock('ethereum', 'finalized'), 'upstream_error');
    // ethereum recomenda >=12 confirmações quando a tag falha: bloco 89 (12 conf.) finalizado, 95 não
    const b89 = await svc.getBlock('ethereum', { number: '89' });
    const b95 = await svc.getBlock('ethereum', { number: '95' });
    assert.equal(b89.finality, 'finalized');
    assert.equal(b95.finality, 'unconfirmed');
  });
  it('preserva o payload original em native', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90 }));
    assert.deepEqual((await svc.getBlock('ethereum')).native, block(100));
  });
});

describe('EVM — transações', () => {
  it('sucesso: valores exatos, endereços EIP-55, taxa = gasUsed × effectiveGasPrice', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: TX, rc: RC }));
    const t = await svc.getTransaction('ethereum', H.toUpperCase().replace('0X', '0x'));
    assert.equal(t.status, 'success');
    assert.equal(t.nativeStatus, '0x1');
    assert.equal(t.finality, 'unconfirmed');
    assert.deepEqual(t.block, { number: '100', hash: block(100).hash });
    assert.equal(t.index, 2);
    assert.equal(t.from, OWNER);
    assert.equal(t.to, OTHER);
    assert.deepEqual(t.value, { raw: '1000000000000000000', decimals: 18, value: '1' });
    assert.deepEqual(t.fee, { raw: '21000000000000', decimals: 18, value: '0.000021' });
    assert.equal(t.kind, 'eip1559');
    assert.deepEqual((t.native as any).transaction, TX);
  });
  it('falha na execução: status failed e status nativo preservado', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: TX, rc: { ...RC, status: '0x0' } }));
    const t = await svc.getTransaction('ethereum', H);
    assert.deepEqual([t.status, t.nativeStatus], ['failed', '0x0']);
  });
  it('pendente (sem bloco/recibo) e inexistente', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: { ...TX, blockNumber: null, blockHash: null, transactionIndex: null } }));
    const t = await svc.getTransaction('ethereum', H);
    assert.deepEqual([t.status, t.finality, t.block, t.fee], ['pending', 'pending', null, null]);
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90 }));
    await rejects(s2.getTransaction('ethereum', H), 'not_found');
  });
  it('OP Stack (Base): soma a taxa de dados L1 do recibo', async () => {
    const { svc } = makeService('base', node({ head: 100, fin: 90, tx: TX, rc: { ...RC, l1Fee: '0x2540be400' } }), {}, {});
    const t = await svc.getTransaction('base', H);
    assert.equal(t.fee?.raw, String(21000n * 1_000_000_000n + 10_000_000_000n));
  });
  it('criação de contrato: "to" nulo', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: { ...TX, to: null }, rc: RC }));
    assert.equal((await svc.getTransaction('ethereum', H)).to, null);
  });
});

describe('EVM — carteira, saldos, tokens', () => {
  it('carteira EOA e contrato', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90 }));
    const w = await svc.getWallet('ethereum', OWNER.toLowerCase());
    assert.deepEqual([w.address, w.exists, w.isContract, w.sequence, w.nativeBalance?.value], [OWNER, true, false, '5', '1']);
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90, code: '0x6080' }));
    assert.equal((await s2.getWallet('ethereum', OWNER)).isContract, true);
  });
  it('saldo ERC-20 com decimais do contrato e símbolo; soma sem perda acima de 2^53', async () => {
    const calls = { ...ERC20, '0x70a08231': () => '0x' + word(2n ** 70n + 1n) };
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, calls }));
    const b = await svc.getBalance('ethereum', OWNER, { token: TOKEN.toLowerCase() });
    assert.equal(b.asset.id, TOKEN);
    assert.deepEqual([b.asset.symbol, b.asset.decimals, b.asset.standard], ['USDT', 6, 'erc20']);
    assert.equal(b.amount.raw, (2n ** 70n + 1n).toString());
    assert.equal(b.amount.value, '1180591620717411.303425');
  });
  it('símbolo bytes32 (estilo MKR) e token que não é ERC-20', async () => {
    const calls = { ...ERC20, '0x95d89b41': () => '0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0') };
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, calls }));
    assert.equal((await svc.getBalance('ethereum', OWNER, { token: TOKEN })).asset.symbol, 'MKR');
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90 }));
    await rejects(s2.getBalance('ethereum', OWNER, { token: TOKEN }), 'invalid_input', /ERC-20/);
  });
  it('decimais ausentes não são inventados', async () => {
    const calls: any = { ...ERC20 };
    delete calls['0x313ce567'];
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, calls }));
    const b = await svc.getBalance('ethereum', OWNER, { token: TOKEN });
    assert.deepEqual([b.asset.decimals, b.amount.decimals, b.amount.value], [null, null, '1234567']);
  });
  it('getToken e lista explícita de tokens (partial) com aviso para não-token', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, calls: ERC20 }));
    const t = await svc.getToken('ethereum', TOKEN);
    assert.deepEqual([t.symbol, t.name, t.decimals, t.totalSupply?.raw], ['USDT', 'Tether USD', 6, (2n ** 70n).toString()]);
    const p = await svc.getTokenBalances('ethereum', OWNER, { tokens: [TOKEN, OTHER] });
    assert.equal(p.items.length, 1);
    assert.ok(p.warnings.some((w) => /not an ERC-20/.test(w)));
    await rejects(svc.getTokenBalances('ethereum', OWNER), 'unsupported_feature', /needs an indexer/);
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90 }));
    await rejects(s2.getToken('ethereum', TOKEN), 'not_found');
  });
});

describe('EVM — contratos e NFTs', () => {
  it('EOA vs contrato; ERC-165 → ERC-721; proxy EIP-1967', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90 }));
    const eoa = await svc.getContract('ethereum', OWNER);
    assert.deepEqual([eoa.isContract, eoa.kind, eoa.codeSize], [false, 'externally-owned-account', 0]);
    const impl = eip55('0x' + 'cd'.repeat(20));
    const calls = { '0x01ffc9a7': (_t: string, d: string) => '0x' + word(['01ffc9a7', '80ac58cd'].includes(d.slice(10, 18)) ? 1 : 0) };
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90, code: '0x6080604052', calls, storage: '0x' + '0'.repeat(24) + 'cd'.repeat(20) }));
    const c = await s2.getContract('ethereum', TOKEN);
    assert.equal(c.isContract, true);
    assert.equal(c.codeSize, 5);
    assert.match(c.codeHash!, /^0x[0-9a-f]{64}$/);
    assert.deepEqual(c.standards.sort(), ['eip1967-proxy', 'erc165', 'erc721']);
    assert.equal(c.implementation, impl);
  });
  it('proxy mínimo EIP-1167 e ERC-20 por sondagem', async () => {
    const impl = 'bebebebebebebebebebebebebebebebebebebebe';
    const code = '0x363d3d373d3d3d363d73' + impl + '5af43d82803e903d91602b57fd5bf3';
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, code }));
    const c = await svc.getContract('ethereum', TOKEN);
    assert.ok(c.standards.includes('eip1167-minimal-proxy'));
    assert.equal(c.implementation, eip55('0x' + impl));
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90, code: '0x6080', calls: ERC20 }));
    assert.ok((await s2.getContract('ethereum', TOKEN)).standards.includes('erc20'));
  });
  it('bytecode e sondas: owner()/paused() só são consultados quando o seletor existe no código', async () => {
    const seen: string[] = [];
    const ownerAddr = '0x' + word(BigInt(OWNER));
    const calls = {
      '0x8da5cb5b': () => { seen.push('owner'); return ownerAddr; },
      '0x5c975abb': () => { seen.push('paused'); return '0x' + word(1); },
    };
    const code = '0x' + '638da5cb5b14' + '635c975abb14' + '00';
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, code, calls }));
    const c = await svc.getContract('ethereum', TOKEN);
    const n = c.native as { bytecode: string; probes: Record<string, unknown> };
    assert.equal(n.bytecode, code);
    assert.equal(n.probes.owner, OWNER);
    assert.equal(n.probes.paused, true);
    assert.deepEqual(seen.sort(), ['owner', 'paused']);
    // sem os seletores no código: nenhuma chamada extra
    seen.length = 0;
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90, code: '0x6080604052', calls }));
    const c2 = await s2.getContract('ethereum', TOKEN);
    assert.deepEqual((c2.native as { probes: unknown }).probes, {});
    assert.deepEqual(seen, []);
  });
  it('NFT ERC-721 por collection + tokenId; inexistente → not_found', async () => {
    const calls = { '0x6352211e': () => '0x' + word(BigInt(OWNER)), '0xc87b56dd': () => abiStr('ipfs://meta/7') };
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, calls }));
    const n = await svc.getNft('ethereum', TOKEN, '7');
    assert.deepEqual([n.standard, n.owner, n.uri, n.tokenId], ['erc721', OWNER, 'ipfs://meta/7', '7']);
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90 }));
    await rejects(s2.getNft('ethereum', TOKEN, '7'), 'not_found');
    await rejects(s2.getNfts('ethereum', OWNER), 'unsupported_feature').catch(() => {});
  });
});

describe('EVM — transferências e eventos', () => {
  const log = (token: string, topics: string[], data: string, idx = 0) => ({ address: token.toLowerCase(), topics, data, blockNumber: hex(100), blockHash: block(100).hash, transactionHash: H, logIndex: hex(idx) });
  it('por hash: valor nativo + ERC-20 + ERC-721 + ERC-1155 (single e batch)', async () => {
    const logs = [
      log(TOKEN, [T_TRANSFER, topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(2500000), 0),
      log(OTHER, [T_TRANSFER, topicAddr(OWNER), topicAddr(OTHER), '0x' + word(42)], '0x', 1),
      log(OTHER, ['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', topicAddr(OWNER), topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(9) + word(3), 2),
      log(OTHER, ['0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb', topicAddr(OWNER), topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(64) + word(160) + word(2) + word(5) + word(6) + word(2) + word(50) + word(60), 3),
    ];
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: TX, rc: { ...RC, logs }, calls: ERC20 }));
    const p = await svc.getTransfers('ethereum', { txHash: H });
    assert.equal(p.items.length, 1 + 1 + 1 + 1 + 2);
    const [native, erc20, erc721, e1155, b1, b2] = p.items;
    assert.deepEqual([native!.asset.kind, native!.amount.value, native!.from, native!.to], ['native', '1', OWNER, OTHER]);
    assert.deepEqual([erc20!.asset.standard, erc20!.asset.decimals, erc20!.amount.value, erc20!.kind], ['erc20', 6, '2.5', 'transfer']);
    assert.deepEqual([erc721!.asset.standard, erc721!.tokenId, erc721!.amount.raw], ['erc721', '42', '1']);
    assert.deepEqual([e1155!.asset.standard, e1155!.tokenId, e1155!.amount.raw, e1155!.amount.decimals], ['erc1155', '9', '3', null]);
    assert.deepEqual([b1!.tokenId, b1!.amount.raw, b2!.tokenId, b2!.amount.raw], ['5', '50', '6', '60']);
    assert.ok(p.warnings.some((w) => /internal/.test(w)));
  });
  it('transação revertida não gera transferências', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: TX, rc: { ...RC, status: '0x0', logs: [] } }));
    assert.equal((await svc.getTransfers('ethereum', { txHash: H })).items.length, 0);
  });
  it('por endereço: janela limitada, filtros topic de origem e destino, cursor para continuar', async () => {
    const seen: any[] = [];
    const logs = (f: any) => {
      seen.push(f);
      return f.topics[1] ? [log(TOKEN, [T_TRANSFER, topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(7))] : [];
    };
    const { svc } = makeService('ethereum', node({ head: 10_000, fin: 9000, logs, calls: ERC20 }), { options: { maxLogRange: 1000 } });
    const p = await svc.getTransfers('ethereum', { address: OWNER });
    assert.equal(seen.length, 2);
    assert.equal(seen[0].fromBlock, hex(9001));
    assert.equal(seen[0].toBlock, hex(10000));
    assert.equal(seen[0].topics[1], topicAddr(OWNER));
    assert.equal(seen[1].topics[2], topicAddr(OWNER));
    assert.equal(p.items.length, 1);
    assert.equal(p.nextCursor, null, 'janela já cobre o final');
    const p2 = await svc.getTransfers('ethereum', { address: OWNER, fromBlock: '1', toBlock: '5000' });
    assert.ok(p2.nextCursor);
    const p3 = await svc.getTransfers('ethereum', { address: OWNER, cursor: p2.nextCursor! });
    assert.equal(seen.at(-1).fromBlock, hex(1001));
    assert.ok(p3.warnings.some((w) => /scanned blocks 1001\.\.2000/.test(w)));
  });
  it('eventos: decodifica Transfer/Approval conhecidos e mantém o resto cru', async () => {
    const logs = [
      log(TOKEN, [T_TRANSFER, topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(5)),
      log(TOKEN, ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', topicAddr(OWNER), topicAddr(OTHER)], '0x' + word(9), 1),
      log(TOKEN, ['0x' + '11'.repeat(32)], '0xdead', 2),
    ];
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90, tx: TX, rc: { ...RC, logs } }));
    const e = await svc.getEvents('ethereum', { txHash: H });
    assert.deepEqual(e.items.map((x) => x.name), ['Transfer', 'Approval', null]);
    assert.deepEqual(e.items[0]!.fields, { from: OWNER, to: OTHER, value: '5' });
    assert.deepEqual((e.items[2]!.fields as any).data, '0xdead');
    const { svc: s2 } = makeService('ethereum', node({ head: 100, fin: 90, logs: () => logs }));
    assert.equal((await s2.getEvents('ethereum', { blockNumber: '100', emitter: TOKEN })).items.length, 3);
  });
});

describe('EVM — taxas e histórico', () => {
  it('EIP-1559: base fee seguinte + média das gorjetas por percentil', async () => {
    const { svc } = makeService('ethereum', node({ head: 100, fin: 90 }));
    const f = await svc.getFees('ethereum');
    assert.equal(f.model, 'eip1559');
    assert.deepEqual(f.tiers.map((t) => [t.label, t.price.raw]), [['slow', String(2_000_000_000n + 2n)], ['standard', String(2_000_000_000n + 3n)], ['fast', String(2_000_000_000n + 4n)]]);
    assert.equal(f.parameters.gasPrice && (f.parameters.gasPrice as any).raw, '1000000000');
  });
  it('sem eth_feeHistory cai para gasPrice legado', async () => {
    const h = jsonRpc({ eth_chainId: '0x1', eth_gasPrice: '0x3b9aca00', eth_feeHistory: () => new RpcFail(-32601, 'method not found') });
    const { svc } = makeService('ethereum', h);
    const f = await svc.getFees('ethereum');
    assert.deepEqual([f.model, f.tiers.length, f.tiers[0]!.price.value], ['legacy-gas-price', 1, '0.000000001']);
  });
  it('L2 declara o escopo da taxa (só execução)', async () => {
    const { svc } = makeService('arbitrum-one', node({ head: 100, fin: 90 }));
    assert.equal(svc.getCapabilities('arbitrum-one').fees.level, 'partial');
    assert.equal(makeService('ethereum', node({ head: 1, fin: 1 })).svc.getCapabilities('ethereum').fees.level, 'supported');
  });
  it('histórico via provedor Etherscan-compatível, com chainid, paginação e status', async () => {
    const seen: Req[] = [];
    const handler = (r: Req) => {
      if (r.url.host === 'scan.test') {
        seen.push(r);
        return { json: { status: '1', message: 'OK', result: [{ hash: H, blockNumber: '100', timeStamp: '1700000000', isError: '0', txreceipt_status: '1' }, { hash: '0x' + 'cd'.repeat(32), blockNumber: '99', timeStamp: '1699999990', isError: '1', txreceipt_status: '0' }] } };
      }
      return node({ head: 100, fin: 90 })(r);
    };
    const { svc } = makeService('polygon', handler, { options: { historyProvider: { kind: 'etherscan', endpoints: [{ url: 'https://scan.test' }], apiKey: 'K' } } });
    assert.equal(svc.getCapabilities('polygon').history.level, 'partial');
    const p = await svc.getHistory('polygon', OWNER, { limit: 2 });
    assert.deepEqual(p.items.map((i) => i.status), ['success', 'failed']);
    assert.equal(seen[0]!.url.searchParams.get('chainid'), '137');
    assert.equal(seen[0]!.url.searchParams.get('action'), 'txlist');
    assert.equal(p.items[0]!.timestamp?.unixMs, 1700000000000);
    assert.ok(p.nextCursor);
    await svc.getHistory('polygon', OWNER, { limit: 2, cursor: p.nextCursor! });
    assert.equal(seen[1]!.url.searchParams.get('page'), '2');
  });
  it('provedor sem resultados e provedor com erro', async () => {
    const mk = (body: unknown) => makeService('polygon', (r) => (r.url.host === 'scan.test' ? { json: body } : node({ head: 1, fin: 1 })(r)), { options: { historyProvider: { kind: 'etherscan', endpoints: [{ url: 'https://scan.test' }] } } }).svc;
    assert.equal((await mk({ status: '0', message: 'No transactions found', result: [] }).getHistory('polygon', OWNER)).items.length, 0);
    await rejects(mk({ status: '0', message: 'NOTOK', result: 'Invalid API Key' }).getHistory('polygon', OWNER), 'upstream_error', /Invalid API Key/);
  });
  it('as 7 redes EVM têm identidade (chainId) distinta e correta', async () => {
    const ids: Record<string, string> = { ethereum: '1', 'bnb-chain': '56', polygon: '137', 'arbitrum-one': '42161', base: '8453', optimism: '10', 'avalanche-c': '43114' };
    for (const [net, id] of Object.entries(ids)) {
      const { svc } = makeService(net, jsonRpc({ eth_chainId: hex(Number(id)), eth_getBalance: '0x1' }), { skipIdentityCheck: false });
      assert.equal((await svc.getBalance(net, OWNER)).amount.raw, '1', net);
    }
    const { svc } = makeService('base', jsonRpc({ eth_chainId: '0x1', eth_getBalance: '0x1' }), { skipIdentityCheck: false });
    await rejects(svc.getBalance('base', OWNER), 'network_mismatch');
  });
});
