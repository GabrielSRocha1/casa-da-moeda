import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeService, rejects, rest } from './helpers.ts';

const RAW = '0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8';
const FRIENDLY = 'EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N';
const OTHER = '0:' + 'ab'.repeat(32);
const JETTON = '0:' + 'cd'.repeat(32);
const HASH = '11'.repeat(32);
const TX = { account: RAW.toUpperCase(), hash: Buffer.from(HASH, 'hex').toString('base64'), lt: '1', now: 1700000000, mc_block_seqno: 38_000_000, total_fees: '1234567', description: { aborted: false, compute_ph: { success: true, exit_code: 0 }, action: { success: true } }, in_msg: { source: OTHER.toUpperCase(), destination: RAW.toUpperCase(), value: '2500000000' }, out_msgs: [{ source: RAW, destination: OTHER, value: '1000000000' }] };

const node = (over: Record<string, any> = {}) =>
  rest({
    'GET /masterchainInfo': { last: { seqno: 38_000_100 }, first: { root_hash: 'x' } },
    'GET /blocks': { blocks: [{ seqno: 38_000_000, root_hash: 'RH', gen_utime: '1700000000', tx_count: 5 }] },
    'GET /transactions': (r: any) => ({ transactions: r.url.searchParams.get('account') ? [TX, { ...TX, mc_block_seqno: null, description: { aborted: true } }] : [TX] }),
    'GET /addressInformation': { balance: '3500000000', status: 'active', code: 'te6cc', data: 'te6' },
    'GET /jetton/wallets': { jetton_wallets: [{ address: OTHER, balance: '123456789', owner: RAW, jetton: JETTON.toUpperCase() }] },
    'GET /jetton/masters': { jetton_masters: [{ address: JETTON, total_supply: '1000000000000', mintable: true, jetton_content: { name: 'Tok', symbol: 'TOK', decimals: '9' } }] },
    'GET /jetton/transfers': { jetton_transfers: [{ source: RAW, destination: OTHER, amount: '5000', jetton_master: JETTON, transaction_hash: HASH, transaction_lt: '7', transaction_now: 1700000000 }] },
    'GET /nft/items': { nft_items: [{ address: OTHER, collection_address: JETTON, owner_address: RAW, index: '3', content: { uri: 'https://nft/3' } }] },
    ...over,
  });

describe('TON (toncenter v3)', () => {
  it('avisos permanentes: menor confiança e modelo por conta', () => {
    const { svc } = makeService('ton', node());
    const n = svc.listNetworks().find((x) => x.descriptor.networkId === 'ton')!;
    assert.ok(n.notices.some((x) => /lowest confidence/.test(x)));
    assert.ok(n.notices.some((x) => /per account/.test(x)));
  });
  it('bloco da masterchain por seqno; hash recusado', async () => {
    const { svc } = makeService('ton', node());
    const b = await svc.getBlock('ton', { number: '38000000' });
    assert.deepEqual([b.number, b.hash, b.transactionCount, b.finality], ['38000000', 'RH', 5, 'finalized']);
    await rejects(svc.getBlock('ton', { hash: 'x' }), 'invalid_input', /seqno/);
  });
  it('transação: valor da mensagem de entrada, taxa, endereços brutos normalizados, hash em hex', async () => {
    const { svc } = makeService('ton', node());
    const t = await svc.getTransaction('ton', Buffer.from(HASH, 'hex').toString('base64'));
    assert.deepEqual([t.status, t.hash, t.value?.value, t.fee?.raw, t.from, t.to, t.finality], ['success', HASH, '2.5', '1234567', OTHER, RAW, 'finalized']);
  });
  it('abortada ou com falha de computação = failed com motivo; não encontrada = not_found', async () => {
    const { svc } = makeService('ton', node({ 'GET /transactions': { transactions: [{ ...TX, description: { aborted: false, compute_ph: { success: false, exit_code: 37 } } }] } }));
    const t = await svc.getTransaction('ton', HASH);
    assert.deepEqual([t.status, t.nativeStatus], ['failed', 'compute_failed:37']);
    const { svc: s2 } = makeService('ton', node({ 'GET /transactions': { transactions: [] } }));
    await rejects(s2.getTransaction('ton', HASH), 'not_found');
  });
  it('carteira: ativa, não inicializada e inexistente', async () => {
    const { svc } = makeService('ton', node());
    const w = await svc.getWallet('ton', FRIENDLY);
    assert.deepEqual([w.exists, w.isContract, w.nativeBalance?.value], [true, true, '3.5']);
    const { svc: s2 } = makeService('ton', node({ 'GET /addressInformation': { balance: '0', status: 'nonexist' } }));
    assert.deepEqual([(await s2.getWallet('ton', FRIENDLY)).exists, (await s2.getWallet('ton', FRIENDLY)).isContract], [false, false]);
  });
  it('jettons: saldo com decimais do master; decimais ausentes ficam nulos', async () => {
    const { svc } = makeService('ton', node());
    const b = await svc.getBalance('ton', RAW, { token: JETTON });
    assert.deepEqual([b.amount.value, b.asset.decimals, b.asset.symbol], ['0.123456789', 9, 'TOK']);
    const t = await svc.getToken('ton', JETTON);
    assert.deepEqual([t.symbol, t.totalSupply?.value], ['TOK', '1000']);
    const { svc: s2 } = makeService('ton', node({ 'GET /jetton/masters': { jetton_masters: [{ address: JETTON, total_supply: '10', jetton_content: { name: 'X' } }] } }));
    const t2 = await s2.getToken('ton', JETTON);
    assert.deepEqual([t2.decimals, t2.totalSupply?.decimals, t2.totalSupply?.value], [null, null, '10']);
    const p = await svc.getTokenBalances('ton', RAW);
    assert.deepEqual([p.items[0]!.asset.id, p.items[0]!.amount.raw, p.items[0]!.amount.decimals], [JETTON, '123456789', null]);
  });
  it('transferências: mensagens com valor da transação; jetton por dono; falha não gera', async () => {
    const { svc } = makeService('ton', node());
    const p = await svc.getTransfers('ton', { txHash: HASH });
    assert.deepEqual(p.items.map((x) => [x.index, x.amount.value]), [['in', '2.5'], ['out0', '1']]);
    const j = await svc.getTransfers('ton', { address: FRIENDLY });
    assert.deepEqual([j.items[0]!.asset.standard, j.items[0]!.amount.raw], ['jetton', '5000']);
    const { svc: s2 } = makeService('ton', node({ 'GET /transactions': { transactions: [{ ...TX, description: { aborted: true } }] } }));
    assert.equal((await s2.getTransfers('ton', { txHash: HASH })).items.length, 0);
  });
  it('NFTs por dono; histórico paginado por offset', async () => {
    const { svc } = makeService('ton', node());
    const n = await svc.getNfts('ton', RAW);
    assert.deepEqual([n.items[0]!.collection, n.items[0]!.tokenId, n.items[0]!.uri], [JETTON, '3', 'https://nft/3']);
    const h = await svc.getHistory('ton', RAW, { limit: 2 });
    assert.deepEqual(h.items.map((i) => i.status), ['success', 'failed']);
    assert.ok(h.nextCursor);
  });
  it('eventos e taxas declarados sem suporte, com o motivo', async () => {
    const { svc, tx } = makeService('ton', node());
    await rejects(svc.getEvents('ton', { txHash: HASH }), 'unsupported_feature', /external-out/);
    await rejects(svc.getFees('ton'), 'unsupported_feature', /depend on the specific message/);
    assert.equal(tx.calls.length, 0);
  });
});
