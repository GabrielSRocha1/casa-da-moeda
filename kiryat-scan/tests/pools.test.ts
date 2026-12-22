/**
 * Fase 09 — descoberta de pools AMM.
 * As fontes externas (Raydium, DexScreener, Jupiter) e a rede são simuladas: a suíte roda sem internet.
 * O que a "rede" responde tem o formato real do RPC da Solana (contas, contas de token, transações).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTransport, rejects, type Req, type Reply } from './helpers.ts';
import { TestClock } from './indexer-fixture.ts';
import { stub } from './scan-fixture.ts';
import { RpcManager } from '../src/indexer/index.ts';
import { ChainIntelError } from '../src/model/errors.ts';
import { DexScreenerPoolSource, FilePoolStore, JupiterRouteSource, MemoryPoolStore, PoolDiscovery, PoolsView, RaydiumPoolSource, USDC_MINT, WSOL_MINT, invert, priceChanges, type PoolCandidate, type PoolLeadSource, type PoolStore } from '../src/pools/index.ts';
import { ScanApp, ScanService } from '../src/scan/index.ts';
import { base58Decode, base58Encode } from '../src/util/codecs.ts';

const SYS = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const PLATFORM = 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn';
const addr = (): string => base58Encode(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const pk = (a: string): Buffer => Buffer.from(base58Decode(a)!);
const READ_ONLY = new Set(['getAccountInfo', 'getMultipleAccounts', 'getSignaturesForAddress', 'getTransaction', 'getTokenLargestAccounts', 'getProgramAccounts']);

interface TokenAcct { mint: string; owner: string; amount: bigint }
/** Rede simulada. */
class Chain {
  slot = 9000;
  mints = new Map<string, { decimals: number; supply: bigint }>();
  tokens = new Map<string, TokenAcct>();
  /** Contas que não são de token: dono (programa) e bytes. */
  plain = new Map<string, { owner: string; data: Buffer }>();
  txs: { sig: string; slot: number; keys: string[]; raw: any }[] = [];
  largest = true;
  down = false;
  calls: string[] = [];
  private n = 0;

  mint(decimals: number, supply: bigint, m = addr()): string { this.mints.set(m, { decimals, supply }); return m; }
  wallet(): string { const w = addr(); this.plain.set(w, { owner: SYS, data: Buffer.alloc(0) }); return w; }
  token(mint: string, owner: string, amount: bigint): string { const a = addr(); this.tokens.set(a, { mint, owner, amount }); return a; }
  /** Cria um pool: conta de estado do programa `program` guardando cofres e mints (com lixo antes e outras chaves depois). */
  pool(program: string, a: string, b: string, ra: bigint, rb: bigint, o: { header?: number } = {}) {
    const id = addr(), authority = addr(), va = this.token(a, authority, ra), vb = this.token(b, authority, rb);
    const data = Buffer.concat([Buffer.alloc(o.header ?? 40, 7), pk(va), pk(vb), pk(addr()), pk(a), pk(b), pk(addr()), Buffer.alloc(24, 1)]);
    this.plain.set(id, { owner: program, data });
    return { id, authority, va, vb, a, b };
  }
  /** Transação de um programa que move saldos de contas de token (formato do RPC). */
  tx(program: string, signer: string, extraKeys: string[], moves: [string, bigint][], o: { err?: unknown } = {}): string {
    const sig = `sig${++this.n}`.padEnd(64, 'x');
    const slot = ++this.slot;
    const keys = [signer, ...extraKeys, ...moves.map(([a]) => a), program, TOKEN];
    const bal = (delta: boolean) => moves.map(([a, d]) => { const t = this.tokens.get(a)!; return { accountIndex: keys.indexOf(a), mint: t.mint, owner: t.owner, programId: TOKEN, uiTokenAmount: { amount: String(t.amount + (delta ? d : 0n)), decimals: this.mints.get(t.mint)!.decimals } }; });
    const pre = bal(false), post = bal(!o.err);
    if (!o.err) for (const [a, d] of moves) this.tokens.get(a)!.amount += d;
    const raw = {
      slot, blockTime: 1_700_000_000 + slot, transactionIndex: 0, version: 0,
      transaction: { signatures: [sig], message: { header: { numRequiredSignatures: 1 }, accountKeys: keys.map((k, i) => ({ pubkey: k, signer: i === 0, writable: true, source: 'transaction' })), instructions: [{ programId: program, accounts: [], data: '3Bxs' }] } },
      meta: { err: o.err ?? null, fee: 5000, preTokenBalances: pre, postTokenBalances: post, innerInstructions: [], logMessages: [] },
    };
    this.txs.push({ sig, slot, keys, raw });
    return sig;
  }
  private info(a: string, encoding: string): unknown {
    const t = this.tokens.get(a), m = this.mints.get(a), p = this.plain.get(a);
    if (t) return encoding === 'jsonParsed' ? { owner: TOKEN, data: { program: 'spl-token', parsed: { type: 'account', info: { mint: t.mint, owner: t.owner, state: 'initialized', tokenAmount: { amount: String(t.amount), decimals: this.mints.get(t.mint)!.decimals } } } } } : { owner: TOKEN, data: ['', 'base64'] };
    if (m) return encoding === 'jsonParsed' ? { owner: TOKEN, data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: m.decimals, supply: String(m.supply) } } } } : { owner: TOKEN, data: ['', 'base64'] };
    if (p) return { owner: p.owner, data: [p.data.toString('base64'), 'base64'] };
    return null;
  }
  handler = (r: Req): Reply => {
    const m = r.body?.method as string, p = r.body.params as any[];
    this.calls.push(m);
    if (this.down) return { status: 503, json: {} };
    const ok = (result: unknown): Reply => ({ json: { jsonrpc: '2.0', id: r.body.id, result } });
    const ctx = { slot: this.slot };
    if (m === 'getAccountInfo') return ok({ context: ctx, value: this.info(p[0], p[1].encoding) });
    if (m === 'getMultipleAccounts') return ok({ context: ctx, value: (p[0] as string[]).map((a) => this.info(a, p[1].encoding)) });
    const ofMint = (mint: string) => [...this.tokens].filter(([, t]) => t.mint === mint).sort((a, b) => (b[1].amount > a[1].amount ? 1 : -1));
    if (m === 'getTokenLargestAccounts') return this.largest ? ok({ context: ctx, value: ofMint(p[0]).slice(0, 20).map(([address, t]) => ({ address, amount: String(t.amount) })) }) : { status: 429, json: {} };
    if (m === 'getProgramAccounts') return ok({ context: ctx, value: ofMint(p[1].filters[0].memcmp.bytes).map(([pubkey]) => ({ pubkey, account: this.info(pubkey, 'jsonParsed') })) });
    if (m === 'getSignaturesForAddress') {
      let list = this.txs.filter((t) => t.keys.includes(p[0])).reverse();
      if (p[1].until) { const i = list.findIndex((t) => t.sig === p[1].until); if (i >= 0) list = list.slice(0, i); }
      return ok(list.slice(0, p[1].limit).map((t) => ({ signature: t.sig, slot: t.slot, err: t.raw.meta.err, blockTime: t.raw.blockTime })));
    }
    if (m === 'getTransaction') return ok(structuredClone(this.txs.find((t) => t.sig === p[0])?.raw ?? null));
    return { json: { jsonrpc: '2.0', id: r.body.id, error: { code: -32601, message: 'Method not found' } } };
  };
}
/** Fonte de pistas controlada pelo teste. */
class Leads implements PoolLeadSource {
  readonly id: string;
  list: PoolCandidate[] = [];
  fail = false;
  constructor(id = 'fonte-a') { this.id = id; }
  async find(): Promise<PoolCandidate[]> { if (this.fail) throw new ChainIntelError('upstream_unavailable', 'fora do ar', { retriable: true }); return this.list; }
  lead(poolId: string, mints: [string, string], o: Partial<PoolCandidate> = {}): void { this.list.push({ poolId, source: this.id, mints, claimedProgram: null, dex: null, external: { priceCounterPerToken: null, priceUsd: null, liquidityUsd: null, volume24hUsd: null }, ...o }); }
}
function rig(o: { store?: PoolStore; identity?: { assetId: string; network: string; mintAddress: string; status: string }[]; sources?: PoolLeadSource[] } = {}) {
  const chain = new Chain(), clock = new TestClock(), leads = new Leads();
  const KT = chain.mint(6, 1_000_000_000n), WS = chain.mint(9, 10n ** 18n, WSOL_MINT);
  const identity = o.identity ?? [];
  const d = new PoolDiscovery({ rpc: new RpcManager({ endpoints: [{ id: 'a', url: 'https://rpc-a.test' }], transport: new FakeTransport(chain.handler), clock, cooldownMs: 1 }), sources: o.sources ?? [leads], clock, extraMints: [KT], identity: { list: () => identity }, ...(o.store ? { store: o.store } : {}) });
  return { chain, clock, leads, d, KT, WS, identity };
}

// ───────────── conferência on-chain ─────────────
test('pool real: a pista da fonte só vale depois de conferida na rede; reservas são os saldos dos cofres', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  // a fonte informa números diferentes dos da rede: o que vale é o que a rede diz
  r.leads.lead(p.id, [r.KT, r.WS], { claimedProgram: V4, dex: 'raydium', external: { priceCounterPerToken: '0.004', priceUsd: null, liquidityUsd: '1234.5', volume24hUsd: '10' } });
  const t = await r.d.discover(r.KT);
  assert.equal(t.status, 'POOLS_FOUND');
  assert.equal(t.official, false); // não consta do registro do Ident
  const [pool] = t.pools;
  assert.deepEqual([pool!.poolId, pool!.programId, pool!.protocol, pool!.model], [p.id, V4, 'Raydium AMM v4', 'constant-product']);
  assert.deepEqual([pool!.token.mint, pool!.token.vault, pool!.token.raw, pool!.token.amount, pool!.token.decimals], [r.KT, p.va, '500000000', '500', 6]);
  assert.deepEqual([pool!.counter.mint, pool!.counter.vault, pool!.counter.raw, pool!.counter.amount, pool!.counter.kind], [r.WS, p.vb, '2000000000', '2', 'wrapped-sol']);
  assert.equal(pool!.vaultAuthority, p.authority);
  assert.equal(Number(pool!.price.fromReserves), 0.004); // 2 SOL / 500 tokens, com os decimais de cada mint
  assert.deepEqual(pool!.price.external, [{ source: 'fonte-a', value: '0.004' }]);
  assert.equal(pool!.price.divergencePct, 0);
  assert.deepEqual(pool!.liquidityUsd, [{ source: 'fonte-a', value: '1234.5' }]); // dólar: só com a fonte ao lado
  assert.equal(pool!.slot, String(r.chain.slot));
  // nenhuma chamada que escreva na rede
  for (const c of r.chain.calls) assert.ok(READ_ONLY.has(c), `chamada inesperada: ${c}`);
});

test('ordem dos mints no par não importa; o lado "token" é sempre o mint consultado', async () => {
  const r = rig();
  const p = r.chain.pool(CPMM, r.WS, r.KT, 3_000_000_000n, 600_000_000n, { header: 72 });
  r.leads.lead(p.id, [r.WS, r.KT], { claimedProgram: CPMM });
  const [pool] = (await r.d.discover(r.KT)).pools;
  assert.deepEqual([pool!.protocol, pool!.token.vault, pool!.counter.vault], ['Raydium CPMM', p.vb, p.va]);
  assert.equal(Number(pool!.price.fromReserves), 0.005);
});

test('programa AMM esperado: recusa conta inexistente, dono que não é AMM e programa diferente do informado', async () => {
  const r = rig();
  const real = r.chain.pool(V4, r.KT, r.WS, 10n, 10n);
  const fakeOwner = r.chain.pool(SYS, r.KT, r.WS, 10n, 10n);          // conta comum se passando por pool
  const platform = r.chain.pool(PLATFORM, r.KT, r.WS, 10n, 10n);      // cofre da plataforma NÃO é pool AMM
  r.leads.lead(addr(), [r.KT, r.WS]);
  r.leads.lead(fakeOwner.id, [r.KT, r.WS]);
  r.leads.lead(platform.id, [r.KT, r.WS]);
  r.leads.lead(real.id, [r.KT, r.WS], { claimedProgram: CPMM });       // fonte diz CPMM, rede diz v4
  const t = await r.d.discover(r.KT);
  assert.equal(t.status, 'POOL_NOT_FOUND');
  assert.deepEqual(t.pools, []);
  assert.deepEqual(t.rejected.map((x) => x.reason), ['pool_account_not_found', 'not_an_amm_program', 'not_an_amm_program', 'program_mismatch']);
  // nome de DEX que não bate com o programa também é recusado
  r.leads.list = []; r.leads.lead(real.id, [r.KT, r.WS], { dex: 'orca' });
  assert.equal((await r.d.discover(r.KT)).rejected[0]!.reason, 'program_mismatch');
  r.leads.list = []; r.leads.lead(real.id, [r.KT, r.WS], { dex: 'raydium', claimedProgram: V4 });
  assert.equal((await r.d.discover(r.KT)).status, 'POOLS_FOUND');
});

test('par e cofres: recusa par sem o token, mints ausentes do estado, cofre de outro mint e fontes que divergem', async () => {
  const r = rig();
  const other = r.chain.mint(6, 1n), usdc = r.chain.mint(6, 10n ** 12n, USDC_MINT);
  const p = r.chain.pool(V4, r.KT, r.WS, 10n, 10n);
  const foreign = r.chain.pool(V4, other, r.WS, 10n, 10n);
  const cases: [() => void, string][] = [
    [() => r.leads.lead(p.id, [other, r.WS]), 'pair_does_not_include_token'],
    [() => r.leads.lead(foreign.id, [r.KT, r.WS]), 'mints_not_in_pool_state'],       // pool de OUTRO token apresentado como deste
    [() => { r.leads.lead(p.id, [r.KT, r.WS]); r.leads.lead(p.id, [r.KT, usdc]); }, 'sources_disagree_on_pair'],
    [() => { r.chain.tokens.get(p.va)!.mint = other; r.leads.lead(p.id, [r.KT, r.WS]); }, 'reserve_accounts_unresolved'],
  ];
  for (const [arrange, reason] of cases) {
    r.leads.list = []; arrange();
    const t = await r.d.discover(r.KT);
    assert.deepEqual([t.status, t.pools.length, t.rejected[0]!.reason], ['POOL_NOT_FOUND', 0, reason]);
  }
  // dois cofres do mesmo mint referenciados pelo estado: ambíguo, não se escolhe um
  const amb = r.chain.pool(V4, r.KT, r.WS, 10n, 10n);
  const extra = r.chain.token(r.KT, amb.authority, 5n);
  r.chain.plain.get(amb.id)!.data = Buffer.concat([r.chain.plain.get(amb.id)!.data.subarray(0, 40 + 32 * 6), pk(extra)]);
  r.leads.list = []; r.leads.lead(amb.id, [r.KT, r.WS]);
  assert.equal((await r.d.discover(r.KT)).rejected[0]!.reason, 'reserve_accounts_unresolved');
});

test('teto de pools por token: lista enorme de uma fonte não vira conferência sem fim', async () => {
  const r = rig();
  for (let i = 0; i < 60; i++) r.leads.lead(addr(), [r.KT, r.WS]);
  const t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.rejected.length], ['POOL_NOT_FOUND', 25]);
  assert.equal(r.chain.calls.filter((c) => c === 'getAccountInfo').length, 26); // o mint + 25 indicações
});

test('pool de liquidez concentrada: reservas são lidas, mas o preço NÃO é calculado pela razão dos cofres', async () => {
  const r = rig();
  const p = r.chain.pool(CLMM, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  r.leads.lead(p.id, [r.KT, r.WS], { external: { priceCounterPerToken: '0.0031', priceUsd: null, liquidityUsd: null, volume24hUsd: null } });
  const [pool] = (await r.d.discover(r.KT)).pools;
  assert.deepEqual([pool!.model, pool!.price.fromReserves, pool!.price.divergencePct], ['concentrated', null, null]);
  assert.deepEqual(pool!.price.external, [{ source: 'fonte-a', value: '0.0031' }]);
});

// ───────────── POOL_NOT_FOUND × indisponível ─────────────
test('POOL_NOT_FOUND só quando todas as fontes responderam; falha de fonte ou de rede é UNAVAILABLE', async () => {
  const a = new Leads('a'), b = new Leads('b');
  const r = rig({ sources: [a, b] });
  let t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.stale, t.sources.map((s) => s.state)], ['POOL_NOT_FOUND', false, ['no_data', 'no_data']]);
  b.fail = true;
  t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.stale, t.sources.map((s) => s.state)], ['UNAVAILABLE', true, ['no_data', 'error']]);
  b.fail = false; r.chain.down = true;
  t = await r.d.discover(r.KT);
  assert.equal(t.status, 'UNAVAILABLE');
  // sem nenhuma fonte ligada não se afirma que não existe pool
  const none = rig({ sources: [] });
  assert.equal((await none.d.discover(none.KT)).status, 'UNAVAILABLE');
});

test('pool conhecido continua sendo lido da rede quando a fonte some; indisponibilidade mantém o dado anterior como desatualizado', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  r.leads.lead(p.id, [r.KT, r.WS]);
  await r.d.discover(r.KT);
  r.leads.list = []; r.chain.tokens.get(p.va)!.amount = 400_000_000n;
  let t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.pools[0]!.token.raw, t.pools[0]!.sources], ['POOLS_FOUND', '400000000', ['fonte-a']]);
  r.leads.fail = true; // a fonte cai, mas a rede responde: o pool conhecido é conferido e segue válido
  t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.pools[0]!.stale], ['POOLS_FOUND', false]);
  r.chain.down = true;
  t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.stale, t.pools.length, t.pools[0]!.stale, t.pools[0]!.token.raw], ['UNAVAILABLE', true, 1, true, '400000000']);
  r.chain.down = false; r.leads.fail = false;
  // o pool deixa de existir na rede (conta fechada): sai da lista
  r.chain.plain.delete(p.id);
  t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.pools.length, t.rejected[0]!.reason], ['POOL_NOT_FOUND', 0, 'pool_account_not_found']);
});

test('endereço que não é mint é recusado; mint não acompanhado não dispara consulta', async () => {
  const r = rig();
  const w = r.chain.wallet();
  await rejects(r.d.discover(w), 'not_found');
  await rejects(r.d.ensure(addr()), 'not_found', /not tracked/);
  await rejects(r.d.ensure('não-é-endereço'), 'invalid_address');
  assert.throws(() => new PoolDiscovery({ rpc: null as never, sources: [], extraMints: ['x'] }), /not a Solana address/);
});

// ───────────── liquidez × cofre × carteiras × supply ─────────────
test('ativos: liquidez do pool, cofre da plataforma, carteiras e supply são separados e cada conta conta uma vez', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 300_000_000n, 2_000_000_000n);
  const p2 = r.chain.pool(CPMM, r.KT, r.WS, 50_000_000n, 1_000_000_000n);
  const cofrePda = addr(); r.chain.plain.set(cofrePda, { owner: PLATFORM, data: Buffer.alloc(8) });
  r.chain.token(r.KT, cofrePda, 400_000_000n);                 // depósito no cofre: NÃO é liquidez de negociação
  r.chain.token(r.KT, r.chain.wallet(), 200_000_000n);
  r.chain.token(r.KT, r.chain.wallet(), 30_000_000n);
  const otherPda = addr(); r.chain.plain.set(otherPda, { owner: addr(), data: Buffer.alloc(8) });
  r.chain.token(r.KT, otherPda, 15_000_000n);
  r.chain.token(r.KT, addr(), 5_000_000n);                     // dono sem conta na rede
  r.leads.lead(p.id, [r.KT, r.WS]); r.leads.lead(p2.id, [r.KT, r.WS]);
  for (const largest of [true, false]) { // com e sem getTokenLargestAccounts (RPC público costuma negar)
    r.chain.largest = largest;
    const b = (await r.d.discover(r.KT)).breakdown!;
    assert.deepEqual([b.supply, b.ammPools, b.platformVaults, b.wallets, b.otherPrograms, b.unknownOwners, b.notExamined], ['1000000000', '350000000', '400000000', '230000000', '15000000', '5000000', '0']);
    assert.equal(b.holdersSource, largest ? 'largest-accounts' : 'program-accounts');
    assert.equal([b.ammPools, b.platformVaults, b.wallets, b.otherPrograms, b.unknownOwners, b.notExamined].reduce((s, x) => s + BigInt(x), 0n), BigInt(b.supply));
    assert.equal(new Set(b.accounts.map((a) => a.account)).size, b.accounts.length);
    assert.deepEqual(b.accounts.filter((a) => a.category === 'amm_pool').map((a) => a.pool).sort(), [p.id, p2.id].sort());
    assert.equal(b.accounts.find((a) => a.owner === cofrePda)!.category, 'platform_vault');
  }
  // token sem pool: o cofre aparece como cofre e a liquidez de pool é zero
  r.leads.list = []; r.chain.plain.delete(p.id); r.chain.plain.delete(p2.id);
  const t = await r.d.discover(r.KT);
  assert.deepEqual([t.status, t.breakdown!.ammPools, t.breakdown!.platformVaults], ['POOL_NOT_FOUND', '0', '400000000']);
});

// ───────────── compras, vendas, liquidez e preço ─────────────
test('operações: compra, venda, depósito e retirada do pool, com preço e reservas; repetir não duplica', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  r.leads.lead(p.id, [r.KT, r.WS]);
  const ana = r.chain.wallet(), anaT = r.chain.token(r.KT, ana, 100_000_000n), anaS = r.chain.token(r.WS, ana, 5_000_000_000n);
  const buy = r.chain.tx(V4, ana, [p.id], [[anaS, -100_000_000n], [p.vb, 100_000_000n], [p.va, -20_000_000n], [anaT, 20_000_000n]]);   // paga 0,1 SOL, recebe 20 tokens
  r.chain.tx(V4, ana, [p.id], [[anaT, -1n], [p.va, 1n]], { err: { InstructionError: [0, 'Custom'] } });                             // falhou: não conta
  const sell = r.chain.tx(V4, ana, [p.id], [[anaT, -10_000_000n], [p.va, 10_000_000n], [p.vb, -40_000_000n], [anaS, 40_000_000n]]);  // vende 10 tokens por 0,04 SOL
  const add = r.chain.tx(V4, ana, [p.id], [[anaT, -49_000_000n], [p.va, 49_000_000n], [anaS, -206_000_000n], [p.vb, 206_000_000n]]);
  const rem = r.chain.tx(V4, ana, [p.id], [[p.va, -5_000_000n], [anaT, 5_000_000n], [p.vb, -20_000_000n], [anaS, 20_000_000n]]);
  let pool = (await r.d.discover(r.KT)).pools[0]!;
  assert.deepEqual(pool.operations.map((o) => [o.signature, o.kind, o.tokenRaw, o.counterRaw]), [[buy, 'buy', '20000000', '100000000'], [sell, 'sell', '10000000', '40000000'], [add, 'add_liquidity', '49000000', '206000000'], [rem, 'remove_liquidity', '5000000', '20000000']]);
  assert.deepEqual(pool.operations.map((o) => (o.price === null ? null : Number(o.price))), [0.005, 0.004, null, null]);
  assert.deepEqual([pool.operations[0]!.actor, pool.operations[0]!.tokenReserveAfter, pool.operations[0]!.counterReserveAfter], [ana, '480000000', '2100000000']);
  assert.deepEqual(priceChanges(pool).map((c) => [c.kind, Number(c.price), c.changePct]), [['sell', 0.004, -20], ['buy', 0.005, null]]);
  assert.equal(pool.lastSignature, rem);
  // de novo, sem nada novo: mesmas operações, mesmo histórico de reservas
  const before = JSON.stringify([pool.operations, pool.history]);
  pool = (await r.d.discover(r.KT)).pools[0]!;
  assert.equal(JSON.stringify([pool.operations, pool.history]), before);
  // nova compra: só ela é lida; o histórico de reservas ganha um ponto com o novo preço
  r.chain.calls.length = 0;
  r.chain.tx(V4, ana, [p.id], [[anaS, -50_000_000n], [p.vb, 50_000_000n], [p.va, -9_000_000n], [anaT, 9_000_000n]]);
  pool = (await r.d.discover(r.KT)).pools[0]!;
  assert.equal(r.chain.calls.filter((c) => c === 'getTransaction').length, 1);
  assert.equal(pool.operations.length, 5);
  assert.equal(pool.history.length, 2);
  assert.deepEqual([pool.history[1]!.tokenRaw, pool.history[1]!.counterRaw], [pool.token.raw, pool.counter.raw]);
  assert.notEqual(pool.history[0]!.price, pool.history[1]!.price);
});

test('movimento em outro pool do mesmo token não é atribuído a este pool', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n), q = r.chain.pool(CPMM, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  r.leads.lead(p.id, [r.KT, r.WS]); r.leads.lead(q.id, [r.KT, r.WS]);
  const ana = r.chain.wallet(), anaT = r.chain.token(r.KT, ana, 0n), anaS = r.chain.token(r.WS, ana, 5_000_000_000n);
  // a transação cita os dois pools nas contas, mas só mexe nos cofres de q
  r.chain.tx(CPMM, ana, [p.id, q.id], [[anaS, -100_000_000n], [q.vb, 100_000_000n], [q.va, -20_000_000n], [anaT, 20_000_000n]]);
  const t = await r.d.discover(r.KT);
  assert.deepEqual(t.pools.map((x) => [x.poolId, x.operations.length]).sort(), [[p.id, 0], [q.id, 1]].sort());
});

// ───────────── relação com o mint oficial ─────────────
test('mint oficial: o pool é associado ao token registrado no Ident e leva o status de identidade', async () => {
  const chainMint = addr();
  const r = rig({ identity: [{ assetId: `solana:${chainMint}`, network: 'solana', mintAddress: chainMint, status: 'VERIFIED_BY_KIRYAT' }, { assetId: 'solana-devnet:x', network: 'solana-devnet', mintAddress: addr(), status: 'IDENTIFIED' }] });
  r.chain.mint(6, 1000n, chainMint);
  const reg = r.chain.mint(6, 1000n);
  r.identity.push({ assetId: `solana:${reg}`, network: 'solana', mintAddress: reg, status: 'IDENTIFIED' });
  assert.deepEqual(r.d.tracked().sort(), [r.KT, chainMint, reg].sort()); // registrados na rede solana + lista do operador; devnet fica de fora
  const p = r.chain.pool(V4, chainMint, reg, 10n, 10n);
  r.leads.lead(p.id, [chainMint, reg]);
  const t = await r.d.ensure(chainMint);
  assert.deepEqual([t.official, t.identityStatus, t.pools[0]!.counter.kind], [true, 'VERIFIED_BY_KIRYAT', 'registered']);
  assert.deepEqual([r.d.pool(p.id)!.token.mint, r.d.pool(addr())], [chainMint, null]);
  // token suspenso no Ident deixa de ser apresentado como oficial
  r.identity[0]!.status = 'SUSPENDED'; r.clock.advance(200_000);
  const again = await r.d.ensure(chainMint);
  assert.deepEqual([again.official, again.identityStatus], [false, 'SUSPENDED']);
});

test('ensure reaproveita consulta recente; estado em arquivo sobrevive a reinício', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiryat-pools-'));
  try {
    const file = join(dir, 'pools', 'pools.json');
    const r = rig({ store: new FilePoolStore(file) });
    const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
    r.leads.lead(p.id, [r.KT, r.WS]);
    await r.d.ensure(r.KT);
    const n = r.chain.calls.length;
    await r.d.ensure(r.KT);
    assert.equal(r.chain.calls.length, n);
    r.clock.advance(121_000);
    await r.d.ensure(r.KT);
    assert.ok(r.chain.calls.length > n);
    const again = new FilePoolStore(file).load()!;
    assert.equal(again.tokens[r.KT]!.pools[0]!.poolId, p.id);
    assert.equal(new FilePoolStore(join(dir, 'nao-existe.json')).load(), null);
    assert.equal(new MemoryPoolStore().load(), null);
    const run = await r.d.syncAll();
    assert.deepEqual([run.tokens, run.found, run.notFound, run.unavailable], [1, 1, 0, 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ───────────── fontes externas (formato real das respostas) ─────────────
const http = (table: (r: Req) => Reply) => new FakeTransport(table);
test('Raydium: lê os pools do mint, com programa e preço no sentido "outro ativo por token"', async () => {
  const M = addr(), P1 = addr(), P2 = addr();
  const tx = http((r) => (r.path === '/pools/info/mint' && r.url.searchParams.get('mint1') === M ? { json: { success: true, data: { count: 2, data: [
    { type: 'Standard', programId: V4, id: P1, mintA: { address: M, decimals: 9 }, mintB: { address: WSOL_MINT, decimals: 9 }, price: 0.000006, tvl: 1155.66, day: { volume: 12.5 } },
    { type: 'Standard', programId: CPMM, id: P2, mintA: { address: WSOL_MINT, decimals: 9 }, mintB: { address: M, decimals: 9 }, price: 125000, tvl: 1.24, day: { volume: 0 } },
    { type: 'Standard', programId: V4, id: addr(), mintA: { address: addr(), decimals: 9 }, mintB: { address: WSOL_MINT, decimals: 9 }, price: 1, tvl: 1, day: {} },
  ] } } } : undefined));
  const list = await new RaydiumPoolSource({ transport: tx }).find(M);
  assert.deepEqual(list.map((c) => [c.poolId, c.claimedProgram, c.dex, c.mints]), [[P1, V4, 'raydium', [M, WSOL_MINT]], [P2, CPMM, 'raydium', [WSOL_MINT, M]]]);
  assert.deepEqual([list[0]!.external.priceCounterPerToken, list[1]!.external.priceCounterPerToken, list[0]!.external.liquidityUsd, list[0]!.external.volume24hUsd], ['0.000006', '0.000008', '1155.66', '12.5']);
  assert.equal(tx.calls[0]!.method, 'GET');
  // resposta fora do formato é erro da fonte (nunca "sem pool")
  await rejects(new RaydiumPoolSource({ transport: http(() => ({ json: { success: false } })) }).find(M), 'upstream_error');
  await rejects(new RaydiumPoolSource({ transport: http(() => ({ json: { success: true, data: { data: [{ id: 'x' }] } } })) }).find(M), 'upstream_error');
  await rejects(new RaydiumPoolSource({ transport: http(() => ({ status: 429, json: {} })) }).find(M), 'rate_limited');
  assert.deepEqual(await new RaydiumPoolSource({ transport: http(() => ({ json: { success: true, data: { count: 0, data: [] } } })) }).find(M), []);
});

test('DexScreener: lê pares da Solana; lista vazia é "sem dado", não erro', async () => {
  const M = addr(), P = addr();
  const src = new DexScreenerPoolSource({ transport: http((r) => (r.path === `/token-pairs/v1/solana/${M}` ? { json: [
    { chainId: 'solana', dexId: 'orca', pairAddress: P, baseToken: { address: M }, quoteToken: { address: USDC_MINT }, priceNative: '0.25', priceUsd: '0.2501', liquidity: { usd: 9000 }, volume: { h24: 77 } },
    { chainId: 'ethereum', dexId: 'uniswap', pairAddress: '0xabc', baseToken: { address: M }, quoteToken: { address: USDC_MINT } },
  ] } : { json: [] })) });
  const [c, ...rest] = await src.find(M);
  assert.equal(rest.length, 0);
  assert.deepEqual([c!.poolId, c!.dex, c!.claimedProgram, c!.external], [P, 'orca', null, { priceCounterPerToken: '0.25', priceUsd: '0.2501', liquidityUsd: '9000', volume24hUsd: '77' }]);
  assert.deepEqual(await src.find(addr()), []);
  await rejects(new DexScreenerPoolSource({ transport: http(() => ({ json: { pairs: null } })) }).find(M), 'upstream_error');
});

test('Jupiter: pools da rota; "token não negociável" é resposta vazia; erro do serviço é erro', async () => {
  const M = addr(), P = addr(), MID = addr();
  const routed = new JupiterRouteSource({ transport: http((r) => (r.url.searchParams.get('inputMint') === USDC_MINT
    ? { json: { routePlan: [{ swapInfo: { ammKey: MID, label: 'Whirlpool', inputMint: USDC_MINT, outputMint: WSOL_MINT } }, { swapInfo: { ammKey: P, label: 'Raydium CP', inputMint: WSOL_MINT, outputMint: M } }] } }
    : { json: { routePlan: [{ swapInfo: { ammKey: P, label: 'Raydium CP', inputMint: WSOL_MINT, outputMint: M } }] } })) });
  const list = await routed.find(M);
  assert.deepEqual(list.map((c) => [c.poolId, c.dex, c.mints]), [[P, 'Raydium CP', [WSOL_MINT, M]]]); // a perna intermediária não é pool deste token
  const tx = http(() => ({ status: 400, json: { error: 'The token is not tradable', errorCode: 'TOKEN_NOT_TRADABLE' } }));
  assert.deepEqual(await new JupiterRouteSource({ transport: tx }).find(M), []);
  assert.ok(tx.calls.every((c) => c.method === 'GET' && c.path.endsWith('/quote'))); // só cotação: nada é executado
  await rejects(new JupiterRouteSource({ transport: http(() => ({ status: 400, json: { errorCode: 'OUTRO' } })) }).find(M), 'upstream_error');
  await rejects(new JupiterRouteSource({ transport: http(() => ({ status: 502, json: {} })) }).find(M), 'upstream_unavailable');
});

test('invert: 1/x sem ponto flutuante', () => {
  assert.deepEqual([invert('4'), invert('125000'), invert('0'), invert(null)], ['0.25', '0.000008', null, null]);
});

// ───────────── API ─────────────
test('API: /pools, /pools/tokens/{mint}, /pools/{poolId}; POOL_NOT_FOUND e módulo desligado', async () => {
  const r = rig();
  const p = r.chain.pool(V4, r.KT, r.WS, 500_000_000n, 2_000_000_000n);
  r.leads.lead(p.id, [r.KT, r.WS], { external: { priceCounterPerToken: null, priceUsd: null, liquidityUsd: '900', volume24hUsd: null } });
  const cofre = addr(); r.chain.plain.set(cofre, { owner: PLATFORM, data: Buffer.alloc(8) }); r.chain.token(r.KT, cofre, 500_000_000n);
  const service = new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } });
  const app = new ScanApp({ service, pools: new PoolsView(r.d) });
  const get = async (url: string) => { const x = await app.handle({ method: 'GET', url, headers: {}, ip: '9.9.9.9' }); return { status: x.status, json: JSON.parse(x.body) }; };
  const tok = await get(`/api/v1/pools/tokens/${r.KT}`);
  assert.equal(tok.status, 200);
  const d = tok.json.data;
  assert.deepEqual([d.status, d.pools.length, d.pools[0].poolId, d.pools[0].programId, d.pools[0].reserves.origin, d.pools[0].validation.finality], ['POOLS_FOUND', 1, p.id, V4, 'onchain', 'finalized']);
  assert.deepEqual([d.assets.poolLiquidity.amount, d.assets.platformVaultReserves.amount, d.assets.totalSupply.amount], ['500', '500', '1000']);
  assert.match(d.notice, /NÃO é liquidez de negociação/);
  const one = await get(`/api/v1/pools/${p.id}`);
  assert.deepEqual([one.status, one.json.data.token.mint, one.json.data.liquidityUsd], [200, r.KT, [{ source: 'fonte-a', value: '900' }]]);
  const missing = await get(`/api/v1/pools/${addr()}`);
  assert.equal(missing.status, 404); assert.match(missing.json.error.message, /POOL_NOT_FOUND/);
  assert.equal((await get('/api/v1/pools/xx')).status, 400);
  assert.equal((await get(`/api/v1/pools/tokens/${addr()}`)).status, 404); // mint não acompanhado: nada é consultado lá fora
  const all = await get('/api/v1/pools');
  assert.deepEqual([all.json.data.items.length, all.json.data.items[0].pools[0].poolId, all.json.data.sync.sources], [1, p.id, ['fonte-a']]);
  assert.equal((await get('/api/v1/pools/sync')).json.data.tracked, 1);
  // só GET
  const post = await app.handle({ method: 'POST', url: `/api/v1/pools/tokens/${r.KT}`, headers: {}, ip: '9.9.9.9' });
  assert.ok(post.status === 405 || post.status === 404);
  const off = new ScanApp({ service });
  const x = await off.handle({ method: 'GET', url: '/api/v1/pools', headers: {}, ip: '9.9.9.9' });
  assert.equal(JSON.parse(x.body).error.code, 'not_configured');
});
