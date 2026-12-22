import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { base58Encode } from '../src/util/codecs.ts';
import { jsonRpc, makeService, rejects, rest, RpcFail, status } from './helpers.ts';

// ───────────── Sui ─────────────
const SA = '0x' + '11'.repeat(32);
const SB = '0x' + '22'.repeat(32);
const SDIG = base58Encode(Buffer.alloc(32, 7));
const USDC = '0x' + 'dd'.repeat(32) + '::usdc::USDC';
const STX = {
  digest: SDIG, checkpoint: '999', timestampMs: '1700000000000',
  transaction: { data: { sender: SA, transaction: { kind: 'ProgrammableTransaction' } } },
  effects: { status: { status: 'success' }, gasUsed: { computationCost: '1000000', storageCost: '2000000', storageRebate: '900000' } },
  balanceChanges: [
    { owner: { AddressOwner: SA }, coinType: '0x2::sui::SUI', amount: '-1002100000' },
    { owner: { AddressOwner: SB }, coinType: '0x2::sui::SUI', amount: '1000000000' },
    { owner: { AddressOwner: SB }, coinType: USDC, amount: '5000000' },
    { owner: { AddressOwner: SB }, coinType: USDC, amount: '0' },
  ],
};
const sui = (over: Record<string, any> = {}) =>
  jsonRpc({
    sui_getChainIdentifier: '35834a8a',
    sui_getLatestCheckpointSequenceNumber: '1000',
    sui_getCheckpoint: ([id]: any[]) => (id === '5000' ? new RpcFail(-32602, 'Could not find checkpoint') : { sequenceNumber: String(id), digest: 'CPD', previousDigest: 'PD', timestampMs: '1700000000000', transactions: [SDIG] }),
    sui_getTransactionBlock: ([d]: any[]) => (d === SDIG ? STX : new RpcFail(-32602, 'Could not find the referenced transaction')),
    suix_getBalance: ([, ct]: any[]) => ({ coinType: ct, totalBalance: ct === USDC ? '7000000' : '5000000000' }),
    suix_getAllBalances: [{ coinType: '0x2::sui::SUI', totalBalance: '5000000000' }, { coinType: USDC, totalBalance: '7000000' }],
    suix_getCoinMetadata: ([ct]: any[]) => (ct === USDC ? { decimals: 6, symbol: 'USDC', name: 'USD Coin' } : null),
    suix_getTotalSupply: { value: '18446744073709551615' },
    sui_getObject: ([id, o]: any[]) => (id === SA ? { data: { objectId: SA, type: 'package' } } : id === SB ? { error: { code: 'notExists' } } : { data: { objectId: id, type: '0xabc::nft::N', owner: { AddressOwner: SA }, display: { data: { image_url: 'https://i/1' } } } }),
    sui_getNormalizedMoveModulesByPackage: { coin: {}, pool: {} },
    suix_queryTransactionBlocks: ([q, cursor]: any[]) => ({ data: [STX], hasNextPage: !cursor, nextCursor: 'NEXT' }),
    suix_queryEvents: ([f]: any[]) => ({ data: [{ id: { txDigest: SDIG, eventSeq: '0' }, packageId: SA, type: '0x2::coin::Deposit', parsedJson: { amount: '5' }, timestampMs: '1700000000000' }], hasNextPage: false, nextCursor: null }),
    suix_getReferenceGasPrice: '750',
    suix_getOwnedObjects: { data: [{ data: { objectId: SB, type: '0xabc::nft::N', display: { data: { image_url: 'https://i/1' } } } }, { data: { objectId: SA, type: '0x2::coin::Coin<0x2::sui::SUI>', display: { data: null } } }], hasNextPage: false },
    ...over,
  });

describe('Sui (JSON-RPC legado)', () => {
  it('aviso de descontinuação e identidade (chain identifier)', async () => {
    const { svc } = makeService('sui', sui(), { skipIdentityCheck: false });
    assert.ok(svc.listNetworks().find((n) => n.descriptor.networkId === 'sui')!.notices.some((n) => /DEPRECATED/.test(n) && /gRPC/.test(n)));
    assert.equal((await svc.getBlock('sui')).number, '1000');
    const { svc: bad } = makeService('sui', sui({ sui_getChainIdentifier: '4c78adac' }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('sui'), 'network_mismatch');
  });
  it('checkpoint como bloco; inexistente → not_found', async () => {
    const { svc } = makeService('sui', sui());
    const b = await svc.getBlock('sui', { number: '998' });
    assert.deepEqual([b.number, b.hash, b.parentHash, b.transactionHashes, b.finality], ['998', 'CPD', 'PD', [SDIG], 'finalized']);
    await rejects(svc.getBlock('sui', { number: '5000' }), 'not_found');
  });
  it('transação: taxa líquida = computação + armazenamento − reembolso, em MIST exatos', async () => {
    const { svc } = makeService('sui', sui());
    const t = await svc.getTransaction('sui', SDIG);
    assert.deepEqual([t.status, t.fee?.raw, t.fee?.value, t.from, t.kind, t.block?.number, t.finality], ['success', '2100000', '0.0021', SA, 'ProgrammableTransaction', '999', 'finalized']);
    await rejects(svc.getTransaction('sui', base58Encode(Buffer.alloc(32, 9))), 'not_found');
    const fail = { ...STX, effects: { ...STX.effects, status: { status: 'failure', error: 'MoveAbort(…, 1)' } } };
    const { svc: s2 } = makeService('sui', sui({ sui_getTransactionBlock: fail }));
    const t2 = await s2.getTransaction('sui', SDIG);
    assert.deepEqual([t2.status, /MoveAbort/.test(t2.nativeStatus!)], ['failed', true]);
  });
  it('saldos: SUI com 9 casas; moeda com metadados; lista de moedas; existência indeterminada', async () => {
    const { svc } = makeService('sui', sui());
    assert.equal((await svc.getBalance('sui', SA)).amount.value, '5');
    const u = await svc.getBalance('sui', SA, { token: USDC });
    assert.deepEqual([u.amount.value, u.asset.symbol, u.asset.decimals], ['7', 'USDC', 6]);
    const p = await svc.getTokenBalances('sui', SA);
    assert.deepEqual(p.items.map((i) => i.asset.id), [USDC]);
    assert.equal((await svc.getWallet('sui', SA)).exists, null);
  });
  it('moeda sem metadados: decimais nulos (não inventados)', async () => {
    const { svc } = makeService('sui', sui({ suix_getCoinMetadata: null }));
    const b = await svc.getBalance('sui', SA, { token: USDC });
    assert.deepEqual([b.asset.decimals, b.amount.decimals, b.amount.value], [null, null, '7000000']);
  });
  it('token: oferta acima de 2^53 exata', async () => {
    const { svc } = makeService('sui', sui());
    const t = await svc.getToken('sui', USDC);
    assert.deepEqual([t.totalSupply?.raw, t.decimals], ['18446744073709551615', 6]);
  });
  it('contrato = pacote com módulos; objeto comum e inexistente não são contratos', async () => {
    const { svc } = makeService('sui', sui());
    const c = await svc.getContract('sui', SA);
    assert.deepEqual([c.kind, c.isContract, (c.native as any).modules], ['package', true, ['coin', 'pool']]);
    assert.equal((await svc.getContract('sui', SB)).isContract, false);
  });
  it('transferências derivadas de variação de saldo (kind balance-change), ignorando variação zero', async () => {
    const { svc } = makeService('sui', sui());
    const p = await svc.getTransfers('sui', { txHash: SDIG });
    assert.equal(p.items.length, 3);
    assert.ok(p.items.every((x) => x.kind === 'balance-change'));
    assert.deepEqual([p.items[0]!.from, p.items[0]!.to, p.items[0]!.amount.raw], [SA, null, '1002100000']);
    assert.deepEqual([p.items[2]!.asset.id, p.items[2]!.to, p.items[2]!.amount.raw], [USDC, SB, '5000000']);
    const a = await svc.getTransfers('sui', { address: SB });
    assert.ok(a.nextCursor);
  });
  it('eventos por tx/pacote, NFTs por Display (heurística), taxa e histórico', async () => {
    const { svc } = makeService('sui', sui());
    const e = await svc.getEvents('sui', { txHash: SDIG });
    assert.deepEqual([e.items[0]!.name, e.items[0]!.fields], ['0x2::coin::Deposit', { amount: '5' }]);
    const n = await svc.getNfts('sui', SB);
    assert.deepEqual([n.items.length, n.items[0]!.uri], [1, 'https://i/1']);
    assert.equal((await svc.getFees('sui')).tiers[0]!.price.raw, '750');
    const h = await svc.getHistory('sui', SA);
    assert.deepEqual([h.items[0]!.status, h.nextCursor !== null], ['success', true]);
  });
});

// ───────────── Aptos ─────────────
const AA = '0x' + 'aa'.repeat(32);
const AB = '0x' + 'bb'.repeat(32);
const AH = '0x' + 'cc'.repeat(32);
const ATX = {
  type: 'user_transaction', version: '5000', hash: AH, success: true, vm_status: 'Executed successfully', sender: AA, sequence_number: '7', gas_used: '10', gas_unit_price: '100', timestamp: '1700000000123456',
  payload: { function: '0x1::aptos_account::transfer', type_arguments: [], arguments: [AB, '250000000'] },
  events: [{ guid: { account_address: AA, creation_number: '2' }, sequence_number: '3', type: '0x1::coin::WithdrawEvent', data: { amount: '250000000' } }],
};
const FA = '0x' + 'ee'.repeat(32);
const apt = (over: Record<string, any> = {}) =>
  rest({
    'GET /': { chain_id: 1, block_height: '100000', ledger_version: '9' },
    'GET /blocks/by_height/100': { block_height: '100', block_hash: '0xbh', block_timestamp: '1700000000000000', first_version: '4990', last_version: '5009' },
    'GET /blocks/by_height/100000': { block_height: '100000', block_hash: '0xbh2', block_timestamp: '1700000000000000', first_version: '1', last_version: '1' },
    'GET /blocks/by_version/5000': { block_height: '100', block_hash: '0xbh' },
    [`GET /transactions/by_hash/${AH}`]: ATX,
    [`GET /transactions/by_hash/0x${'dd'.repeat(32)}`]: { type: 'pending_transaction', hash: '0x' + 'dd'.repeat(32), sender: AA, payload: ATX.payload },
    [`GET /accounts/${AA}`]: { sequence_number: '8', authentication_key: '0x1' },
    [`GET /accounts/${AB}`]: status(404, { error_code: 'account_not_found' }),
    [`GET /accounts/${AA}/modules`]: [{ bytecode: '0x' + 'ab'.repeat(100), abi: { name: 'coin', exposed_functions: [1, 2] } }],
    [`GET /accounts/${AB}/modules`]: [],
    'POST /view': (r: any) => (r.body.function === '0x1::coin::balance' ? [r.body.type_arguments[0].includes('aptos_coin') ? '150000000' : '2500'] : r.body.function === '0x1::primary_fungible_store::balance' ? ['9999'] : [{ vec: ['5000'] }]),
    'GET /accounts/0x1/resource/0x1::coin::CoinInfo<0x1::aptos_coin::AptosCoin>': { data: { decimals: 8, name: 'Aptos Coin', symbol: 'APT', supply: { vec: [{ integer: { vec: [{ value: '1000000000000' }] } }] } } },
    [`GET /accounts/${FA}/resource/0x1::fungible_asset::Metadata`]: { data: { decimals: 6, name: 'FA Token', symbol: 'FAT' } },
    'GET /estimate_gas_price': { deprioritized_gas_estimate: 100, gas_estimate: 100, prioritized_gas_estimate: 150 },
    [`GET /accounts/${AA}/transactions`]: (r: any) => (r.url.searchParams.get('start') === '2' ? [{ ...ATX, sequence_number: '2' }, { ...ATX, sequence_number: '3' }] : [{ ...ATX, sequence_number: '5' }, { ...ATX, sequence_number: '6' }, { ...ATX, sequence_number: '7', success: false }, { type: 'block_metadata_transaction' }]),
    [`GET /accounts/${AA}/events/0x1::coin::CoinStore<0x1::aptos_coin::AptosCoin>/deposit_events`]: [{ guid: { account_address: AA }, sequence_number: '1', type: '0x1::coin::DepositEvent', data: { amount: '10' } }],
    ...over,
  });

describe('Aptos (REST)', () => {
  it('identidade (chain_id), bloco por altura, contagem por versões; hash recusado', async () => {
    const { svc } = makeService('aptos', apt(), { skipIdentityCheck: false });
    const b = await svc.getBlock('aptos', { number: '100' });
    assert.deepEqual([b.number, b.hash, b.transactionCount, b.timestamp?.unixMs, b.transactionHashes], ['100', '0xbh', 20, 1700000000000, null]);
    assert.equal((await svc.getBlock('aptos')).number, '100000');
    await rejects(svc.getBlock('aptos', { hash: '0xabc' }), 'invalid_input');
    const { svc: bad } = makeService('aptos', apt({ 'GET /': { chain_id: 2 } }), { skipIdentityCheck: false });
    await rejects(bad.getBlock('aptos'), 'network_mismatch');
  });
  it('transação: µs → ms, taxa = gas × preço, destino/valor derivados do payload, bloco por versão', async () => {
    const { svc } = makeService('aptos', apt());
    const t = await svc.getTransaction('aptos', AH);
    assert.deepEqual([t.status, t.fee?.value, t.from, t.to, t.value?.value, t.block?.number, t.timestamp?.unixMs, t.kind], ['success', '0.00001', AA, AB, '2.5', '100', 1700000000123, '0x1::aptos_account::transfer']);
    const p = await svc.getTransaction('aptos', '0x' + 'dd'.repeat(32));
    assert.deepEqual([p.status, p.finality, p.block], ['pending', 'pending', null]);
    await rejects(svc.getTransaction('aptos', '0x' + 'ff'.repeat(32)), 'not_found');
  });
  it('carteira existente/inexistente, saldo APT, token coin com oferta e FA com metadados', async () => {
    const { svc } = makeService('aptos', apt());
    const w = await svc.getWallet('aptos', AA);
    assert.deepEqual([w.exists, w.isContract, w.sequence, w.nativeBalance?.value], [true, true, '8', '1.5']);
    const w2 = await svc.getWallet('aptos', AB);
    assert.deepEqual([w2.exists, w2.nativeBalance?.raw], [false, '0']);
    const t = await svc.getToken('aptos', '0x1::aptos_coin::AptosCoin');
    assert.deepEqual([t.symbol, t.decimals, t.totalSupply?.value], ['APT', 8, '10000']);
    const f = await svc.getBalance('aptos', AA, { token: FA });
    assert.deepEqual([f.amount.value, f.asset.standard, f.asset.symbol], ['0.009999', 'fungible-asset', 'FAT']);
    const fa = await svc.getToken('aptos', FA);
    assert.equal(fa.totalSupply?.raw, '5000');
  });
  it('lista de tokens obrigatória (sem indexador)', async () => {
    const { svc } = makeService('aptos', apt());
    await rejects(svc.getTokenBalances('aptos', AA), 'unsupported_feature', /Indexer/);
    const p = await svc.getTokenBalances('aptos', AA, { tokens: [FA] });
    assert.equal(p.items.length, 1);
  });
  it('transferências derivadas do payload (kind payload-derived), apenas saída e só as bem-sucedidas', async () => {
    const { svc } = makeService('aptos', apt());
    const t = await svc.getTransfers('aptos', { txHash: AH });
    assert.deepEqual([t.items[0]!.kind, t.items[0]!.to, t.items[0]!.amount.raw], ['payload-derived', AB, '250000000']);
    const a = await svc.getTransfers('aptos', { address: AA });
    assert.equal(a.items.length, 2);
    assert.ok(a.warnings.some((w) => /outgoing/.test(w)));
  });
  it('histórico enviado pela conta: cursor retrocede por sequência e ignora não-usuário', async () => {
    const { svc } = makeService('aptos', apt());
    const h = await svc.getHistory('aptos', AA, { limit: 3 });
    assert.deepEqual(h.items.map((i) => i.status), ['failed', 'success', 'success']);
    assert.ok(h.nextCursor);
    const h2 = await svc.getHistory('aptos', AA, { cursor: h.nextCursor! });
    assert.deepEqual(JSON.parse(Buffer.from(h2.nextCursor!, 'base64url').toString()).start, 0, 'sequências 0–1 ainda existem');
  });
  it('contrato = conta com módulos; eventos por tx e por handle; taxa; NFT sem suporte', async () => {
    const { svc } = makeService('aptos', apt());
    const c = await svc.getContract('aptos', AA);
    assert.deepEqual([c.isContract, c.codeSize, c.kind], [true, 100, 'account-with-modules']);
    assert.equal((await svc.getContract('aptos', AB)).isContract, false);
    const e = await svc.getEvents('aptos', { txHash: AH });
    assert.deepEqual([e.items[0]!.name, e.items[0]!.fields], ['0x1::coin::WithdrawEvent', { amount: '250000000' }]);
    const e2 = await svc.getEvents('aptos', { emitter: AA, native: { eventHandle: '0x1::coin::CoinStore<0x1::aptos_coin::AptosCoin>', field: 'deposit_events' } });
    assert.equal(e2.items.length, 1);
    assert.deepEqual((await svc.getFees('aptos')).tiers.map((t) => t.price.raw), ['100', '100', '150']);
    await rejects(svc.getNfts('aptos', AA), 'unsupported_feature', /Indexer/);
  });
});
