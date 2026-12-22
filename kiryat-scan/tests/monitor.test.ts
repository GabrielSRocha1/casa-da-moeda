import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { eip55, stellarEncode } from '../src/core/codecs.ts';
import type { TxUpdate } from '../src/core/monitor.ts';
import { jsonRpc, makeService, rejects, rest, RpcFail } from './helpers.ts';

const OWNER = eip55('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed');
const OTHER = eip55('0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359');
const H = '0x' + 'ab'.repeat(32);
const hex = (n: number) => '0x' + n.toString(16);
const bh = (n: number, salt = '') => '0x' + (n.toString(16) + salt).padStart(64, '0');
const block = (n: number, salt = '') => ({ number: hex(n), hash: bh(n, salt), parentHash: bh(n - 1), timestamp: '0x6553f100', transactions: [H] });

/** Mundo EVM mutável: o teste altera `w` entre as sondagens do monitor. */
interface World { head: number; fin: number; tx: any; rc: any; salt: string }
const world = (): World => ({ head: 100, fin: 90, tx: null, rc: null, salt: '' });
const includedTx = (w: World, n = 100) => ({ hash: H, blockNumber: hex(n), blockHash: bh(n, w.salt), transactionIndex: '0x0', from: OWNER.toLowerCase(), to: OTHER.toLowerCase(), value: '0x1', type: '0x2' });
const okReceipt = (w: World, n = 100) => ({ status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x1', blockNumber: hex(n), blockHash: bh(n, w.salt), logs: [] });
const evm = (w: World) =>
  jsonRpc({
    eth_chainId: '0x1',
    eth_blockNumber: () => hex(w.head),
    eth_getBlockByNumber: ([tag]: any[]) => (tag === 'finalized' ? block(w.fin) : tag === 'latest' ? block(w.head) : block(Number(BigInt(tag)), w.salt)),
    eth_getTransactionByHash: () => w.tx,
    eth_getTransactionReceipt: () => w.rc,
  });

/** Relógio e `sleep` controlados: cada espera avança o relógio e executa um passo do roteiro. */
function clock(script: (step: number) => void) {
  let t = 1_700_000_000_000;
  let step = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; script(++step); }, steps: () => step };
}

describe('Monitor — waitForTransaction', () => {
  it('pendente → incluída → finalizada, sem eventos duplicados', async () => {
    const w = world();
    const c = clock((s) => {
      if (s === 1) w.tx = { ...includedTx(w), blockNumber: null, blockHash: null }; // aparece no mempool
      if (s === 2) { w.tx = includedTx(w); w.rc = okReceipt(w); } // incluída no 100 (fin=90)
      if (s === 4) w.fin = 100; // finaliza
    });
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const seen: string[] = [];
    const r = await svc.waitForTransaction('ethereum', H, { pollIntervalMs: 1000, onUpdate: (u: TxUpdate) => seen.push(u.type) });
    assert.deepEqual(seen, ['pending', 'included', 'finalized']);
    assert.equal(r.transaction.finality, 'finalized');
    assert.equal(r.updates, 3);
  });
  it('confirmações explícitas: retorna "confirmed" ao atingir o alvo, antes da finalização', async () => {
    const w = world();
    w.tx = includedTx(w); w.rc = okReceipt(w);
    const c = clock((s) => { w.head = 100 + s; });
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const seen: TxUpdate[] = [];
    const r = await svc.waitForTransaction('ethereum', H, { confirmations: 3, pollIntervalMs: 1000, onUpdate: (u) => seen.push(u) });
    assert.deepEqual(seen.map((u) => u.type), ['included', 'confirmed']);
    assert.equal(r.confirmations, 3);
    assert.equal(r.transaction.finality, 'unconfirmed');
  });
  it('finalizada com confirmações pedidas acima do atual continua esperando o alvo', async () => {
    const w = world();
    w.fin = 100; w.tx = includedTx(w); w.rc = okReceipt(w);
    const c = clock((s) => { w.head = 100 + s; });
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const r = await svc.waitForTransaction('ethereum', H, { confirmations: 4, pollIntervalMs: 1000 });
    assert.equal(r.confirmations, 4);
    assert.equal(c.steps(), 3);
  });
  it('detecta reorg (mudou o hash do bloco) e sinaliza antes de seguir', async () => {
    const w = world();
    w.tx = includedTx(w); w.rc = okReceipt(w);
    const c = clock((s) => {
      if (s === 1) { w.salt = 'f'; w.tx = includedTx(w); w.rc = okReceipt(w); } // novo hash de bloco
      if (s === 2) w.fin = 100;
    });
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const seen: TxUpdate[] = [];
    await svc.waitForTransaction('ethereum', H, { pollIntervalMs: 1000, onUpdate: (u) => seen.push(u) });
    assert.deepEqual(seen.map((u) => u.type), ['included', 'reorged', 'included', 'finalized']);
    const re = seen[1] as Extract<TxUpdate, { type: 'reorged' }>;
    assert.equal(re.previousBlockHash, bh(100));
    assert.equal(re.transaction?.block?.hash, bh(100, 'f'));
  });
  it('transação que existia e sumiu é reportada como reorged (transaction null)', async () => {
    const w = world();
    w.tx = includedTx(w); w.rc = okReceipt(w);
    const c = clock((s) => { if (s === 1) { w.tx = null; w.rc = null; } if (s === 2) { w.tx = includedTx(w); w.rc = okReceipt(w); w.fin = 100; } });
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const seen: TxUpdate[] = [];
    await svc.waitForTransaction('ethereum', H, { pollIntervalMs: 1000, onUpdate: (u) => seen.push(u) });
    assert.deepEqual(seen.map((u) => u.type), ['included', 'reorged', 'finalized']);
    assert.equal((seen[1] as any).transaction, null);
  });
  it('transação que falhou na execução encerra como "failed" (com o status nativo)', async () => {
    const w = world();
    w.tx = includedTx(w); w.rc = { ...okReceipt(w), status: '0x0' };
    const { svc } = makeService('ethereum', evm(w), {}, clock(() => {}));
    const r = await svc.waitForTransaction('ethereum', H);
    assert.equal(r.transaction.status, 'failed');
  });
  it('timeout: erro retentável com o último estado conhecido, usando o relógio injetado', async () => {
    const w = world();
    const c = clock(() => {});
    const { svc } = makeService('ethereum', evm(w), {}, c);
    const e = await rejects(svc.waitForTransaction('ethereum', H, { timeoutMs: 5000, pollIntervalMs: 1000 }), 'timeout');
    assert.equal(e.retriable, true);
    assert.equal(e.details.lastStatus, null);
    assert.ok(c.steps() >= 4 && c.steps() <= 5);
  });
  it('falha transitória (rate limit) mantém o último estado e tenta de novo', async () => {
    const w = world();
    w.tx = includedTx(w); w.rc = okReceipt(w);
    let fail = true;
    const flaky = jsonRpc({ eth_chainId: '0x1', eth_blockNumber: () => hex(w.head), eth_getBlockByNumber: ([t]: any[]) => (t === 'finalized' ? block(w.fin) : block(Number(BigInt(t === 'latest' ? w.head : t)), w.salt)), eth_getTransactionByHash: () => (fail ? new RpcFail(-32005, 'rate limit exceeded') : w.tx), eth_getTransactionReceipt: () => w.rc });
    const c = clock((s) => { if (s === 1) { fail = false; w.fin = 100; } });
    const { svc } = makeService('ethereum', flaky, {}, c);
    const r = await svc.waitForTransaction('ethereum', H, { pollIntervalMs: 1000, timeoutMs: 60_000 });
    assert.equal(r.transaction.finality, 'finalized');
  });
  it('validações: confirmações inválidas, abort e hash inválido', async () => {
    const w = world();
    const { svc } = makeService('ethereum', evm(w), {}, clock(() => {}));
    await rejects(svc.waitForTransaction('ethereum', H, { confirmations: 0 }), 'invalid_input');
    await rejects(svc.waitForTransaction('ethereum', 'xyz'), 'invalid_hash');
    const ac = new AbortController();
    ac.abort();
    await rejects(svc.waitForTransaction('ethereum', H, { signal: ac.signal }), 'timeout', /aborted/);
  });
});

describe('Monitor — watchAddress', () => {
  const GA = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  void stellarEncode;
  const rec = (records: unknown[]) => ({ _embedded: { records } });
  const mk = (h: string, tok: string) => ({ hash: h, ledger: 1, successful: true, created_at: '2024-01-31T07:06:35Z', paging_token: tok });

  it('não reenvia o passado; entrega só o novo, em ordem cronológica; stop() encerra', async () => {
    let list = [mk('a1'.repeat(32), '1')];
    let resume: () => void = () => {};
    let waiting: Promise<void> = Promise.resolve();
    const sleep = () => { waiting = new Promise<void>((r) => (resume = r)); return waiting; };
    const { svc } = makeService('stellar', rest({ [`GET /accounts/${GA}/transactions`]: () => rec(list) }), {}, { sleep });
    const got: string[][] = [];
    const errors: unknown[] = [];
    const watch = svc.watchAddress('stellar', GA, (items) => got.push(items.map((i) => i.hash)), { pollIntervalMs: 10, onError: (e) => errors.push(e) });
    const tick = async () => { await new Promise((r) => setImmediate(r)); resume(); await new Promise((r) => setImmediate(r)); };
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(got, [], 'primeira leitura só marca o que já existia');
    list = [mk('b2'.repeat(32), '3'), mk('c3'.repeat(32), '2'), ...list]; // Horizon devolve mais novo primeiro
    await tick();
    assert.deepEqual(got, [['c3'.repeat(32), 'b2'.repeat(32)]]);
    await tick();
    assert.equal(got.length, 1, 'sem novidade, sem callback');
    watch.stop();
    list = [mk('d4'.repeat(32), '4'), ...list];
    await tick();
    assert.equal(got.length, 1, 'depois do stop nada chega');
    assert.deepEqual(errors, []);
  });
  it('erro de sondagem vai para onError e a vigilância continua', async () => {
    let boom = true;
    let resume: () => void = () => {};
    const sleep = () => new Promise<void>((r) => (resume = r));
    const { svc } = makeService('stellar', rest({ [`GET /accounts/${GA}/transactions`]: () => (boom ? { __status: 500, body: {} } : rec([])) }), {}, { sleep });
    const errors: unknown[] = [];
    const w = svc.watchAddress('stellar', GA, () => {}, { pollIntervalMs: 10, onError: (e) => errors.push(e) });
    for (let i = 0; i < 20 && errors.length === 0; i++) await new Promise((r) => setImmediate(r));
    assert.ok(errors.length >= 1);
    boom = false;
    resume();
    await new Promise((r) => setImmediate(r));
    w.stop();
  });
  it('rede sem histórico não pode ser vigiada (unsupported_feature, síncrono)', () => {
    const { svc } = makeService('polkadot', rest({}));
    assert.throws(() => svc.watchAddress('polkadot', 'x', () => {}), (e: any) => e.code === 'unsupported_feature');
  });
});
