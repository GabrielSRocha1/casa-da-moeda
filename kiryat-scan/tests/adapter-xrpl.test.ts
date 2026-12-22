import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeService, rejects, type Req } from './helpers.ts';

const A = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const ISSUER = 'rrrrrrrrrrrrrrrrrrrrBZbvji';
const HASH = 'AB'.repeat(32);
const ok = (result: object) => ({ json: { result: { status: 'success', ...result } } });
const err = (error: string) => ({ json: { result: { status: 'error', error, request: {} } } });

const PAYMENT = { hash: HASH, ledger_index: 80_000_000, date: 760_000_000, Account: A, Destination: ISSUER, Amount: '25000000', Fee: '12', TransactionType: 'Payment', Sequence: 5, validated: true, meta: { TransactionResult: 'tesSUCCESS', TransactionIndex: 3, delivered_amount: '25000000' } };

function server(table: Record<string, (p: any) => any>) {
  return (r: Req) => {
    if (r.method !== 'POST' || !r.body?.method) return undefined;
    const h = table[r.body.method];
    return h ? h(r.body.params[0]) : undefined;
  };
}
const base = (over: Record<string, (p: any) => any> = {}) =>
  server({
    server_info: () => ok({ info: { validated_ledger: { seq: 80_000_010 } } }),
    ledger: (p) => ok({ ledger: { ledger_index: String(p.ledger_index === 'validated' ? 80_000_010 : p.ledger_index), ledger_hash: 'LH', parent_hash: 'PH', close_time: 760_000_000, transactions: [HASH, 'CD'.repeat(32)] }, validated: p.ledger_index !== 99 }),
    tx: () => ok(PAYMENT),
    account_info: (p) => (p.account === A ? ok({ account_data: { Balance: '1234567890', Sequence: 9 } }) : err('actNotFound')),
    account_lines: (p) => ok({ lines: [{ account: ISSUER, balance: '123.4567890123456', currency: 'USD', limit: '1000' }, { account: ISSUER, balance: '-5', currency: '5553444300000000000000000000000000000000', limit: '0' }], ...(p.marker ? {} : { marker: { m: 1 } }) }),
    gateway_balances: () => ok({ obligations: { USD: '1000000.123456789' } }),
    fee: () => ok({ ledger_current_index: 80_000_011, drops: { base_fee: '10', median_fee: '5000', minimum_fee: '10', open_ledger_fee: '10' } }),
    account_tx: (p) => ok({ transactions: [{ tx: PAYMENT, meta: PAYMENT.meta, validated: true }, { tx: { ...PAYMENT, hash: 'EF'.repeat(32), TransactionType: 'OfferCreate' }, meta: { TransactionResult: 'tecUNFUNDED_OFFER' }, validated: true }], ...(p.marker ? {} : { marker: { ledger: 1, seq: 2 } }) }),
    account_nfts: () => ok({ account_nfts: [{ NFTokenID: '00080000AA', Issuer: ISSUER, NFTokenTaxon: 7, URI: Buffer.from('ipfs://x').toString('hex') }] }),
    ...over,
  });

describe('XRP Ledger', () => {
  it('identidade: network_id ausente ou 0 = mainnet; outro valor = recusado', async () => {
    const { svc } = makeService('xrp-ledger', base(), { skipIdentityCheck: false });
    assert.equal((await svc.getBlock('xrp-ledger')).number, '80000010');
    const { svc: s2 } = makeService('xrp-ledger', base({ server_info: () => ok({ info: { network_id: 1, validated_ledger: { seq: 1 } } }) }), { skipIdentityCheck: false });
    await rejects(s2.getBlock('xrp-ledger'), 'network_mismatch');
  });
  it('ledger validado é final; não validado, não', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const b = await svc.getBlock('xrp-ledger', { number: '80000000' });
    assert.deepEqual([b.number, b.hash, b.finality, b.transactionCount, b.timestamp?.iso], ['80000000', 'LH', 'finalized', 2, '2024-01-31T07:06:40.000Z']);
    assert.equal((await svc.getBlock('xrp-ledger', { number: '99' })).finality, 'unconfirmed');
  });
  it('Payment em XRP: drops → 6 casas, taxa, índice, época Ripple', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const t = await svc.getTransaction('xrp-ledger', HASH.toLowerCase());
    assert.deepEqual([t.status, t.nativeStatus, t.finality, t.value?.value, t.fee?.raw, t.index, t.kind], ['success', 'tesSUCCESS', 'finalized', '25', '12', 3, 'Payment']);
    assert.equal(t.timestamp?.unixMs, (760_000_000 + 946684800) * 1000);
    assert.equal(t.from, A);
  });
  it('tec* é incluído no ledger mas falhou; não validado = pendente; txnNotFound = not_found', async () => {
    const { svc } = makeService('xrp-ledger', base({ tx: () => ok({ ...PAYMENT, meta: { TransactionResult: 'tecPATH_DRY' } }) }));
    assert.deepEqual([(await svc.getTransaction('xrp-ledger', HASH)).status, (await svc.getTransaction('xrp-ledger', HASH)).nativeStatus], ['failed', 'tecPATH_DRY']);
    const { svc: s2 } = makeService('xrp-ledger', base({ tx: () => ok({ ...PAYMENT, validated: false }) }));
    assert.equal((await s2.getTransaction('xrp-ledger', HASH)).status, 'pending');
    const { svc: s3 } = makeService('xrp-ledger', base({ tx: () => err('txnNotFound') }));
    await rejects(s3.getTransaction('xrp-ledger', HASH), 'not_found');
  });
  it('Payment de moeda emitida: usa delivered_amount (pagamento parcial) em decimal nativo, sem perda', async () => {
    const iou = { ...PAYMENT, Amount: { currency: 'USD', issuer: ISSUER, value: '100' }, meta: { TransactionResult: 'tesSUCCESS', delivered_amount: { currency: 'USD', issuer: ISSUER, value: '12.3456789012345678' } } };
    const { svc } = makeService('xrp-ledger', base({ tx: () => ok(iou) }));
    const t = await svc.getTransaction('xrp-ledger', HASH);
    assert.deepEqual([t.value?.value, t.value?.raw, t.value?.decimals], ['12.3456789012345678', null, null]);
    const p = await svc.getTransfers('xrp-ledger', { txHash: HASH });
    assert.deepEqual([p.items[0]!.asset.id, p.items[0]!.asset.standard], [`USD.${ISSUER}`, 'issued-currency']);
  });
  it('carteira: existente e não ativada (actNotFound ≠ erro)', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const w = await svc.getWallet('xrp-ledger', A);
    assert.deepEqual([w.exists, w.nativeBalance?.value, w.sequence], [true, '1234.56789', '9']);
    const w2 = await svc.getWallet('xrp-ledger', ISSUER);
    assert.deepEqual([w2.exists, w2.nativeBalance?.raw], [false, '0']);
    assert.equal((await svc.getBalance('xrp-ledger', ISSUER)).amount.raw, '0');
  });
  it('saldo de moeda emitida, símbolo hexadecimal decodificado, marcador de paginação', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const b = await svc.getBalance('xrp-ledger', A, { token: `USD.${ISSUER}` });
    assert.deepEqual([b.amount.value, b.amount.raw, b.asset.symbol], ['123.4567890123456', null, 'USD']);
    const p = await svc.getTokenBalances('xrp-ledger', A);
    assert.equal(p.items[1]!.asset.symbol, 'USDC');
    assert.equal(p.items[1]!.amount.value, '-5');
    assert.ok(p.nextCursor);
    assert.ok(p.warnings.some((w) => /negative balance/.test(w)));
    await rejects(svc.getBalance('xrp-ledger', A, { token: 'USD' }), 'invalid_input');
  });
  it('token: oferta = obrigações do emissor; inexistente → not_found', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const t = await svc.getToken('xrp-ledger', `USD.${ISSUER}`);
    assert.deepEqual([t.totalSupply?.value, t.decimals], ['1000000.123456789', null]);
    await rejects(svc.getToken('xrp-ledger', `EUR.${ISSUER}`), 'not_found');
  });
  it('histórico e transferências por endereço ignoram o que não é Payment', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const h = await svc.getHistory('xrp-ledger', A, { limit: 2 });
    assert.deepEqual(h.items.map((i) => i.status), ['success', 'failed']);
    assert.ok(h.nextCursor);
    const t = await svc.getTransfers('xrp-ledger', { address: A });
    assert.equal(t.items.length, 1);
    const h2 = await svc.getHistory('xrp-ledger', A, { cursor: h.nextCursor! });
    assert.equal(h2.nextCursor, null);
  });
  it('taxas em drops: mínima, mediana e a do ledger aberto', async () => {
    const { svc } = makeService('xrp-ledger', base());
    const f = await svc.getFees('xrp-ledger');
    assert.deepEqual(f.tiers.map((t) => t.price.raw), ['10', '5000', '10']);
  });
  it('NFTs XLS-20 por conta; nft_info em servidor sem Clio → unsupported_feature', async () => {
    const { svc } = makeService('xrp-ledger', base({ nft_info: () => err('unknownCmd') }));
    const n = await svc.getNfts('xrp-ledger', A);
    assert.deepEqual([n.items[0]!.uri, n.items[0]!.collection], ['ipfs://x', `${ISSUER}:7`]);
    await rejects(svc.getNft('xrp-ledger', `${ISSUER}:7`, '00080000AA'), 'unsupported_feature', /nft_info/);
  });
  it('sem contratos nem eventos (com o motivo)', async () => {
    const { svc } = makeService('xrp-ledger', base());
    await rejects(svc.getContract('xrp-ledger', A), 'unsupported_feature', /no smart contracts/);
    await rejects(svc.getEvents('xrp-ledger', { txHash: HASH }), 'unsupported_feature', /AffectedNodes/);
  });
  it('servidor ocupado → rate_limited retentável', async () => {
    const { svc } = makeService('xrp-ledger', base({ account_info: () => err('slowDown') }));
    const e = await rejects(svc.getWallet('xrp-ledger', A), 'rate_limited');
    assert.equal(e.retriable, true);
  });
});
