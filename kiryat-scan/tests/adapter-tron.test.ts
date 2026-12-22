import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tronHexToBase58 } from '../src/core/codecs.ts';
import { makeService, rejects, rest, type Req } from './helpers.ts';

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const A = tronHexToBase58('41' + '11'.repeat(20));
const B = tronHexToBase58('41' + '22'.repeat(20));
const TXID = 'ab'.repeat(32);
const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
const abiStr = (s: string) => word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const usdtHex = '41' + Buffer.from(Buffer.alloc(20, 0)).toString('hex'); // endereço do log: 20 bytes sem prefixo
const blk = (n: number | undefined) => ({ blockID: n === undefined ? '00'.repeat(32) : n.toString(16).padStart(64, '0'), block_header: { raw_data: { ...(n === undefined || n === 0 ? {} : { number: n }), timestamp: 1700000000000, parentHash: 'pp' } }, transactions: [{ txID: TXID }] });
const TXJ = { txID: TXID, ret: [{ contractRet: 'SUCCESS' }], raw_data: { contract: [{ type: 'TransferContract', parameter: { value: { owner_address: A, to_address: B, amount: 12_500_000 } } }] } };
const INFO = { id: TXID, fee: 1_100_000, blockNumber: 70000050, blockTimeStamp: 1700000000000, receipt: { result: 'SUCCESS' }, log: [] as any[] };

function node(o: { tx?: any; info?: any; account?: any; contract?: any; calls?: (sel: string, req: Req) => string | null; extra?: Record<string, any> } = {}) {
  return rest({
    'POST /wallet/getnowblock': blk(70000100),
    'POST /walletsolidity/getnowblock': blk(70000081),
    'POST /wallet/getblockbynum': (r) => (r.body.num === 0 ? blk(0) : blk(r.body.num)),
    'POST /wallet/getblockbyid': (r) => (r.body.value === blk(70000100).blockID ? blk(70000100) : {}),
    'POST /wallet/gettransactionbyid': o.tx ?? TXJ,
    'POST /wallet/gettransactioninfobyid': o.info ?? INFO,
    'POST /wallet/getaccount': o.account ?? { address: A, balance: 3_000_000, create_time: 1 },
    'POST /wallet/getcontract': o.contract ?? ((r) => (r.body.value === USDT ? { contract_address: USDT, bytecode: '6080604052', code_hash: 'h', abi: { entrys: [] } } : {})),
    'POST /wallet/triggerconstantcontract': (r) => {
      const out = o.calls?.(r.body.function_selector, r);
      return out === null || out === undefined ? { result: { result: false }, constant_result: [] } : { result: { result: true }, constant_result: [out] };
    },
    'POST /wallet/getchainparameters': { chainParameter: [{ key: 'getEnergyFee', value: 420 }, { key: 'getTransactionFee', value: 1000 }, { key: 'getCreateAccountFee', value: 100000 }] },
    ...(o.extra ?? {}),
  });
}
const tokenCalls = (sel: string, r: Req) => {
  if (r.body.contract_address !== USDT) return null;
  return ({ 'decimals()': word(6), 'symbol()': abiStr('USDT'), 'name()': abiStr('Tether USD'), 'totalSupply()': word(2n ** 66n), 'balanceOf(address)': word(5_000_000) } as Record<string, string>)[sel] ?? null;
};

describe('TRON — blocos e transações', () => {
  it('bloco latest/por número/por id; finalização pelo bloco solidificado; gênese sem "number"', async () => {
    const { svc } = makeService('tron', node());
    const l = await svc.getBlock('tron');
    assert.deepEqual([l.number, l.finality, l.timestamp?.unixMs, l.transactionHashes], ['70000100', 'unconfirmed', 1700000000000, [TXID]]);
    assert.equal((await svc.getBlock('tron', { number: '70000050' })).finality, 'finalized');
    assert.equal((await svc.getBlock('tron', 'finalized')).number, '70000081');
    assert.equal((await svc.getBlock('tron', { hash: blk(70000100).blockID })).number, '70000100');
    assert.equal((await svc.getBlock('tron', { number: '0' })).number, '0');
    await rejects(svc.getBlock('tron', { hash: 'ff'.repeat(32) }), 'not_found');
  });
  it('transferência nativa: valor em sun/TRX exato, taxa, status e finalização', async () => {
    const { svc, tx } = makeService('tron', node());
    const t = await svc.getTransaction('tron', TXID.toUpperCase());
    assert.deepEqual([t.status, t.finality, t.from, t.to, t.value?.value, t.fee?.value, t.block?.number, t.kind], ['success', 'finalized', A, B, '12.5', '1.1', '70000050', 'TransferContract']);
    assert.equal(tx.calls.find((c) => c.path === '/wallet/gettransactionbyid')!.body.visible, true, 'pede endereços em base58');
  });
  it('REVERT é failed e preserva o status nativo; sem info = pendente; inexistente = not_found', async () => {
    const { svc } = makeService('tron', node({ tx: { ...TXJ, ret: [{ contractRet: 'REVERT' }] } }));
    const t = await svc.getTransaction('tron', TXID);
    assert.deepEqual([t.status, t.nativeStatus], ['failed', 'REVERT']);
    const { svc: s2 } = makeService('tron', node({ info: {} }));
    const p = await s2.getTransaction('tron', TXID);
    assert.deepEqual([p.status, p.finality, p.block], ['pending', 'pending', null]);
    const { svc: s3 } = makeService('tron', node({ tx: {} }));
    await rejects(s3.getTransaction('tron', TXID), 'not_found');
  });
});

describe('TRON — contas, tokens, contratos', () => {
  it('conta existente, conta não ativada e contrato', async () => {
    const { svc } = makeService('tron', node());
    const w = await svc.getWallet('tron', A);
    assert.deepEqual([w.exists, w.isContract, w.nativeBalance?.value], [true, false, '3']);
    const { svc: s2 } = makeService('tron', node({ account: {} }));
    const w2 = await s2.getWallet('tron', B);
    assert.deepEqual([w2.exists, w2.nativeBalance?.raw], [false, '0']);
    assert.equal((await svc.getWallet('tron', USDT)).isContract, true);
  });
  it('saldo TRC-20 com decimais; contrato que não é TRC-20 → invalid_input', async () => {
    const { svc } = makeService('tron', node({ calls: tokenCalls }));
    const b = await svc.getBalance('tron', A, { token: USDT });
    assert.deepEqual([b.amount.value, b.asset.symbol, b.asset.decimals, b.asset.standard], ['5', 'USDT', 6, 'trc20']);
    const { svc: s2 } = makeService('tron', node());
    await rejects(s2.getBalance('tron', A, { token: USDT }), 'invalid_input');
  });
  it('token e contrato (padrão trc20 detectado)', async () => {
    const { svc } = makeService('tron', node({ calls: tokenCalls }));
    const t = await svc.getToken('tron', USDT);
    assert.deepEqual([t.symbol, t.name, t.decimals, t.totalSupply?.raw], ['USDT', 'Tether USD', 6, (2n ** 66n).toString()]);
    const c = await svc.getContract('tron', USDT);
    assert.deepEqual([c.isContract, c.codeSize, c.standards], [true, 5, ['trc20']]);
    assert.equal((await svc.getContract('tron', A)).isContract, false);
  });
  it('NFT TRC-721 por ownerOf/tokenURI', async () => {
    const calls = (sel: string, r: Req) => (r.body.contract_address !== USDT ? null : sel === 'ownerOf(uint256)' ? '0'.repeat(24) + '11'.repeat(20) : sel === 'tokenURI(uint256)' ? abiStr('https://x/1') : null);
    const { svc } = makeService('tron', node({ calls }));
    const n = await svc.getNft('tron', USDT, '1');
    assert.deepEqual([n.owner, n.uri, n.standard, n.collection], [A, 'https://x/1', 'trc721', USDT]);
  });
});

describe('TRON — transferências, eventos, taxas', () => {
  const info = { ...INFO, log: [{ address: '00'.repeat(20), topics: [TOPIC, '0'.repeat(24) + '11'.repeat(20), '0'.repeat(24) + '22'.repeat(20)], data: word(2_500_000) }, { address: '00'.repeat(20), topics: ['ff'.repeat(32)], data: '' }] };
  it('por hash: TRX nativo + log TRC-20 (valor bruto, decimais não inventados)', async () => {
    const { svc } = makeService('tron', node({ info }));
    const p = await svc.getTransfers('tron', { txHash: TXID });
    assert.equal(p.items.length, 2);
    assert.deepEqual([p.items[0]!.asset.kind, p.items[0]!.amount.value], ['native', '12.5']);
    assert.deepEqual([p.items[1]!.from, p.items[1]!.to, p.items[1]!.amount.raw, p.items[1]!.amount.decimals, p.items[1]!.asset.standard], [A, B, '2500000', null, 'trc20']);
  });
  it('transação revertida não gera transferências', async () => {
    const { svc } = makeService('tron', node({ info, tx: { ...TXJ, ret: [{ contractRet: 'REVERT' }] } }));
    assert.equal((await svc.getTransfers('tron', { txHash: TXID })).items.length, 0);
  });
  it('eventos de uma transação (Transfer decodificado, outros crus)', async () => {
    const { svc } = makeService('tron', node({ info }));
    const e = await svc.getEvents('tron', { txHash: TXID });
    assert.deepEqual(e.items.map((x) => x.name), ['Transfer', null]);
    assert.deepEqual(e.items[0]!.fields, { from: A, to: B, value: '2500000' });
  });
  it('taxas: preços de energia e banda em sun', async () => {
    const { svc } = makeService('tron', node());
    const f = await svc.getFees('tron');
    assert.deepEqual(f.tiers.map((t) => [t.label, t.price.raw, t.unit]), [['energy', '420', 'energy'], ['bandwidth', '1000', 'byte']]);
  });
  it('sem TronGrid: histórico indisponível (com o que habilita) e transferências por endereço recusadas', async () => {
    const { svc, tx } = makeService('tron', node());
    const e = await rejects(svc.getHistory('tron', A), 'unsupported_feature');
    assert.match(e.details.requires, /tronGrid/);
    await rejects(svc.getTransfers('tron', { address: A }), 'invalid_input', /tronGrid/);
    await rejects(svc.getTokenBalances('tron', A), 'unsupported_feature', /TronGrid/);
    assert.ok(!tx.calls.some((c) => c.path.startsWith('/v1')));
  });
  it('com TronGrid: histórico, TRC-20 por endereço, lista de tokens e eventos do contrato', async () => {
    const extra = {
      [`GET /v1/accounts/${A}/transactions`]: { data: [{ txID: TXID, ret: [{ contractRet: 'SUCCESS' }], blockNumber: 70000050, block_timestamp: 1700000000000 }], meta: { fingerprint: 'FP1' } },
      [`GET /v1/accounts/${A}/transactions/trc20`]: { data: [{ transaction_id: TXID, from: A, to: B, value: '1234567', block_timestamp: 1700000000000, token_info: { address: USDT, symbol: 'USDT', decimals: 6 } }], meta: {} },
      [`GET /v1/accounts/${A}`]: { data: [{ trc20: [{ [USDT]: '5000000' }] }] },
      [`GET /v1/contracts/${USDT}/events`]: { data: [{ transaction_id: TXID, event_name: 'Transfer', event_index: 0, block_number: 70000050, block_timestamp: 1700000000000, contract_address: USDT, result: { from: A, to: B, value: '9' } }], meta: {} },
    };
    const { svc } = makeService('tron', node({ calls: tokenCalls, extra }), { options: { tronGrid: true } });
    assert.equal(svc.getCapabilities('tron').history.level, 'partial');
    const h = await svc.getHistory('tron', A);
    assert.deepEqual([h.items[0]!.status, h.nextCursor !== null], ['success', true]);
    const t = await svc.getTransfers('tron', { address: A });
    assert.deepEqual([t.items[0]!.amount.value, t.items[0]!.asset.symbol], ['1.234567', 'USDT']);
    const b = await svc.getTokenBalances('tron', A);
    assert.equal(b.items[0]!.amount.value, '5');
    const ev = await svc.getEvents('tron', { emitter: USDT });
    assert.deepEqual([ev.items[0]!.name, ev.items[0]!.fields], ['Transfer', { from: A, to: B, value: '9' }]);
  });
});
