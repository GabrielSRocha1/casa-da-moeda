import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { jsonRpc, makeService, rejects, rest, RpcFail, status } from './helpers.ts';

const GENESIS = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const A = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const B = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const TXID = 'ab'.repeat(32);
const BLK = (h: number) => ({ id: h.toString(16).padStart(64, '0'), height: h, timestamp: 1700000000, tx_count: 2, previousblockhash: (h - 1).toString(16).padStart(64, '0') });
const TXJ = {
  txid: TXID, version: 2, locktime: 0, size: 225, weight: 900, fee: 1520,
  vin: [{ txid: 'cd'.repeat(32), vout: 1, prevout: { scriptpubkey_address: A, value: 100000 }, is_coinbase: false, sequence: 4294967295 }],
  vout: [{ scriptpubkey_address: B, value: 12345 }, { scriptpubkey_address: A, value: 86135 }],
  status: { confirmed: true, block_height: 799990, block_hash: BLK(799990).id, block_time: 1699999000 },
};

const esplora = (extra: Record<string, any> = {}) =>
  rest({
    'GET /blocks': [BLK(800010), BLK(800009)],
    'GET /blocks/0': [{ ...BLK(0), id: GENESIS }],
    'GET /blocks/800000': [BLK(800000), BLK(799999)],
    'GET /blocks/799990': [BLK(799990)],
    'GET /blocks/800010': [BLK(800010)],
    'GET /blocks/800005': [BLK(800005)],
    [`GET /address/${B}/txs`]: [TXJ],
    [`GET /block/${BLK(800000).id}/txids`]: ['aa'.repeat(32), 'bb'.repeat(32)],
    [`GET /block/${BLK(800010).id}/txids`]: ['aa'.repeat(32)],
    [`GET /block/${BLK(800005).id}/txids`]: ['aa'.repeat(32)],
    [`GET /tx/${TXID}`]: TXJ,
    [`GET /tx/${'ee'.repeat(32)}`]: { ...TXJ, txid: 'ee'.repeat(32), status: { confirmed: false }, fee: 300 },
    [`GET /address/${A}`]: { address: A, chain_stats: { funded_txo_count: 3, funded_txo_sum: 1000000, spent_txo_count: 1, spent_txo_sum: 400000, tx_count: 4 }, mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 1, spent_txo_sum: 50000, tx_count: 1 } },
    [`GET /address/${B}`]: { address: B, chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } },
    'GET /fee-estimates': { '1': 87.88, '2': 60.1, '6': 20.5, '144': 1.027 },
    [`GET /address/${A}/txs`]: [{ ...TXJ, txid: 'ee'.repeat(32), status: { confirmed: false } }, TXJ],
    [`GET /address/${A}/txs/chain/${TXID}`]: [{ ...TXJ, txid: '99'.repeat(32), status: { confirmed: true, block_height: 700000, block_hash: BLK(700000).id, block_time: 1690000000 } }],
    ...extra,
  });

describe('Bitcoin (Esplora) — blocos e transações', () => {
  it('identidade: bloco gênese confere', async () => {
    const { svc } = makeService('bitcoin', esplora(), { skipIdentityCheck: false });
    assert.equal((await svc.getBlock('bitcoin')).number, '800010');
    const { svc: bad } = makeService('bitcoin', rest({ 'GET /blocks/0': [{ id: 'ff'.repeat(32) }], 'GET /blocks': [BLK(1)] }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('bitcoin'), 'network_mismatch');
  });
  it('bloco por altura/latest/finalized/hash, com txids e finalização por confirmações', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const b = await svc.getBlock('bitcoin', { number: '800000' });
    assert.deepEqual([b.number, b.transactionHashes?.length, b.finality, b.parentHash], ['800000', 2, 'finalized', BLK(799999).id]);
    assert.equal((await svc.getBlock('bitcoin', 'latest')).finality, 'confirmed');
    assert.equal((await svc.getBlock('bitcoin', 'finalized')).number, '800005');
    await rejects(svc.getBlock('bitcoin', { number: '900000' }), 'not_found');
  });
  it('transação UTXO: entradas, saídas, taxa e valores em satoshis exatos', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const t = await svc.getTransaction('bitcoin', TXID);
    assert.deepEqual([t.status, t.finality, t.kind, t.block?.number], ['success', 'finalized', 'utxo', '799990']);
    assert.equal(t.fee?.value, '0.0000152');
    assert.equal(t.value?.raw, '98480');
    assert.equal(t.inputs![0]!.amount?.value, '0.001');
    assert.deepEqual(t.inputs![0]!.ref, { txHash: 'cd'.repeat(32), index: 1 });
    assert.deepEqual(t.outputs!.map((o) => [o.address, o.amount?.raw]), [[B, '12345'], [A, '86135']]);
    assert.equal(t.from, A);
    assert.equal(t.to, null, 'duas saídas: sem destinatário único');
  });
  it('mempool = pendente, sem bloco', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const t = await svc.getTransaction('bitcoin', 'ee'.repeat(32));
    assert.deepEqual([t.status, t.finality, t.block, t.timestamp], ['pending', 'pending', null, null]);
  });
  it('coinbase não tem entrada anterior', async () => {
    const cb = { ...TXJ, vin: [{ is_coinbase: true, sequence: 0 }] };
    const { svc } = makeService('bitcoin', esplora({ [`GET /tx/${TXID}`]: cb }));
    const t = await svc.getTransaction('bitcoin', TXID);
    assert.deepEqual([t.inputs![0]!.amount, t.inputs![0]!.address, t.inputs![0]!.ref], [null, null, undefined]);
  });
  it('404 da API vira not_found', async () => {
    const { svc } = makeService('bitcoin', esplora({ [`GET /tx/${TXID}`]: status(404) }));
    await rejects(svc.getTransaction('bitcoin', TXID), 'not_found');
  });
});

describe('Bitcoin (Esplora) — endereço, taxas, histórico', () => {
  it('saldo confirmado com delta de mempool negativo em breakdown', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const b = await svc.getBalance('bitcoin', A);
    assert.deepEqual([b.amount.raw, b.amount.value], ['600000', '0.006']);
    assert.equal(b.breakdown!.mempool!.value, '-0.0005');
    const w = await svc.getWallet('bitcoin', A);
    assert.deepEqual([w.exists, w.isContract, w.nativeBalance?.value], [true, false, '0.006']);
    assert.equal((await svc.getWallet('bitcoin', B)).exists, false);
  });
  it('taxas em sat/vB sem perda decimal', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const f = await svc.getFees('bitcoin');
    assert.deepEqual(f.tiers.map((t) => [t.label, t.price.value, t.unit]), [['fast', '87.88', 'sat/vB'], ['standard', '20.5', 'sat/vB'], ['slow', '1.027', 'sat/vB']]);
  });
  it('histórico paginado por último txid confirmado', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const p1 = await svc.getHistory('bitcoin', A, { limit: 2 });
    assert.deepEqual(p1.items.map((i) => i.status), ['pending', 'success']);
    assert.ok(p1.nextCursor);
    const p2 = await svc.getHistory('bitcoin', A, { cursor: p1.nextCursor! });
    assert.equal(p2.items[0]!.hash, '99'.repeat(32));
  });
  it('transferências: saídas UTXO por tx e por endereço (só as que pagam o endereço)', async () => {
    const { svc } = makeService('bitcoin', esplora());
    const t = await svc.getTransfers('bitcoin', { txHash: TXID });
    assert.ok(t.items.every((x) => x.kind === 'utxo-output' && x.from === null));
    assert.equal(t.items.length, 2);
    const a = await svc.getTransfers('bitcoin', { address: B });
    assert.deepEqual(a.items.map((x) => [x.to, x.amount.raw]), [[B, '12345']]);
  });
  it('declara sem suporte tokens, contratos, NFTs e eventos — antes de chamar a rede', async () => {
    const { svc, tx } = makeService('bitcoin', esplora());
    for (const f of [() => svc.getToken('bitcoin', 'x'), () => svc.getContract('bitcoin', A), () => svc.getNfts('bitcoin', A), () => svc.getEvents('bitcoin', { blockNumber: '1' }), () => svc.getTokenBalances('bitcoin', A)]) await rejects(f(), 'unsupported_feature');
    assert.equal(tx.calls.length, 0);
  });
});

const CORE_TX = {
  txid: TXID, blockhash: BLK(799990).id, confirmations: 11, blocktime: 1699999000, fee: 1.52e-5,
  vin: [{ txid: 'cd'.repeat(32), vout: 1, prevout: { value: 0.001, scriptPubKey: { address: A } } }],
  vout: [{ value: 1e-8, n: 0, scriptPubKey: { address: B } }, { value: 0.00086135, n: 1, scriptPubKey: { address: A } }],
};
const core = (extra: Record<string, any> = {}) =>
  jsonRpc({
    getblockhash: ([n]: any[]) => (n === 0 ? GENESIS : BLK(n).id),
    getblockcount: 800010,
    getbestblockhash: BLK(800010).id,
    getblock: ([h]: any[]) => ({ hash: h, height: parseInt(h, 16), time: 1700000000, nTx: 2, previousblockhash: '00', tx: ['aa'.repeat(32), 'bb'.repeat(32)] }),
    getrawtransaction: ([, v]: any[]) => (v === 2 ? CORE_TX : { ...CORE_TX, vin: [{ txid: 'cd'.repeat(32), vout: 1 }], fee: undefined }),
    getblockheader: { height: 799990 },
    scantxoutset: { success: true, height: 800010, total_amount: 0.12345678 },
    estimatesmartfee: ([t]: any[]) => ({ feerate: t === 2 ? 0.00012345 : 0.00002, blocks: t }),
    ...extra,
  });

describe('Bitcoin Core (JSON-RPC)', () => {
  const opts = { options: { backend: 'core' } };
  it('identidade pelo hash do bloco 0 e bloco por altura', async () => {
    const { svc } = makeService('bitcoin', core(), { ...opts, skipIdentityCheck: false });
    const b = await svc.getBlock('bitcoin', { number: '800000' });
    assert.deepEqual([b.number, b.transactionCount, b.finality], ['800000', 2, 'finalized']);
  });
  it('transação com prevout: valores decimais sem perda (1e-8 BTC = 1 sat) e taxa', async () => {
    const { svc } = makeService('bitcoin', core(), opts);
    const t = await svc.getTransaction('bitcoin', TXID);
    assert.equal(t.outputs![0]!.amount?.raw, '1');
    assert.equal(t.outputs![0]!.amount?.value, '0.00000001');
    assert.equal(t.fee?.raw, '1520');
    assert.equal(t.inputs![0]!.amount?.raw, '100000');
    assert.equal(t.block?.number, '799990');
  });
  it('sem undo data cai para verbosidade 1: entradas sem valor, taxa desconhecida (nunca inventada)', async () => {
    const { svc } = makeService('bitcoin', core({ getrawtransaction: ([, v]: any[]) => (v === 2 ? new RpcFail(-8, 'Verbosity 2 not available') : { ...CORE_TX, vin: [{ txid: 'cd'.repeat(32), vout: 1 }], fee: undefined }) }), opts);
    const t = await svc.getTransaction('bitcoin', TXID);
    assert.deepEqual([t.fee, t.inputs![0]!.amount], [null, null]);
  });
  it('sem txindex → not_found com dica', async () => {
    const { svc } = makeService('bitcoin', core({ getrawtransaction: () => new RpcFail(-5, 'No such mempool or blockchain transaction') }), opts);
    await rejects(svc.getTransaction('bitcoin', TXID), 'not_found', /txindex/);
  });
  it('saldo via scantxoutset (parcial) e histórico declarado indisponível', async () => {
    const { svc, tx } = makeService('bitcoin', core(), opts);
    const b = await svc.getBalance('bitcoin', A);
    assert.deepEqual([b.amount.raw, b.atBlock], ['12345678', '800010']);
    assert.equal(svc.getCapabilities('bitcoin').balance.level, 'partial');
    const n = tx.calls.length;
    const e = await rejects(svc.getHistory('bitcoin', A), 'unsupported_feature', /address index/i);
    assert.match(e.details.requires, /esplora/);
    assert.equal(tx.calls.length, n);
  });
  it('taxa estimada: BTC/kvB → sat/vB exato', async () => {
    const { svc } = makeService('bitcoin', core(), opts);
    const f = await svc.getFees('bitcoin');
    assert.equal(f.tiers[0]!.price.value, '12.345');
    assert.equal(f.tiers[1]!.price.value, '2');
  });
  it('estimador sem dados suficientes → upstream_error claro', async () => {
    const { svc } = makeService('bitcoin', core({ estimatesmartfee: { errors: ['Insufficient data or no feerate found'], blocks: 2 } }), opts);
    await rejects(svc.getFees('bitcoin'), 'upstream_error', /cannot estimate/);
  });
  it('backend desconhecido é recusado na configuração', () => {
    assert.throws(() => makeService('bitcoin', core(), { options: { backend: 'electrum' } }), (e: any) => e.code === 'invalid_input');
  });
});
