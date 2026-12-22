import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, makeRig, drain, transferTx, FakeSolana } from './indexer-fixture.ts';
import { IndexQuery } from '../src/indexer/index.ts';
import { rejects } from './helpers.ts';

const txAt = (s: number) => (s % 7 === 0 ? [transferTx('sig' + s, ALICE, BOB, s)] : []);
function chain300(c = new FakeSolana()) { c.fill(95, 300, [120, 121, 250], txAt); c.setHeads(300, 260); return c; }
const heights = (r: ReturnType<typeof makeRig>) => r.store.scan<any>('blocks').map(([, b]) => Number(b.height));

test('backfill + cauda: cursor respeita a margem de slots vazios; finalizado é promovido', async () => {
  const r = makeRig({ chain: chain300() });
  await drain(r.indexer);
  const st = r.indexer.status();
  assert.equal(st.finalizedCursor, '260');
  assert.equal(st.cursor, '268', 'cabeça 300 − margem 32: não passa por slots que ainda podem confirmar');
  assert.equal(st.lagHeights, 32);
  const hs = heights(r);
  assert.equal(hs[0], 100); assert.equal(hs.at(-1), 268);
  assert.ok(![120, 121, 250].some((s) => hs.includes(s)), 'slots pulados não viram blocos');
  assert.equal(hs.length, 169 - 3);
});
test('consultas: finalidade por altura, transação, conta e transferências', async () => {
  const r = makeRig({ chain: chain300() });
  await drain(r.indexer);
  const q = new IndexQuery(r.store);
  assert.equal(q.getTransaction('sig112')!.finality, 'finalized');
  assert.equal(q.getTransaction('sig266')!.finality, 'confirmed');
  assert.equal(q.getTransaction('sig294'), null, 'além do cursor ainda não existe no índice');
  assert.equal(q.getTransaction('sig266')!.transfers[0]!.amount, '266');
  const hist = q.getAccountHistory(ALICE, { limit: 3 });
  assert.deepEqual(hist.map((h) => h.tx.signature), ['sig266', 'sig259', 'sig252']);
  assert.equal(q.getTransfers({ from: '100', to: '120', account: BOB }).length, 3); // 105, 112, 119
});

function clean(extra?: (c: FakeSolana) => void, cfg = {}) {
  const c = chain300(); extra?.(c);
  return makeRig({ chain: c, config: cfg });
}
import { snapshotOf } from './indexer-fixture.ts';
import { FileIndexStore } from '../src/indexer/index.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('incremental em etapas == indexação de uma vez (determinismo)', async () => {
  const c = new FakeSolana();
  c.fill(95, 200, [], txAt); c.setHeads(200, 170);
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.fill(201, 300, [250], txAt); c.setHeads(300, 260);
  await drain(r.indexer);
  const one = clean();
  await drain(one.indexer);
  // mesmo cenário (sem os mesmos saltos): compara apenas no mesmo conjunto de blocos
  const c2 = new FakeSolana(); c2.fill(95, 300, [250], txAt); c2.setHeads(300, 260);
  const r2 = makeRig({ chain: c2 }); await drain(r2.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(r2.store));
});
test('concorrência e tamanho de lote não mudam o resultado', async () => {
  const a = makeRig({ chain: chain300(), config: { concurrency: 1, batchBlocks: 1 } });
  const b = makeRig({ chain: chain300(), config: { concurrency: 16, batchBlocks: 50 } });
  await drain(a.indexer); await drain(b.indexer);
  assert.deepEqual(snapshotOf(a.store), snapshotOf(b.store));
});
test('reprocessar é idempotente e não altera nada quando a cadeia não mudou', async () => {
  const r = makeRig({ chain: chain300() });
  await drain(r.indexer);
  const before = snapshotOf(r.store);
  const rep = await r.indexer.reprocess('100', '268');
  assert.equal(rep.txsAdded, 0); assert.equal(rep.txsRemoved, 0); assert.equal(rep.transfersDelta, 0); assert.equal(rep.blocksRemoved, 0);
  assert.equal(rep.blocksRefetched, 166);
  assert.deepEqual(snapshotOf(r.store), before);
  await rejects(r.indexer.reprocess('100', '999'), 'invalid_input', /cursor/);
});
test('reprocessar corrige conteúdo e informa a diferença', async () => {
  const r = makeRig({ chain: chain300() });
  await drain(r.indexer);
  r.chain.blocks.get(110)!.txs.push(transferTx('extra110', ALICE, BOB, 5));
  const rep = await r.indexer.reprocess('105', '112');
  assert.equal(rep.txsAdded, 1);
  assert.equal(new IndexQuery(r.store).getTransaction('extra110')!.tx.height, '110');
});
test('falha na gravação: cursor não avança, nada parcial, e a retomada completa sem perdas', async () => {
  const r = makeRig({ chain: chain300() });
  await r.indexer.runOnce(); // cria checkpoint e ingere o primeiro trecho
  const cp0 = r.indexer.checkpoint()!.cursor;
  (r.store as any).failNext = new Error('disk full');
  await assert.rejects(r.indexer.runOnce(), /disk full/);
  assert.equal(r.indexer.checkpoint()!.cursor, cp0, 'cursor intacto');
  await drain(r.indexer);
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store));
});
test('QUEDA no meio da gravação (diário rasgado) em vários pontos: reinício = mesmo resultado, sem perda nem duplicata', async () => {
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  for (const cut of [1, 25, 400, 3000]) {
    const d = mkdtempSync(join(tmpdir(), 'kcrash-'));
    const c = chain300();
    const r1 = makeRig({ chain: c, store: new FileIndexStore(d) });
    await r1.indexer.runOnce();
    (r1.store as FileIndexStore).tearNextWriteAt = cut;
    await assert.rejects(r1.indexer.runOnce());
    // "processo morreu": reabre do disco
    const s2 = new FileIndexStore(d);
    assert.ok(s2.info().recoveredTornTailBytes > 0, `corte ${cut}: cauda rasgada detectada`);
    const r2 = makeRig({ chain: c, store: s2 });
    await drain(r2.indexer);
    assert.deepEqual(snapshotOf(s2), snapshotOf(ref.store), `corte ${cut}`);
    assert.ok(r2.indexer.syncLog(50).some((l) => l.kind === 'recovery'), 'recuperação registrada no histórico');
  }
});
test('reinício limpo no meio do backfill continua do checkpoint', async () => {
  const d = mkdtempSync(join(tmpdir(), 'krs-'));
  const c = chain300();
  const r1 = makeRig({ chain: c, store: new FileIndexStore(d), config: { batchSpan: 20 } });
  await r1.indexer.runOnce(); await r1.indexer.runOnce();
  const cur = r1.indexer.checkpoint()!.cursor;
  assert.ok(Number(cur) < 200);
  (r1.store as FileIndexStore).close();
  const r2 = makeRig({ chain: c, store: new FileIndexStore(d), config: { batchSpan: 20 } });
  assert.equal(r2.indexer.checkpoint()!.cursor, cur);
  await drain(r2.indexer, 100);
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r2.store), snapshotOf(ref.store));
});
test('reorganização (bloco novo aponta para pai diferente): desfaz só o não finalizado e reindexa o fork', async () => {
  const c = chain300();
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.reorg(262, 268, (s) => [transferTx('fork' + s, BOB, ALICE, s)], 1);
  c.fill(301, 320, [], txAt); c.setHeads(320, 262);
  await drain(r.indexer);
  const q = new IndexQuery(r.store);
  assert.equal(q.getBlock('265')!.hash, 'Hash1x265');
  assert.equal(q.getTransaction('sig266'), null, 'transação do fork antigo desapareceu');
  assert.ok(q.getTransaction('fork266'));
  assert.equal(q.getBlock('255')!.hash, 'Hash0x255', 'dado finalizado intocado');
  assert.ok(r.indexer.syncLog(100).some((l) => l.kind === 'reorg'));
  assert.ok(r.indexer.status().alerts.some((a) => a.code === 'RECENT_REORG'));
  const ref = makeRig({ chain: c }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store), 'estado final == indexação limpa do fork');
});
test('reorganização sem blocos novos (troca de fork na ponta) também é detectada', async () => {
  const c = chain300();
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.reorg(266, 268, () => [], 1);
  await r.indexer.runOnce();
  assert.equal(new IndexQuery(r.store).getBlock('268')!.hash, 'Hash1x268');
});
test('bloco que deixou de existir na cadeia canônica é removido (órfão)', async () => {
  const c = chain300();
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.reorg(262, 268, () => [], 1, [265]);
  await drain(r.indexer);
  const q = new IndexQuery(r.store);
  assert.equal(q.getBlock('265'), null);
  assert.equal(q.getTransaction('sig266'), null);
  assert.equal(q.getBlock('266')!.hash, 'Hash1x266');
});
test('reinício DEPOIS de reorganização ocorrida com o indexador parado', async () => {
  const c = chain300();
  const store = new FileIndexStore(mkdtempSync(join(tmpdir(), 'krr-')));
  const r = makeRig({ chain: c, store });
  await drain(r.indexer);
  c.reorg(262, 268, () => [], 1);
  const r2 = makeRig({ chain: c, store });
  await drain(r2.indexer);
  assert.equal(new IndexQuery(store).getBlock('263')!.hash, 'Hash1x263');
  assert.ok(r2.indexer.syncLog(50).some((l) => l.kind === 'reorg' && /restart/.test(JSON.stringify(l.detail))));
});
test('bloco tardio (slot que confirmou depois) é reparado, não perdido', async () => {
  const c = new FakeSolana(); c.fill(95, 300, [265], txAt); c.setHeads(300, 260);
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  assert.equal(new IndexQuery(r.store).getBlock('265'), null);
  c.add(265, [transferTx('late265', ALICE, BOB, 1)]);
  await drain(r.indexer);
  assert.ok(new IndexQuery(r.store).getTransaction('late265'));
  assert.ok(r.indexer.syncLog(100).some((l) => l.kind === 'late-block-repaired' || l.kind === 'gap-repaired'));
});
test('reconciliação detecta ausência, hash e conteúdo divergentes e repara', async () => {
  const r = makeRig({ chain: chain300() });
  await drain(r.indexer);
  const { emptyBatch } = await import('../src/indexer/index.ts');
  const b = emptyBatch();
  b.dels.push({ c: 'blocks', k: '0000000000000200' });
  const blk = r.store.get<any>('blocks', '0000000000000210')!; b.puts.push({ c: 'blocks', k: '0000000000000210', v: { ...blk, hash: 'CORROMPIDO' } });
  b.dels.push({ c: 'transfers', k: r.store.scan('transfers', { prefix: '0000000000000203:' })[0]![0] });
  await r.store.commit(b);
  const rep = await r.indexer.reconcile('100', '268');
  assert.deepEqual(rep.missing, ['200']); assert.deepEqual(rep.hashMismatch, ['210']);
  assert.deepEqual(rep.contentMismatch.map((x) => x.height), ['203']);
  assert.equal(rep.consistent, false); assert.equal(rep.repaired, 0, 'sem repair, só relata');
  const fix = await r.indexer.reconcile('100', '268', { repair: true });
  assert.equal(fix.repaired, 3);
  assert.equal((await r.indexer.reconcile('100', '268')).consistent, true);
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store));
});
test('reconciliação contra outra fonte (nó independente) aponta divergência sem reparar', async () => {
  const c = chain300();
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.ep('alt.test', { hashSalt: 'Z' });
  const alt = makeRig({ chain: c, hosts: ['alt.test'] });
  const rep = await r.indexer.reconcile('100', '120', { repair: false, against: alt.source });
  assert.equal(rep.consistent, false);
  assert.ok(rep.hashMismatch.length > 0);
});
test('erro ao interpretar bloco BLOQUEIA (não pula), alerta, e resume() retoma do mesmo bloco', async () => {
  const r = makeRig({ chain: chain300() });
  const orig = r.source.derive.bind(r.source);
  let broken = true;
  r.source.derive = (b, sc) => { if (broken && b.height === '150') throw new Error('formato novo'); return orig(b, sc); };
  await drain(r.indexer);
  const st = r.indexer.status();
  assert.equal(st.state, 'blocked');
  assert.ok(Number(st.cursor) < 150);
  assert.ok(st.alerts.some((a) => a.code === 'BLOCKED' && a.severity === 'critical'));
  const stuck = st.cursor;
  await r.indexer.runOnce(); assert.equal(r.indexer.status().cursor, stuck, 'bloqueado não avança');
  broken = false;
  await r.indexer.resume();
  await drain(r.indexer);
  assert.equal(r.indexer.status().state, 'idle');
  assert.ok(new IndexQuery(r.store).getBlock('150'), 'bloco problemático foi indexado, nunca pulado');
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store));
});
test('queda de um endpoint: continua pelo outro; alerta de redundância; sem perda', async () => {
  const c = new FakeSolana(); c.fill(95, 200, [], txAt); c.setHeads(200, 170);
  const r = makeRig({ chain: c });
  await drain(r.indexer);
  c.ep('rpc-a.test', { offline: true });
  c.fill(201, 300, [250], txAt); c.setHeads(300, 260);
  await drain(r.indexer);
  assert.equal(r.indexer.status().cursor, '268');
  const st = r.indexer.status();
  assert.ok(st.alerts.some((a) => a.code === 'NO_REDUNDANCY'));
  assert.ok(st.endpoints.find((e) => e.id === 'rpc-a')!.state !== 'healthy');
  const c2 = new FakeSolana(); c2.fill(95, 300, [250], txAt); c2.setHeads(300, 260);
  const ref = makeRig({ chain: c2 }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store));
});
test('todos os nós fora: ciclo falha, cursor fica, retoma sozinho quando voltam', async () => {
  const c = chain300();
  const r = makeRig({ chain: c, cooldownMs: 1000 });
  await r.indexer.runOnce();
  const cur = r.indexer.checkpoint()!.cursor;
  c.ep('rpc-a.test', { offline: true }); c.ep('rpc-b.test', { offline: true });
  await assert.rejects(r.indexer.runOnce());
  assert.equal(r.indexer.checkpoint()!.cursor, cur);
  c.ep('rpc-a.test', {}); c.ep('rpc-b.test', {});
  r.clock.advance(5000);
  await drain(r.indexer);
  assert.equal(r.indexer.status().cursor, '268');
});
test('monitor: atraso, estagnação e redundância geram alertas com severidade', async () => {
  const r = makeRig({ chain: chain300(), hosts: ['rpc-a.test'], config: { batchSpan: 10, lagWarn: 10, lagCritical: 50, stallMs: 60_000 } });
  await r.indexer.runOnce();
  let st = r.indexer.status();
  const codes = (): string[] => r.indexer.status().alerts.map((a) => a.code);
  assert.ok(st.lagHeights! >= 50);
  assert.ok(codes().includes('LAG_CRITICAL')); assert.ok(codes().includes('NO_REDUNDANCY'));
  assert.ok(!codes().includes('STALLED'));
  r.clock.advance(61_000);
  assert.ok(codes().includes('STALLED'));
  st = r.indexer.status();
  assert.ok(st.lagSeconds !== null && st.lagSeconds >= 0);
  assert.ok(st.counts.blocks! > 0);
});
test('histórico de sincronização: execuções por modo, log de eventos e poda', async () => {
  const r = makeRig({ chain: chain300(), config: { historyKeep: 5 } });
  await drain(r.indexer);
  const h = r.indexer.history(100);
  assert.ok(h.length <= 6);
  const modes = new Set(r.indexer.history(100).map((x) => x.mode));
  assert.ok(modes.has('finalize') || modes.has('tail') || modes.has('backfill'));
  const r2 = makeRig({ chain: chain300() });
  await drain(r2.indexer);
  r2.chain.fill(301, 340, [], txAt); r2.chain.setHeads(340, 300);
  await drain(r2.indexer);
  const all = r2.indexer.history(100);
  assert.ok(all.some((x) => x.mode === 'recovery') && all.some((x) => x.mode === 'finalize'));
  assert.ok(all.every((x) => x.startedAt <= x.endedAt));
  assert.ok(r2.indexer.syncLog(10).some((l) => l.kind === 'start'));
});
test('laço contínuo start()/stop() alcança a cabeça e para limpo', async () => {
  const r = makeRig({ chain: chain300() });
  r.indexer.start();
  for (let i = 0; i < 2000 && r.indexer.status().cursor !== '268'; i++) await new Promise((x) => setImmediate(x));
  await r.indexer.stop();
  assert.equal(r.indexer.status().cursor, '268');
  assert.equal(r.indexer.status().state, 'idle');
});
test('operações do operador são serializadas com o escritor (sem corrida)', async () => {
  const r = makeRig({ chain: chain300() });
  await r.indexer.runOnce();
  const ps = [r.indexer.runOnce(), r.indexer.reconcile('100', '120'), r.indexer.runOnce(), r.indexer.reprocess('100', '110')];
  await Promise.all(ps);
  await drain(r.indexer);
  const ref = makeRig({ chain: chain300() }); await drain(ref.indexer);
  assert.deepEqual(snapshotOf(r.store), snapshotOf(ref.store));
});
test('modo watchlist: guarda todos os blocos e só as transações vigiadas', async () => {
  const c = chain300();
  const r = makeRig({ chain: c, config: { scope: { mode: 'watchlist', accounts: [ALICE], programs: [], mints: [] } as any } });
  c.blocks.get(140)!.txs.push(transferTx('other', 'X1', 'X2', 3));
  await drain(r.indexer);
  const q = new IndexQuery(r.store);
  assert.equal(q.getTransaction('other'), null);
  assert.ok(q.getTransaction('sig112'));
  assert.equal(r.store.count('blocks'), 166);
});
