import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileIndexStore, MemoryIndexStore, emptyBatch } from '../src/indexer/index.ts';
import { rejects } from './helpers.ts';

const put = (c: string, k: string, v: unknown) => { const b = emptyBatch(); b.puts.push({ c, k, v }); return b; };
const dir = () => mkdtempSync(join(tmpdir(), 'kidx-'));

test('store em memória: put/get/scan/del/count em ordem', async () => {
  const s = new MemoryIndexStore();
  const b = emptyBatch();
  for (const k of ['b:2', 'a:1', 'b:1', 'c:9']) b.puts.push({ c: 'x', k, v: k });
  await s.commit(b);
  assert.deepEqual(s.scan('x').map(([k]) => k), ['a:1', 'b:1', 'b:2', 'c:9']);
  assert.deepEqual(s.scan('x', { prefix: 'b:' }).map(([k]) => k), ['b:1', 'b:2']);
  assert.deepEqual(s.scan('x', { reverse: true, limit: 2 }).map(([k]) => k), ['c:9', 'b:2']);
  assert.deepEqual(s.scan('x', { from: 'b:1', to: 'c' }).map(([k]) => k), ['b:1', 'b:2']);
  assert.equal(s.count('x'), 4);
  const d = emptyBatch(); d.dels.push({ c: 'x', k: 'a:1' });
  await s.commit(d);
  assert.equal(s.get('x', 'a:1'), undefined);
});
test('commit com falha injetada não altera nada (atomicidade)', async () => {
  const s = new MemoryIndexStore();
  await s.commit(put('x', 'a', 1));
  s.failNext = new Error('disk full');
  await assert.rejects(s.commit(put('x', 'b', 2)), /disk full/);
  assert.equal(s.get('x', 'b'), undefined);
  await s.commit(put('x', 'b', 2));
  assert.equal(s.get('x', 'b'), 2);
});
test('valores são copiados (mutação externa não vaza para o store)', async () => {
  const s = new MemoryIndexStore();
  const v = { n: 1 };
  await s.commit(put('x', 'a', v));
  v.n = 99;
  assert.equal((s.get<{ n: number }>('x', 'a'))!.n, 1);
  s.get<{ n: number }>('x', 'a')!.n = 5;
  assert.equal((s.get<{ n: number }>('x', 'a'))!.n, 1);
});
test('FileIndexStore: reabre e recupera tudo do diário', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  await a.commit(put('x', 'k1', { v: 1 }));
  await a.commit(put('x', 'k2', { v: 2 }));
  a.close();
  const b = new FileIndexStore(d);
  assert.deepEqual(b.get('x', 'k2'), { v: 2 });
  assert.equal(b.count('x'), 2);
  assert.equal(b.info().recoveredTornTailBytes, 0);
});
test('FileIndexStore: escrita rasgada no fim (queda de energia) é descartada e o lote inteiro some', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  await a.commit(put('x', 'ok', 1));
  a.tearNextWriteAt = 17;
  const b = emptyBatch(); b.puts.push({ c: 'x', k: 'half1', v: 1 }, { c: 'x', k: 'half2', v: 2 });
  await assert.rejects(a.commit(b));
  const r = new FileIndexStore(d);
  assert.equal(r.get('x', 'ok'), 1);
  assert.equal(r.get('x', 'half1'), undefined, 'lote parcial não pode aparecer');
  assert.equal(r.get('x', 'half2'), undefined);
  assert.ok(r.info().recoveredTornTailBytes > 0);
  await r.commit(put('x', 'after', 1)); // continua gravável
  assert.equal(new FileIndexStore(d).get('x', 'after'), 1);
});
test('FileIndexStore: corrupção NO MEIO do diário é recusada (não pula dados)', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  for (const k of ['a', 'b', 'c']) await a.commit(put('x', k, k));
  a.close();
  const p = join(d, 'journal.jsonl');
  const lines = readFileSync(p, 'utf8').split('\n');
  lines[1] = lines[1]!.replace('"b"', '"z"');
  writeFileSync(p, lines.join('\n'));
  assert.throws(() => new FileIndexStore(d), (e: any) => e.code === 'data_inconsistent' && /middle/.test(e.message));
});
test('FileIndexStore: lacuna de sequência é recusada', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  for (const k of ['a', 'b', 'c']) await a.commit(put('x', k, k));
  a.close();
  const p = join(d, 'journal.jsonl');
  const lines = readFileSync(p, 'utf8').split('\n');
  writeFileSync(p, [lines[0], lines[2], ''].join('\n'));
  assert.throws(() => new FileIndexStore(d), (e: any) => e.code === 'data_inconsistent' && /gap/.test(e.message));
});
test('FileIndexStore: compact() gera snapshot, zera diário e sobrevive a reabertura', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  for (let i = 0; i < 20; i++) await a.commit(put('x', String(i).padStart(3, '0'), i));
  a.compact();
  assert.equal(a.info().journalBytes, 0);
  await a.commit(put('x', 'zzz', 'late'));
  a.close();
  const r = new FileIndexStore(d);
  assert.equal(r.count('x'), 21);
  assert.equal(r.get('x', 'zzz'), 'late');
  assert.ok(r.info().snapshotSeq >= 20);
});
test('FileIndexStore: snapshot adulterado é recusado', async () => {
  const d = dir();
  const a = new FileIndexStore(d);
  await a.commit(put('x', 'a', 1));
  a.compact();
  a.close();
  const p = join(d, 'snapshot.json');
  writeFileSync(p, readFileSync(p, 'utf8').replace('"a"', '"q"'));
  assert.throws(() => new FileIndexStore(d), (e: any) => e.code === 'data_inconsistent');
  void rejects; void appendFileSync;
});
