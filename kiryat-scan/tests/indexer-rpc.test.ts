import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSolana, TestClock } from './indexer-fixture.ts';
import { FakeTransport } from './helpers.ts';
import { RpcManager } from '../src/indexer/index.ts';
import { rejects } from './helpers.ts';

function mk(hosts: [string, 'primary' | 'secondary' | 'archive'][], o: { cooldownMs?: number; lagTolerance?: number } = {}) {
  const chain = new FakeSolana();
  chain.setHeads(1000, 960);
  for (const [h] of hosts) chain.ep(h);
  const clock = new TestClock();
  const tx = new FakeTransport(chain.handler);
  const mgr = new RpcManager({ endpoints: hosts.map(([h, role]) => ({ id: h.split('.')[0]!, url: `https://${h}`, role })), transport: tx, clock, failThreshold: 3, cooldownMs: o.cooldownMs ?? 30_000, lagTolerance: o.lagTolerance ?? 50 });
  return { chain, mgr, clock, tx };
}
const slot = async (m: RpcManager) => (await m.call<number>('getSlot', [{ commitment: 'confirmed' }])).result;

test('usa o primário e faz failover quando ele cai', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  assert.equal(await slot(mgr), 1000);
  chain.ep('a.test', { offline: true });
  assert.equal(await slot(mgr), 1000);
  assert.ok(chain.calls.some((c) => c.host === 'b.test'));
});
test('erro 429/5xx vira failover; erro de aplicação não', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  chain.ep('a.test', { status: 429 });
  assert.equal(await slot(mgr), 1000);
  chain.ep('a.test', {});
  const before = chain.calls.length;
  await assert.rejects(mgr.call('metodoInexistente', []), /not found|-32601|Method/i);
  assert.equal(chain.calls.slice(before).length, 1, 'erro de aplicação não tenta outro nó');
});
test('nó com falhas seguidas fica down, esfria e volta pela meia-abertura', async () => {
  const { chain, mgr, clock } = mk([['a.test', 'primary']], { cooldownMs: 10_000 });
  chain.ep('a.test', { offline: true });
  for (let i = 0; i < 3; i++) await assert.rejects(slot(mgr));
  assert.equal(mgr.health()[0]!.state, 'down');
  chain.ep('a.test', {});
  clock.advance(10_001);
  assert.equal(await slot(mgr), 1000);
  assert.equal(mgr.health()[0]!.consecutiveFailures, 0);
  assert.notEqual(mgr.health()[0]!.state, 'down', 'volta a receber tráfego; fica degradado até a janela de sucesso se recompor');
});
test('nó que falha é rebaixado e o tráfego migra para o saudável', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  chain.ep('a.test', { offline: true });
  await slot(mgr);
  const before = chain.calls.filter((c) => c.host === 'a.test').length;
  for (let i = 0; i < 5; i++) await slot(mgr);
  assert.equal(chain.calls.filter((c) => c.host === 'a.test').length, before, 'não insiste no nó com falha enquanto há saudável');
  assert.notEqual(mgr.health().find((h) => h.id === 'a')!.state, 'healthy');
});
test('probe detecta nó atrasado e o rebaixa', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  chain.ep('a.test', { behind: 500 });
  const h = await mgr.probe();
  const a = h.find((x) => x.id === 'a')!;
  assert.equal(a.state, 'lagging');
  assert.equal(a.lagSlots, 500);
  await slot(mgr);
  assert.equal(chain.calls.at(-1)!.host, 'b.test', 'o nó saudável tem preferência');
});
test('todos os nós fora: erro retriável (nunca resposta inventada)', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  chain.ep('a.test', { offline: true }); chain.ep('b.test', { offline: true });
  const e = await rejects(slot(mgr), 'upstream_unavailable');
  assert.equal(e.retriable, true);
});
test('quorum compara respostas de nós distintos', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  chain.add(5); chain.setHeads(10, 10);
  const q = await mgr.quorum('getBlock', [5, { commitment: 'finalized' }], 2, (r: any) => r.blockhash);
  assert.equal(q.agreed, true);
  chain.ep('b.test', { hashSalt: 'X' });
  const q2 = await mgr.quorum('getBlock', [5, { commitment: 'finalized' }], 2, (r: any) => r.blockhash);
  assert.equal(q2.agreed, false);
});
test('URL com credenciais e http remoto são recusados; saúde não expõe caminho/segredos', () => {
  const { mgr } = mk([['a.test', 'primary']]);
  assert.throws(() => mgr.add({ id: 'x', url: 'https://user:pw@x.test', role: 'primary' }), /credentials/);
  assert.throws(() => mgr.add({ id: 'y', url: 'http://y.test', role: 'primary' }), /https/);
  mgr.add({ id: 'z', url: 'https://z.test/v2/SEGREDO123', role: 'secondary', headers: { 'x-token': 'SEGREDO' } });
  assert.ok(!JSON.stringify(mgr.health()).includes('SEGREDO'));
  mgr.add({ id: 'l', url: 'http://localhost:8899', role: 'secondary' });
});
test('desabilitar endpoint tira do tráfego', async () => {
  const { chain, mgr } = mk([['a.test', 'primary'], ['b.test', 'secondary']]);
  mgr.setEnabled('a', false);
  await slot(mgr);
  assert.ok(chain.calls.every((c) => c.host === 'b.test'));
});
