import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ss58Encode, stellarEncode } from '../src/core/codecs.ts';
import { makeService, rejects, rest, status } from './helpers.ts';

// ───────────── Cardano ─────────────
const CA = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const CTX = 'ab'.repeat(32);
const POLICY = 'cd'.repeat(28);
const UNIT = POLICY + '4d59';
const CB = (h: number) => ({ time: 1700000000, height: h, hash: h.toString(16).padStart(64, '0'), previous_block: 'pp', tx_count: 1, confirmations: 1000 - h + 100 });
const ada = (over: Record<string, any> = {}) =>
  rest({
    'GET /genesis': { network_magic: 764824073 },
    'GET /blocks/latest': { ...CB(100), confirmations: 0 },
    'GET /blocks/90': CB(90),
    [`GET /blocks/${CB(90).hash}/txs`]: [CTX],
    [`GET /blocks/${CB(100).hash}/txs`]: [CTX],
    [`GET /txs/${CTX}`]: { hash: CTX, block: CB(90).hash, block_height: 90, block_time: 1700000000, index: 2, output_amount: [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '3' }], fees: '170000', valid_contract: true },
    [`GET /txs/${CTX}/utxos`]: { hash: CTX, inputs: [{ address: CA, tx_hash: 'ee'.repeat(32), output_index: 0, amount: [{ unit: 'lovelace', quantity: '5170000' }] }], outputs: [{ address: 'addr1other', output_index: 0, amount: [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '3' }] }] },
    [`GET /addresses/${CA}`]: { address: CA, amount: [{ unit: 'lovelace', quantity: '12345678' }, { unit: UNIT, quantity: '1' }, { unit: 'ab'.repeat(28) + '41', quantity: '900' }], script: false },
    [`GET /addresses/${CA}/transactions`]: [{ tx_hash: CTX, tx_index: 2, block_height: 90, block_time: 1700000000 }],
    [`GET /assets/${UNIT}`]: { asset: UNIT, policy_id: POLICY, quantity: '1', onchain_metadata: { name: 'My NFT', image: 'ipfs://x' }, onchain_metadata_standard: 'CIP25v1', metadata: { ticker: 'MY', decimals: 0 } },
    [`GET /assets/${'ab'.repeat(28)}41`]: { asset: 'x', policy_id: 'ab'.repeat(28), quantity: '1000000', metadata: { ticker: 'AA', name: 'Token A', decimals: 6 } },
    'GET /epochs/latest/parameters': { epoch: 500, min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: '4310' },
    ...over,
  });

describe('Cardano (Blockfrost)', () => {
  it('identidade por network_magic; aviso sobre Blockfrost; project_id vai por cabeçalho', async () => {
    const { svc, tx } = makeService('cardano', ada(), { skipIdentityCheck: false, endpoints: [{ url: 'https://node.test', headers: { project_id: 'SEGREDO' } }] });
    assert.equal((await svc.getBlock('cardano')).number, '100');
    assert.equal(tx.calls[0]!.headers.project_id, 'SEGREDO');
    assert.ok(svc.listNetworks().find((n) => n.descriptor.networkId === 'cardano')!.notices.some((n) => /Blockfrost/.test(n)));
    const { svc: bad } = makeService('cardano', ada({ 'GET /genesis': { network_magic: 1 } }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('cardano'), 'network_mismatch');
  });
  it('transação UTXO multiativo: lovelace com 6 casas, ativos sem decimais inventados, taxa', async () => {
    const { svc } = makeService('cardano', ada());
    const t = await svc.getTransaction('cardano', CTX);
    assert.deepEqual([t.status, t.fee?.value, t.value?.value, t.block?.number, t.index], ['success', '0.17', '5', '90', 2]);
    assert.deepEqual(t.outputs!.map((o) => [o.asset.id, o.amount?.raw, o.amount?.decimals]), [[null, '5000000', 6], [UNIT, '3', null]]);
    assert.deepEqual([t.inputs![0]!.address, t.inputs![0]!.ref], [CA, { txHash: 'ee'.repeat(32), index: 0 }]);
  });
  it('contrato de script que falhou na validação (valid_contract=false) = failed', async () => {
    const { svc } = makeService('cardano', ada({ [`GET /txs/${CTX}`]: { hash: CTX, block: 'b', block_height: 90, block_time: 1, output_amount: [], fees: '1', valid_contract: false } }));
    assert.deepEqual([(await svc.getTransaction('cardano', CTX)).status, (await svc.getTransaction('cardano', CTX)).nativeStatus], ['failed', 'valid_contract:false']);
  });
  it('endereço: saldo por endereço; inexistente (404) → exists=false', async () => {
    const { svc } = makeService('cardano', ada({ [`GET /addresses/${CA}`]: ada()({ method: 'GET', path: `/addresses/${CA}` } as any) && status(404) }));
    const w = await svc.getWallet('cardano', CA);
    assert.deepEqual([w.exists, w.nativeBalance?.raw], [false, '0']);
    const { svc: s2 } = makeService('cardano', ada());
    const w2 = await s2.getWallet('cardano', CA);
    assert.deepEqual([w2.exists, w2.nativeBalance?.value], [true, '12.345678']);
    assert.equal((await s2.getBalance('cardano', CA, { token: UNIT })).amount.raw, '1');
  });
  it('ativos nativos: saldos brutos, metadados do registro e NFT por oferta 1', async () => {
    const { svc } = makeService('cardano', ada());
    const p = await svc.getTokenBalances('cardano', CA);
    assert.deepEqual(p.items.map((i) => [i.amount.raw, i.amount.decimals]), [['1', null], ['900', null]]);
    const t = await svc.getToken('cardano', 'ab'.repeat(28) + '41');
    assert.deepEqual([t.symbol, t.name, t.decimals, t.totalSupply?.value], ['AA', 'Token A', 6, '1']);
    const n = await svc.getNfts('cardano', CA);
    assert.deepEqual(n.items.map((i) => [i.tokenId, i.uri, i.collection]), [[UNIT, 'ipfs://x', POLICY]]);
  });
  it('transferências: saídas por ativo; taxa linear; histórico; eventos sem suporte', async () => {
    const { svc } = makeService('cardano', ada());
    const tr = await svc.getTransfers('cardano', { txHash: CTX });
    assert.deepEqual(tr.items.map((x) => [x.kind, x.from, x.amount.raw]), [['utxo-output', null, '5000000'], ['utxo-output', null, '3']]);
    const f = await svc.getFees('cardano');
    assert.deepEqual([f.tiers[0]!.price.raw, f.parameters.constantFee && (f.parameters.constantFee as any).raw], ['44', '155381']);
    assert.equal((await svc.getHistory('cardano', CA)).items[0]!.hash, CTX);
    await rejects(svc.getEvents('cardano', { txHash: CTX }), 'unsupported_feature', /no event log/);
  });
});

// ───────────── Stellar ─────────────
const GA = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const GB = stellarEncode(Buffer.alloc(32, 7));
const ISS = stellarEncode(Buffer.alloc(32, 9));
const STH = 'ab'.repeat(32);
const rec = (records: unknown[]) => ({ _embedded: { records } });
const xlm = (over: Record<string, any> = {}) =>
  rest({
    'GET /': { network_passphrase: 'Public Global Stellar Network ; September 2015' },
    'GET /ledgers': rec([{ sequence: 50_000_000, hash: 'LH', prev_hash: 'PH', successful_transaction_count: 100, failed_transaction_count: 20, closed_at: '2024-01-31T07:06:40Z' }]),
    'GET /ledgers/50000000': { sequence: 50_000_000, hash: 'LH', prev_hash: 'PH', successful_transaction_count: 100, failed_transaction_count: 20, closed_at: '2024-01-31T07:06:40Z' },
    'GET /ledgers/49999999': { sequence: 49_999_999, hash: 'LH2', prev_hash: 'PH2', successful_transaction_count: 1, failed_transaction_count: 0, closed_at: '2024-01-31T07:06:35Z' },
    [`GET /transactions/${STH}`]: { hash: STH, ledger: 49_999_999, created_at: '2024-01-31T07:06:35Z', source_account: GA, successful: true, fee_charged: '100', operation_count: 1 },
    [`GET /transactions/${STH}/payments`]: rec([{ id: '1', paging_token: 'p1', type: 'payment', transaction_hash: STH, transaction_successful: true, created_at: '2024-01-31T07:06:35Z', from: GA, to: GB, asset_type: 'native', amount: '12.3456789' }]),
    [`GET /accounts/${GA}`]: { sequence: '123', balances: [{ asset_type: 'native', balance: '100.5000000', selling_liabilities: '1.0000000', buying_liabilities: '0.0000000' }, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISS, balance: '55.1234567' }, { asset_type: 'liquidity_pool_shares', balance: '5.0000000', liquidity_pool_id: 'lp' }] },
    [`GET /accounts/${GB}`]: status(404),
    'GET /assets': rec([{ asset_code: 'USDC', asset_issuer: ISS, amount: '1000000.1234567', num_accounts: 10 }]),
    'GET /fee_stats': { last_ledger: '50000000', last_ledger_base_fee: '100', max_fee: { p50: '100', p90: '1000', p99: '5000' } },
    [`GET /accounts/${GA}/transactions`]: (r: any) => rec(r.url.searchParams.get('cursor') ? [] : [{ hash: STH, ledger: 49_999_999, successful: true, created_at: '2024-01-31T07:06:35Z', paging_token: 'pt1' }, { hash: 'cd'.repeat(32), ledger: 49_999_990, successful: false, created_at: '2024-01-31T07:00:00Z', paging_token: 'pt2' }]),
    [`GET /accounts/${GA}/payments`]: rec([
      { id: '1', paging_token: 'p1', type: 'payment', transaction_hash: STH, from: GA, to: GB, asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISS, amount: '1.0000001', created_at: '2024-01-31T07:06:35Z' },
      { id: '2', paging_token: 'p2', type: 'create_account', transaction_hash: 'cd'.repeat(32), funder: GA, account: GB, starting_balance: '2.0000000', created_at: '2024-01-31T07:06:35Z' },
      { id: '3', paging_token: 'p3', type: 'account_merge', transaction_hash: 'ef'.repeat(32), created_at: 'x' },
    ]),
    ...over,
  });

describe('Stellar (Horizon)', () => {
  it('identidade pela passphrase; ledger final; hash de ledger recusado', async () => {
    const { svc } = makeService('stellar', xlm(), { skipIdentityCheck: false });
    const b = await svc.getBlock('stellar', { number: '49999999' });
    assert.deepEqual([b.number, b.hash, b.transactionCount, b.finality], ['49999999', 'LH2', 1, 'finalized']);
    assert.equal((await svc.getBlock('stellar')).transactionCount, 120);
    await rejects(svc.getBlock('stellar', { hash: 'x' }), 'invalid_input');
    const { svc: bad } = makeService('stellar', xlm({ 'GET /': { network_passphrase: 'Test SDF Network ; September 2015' } }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('stellar'), 'network_mismatch');
  });
  it('transação: valor com 7 casas, taxa em stroops; falha incluída no ledger = failed', async () => {
    const { svc } = makeService('stellar', xlm());
    const t = await svc.getTransaction('stellar', STH);
    assert.deepEqual([t.status, t.fee?.raw, t.fee?.value, t.from, t.to, t.value?.raw, t.value?.value], ['success', '100', '0.00001', GA, GB, '123456789', '12.3456789']);
    const { svc: s2 } = makeService('stellar', xlm({ [`GET /transactions/${STH}`]: { hash: STH, ledger: 1, source_account: GA, successful: false, fee_charged: '100', operation_count: 1 } }));
    assert.equal((await s2.getTransaction('stellar', STH)).status, 'failed');
  });
  it('conta: saldo total + passivos em breakdown; inexistente = exists false; trustlines sem LP', async () => {
    const { svc } = makeService('stellar', xlm());
    const b = await svc.getBalance('stellar', GA);
    assert.deepEqual([b.amount.value, b.breakdown!.sellingLiabilities!.value], ['100.5', '1']);
    const w = await svc.getWallet('stellar', GB);
    assert.deepEqual([w.exists, w.nativeBalance?.raw], [false, '0']);
    const p = await svc.getTokenBalances('stellar', GA);
    assert.deepEqual(p.items.map((i) => [i.asset.id, i.amount.raw]), [[`USDC:${ISS}`, '551234567']]);
    assert.equal((await svc.getBalance('stellar', GA, { token: `USDC:${ISS}` })).amount.value, '55.1234567');
  });
  it('token: oferta em trustlines; sem registro = not_found', async () => {
    const { svc } = makeService('stellar', xlm());
    assert.equal((await svc.getToken('stellar', `USDC:${ISS}`)).totalSupply?.value, '1000000.1234567');
    const { svc: s2 } = makeService('stellar', xlm({ 'GET /assets': rec([]) }));
    await rejects(s2.getToken('stellar', `USDC:${ISS}`), 'not_found');
  });
  it('transferências: payment, create_account; operações sem valor (account_merge) são ignoradas', async () => {
    const { svc } = makeService('stellar', xlm());
    const p = await svc.getTransfers('stellar', { address: GA });
    assert.deepEqual(p.items.map((x) => [x.asset.id, x.amount.value]), [[`USDC:${ISS}`, '1.0000001'], [null, '2']]);
  });
  it('taxas por percentil de bid; histórico com falhas e cursor', async () => {
    const { svc } = makeService('stellar', xlm());
    const f = await svc.getFees('stellar');
    assert.deepEqual(f.tiers.map((t) => t.price.raw), ['100', '1000', '5000']);
    const h = await svc.getHistory('stellar', GA, { limit: 2 });
    assert.deepEqual([h.items.map((i) => i.status), h.nextCursor], [['success', 'failed'], 'pt2']);
    assert.equal((await svc.getHistory('stellar', GA, { cursor: 'pt2' })).items.length, 0);
    assert.equal((await svc.getHistory('stellar', GB)).items.length, 0);
  });
  it('contratos, eventos e NFTs: sem suporte, com o que falta', async () => {
    const { svc } = makeService('stellar', xlm());
    await rejects(svc.getContract('stellar', GA), 'unsupported_feature', /Soroban/);
    await rejects(svc.getEvents('stellar', { txHash: STH }), 'unsupported_feature', /Soroban/);
    await rejects(svc.getNfts('stellar', GA), 'unsupported_feature', /NFT standard/);
  });
});

// ───────────── Polkadot ─────────────
const PA = ss58Encode(0, Buffer.alloc(32, 1));
const PB = ss58Encode(0, Buffer.alloc(32, 2));
const EXT = (hash: string, events: unknown[]) => ({ method: { pallet: 'balances', method: 'transferKeepAlive' }, signature: { signer: { id: PA } }, hash, events });
const PBLOCK = (n: number) => ({
  number: String(n), hash: '0x' + n.toString(16).padStart(64, '0'), parentHash: '0xpp',
  extrinsics: [
    { method: { pallet: 'timestamp', method: 'set' }, args: { now: '1700000000000' }, signature: null, hash: '0xe0', events: [] },
    EXT('0xe1', [{ method: { pallet: 'balances', method: 'Transfer' }, data: [PA, PB, '12345678901'] }, { method: { pallet: 'system', method: 'ExtrinsicSuccess' }, data: [{ weight: '1' }] }]),
  ],
  onInitialize: { events: [] }, onFinalize: { events: [] },
});
const dot = (over: Record<string, any> = {}) =>
  rest({
    'GET /transaction/material': { genesisHash: '0x91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3' },
    'GET /blocks/head': PBLOCK(20_000_000),
    'GET /blocks/19999990': PBLOCK(19_999_990),
    'GET /blocks/20000005': PBLOCK(20_000_005),
    [`GET /accounts/${PA}/balance-info`]: { at: { height: '20000000' }, nonce: '4', free: '10000000000', reserved: '2000000000', frozen: '500000000' },
    [`GET /accounts/${PB}/balance-info`]: { at: { height: '20000000' }, nonce: '0', free: '0', reserved: '0' },
    ...over,
  });

describe('Polkadot (substrate-api-sidecar)', () => {
  it('identidade por prefixo do hash de gênese e avisos permanentes', async () => {
    const { svc } = makeService('polkadot', dot(), { skipIdentityCheck: false });
    assert.equal((await svc.getBlock('polkadot', 'finalized')).number, '20000000');
    const n = svc.listNetworks().find((x) => x.descriptor.networkId === 'polkadot')!;
    assert.ok(n.notices.some((x) => /Asset Hub/.test(x)) && n.notices.some((x) => /first 16 bytes/.test(x)));
    const { svc: bad } = makeService('polkadot', dot({ 'GET /transaction/material': { genesisHash: '0xb0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe' } }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('polkadot'), 'network_mismatch');
  });
  it('bloco: timestamp vem do extrinsic timestamp.set; finalização compara com o head finalizado', async () => {
    const { svc } = makeService('polkadot', dot());
    const b = await svc.getBlock('polkadot', { number: '19999990' });
    assert.deepEqual([b.finality, b.timestamp?.unixMs, b.transactionCount], ['finalized', 1700000000000, 2]);
    assert.equal((await svc.getBlock('polkadot', { number: '20000005' })).finality, 'unconfirmed');
    assert.equal((await svc.getBlock('polkadot', 'latest')).finality, 'unconfirmed');
  });
  it('saldo = livre + reservado (10 casas), com decomposição; carteira sem uso = exists false', async () => {
    const { svc } = makeService('polkadot', dot());
    const b = await svc.getBalance('polkadot', PA);
    assert.deepEqual([b.amount.raw, b.amount.value, b.breakdown!.free!.value, b.breakdown!.reserved!.value, b.breakdown!.frozen!.value, b.atBlock], ['12000000000', '1.2', '1', '0.2', '0.05', '20000000']);
    const w = await svc.getWallet('polkadot', PA);
    assert.deepEqual([w.exists, w.sequence], [true, '4']);
    assert.equal((await svc.getWallet('polkadot', PB)).exists, false);
  });
  it('transferências e eventos por bloco (balances.Transfer), com valores exatos', async () => {
    const { svc } = makeService('polkadot', dot());
    const t = await svc.getTransfers('polkadot', { blockNumber: '19999990' });
    assert.deepEqual(t.items.map((x) => [x.from, x.to, x.amount.raw, x.txHash]), [[PA, PB, '12345678901', '0xe1']]);
    assert.equal((await svc.getTransfers('polkadot', { blockNumber: '19999990', address: ss58Encode(0, Buffer.alloc(32, 3)) })).items.length, 0);
    const e = await svc.getEvents('polkadot', { blockNumber: '19999990' });
    assert.deepEqual(e.items.map((x) => x.name), ['balances.Transfer', 'system.ExtrinsicSuccess']);
    await rejects(svc.getTransfers('polkadot', { address: PA }), 'invalid_input', /blockNumber/);
  });
  it('declara sem suporte (com motivo e o que habilita): tx por hash, histórico, tokens, contratos, NFTs, taxas e monitoramento', async () => {
    const { svc, tx } = makeService('polkadot', dot());
    const caps = svc.getCapabilities('polkadot');
    for (const f of ['transaction', 'history', 'tokenBalances', 'token', 'contract', 'nft', 'fees', 'monitoring'] as const) {
      assert.equal(caps[f].level, 'unsupported', f);
      assert.ok(caps[f].reason && caps[f].reason!.length > 10, f);
    }
    const e = await rejects(svc.getTransaction('polkadot', '0x' + 'ab'.repeat(32)), 'unsupported_feature');
    assert.match(e.details.requires, /Subscan|indexer/);
    await rejects(svc.waitForTransaction('polkadot', '0x' + 'ab'.repeat(32)), 'unsupported_feature');
    assert.equal(tx.calls.length, 0);
  });
});
