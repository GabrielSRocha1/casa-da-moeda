import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, MINT, PROG, TOKEN, SYS, makeRig, transferTx, splTx, eventTx, FakeSolana } from './indexer-fixture.ts';
import { DEFAULT_SCOPE, type SourceBlock } from '../src/indexer/index.ts';

async function blockOf(txs: unknown[], scope = DEFAULT_SCOPE) {
  const r = makeRig();
  r.chain.add(100, txs); r.chain.setHeads(100, 100);
  const sb = (await r.source.fetchBlock('100', 'finalized'))!;
  return { sb, d: r.source.derive(sb, scope), r };
}
test('transferência nativa: valores exatos, sucesso e indexação por conta', async () => {
  const { sb, d } = await blockOf([transferTx('S1', ALICE, BOB, 1500)]);
  assert.equal(sb.hash, 'Hash0x100');
  assert.equal(d.txs.length, 1);
  assert.equal(d.transfers.length, 1);
  const t = d.transfers[0]!;
  assert.equal(t.kind, 'native'); assert.equal(t.amount, '1500'); assert.equal(t.from, ALICE); assert.equal(t.to, BOB);
  assert.ok(d.accountLinks.some((l) => l.account === ALICE) && d.accountLinks.some((l) => l.account === BOB));
});
test('valores acima de 2^53 não perdem precisão', async () => {
  const { d } = await blockOf([transferTx('S1', ALICE, BOB, '18446744073709551615')]);
  assert.equal(d.transfers[0]!.amount, '18446744073709551615');
});
test('transação com falha: registrada, mas sem transferências/eventos', async () => {
  const { d } = await blockOf([transferTx('S1', ALICE, BOB, 10, { InstructionError: [0, 'Custom'] })]);
  assert.equal(d.txs.length, 1);
  assert.equal(d.txs[0]!.success, false);
  assert.equal(d.transfers.length, 0);
});
test('SPL: dono e decimais vêm dos saldos; token visto é registrado', async () => {
  const { d } = await blockOf([splTx('S2', ALICE, 'SrcTA', 'DstTA', BOB, MINT, '2500000', 'transferChecked')]);
  const t = d.transfers[0]!;
  assert.equal(t.kind, 'spl-transfer'); assert.equal(t.mint, MINT); assert.equal(t.amount, '2500000'); assert.equal(t.toOwner, BOB);
  assert.equal(d.tokens[0]!.mint, MINT); assert.equal(d.tokens[0]!.decimals, 6);
});
test('evento Anchor: discriminador, programa e dados', async () => {
  const data = Buffer.concat([Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), Buffer.from('hello')]).toString('base64');
  const { d } = await blockOf([eventTx('S3', ALICE, PROG, [data])]);
  assert.equal(d.events.length, 1);
  assert.equal(d.events[0]!.program, PROG);
  assert.equal(d.events[0]!.discriminator, '0102030405060708');
});
test('evento enorme é truncado e marcado', async () => {
  const data = Buffer.alloc(30_000, 7).toString('base64');
  const { d } = await blockOf([eventTx('S3', ALICE, PROG, [data])]);
  assert.equal(d.events[0]!.truncated, true);
  assert.ok(d.events[0]!.data.length <= 12_000);
});
test('watchlist: só transações que tocam itens vigiados', async () => {
  const txs = [transferTx('S1', ALICE, BOB, 1), transferTx('S2', 'Other1', 'Other2', 2)];
  const { d, sb } = await blockOf(txs, { ...DEFAULT_SCOPE, mode: 'watchlist', accounts: [BOB], programs: [], mints: [] } as any);
  assert.deepEqual(d.txs.map((t) => t.signature), ['S1']);
  assert.equal(sb.txCount, 2, 'contagem total do bloco é preservada');
});
test('slot pulado devolve null; slot ainda indisponível vira erro retriável', async () => {
  const r = makeRig();
  r.chain.add(100); r.chain.setHeads(101, 101);
  assert.equal(await r.source.fetchBlock('101', 'confirmed'), null);
  r.chain.setHeads(100, 100);
  await assert.rejects(r.source.fetchBlock('105', 'confirmed'), (e: any) => e.retriable === true);
});
test('fora da retenção: tenta outro nó e, se nenhum tem, orienta usar arquivo', async () => {
  const r = makeRig();
  r.chain.add(100); r.chain.setHeads(100, 100);
  const orig = r.chain.handler;
  (r.tx as any).handler = (q: any) => (q.body?.method === 'getBlock' && q.url.host === 'rpc-a.test') ? { json: { jsonrpc: '2.0', id: q.body.id, error: { code: -32009, message: 'Slot 100 was cleaned up' } } } : orig(q);
  assert.equal((await r.source.fetchBlock('100', 'finalized'))!.height, '100');
  (r.tx as any).handler = (q: any) => q.body?.method === 'getBlock' ? { json: { jsonrpc: '2.0', id: q.body.id, error: { code: -32009, message: 'cleaned up' } } } : orig(q);
  await assert.rejects(r.source.fetchBlock('100', 'finalized'), (e: any) => /archive/i.test(e.message) && e.retriable === true);
});
test('cross-check: divergência entre nós gera erro em vez de aceitar um deles', async () => {
  const r = makeRig();
  r.chain.add(100); r.chain.setHeads(100, 100);
  r.chain.ep('rpc-b.test', { hashSalt: 'FORK' });
  await assert.rejects(r.source.fetchBlock('100', 'finalized', { crossCheck: true }), (e: any) => e.code === 'data_inconsistent');
  r.chain.ep('rpc-b.test', {});
  assert.ok(await r.source.fetchBlock('100', 'finalized', { crossCheck: true }));
  void SYS; void TOKEN; void FakeSolana; void ({} as SourceBlock);
});
