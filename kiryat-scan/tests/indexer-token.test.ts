import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTransport, type Req, type Reply } from './helpers.ts';
import { TestClock, makeRig, drain, splTx, MINT as FX_MINT, ALICE, BOB } from './indexer-fixture.ts';
import { stub } from './scan-fixture.ts';
import { FileIndexStore, MemoryIndexStore, RpcManager, SolanaSource, TokenFollower, TokenIndexQuery, ratio, DEFAULT_SCOPE, type IndexStore, type SourceBlock } from '../src/indexer/index.ts';
import { ScanApp, ScanService } from '../src/scan/index.ts';

// ───────────── cadeia simulada: um livro-razão que produz transações no formato real do RPC ─────────────
const A = (name: string): string => name.padEnd(44, '1');
const SYS = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'; // AMM do catálogo
const AMMX = A('AmmDesconhecido'); // programa fora do catálogo
const KMINT = A('KMint'), USD = A('UsdMint'), LP = A('LpMint');
const ANA = A('Ana'), BETO = A('Beto'), CARO = A('Caro'), PAUTH = A('PoAuth');
const ATA_ANA = A('AtaAna'), ATA_BETO = A('AtaBeto'), ATA_CARO = A('AtaCaro'), USD_ANA = A('UsdAna'), USD_BETO = A('UsdBeto'), LP_ANA = A('LpAna');
const V_TOK = A('VauTok'), V_USD = A('VauUsd');

interface Acct { mint: string; owner: string; amount: bigint }
interface LTx { sig: string; slot: number; index: number; raw: any; keys: string[]; supply: Map<string, bigint> }

class Builder {
  ixs: any[] = [];
  inner: any[] = [];
  keys: string[] = [];
  touched = new Set<string>();
  supply = new Map<string, bigint>();
  private readonly l: Ledger;
  private viaProgram = false;
  constructor(l: Ledger) { this.l = l; }
  private key(...k: string[]): void { for (const x of k) if (!this.keys.includes(x)) this.keys.push(x); }
  private push(parsed: { type: string; info: Record<string, unknown> }): void {
    const ix = { program: 'spl-token', programId: TOKEN, parsed };
    if (this.viaProgram) this.inner.push(ix); else this.ixs.push(ix);
    this.key(TOKEN);
  }
  private acct(a: string): Acct { const x = this.l.accts.get(a); if (!x) throw new Error('conta inexistente: ' + a); this.touched.add(a); this.key(a); return x; }
  /** A partir daqui as instruções de token são internas a `program`. */
  invoke(program: string): this { this.ixs.push({ programId: program, accounts: [], data: '3Bxs' }); this.key(program); this.viaProgram = true; return this; }
  createMint(mint: string, decimals: number, authority: string): this { this.l.mints.set(mint, { decimals }); this.key(mint); this.push({ type: 'initializeMint2', info: { mint, decimals, mintAuthority: authority, freezeAuthority: null } }); return this; }
  open(account: string, mint: string, owner: string): this { this.l.accts.set(account, { mint, owner, amount: 0n }); this.touched.add(account); this.key(account, mint); this.push({ type: 'initializeAccount3', info: { account, mint, owner } }); return this; }
  mintTo(mint: string, account: string, amount: bigint): this { this.acct(account).amount += amount; this.key(mint); this.supply.set(mint, (this.supply.get(mint) ?? 0n) + amount); this.push({ type: 'mintTo', info: { mint, account, amount: String(amount), mintAuthority: 'x' } }); return this; }
  burn(account: string, amount: bigint): this { const a = this.acct(account); a.amount -= amount; this.key(a.mint); this.supply.set(a.mint, (this.supply.get(a.mint) ?? 0n) - amount); this.push({ type: 'burn', info: { account, mint: a.mint, amount: String(amount), authority: a.owner } }); return this; }
  /** Transferência simples: o mint NÃO entra nas contas da transação (como na rede). */
  transfer(src: string, dst: string, amount: bigint): this { const s = this.acct(src); s.amount -= amount; this.acct(dst).amount += amount; this.push({ type: 'transfer', info: { source: src, destination: dst, authority: s.owner, amount: String(amount) } }); return this; }
  close(account: string): this { this.acct(account); this.l.closing.add(account); this.push({ type: 'closeAccount', info: { account, destination: 'x', owner: 'x' } }); return this; }
  setAuthority(mint: string, authorityType: string, authority: string, newAuthority: string | null): this { this.key(mint); this.push({ type: 'setAuthority', info: { mint, authority, authorityType, newAuthority } }); return this; }
}

class Ledger {
  finalized = 0;
  txs: LTx[] = [];
  accts = new Map<string, Acct>();
  mints = new Map<string, { decimals: number }>();
  closing = new Set<string>();
  /** Assinaturas que a listagem omite (simula um nó com histórico incompleto). */
  hidden = new Set<string>();
  /** Transações que o nó lista mas ainda não serve. */
  unavailable = new Set<string>();
  notMint = new Set<string>();
  wrongSize = new Set<string>();
  gpa = true;
  withIndex = true;
  /** Depois de N chamadas, o nó cai (HTTP 500) até `down` voltar a null. */
  down: number | null = null;
  calls: string[] = [];
  private nextIndex = new Map<number, number>();

  tx(sig: string, slot: number, signer: string, build: (b: Builder) => void, o: { err?: unknown; index?: number } = {}): void {
    const before = new Map([...this.accts].map(([k, v]) => [k, { ...v }]));
    const b = new Builder(this);
    b.keys.push(signer);
    build(b);
    if (o.err) { this.accts = before; this.closing.clear(); } // falhou: nada muda
    const keys = [...b.keys, SYS];
    const bal = (m: Map<string, Acct>, skip: Set<string>) => [...b.touched].filter((a) => m.has(a) && !skip.has(a)).map((a) => ({ accountIndex: keys.indexOf(a), mint: m.get(a)!.mint, owner: m.get(a)!.owner, programId: TOKEN, uiTokenAmount: { amount: String(m.get(a)!.amount), decimals: this.mints.get(m.get(a)!.mint)?.decimals ?? 6 } }));
    const post = o.err ? bal(before, new Set()) : bal(this.accts, this.closing);
    for (const a of this.closing) this.accts.delete(a);
    this.closing.clear();
    const index = o.index ?? (this.nextIndex.get(slot) ?? 3);
    this.nextIndex.set(slot, index + 1);
    const raw = {
      slot, blockTime: 1_700_000_000 + slot, transactionIndex: index, version: 0,
      transaction: { signatures: [sig], message: { header: { numRequiredSignatures: 1 }, accountKeys: keys.map((k, i) => ({ pubkey: k, signer: i === 0, writable: true, source: 'transaction' })), instructions: b.ixs } },
      meta: { err: o.err ?? null, fee: 5000, preTokenBalances: bal(before, new Set()), postTokenBalances: post, innerInstructions: b.inner.length ? [{ index: 0, instructions: b.inner }] : [], logMessages: [] },
    };
    this.txs.push({ sig, slot, index, raw, keys, supply: o.err ? new Map() : b.supply });
  }
  private visible(): LTx[] { return this.txs.filter((t) => t.slot <= this.finalized).sort((a, b) => a.slot - b.slot || a.index - b.index); }
  /** Estado das contas de token no slot finalizado (reproduzindo os saldos finais de cada transação). */
  state(): Map<string, { mint: string; owner: string; amount: string }> {
    const m = new Map<string, { mint: string; owner: string; amount: string }>();
    for (const t of this.visible()) {
      const postIdx = new Set<number>(t.raw.meta.postTokenBalances.map((b: any) => b.accountIndex));
      for (const b of t.raw.meta.preTokenBalances) if (!postIdx.has(b.accountIndex)) m.delete(t.keys[b.accountIndex]!);
      for (const b of t.raw.meta.postTokenBalances) m.set(t.keys[b.accountIndex]!, { mint: b.mint, owner: b.owner, amount: b.uiTokenAmount.amount });
    }
    return m;
  }
  supplyOf(mint: string): bigint { return this.visible().reduce((s, t) => s + (t.supply.get(mint) ?? 0n), 0n); }

  handler = (r: Req): Reply => {
    const m = r.body?.method as string, p = r.body.params as any[];
    this.calls.push(m);
    if (this.down !== null && this.calls.length > this.down) return { status: 500, json: {} };
    const ok = (result: unknown): Reply => ({ json: { jsonrpc: '2.0', id: r.body.id, result } });
    const err = (code: number, message: string): Reply => ({ json: { jsonrpc: '2.0', id: r.body.id, error: { code, message } } });
    const parsedAcct = (a: { mint: string; owner: string; amount: string }) => ({ owner: TOKEN, data: { program: 'spl-token', parsed: { type: 'account', info: { mint: a.mint, owner: a.owner, state: 'initialized', tokenAmount: { amount: a.amount, decimals: 6 } } } } });
    if (m === 'getSlot') return ok(this.finalized);
    if (m === 'getAccountInfo') {
      const a = p[0] as string;
      if (this.wrongSize.has(a)) return err(-32602, 'Invalid param: WrongSize');
      if (this.notMint.has(a)) return ok({ context: { slot: this.finalized }, value: { owner: SYS, data: ['', 'base64'] } });
      const created = this.visible().some((t) => [...t.raw.transaction.message.instructions, ...t.raw.meta.innerInstructions.flatMap((g: any) => g.instructions)].some((i: any) => i.parsed?.type === 'initializeMint2' && i.parsed.info.mint === a));
      return ok({ context: { slot: this.finalized }, value: created ? { owner: TOKEN, data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: this.mints.get(a)!.decimals, supply: String(this.supplyOf(a)) } } } } : null });
    }
    if (m === 'getSignaturesForAddress') {
      const [addr, o] = p;
      let list = this.visible().filter((t) => !this.hidden.has(t.sig) && t.keys.includes(addr)).reverse();
      if (o.before) { const i = list.findIndex((t) => t.sig === o.before); list = i < 0 ? [] : list.slice(i + 1); }
      if (o.until) { const i = list.findIndex((t) => t.sig === o.until); if (i >= 0) list = list.slice(0, i); }
      return ok(list.slice(0, o.limit ?? 1000).map((t) => ({ signature: t.sig, slot: t.slot, err: t.raw.meta.err, blockTime: t.raw.blockTime })));
    }
    if (m === 'getTransaction') {
      const t = this.visible().find((x) => x.sig === p[0]);
      if (!t || this.unavailable.has(t.sig)) return ok(null);
      const raw = structuredClone(t.raw);
      if (!this.withIndex) delete raw.transactionIndex;
      return ok(raw);
    }
    if (m === 'getBlock') {
      const inSlot = this.visible().filter((t) => t.slot === p[0]);
      const sigs: string[] = [];
      for (const t of inSlot) sigs[t.index] = t.sig;
      return ok({ blockhash: 'Hash' + p[0], signatures: Array.from(sigs, (s, i) => s ?? `outra${i}`) });
    }
    if (m === 'getTokenSupply') return ok({ context: { slot: this.finalized }, value: { amount: String(this.supplyOf(p[0])), decimals: this.mints.get(p[0])?.decimals ?? 6 } });
    if (m === 'getProgramAccounts') {
      if (!this.gpa) return err(-32010, 'excluded from account secondary indexes; this RPC method unavailable for key');
      const mint = p[1].filters[0].memcmp.bytes;
      return ok({ context: { slot: this.finalized }, value: [...this.state()].filter(([, a]) => a.mint === mint).map(([pubkey, a]) => ({ pubkey, account: parsedAcct(a) })) });
    }
    if (m === 'getMultipleAccounts') { const st = this.state(); return ok({ context: { slot: this.finalized }, value: (p[0] as string[]).map((a) => (st.has(a) ? parsedAcct(st.get(a)!) : null)) }); }
    return err(-32601, 'Method not found');
  };
}

function rig(l: Ledger, o: { store?: IndexStore; mints?: string[]; pageLimit?: number; maxPagesPerCycle?: number; maxTxPerCycle?: number; maxAccountsPerMint?: number } = {}) {
  const clock = new TestClock();
  const rpc = new RpcManager({ endpoints: [{ id: 'a', url: 'https://rpc-a.test' }], transport: new FakeTransport(l.handler), clock, cooldownMs: 1 });
  const store = o.store ?? new MemoryIndexStore();
  const { store: _s, mints, ...rest } = o;
  const follower = new TokenFollower({ rpc, store, clock, mints: mints ?? [KMINT], ...rest });
  return { follower, store, q: new TokenIndexQuery(store), clock, rpc };
}

/** Vida de um token de teste: criação, emissão, transferências (uma sem o mint nas contas), queima, falha, pool, trocas e liquidez. */
function story(l = new Ledger()): Ledger {
  l.mints.set(USD, { decimals: 6 }); l.mints.set(LP, { decimals: 6 });
  for (const [a, mint, owner, amount] of [[USD_ANA, USD, ANA, 5_000_000n], [USD_BETO, USD, BETO, 9_000_000n], [V_USD, USD, PAUTH, 0n], [LP_ANA, LP, ANA, 0n]] as const) l.accts.set(a, { mint, owner, amount });
  l.tx('s01criar', 100, ANA, (b) => b.invoke(A('Fabrica')).createMint(KMINT, 6, ANA).open(ATA_ANA, KMINT, ANA).mintTo(KMINT, ATA_ANA, 1_000_000_000n).setAuthority(KMINT, 'mintTokens', ANA, null));
  l.tx('s02abrir', 110, BETO, (b) => b.open(ATA_BETO, KMINT, BETO));
  l.tx('s03transf', 120, ANA, (b) => b.transfer(ATA_ANA, ATA_BETO, 250_000_000n));
  l.tx('s04abrir', 121, CARO, (b) => b.open(ATA_CARO, KMINT, CARO));
  l.tx('s05simples', 130, BETO, (b) => b.transfer(ATA_BETO, ATA_CARO, 50_000_000n)); // o mint não aparece nas contas desta transação
  l.tx('s06falhou', 131, BETO, (b) => b.transfer(ATA_BETO, ATA_CARO, 999n), { err: { InstructionError: [0, 'Custom'] } });
  l.tx('s07queima', 140, CARO, (b) => b.burn(ATA_CARO, 10_000_000n));
  l.tx('s08pool', 150, ANA, (b) => b.open(V_TOK, KMINT, PAUTH).invoke(CPMM).transfer(ATA_ANA, V_TOK, 400_000_000n).transfer(USD_ANA, V_USD, 4_000_000n).mintTo(LP, LP_ANA, 40_000_000n));
  l.tx('s09compra', 160, BETO, (b) => b.invoke(CPMM).transfer(USD_BETO, V_USD, 1_000_000n).transfer(V_TOK, ATA_BETO, 80_000_000n)); // Beto compra 80 KMINT por 1 USD
  l.tx('s10venda', 170, CARO, (b) => b.invoke(A('Agregador')).invoke(CPMM).transfer(ATA_CARO, V_TOK, 20_000_000n).transfer(V_USD, USD_BETO, 200_000n));
  l.tx('s11retira', 180, ANA, (b) => b.invoke(CPMM).transfer(V_TOK, ATA_ANA, 34_000_000n).transfer(V_USD, USD_ANA, 480_000n).burn(LP_ANA, 4_000_000n));
  l.finalized = 200;
  return l;
}
const dump = (s: IndexStore): string => JSON.stringify(['txs', 'txIdx', 'transfers', 'bal', 'byMint', 'mintEvents', 'swaps', 'liquidity', 'acct', 'tokenSeen', 'hidx', 'pend'].map((c) => [c, s.scan(c)]));

// ───────────── derivação (pura) ─────────────
test('derivação: saldos por conta, criação, autoridade, troca, liquidez — e o que NÃO é troca', () => {
  const l = story();
  l.tx('s12airdrop', 190, ANA, (b) => b.transfer(ATA_ANA, ATA_BETO, 1n).transfer(USD_ANA, USD_BETO, 1n)); // Beto recebe dois tokens por transferência simples
  l.tx('s13desconhecido', 191, BETO, (b) => b.invoke(AMMX).transfer(USD_BETO, V_USD, 100n).transfer(V_TOK, ATA_BETO, 7n));
  l.tx('s14deposito-sem-lp', 192, ANA, (b) => b.invoke(AMMX).transfer(ATA_ANA, V_TOK, 5n).transfer(USD_ANA, V_USD, 5n));
  const src = new SolanaSource(new RpcManager({ endpoints: [{ id: 'a', url: 'https://rpc-a.test' }], transport: new FakeTransport(() => undefined) }));
  const d = src.derive({ height: '1', hash: 'h', parentHeight: null, parentHash: null, time: 1, txCount: l.txs.length, payload: { transactions: l.txs.map((t) => t.raw) }, source: 'a' } satisfies SourceBlock, DEFAULT_SCOPE);
  const created = d.mintEvents!.find((e) => e.kind === 'created')!;
  assert.deepEqual([created.mint, created.decimals, created.mintAuthority, created.by, created.inner], [KMINT, 6, ANA, ANA, 0]);
  const auth = d.mintEvents!.find((e) => e.kind === 'authority')!;
  assert.deepEqual([auth.authorityType, auth.previousAuthority, auth.newAuthority], ['mintTokens', ANA, null]);
  const b3 = d.balances!.filter((b) => b.signature === 's03transf');
  assert.deepEqual(b3.map((b) => [b.account, b.owner, b.pre, b.post]), [[ATA_ANA, ANA, '1000000000', '750000000'], [ATA_BETO, BETO, '0', '250000000']]);
  assert.equal(d.balances!.find((b) => b.signature === 's02abrir')!.opened, true);
  assert.equal(d.balances!.some((b) => b.signature === 's06falhou'), false); // transação que falhou não move saldo
  assert.equal(d.txs.find((t) => t.signature === 's06falhou')!.success, false);
  const buy = d.swaps!.find((s) => s.signature === 's09compra')!;
  assert.deepEqual([buy.trader, buy.venue, buy.program, buy.poolOwner, buy.pool], [BETO, 'Raydium CPMM', CPMM, PAUTH, [V_TOK, V_USD].sort().join('+')]);
  assert.deepEqual([buy.sold.mint, buy.sold.amount, buy.sold.reserveAfter, buy.bought.mint, buy.bought.amount, buy.bought.reserveAfter], [USD, '1000000', '5000000', KMINT, '80000000', '320000000']);
  assert.equal(d.swaps!.find((s) => s.signature === 's10venda')!.venue, 'Raydium CPMM'); // atrás de um agregador, vale o AMM
  const unknown = d.swaps!.find((s) => s.signature === 's13desconhecido')!;
  assert.deepEqual([unknown.venue, unknown.program], [null, AMMX]); // programa fora do catálogo: troca registrada SEM nome de AMM
  const dep = d.liquidity!.find((x) => x.signature === 's08pool')!;
  assert.deepEqual([dep.kind, dep.provider, dep.lpMint, dep.lpAmount, dep.venue], ['deposit', ANA, LP, '40000000', 'Raydium CPMM']);
  const wd = d.liquidity!.find((x) => x.signature === 's11retira')!;
  assert.deepEqual([wd.kind, wd.lpMint, wd.lpAmount, wd.legs.map((g) => g.amount).sort()], ['withdraw', LP, '4000000', ['34000000', '480000']]);
  // sem programa (só transferências) não há troca nem liquidez; programa desconhecido sem token de participação não vira "depósito"
  assert.equal([...d.swaps!, ...d.liquidity!].some((x) => x.signature === 's12airdrop' || x.signature === 's14deposito-sem-lp'), false);
  assert.equal(d.swaps!.length, 3); assert.equal(d.liquidity!.length, 2);
  // determinística
  assert.deepEqual(src.derive({ height: '1', hash: 'h', parentHeight: null, parentHash: null, time: 1, txCount: 0, payload: { transactions: l.txs.map((t) => t.raw) }, source: 'a' }, DEFAULT_SCOPE), d);
  assert.equal(ratio(1n, 3n), '0.333333333333'); assert.equal(ratio(10n, 4n), '2.5'); assert.equal(ratio(1n, 0n), null);
});

test('derivação: saldo de token sem quantidade é dado inconsistente (não vira registro vazio)', () => {
  const src = new SolanaSource(new RpcManager({ endpoints: [{ id: 'a', url: 'https://rpc-a.test' }], transport: new FakeTransport(() => undefined) }));
  const tx: any = splTx('sigX', ALICE, 'Src', 'Dst', BOB, FX_MINT, '5');
  delete tx.meta.postTokenBalances[0].uiTokenAmount.amount;
  assert.throws(() => src.derive({ height: '1', hash: 'h', parentHeight: null, parentHash: null, time: 1, txCount: 1, payload: { transactions: [tx] }, source: 'a' }, DEFAULT_SCOPE), /without amount/);
});

// ───────────── índice por token ─────────────
test('indexa um token desde a criação: transações, transferências, contas, holders, supply, programas, pool e negociações', async () => {
  const l = story();
  const { follower, q, store } = rig(l);
  const s = await follower.settle();
  assert.equal(s.settled, true);
  const sum = q.summary(KMINT) as any;
  assert.deepEqual(sum.counts, { transactions: 11, failedTransactions: 1, transfers: 6, mints: 1, burns: 1, tokenAccounts: 4, holders: 4, trades: 2, liquidityEvents: 2, pools: 1 });
  assert.deepEqual([sum.coverage.finality, sum.coverage.backfillComplete, sum.coverage.historyFromCreation, sum.coverage.firstIndexedSlot, sum.coverage.lastIndexedSlot, sum.coverage.pendingTransactions, sum.coverage.followedAccounts], ['finalized', true, true, '100', '180', 0, 4]);
  assert.deepEqual([sum.creation.signature, sum.creation.height, sum.creation.decimals, sum.creation.mintAuthority], ['s01criar', '100', 6, ANA]);
  assert.equal(sum.authorityChanges.length, 1);
  // a transferência simples (sem o mint nas contas) só é alcançada por seguir as contas de token
  assert.ok(q.transfers(KMINT).items.some((t) => t.signature === 's05simples'));
  assert.equal(q.transactions(KMINT).items.find((t) => t.signature === 's06falhou')!.success, false);
  // saldos = estado real do livro-razão
  const real = l.state();
  for (const a of q.accounts(KMINT, { includeClosed: true }).items) assert.equal(a.balance, real.get(a.account)!.amount, a.account);
  assert.deepEqual(q.holders(KMINT).items.map((h) => [h.owner, h.balance]), [[ANA, '384000000'], [PAUTH, '306000000'], [BETO, '280000000'], [CARO, '20000000']]);
  assert.equal(q.holders(KMINT).items[0]!.sharePct, '38.7878');
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '280000000');
  // supply: emissão − queima, com o acumulado
  const sup = q.supply(KMINT);
  assert.deepEqual([sup.value, sup.origin, sup.historyComplete, sup.totalMinted, sup.totalBurned], ['990000000', 'index', true, '1000000000', '10000000']);
  assert.deepEqual(sup.changes.items.map((c) => [c.kind, c.amount, c.supplyAfter, c.owner]), [['burn', '10000000', '990000000', CARO], ['mint', '1000000000', '1000000000', ANA]]);
  assert.equal(String(l.supplyOf(KMINT)), sup.value);
  // negociações e pool
  const tr = q.trades(KMINT).items;
  assert.deepEqual(tr.map((t) => [t.signature, t.side, t.price, t.priceIn, t.trader]), [['s10venda', 'sell', '0.01', USD, CARO], ['s09compra', 'buy', '0.0125', USD, BETO]]);
  const [pool] = q.pools(KMINT);
  assert.deepEqual([pool!.venue, pool!.swaps, pool!.deposits, pool!.withdrawals, pool!.firstHeight, pool!.lastHeight], ['Raydium CPMM', 2, 1, 1, '150', '180']);
  assert.deepEqual(pool!.reserves.map((r) => [r.vault, r.amount]).sort(), [[V_TOK, '306000000'], [V_USD, real.get(V_USD)!.amount]].sort());
  assert.equal(pool!.category, 'amm'); // programa AMM do catálogo (cofre da plataforma viria como 'platform-vault')
  assert.deepEqual(q.liquidity(KMINT).items.map((x) => x.kind), ['withdraw', 'deposit']);
  const progs = q.programs(KMINT);
  assert.deepEqual(progs.find((p) => p.program === CPMM), { program: CPMM, name: 'Raydium CPMM', kind: 'amm', transactions: 4, firstHeight: '150', lastHeight: '180' });
  assert.deepEqual([progs.find((p) => p.program === A('Fabrica'))!.name, progs.find((p) => p.program === TOKEN)!.kind], [null, 'token']);
  // paginação
  const p1 = q.transfers(KMINT, { limit: 3 }), p2 = q.transfers(KMINT, { limit: 3, cursor: p1.nextCursor! });
  assert.equal(new Set([...p1.items, ...p2.items].map((t) => t.id)).size, 6);
  assert.deepEqual(q.transfers(KMINT, { kind: 'spl-burn' }).items.map((t) => t.signature), ['s07queima']);
  // nenhum registro de bloco: o índice por token não finge ter o bloco inteiro
  assert.equal(store.count('blocks'), 0);
  // repetir não duplica nada
  const before = dump(store);
  for (let i = 0; i < 3; i++) await follower.cycle();
  assert.equal(dump(store), before);
});

test('transação enviada não é transação confirmada: só entra o que está finalizado', async () => {
  const l = story();
  l.finalized = 125; // as transações dos slots 130+ existem, mas ainda não estão finalizadas
  const { follower, q } = rig(l);
  await follower.settle();
  assert.deepEqual(q.transactions(KMINT).items.map((t) => t.signature), ['s04abrir', 's03transf', 's02abrir', 's01criar']);
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '250000000');
  assert.equal(follower.status().finalizedSlot, '125');
  // listada como finalizada, mas o nó ainda não a serve: fica pendente e NADA parcial é gravado
  l.finalized = 135; l.unavailable.add('s05simples');
  const r = await follower.cycle();
  assert.deepEqual([r.waiting, r.pending], [1, 1]);
  assert.equal(q.transactions(KMINT).items.some((t) => t.signature === 's05simples'), false);
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '250000000');
  assert.equal(follower.status().mints[0]!.backfillComplete, false);
  l.unavailable.clear();
  await follower.settle();
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '200000000'); // saldo atualizado
  assert.equal(q.balance(KMINT, ATA_CARO)!.balance, '50000000');
  l.finalized = 200;
  await follower.settle();
  assert.equal(q.balance(KMINT, ATA_CARO)!.balance, '20000000');
  assert.equal(q.transactions(KMINT, { limit: 100 }).items.length, 11);
});

test('mint inválido é rejeitado: endereço que não existe ou que não é um mint não indexa nada', async () => {
  const l = story();
  const fantasma = A('Fantasma'), carteira = A('Carteira'), torto = A('Torto');
  l.notMint.add(carteira); l.wrongSize.add(torto);
  const { follower, q, store } = rig(l, { mints: [fantasma, carteira, torto, KMINT] });
  await follower.settle();
  assert.deepEqual(follower.status().mints.map((m) => [m.mint, m.state, m.backfillComplete]), [[fantasma, 'not_found', false], [carteira, 'not_a_mint', false], [torto, 'invalid_address', false], [KMINT, 'ok', true]]); // um endereço ruim não impede os demais
  assert.equal(store.scan<any>('faddr').filter(([, a]) => a.mint !== KMINT).length, 0);
  assert.equal(store.scan<any>('byMint').filter(([k]) => !k.startsWith(KMINT) && !k.startsWith(USD) && !k.startsWith(LP)).length, 0);
  assert.deepEqual(q.holders(carteira).items, []);
  assert.throws(() => new TokenFollower({ rpc: rig(l).rpc, store: new MemoryIndexStore(), mints: ['não é endereço'] }), /not a Solana address/);
  // um mint que passa a existir depois é adotado
  const l2 = new Ledger();
  l2.finalized = 50;
  const r2 = rig(l2);
  assert.equal(r2.follower.status().mints[0]!.state, 'unchecked'); // antes do primeiro ciclo ninguém afirma nada
  await r2.follower.cycle();
  assert.equal(r2.follower.status().mints[0]!.state, 'not_found');
  story(l2);
  await r2.follower.settle();
  assert.equal(r2.follower.status().mints[0]!.state, 'ok');
  assert.equal(r2.q.transactions(KMINT, { limit: 100 }).items.length, 11);
});

test('recupera após interrupção: queda do RPC e queda no meio da gravação não perdem nem duplicam', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiryat-tok-'));
  try {
    const ref = rig(story());
    await ref.follower.settle();
    const expected = dump(ref.store);

    const l = story();
    let store = new FileIndexStore(join(dir, 'idx'));
    let r = rig(l, { store, pageLimit: 3, maxTxPerCycle: 4 });
    // 1) o nó cai depois de algumas chamadas: o ciclo falha, mas o que já foi gravado fica
    l.down = 5;
    await assert.rejects(r.follower.cycle());
    assert.ok(r.follower.status().lastError);
    l.down = null; l.calls.length = 0;
    await r.follower.cycle();
    // 2) queda de energia no meio de uma gravação: a linha incompleta é descartada ao reabrir
    store.tearNextWriteAt = 25;
    await assert.rejects(r.follower.cycle());
    await store.close().catch(() => undefined);
    store = new FileIndexStore(join(dir, 'idx'));
    assert.ok(store.recoveredTornTailBytes > 0);
    // 3) processo novo, mesmo diretório: continua de onde parou
    r = rig(l, { store, pageLimit: 3, maxTxPerCycle: 4 });
    const s = await r.follower.settle(60);
    assert.equal(s.settled, true);
    assert.equal(dump(store), expected);
    assert.equal(store.count('pend'), 0);
    // 4) reabrir de novo e rodar: nada muda
    await store.close();
    store = new FileIndexStore(join(dir, 'idx'));
    r = rig(l, { store });
    await r.follower.settle();
    assert.equal(dump(store), expected);
    await store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('histórico longo é percorrido em páginas, retomando de onde parou; novidades entram sem reler o passado', async () => {
  const l = story();
  for (let i = 0; i < 9; i++) l.tx(`t${i}`, 185 + i, ANA, (b) => b.transfer(ATA_ANA, ATA_BETO, 1n));
  const { follower, q, store } = rig(l, { pageLimit: 2, maxPagesPerCycle: 1, maxTxPerCycle: 3 });
  const first = await follower.cycle();
  assert.equal(first.pages, 1);
  assert.equal(follower.status().mints[0]!.backfillComplete, false);
  const s = await follower.settle(200);
  assert.equal(s.settled, true);
  assert.equal(q.transactions(KMINT, { limit: 200 }).items.length, 20);
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '280000009');
  // novidade: só as páginas necessárias, e o saldo acompanha
  l.tx('novo', 300, BETO, (b) => b.transfer(ATA_BETO, ATA_CARO, 9n));
  l.finalized = 310;
  const before = store.count('txs');
  l.calls.length = 0;
  await follower.settle(200);
  assert.equal(store.count('txs'), before + 1);
  assert.equal(l.calls.filter((m) => m === 'getTransaction').length, 1); // nada do passado foi relido
  assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '280000000');
});

test('duas transações no mesmo slot: vale a ordem real do bloco, com ou sem o índice vindo do nó', async () => {
  for (const withIndex of [true, false]) {
    const l = story();
    // no slot 190: primeiro Beto envia 30 (índice 2), depois recebe 5 (índice 7). A listagem por conta devolve em qualquer ordem.
    l.tx('z-depois', 190, ANA, (b) => b.transfer(ATA_ANA, ATA_BETO, 5n), { index: 7 });
    l.txs.at(-1)!.raw.meta.preTokenBalances.find((x: any) => x.owner === BETO).uiTokenAmount.amount = '279999970';
    l.txs.at(-1)!.raw.meta.postTokenBalances.find((x: any) => x.owner === BETO).uiTokenAmount.amount = '279999975';
    l.accts.get(ATA_BETO)!.amount = 279_999_975n + 30n;
    l.tx('a-antes', 190, BETO, (b) => b.transfer(ATA_BETO, ATA_CARO, 30n), { index: 2 });
    l.withIndex = withIndex;
    const { follower, q, store } = rig(l, { maxTxPerCycle: 1 }); // força as duas a chegarem em ciclos diferentes
    await follower.settle(100);
    assert.equal(q.balance(KMINT, ATA_BETO)!.balance, '279999975', `withIndex=${withIndex}`);
    assert.deepEqual(store.scan<any>('txs', { prefix: '0000000000000190:' }).map(([, t]) => [t.signature, t.index]).sort(), [['a-antes', 2], ['z-depois', 7]]);
    assert.equal(l.calls.includes('getBlock'), !withIndex);
  }
});

test('reconciliação com a rede: consistente; diferença é detectada e listada; conta desconhecida passa a ser seguida', async () => {
  const l = story();
  const { follower, q } = rig(l);
  const ok = await follower.reconcile(KMINT);
  assert.deepEqual(ok.gaps, []);
  assert.deepEqual([ok.state, ok.accountsSource, ok.accountsChecked, ok.mismatches, ok.missingInIndex, ok.supply, ok.accountsSumMatchesSupply, ok.slot], ['consistent', 'program-accounts', 4, [], [], { chain: '990000000', index: '990000000', match: true }, true, '200']);
  assert.equal((q.summary(KMINT) as any).lastReconciliation.state, 'consistent');
  assert.equal(q.snapshot(KMINT)!.accounts.length, 4);
  // o nó omite uma transação da listagem (histórico incompleto): o índice fica errado e a reconciliação mostra onde
  const l2 = story();
  l2.hidden.add('s05simples');
  const r2 = rig(l2);
  const bad = await r2.follower.reconcile(KMINT);
  assert.equal(bad.state, 'mismatch');
  // os saldos atuais batem (cada movimento traz o saldo absoluto), mas a CONTINUIDADE denuncia o buraco no histórico
  assert.deepEqual([bad.mismatches, bad.supply.match], [[], true]);
  assert.deepEqual(bad.gaps.map((g) => [g.account, g.afterSignature, g.beforeSignature, g.expected, g.found]).sort(), [[ATA_BETO, 's03transf', 's09compra', '250000000', '200000000'], [ATA_CARO, 's04abrir', 's07queima', '0', '50000000']].sort());
  assert.equal(r2.q.transfers(KMINT).items.some((t) => t.signature === 's05simples'), false);
  // o nó passa a listar: as contas com buraco são varridas de novo e o índice volta a bater, sem duplicar o resto
  l2.hidden.clear();
  const healed = await r2.follower.reconcile(KMINT);
  assert.deepEqual([healed.state, healed.gaps], ['consistent', []]);
  assert.ok(r2.q.transfers(KMINT).items.some((t) => t.signature === 's05simples'));
  const full = rig(story()); await full.follower.settle();
  assert.equal(dump(r2.store), dump(full.store));
  // a transação omitida é a ÚLTIMA da conta: aí é o saldo que diverge
  const l2b = story();
  l2b.tx('s30oculta', 190, BETO, (b) => b.transfer(ATA_BETO, ATA_CARO, 7n));
  l2b.hidden.add('s30oculta');
  const r2b = rig(l2b);
  const bad2 = await r2b.follower.reconcile(KMINT);
  assert.equal(bad2.state, 'mismatch');
  assert.deepEqual(bad2.mismatches.map((m) => [m.account, m.index, m.chain]).sort(), [[ATA_BETO, '280000000', '279999993'], [ATA_CARO, '20000000', '20000007']].sort());
  l2b.hidden.clear();
  assert.equal((await r2b.follower.reconcile(KMINT)).state, 'consistent');
  // conta que existe na rede e o índice nunca viu: é listada e passa a ser seguida
  const l3 = story();
  const r3 = rig(l3, { maxAccountsPerMint: 2 }); // limite de contas: Caro e o cofre ficam de fora
  await r3.follower.settle();
  assert.equal(r3.follower.status().mints[0]!.partial, true);
  const rep = await r3.follower.reconcile(KMINT);
  assert.equal(rep.state, 'mismatch');
  assert.ok(rep.missingInIndex.length + rep.mismatches.length > 0);
  // mesmo com histórico parcial, holders usa a leitura direta da rede para as contas que o índice não acompanhou
  const real = l3.state();
  for (const a of r3.q.accounts(KMINT).items.filter((x) => x.origin === 'snapshot')) assert.equal(a.balance, real.get(a.account)!.amount);
  // nó que não lista contas por programa: confere as contas conhecidas, uma a uma
  const l4 = story();
  l4.gpa = false;
  const r4 = rig(l4);
  const part = await r4.follower.reconcile(KMINT);
  assert.deepEqual([part.state, part.accountsSource, part.accountsChecked, part.accountsSumMatchesSupply], ['consistent', 'known-accounts', 4, null]);
  // índice que ainda não alcançou a leitura não é declarado consistente
  const l5 = story();
  l5.unavailable.add('s09compra');
  const r5 = rig(l5);
  const inc = await r5.follower.reconcile(KMINT);
  assert.equal(inc.state, 'incomplete');
  assert.ok(inc.pending > 0);
  await assert.rejects(r5.follower.reconcile(A('Outro')), /not being indexed/);
});

test('conta fechada some dos holders; acompanhamento contínuo e aviso externo só adiantam o ciclo', async () => {
  const l = story();
  l.tx('s20zera', 190, CARO, (b) => b.burn(ATA_CARO, 20_000_000n));
  l.tx('s21fecha', 191, CARO, (b) => b.close(ATA_CARO));
  const { follower, q } = rig(l);
  await follower.settle();
  const caro = q.accounts(KMINT, { includeClosed: true }).items.find((a) => a.account === ATA_CARO)!;
  assert.deepEqual([caro.closed, caro.balance], [true, '0']);
  assert.equal(q.accounts(KMINT).items.some((a) => a.account === ATA_CARO), false);
  assert.equal(q.holders(KMINT).items.some((h) => h.owner === CARO), false);
  assert.equal((await follower.reconcile(KMINT)).state, 'consistent');
  // laço contínuo
  l.tx('s22', 400, ANA, (b) => b.transfer(ATA_ANA, ATA_BETO, 4n));
  l.finalized = 410;
  follower.nudge(); // parado: aviso não faz nada
  assert.equal(q.transactions(KMINT, { limit: 100 }).items.some((t) => t.signature === 's22'), false);
  follower.start(5);
  follower.nudge();
  for (let i = 0; i < 200 && !q.transactions(KMINT, { limit: 100 }).items.some((t) => t.signature === 's22'); i++) await new Promise((r) => setTimeout(r, 5));
  await follower.stop();
  assert.ok(q.transactions(KMINT, { limit: 100 }).items.some((t) => t.signature === 's22'));
});

// ───────────── motor de blocos: os mesmos registros, desfeitos numa reorganização ─────────────
test('motor de blocos grava saldos/índices por mint e os desfaz por inteiro numa reorganização', async () => {
  const r = makeRig({ config: { start: { kind: 'height', height: '100' } } });
  r.chain.fill(100, 170, [], (s) => (s === 130 ? [splTx('sigSpl', ALICE, 'SrcAcct', 'DstAcct', BOB, FX_MINT, '77', 'transferChecked')] : []));
  r.chain.setHeads(170, 120);
  await drain(r.indexer);
  const q = new TokenIndexQuery(r.store);
  assert.deepEqual(q.accountStates(FX_MINT).map((a) => [a.account, a.balance, a.owner]).sort(), [['DstAcct', '77', BOB], ['SrcAcct', '0', ALICE]]);
  assert.equal(q.transfers(FX_MINT).items.length, 1);
  assert.ok(r.store.count('byMint') > 0);
  // fork: o slot 130 é substituído por um bloco sem a transação
  r.chain.reorg(125, 170, () => []);
  await drain(r.indexer);
  assert.equal(r.store.count('bal'), 0);
  assert.equal(r.store.count('byMint'), 0);
  assert.deepEqual(q.accountStates(FX_MINT), []);
  assert.equal(q.transfers(FX_MINT).items.length, 0);
});

// ───────────── API do Scan ─────────────
test('API: rotas do índice por token; mint inválido ou não indexado é recusado; sem índice, not_configured', async () => {
  const l = story();
  const { follower, q } = rig(l, { mints: [KMINT, A('Fantasma')] });
  await follower.settle();
  await follower.reconcile(KMINT);
  const service = new ScanService({ backend: stub().backend, cache: { fastMs: 0, slowMs: 0 } });
  const app = new ScanApp({ service, tokenIndex: { query: q, follower } });
  const get = async (url: string) => { const r = await app.handle({ method: 'GET', url, headers: {}, ip: '9.9.9.9' }); return { status: r.status, json: JSON.parse(r.body) }; };
  const st = await get('/api/v1/index/tokens');
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.data.mints.map((m: any) => [m.state, m.backfillComplete]), [['ok', true], ['not_found', false]]);
  assert.ok(!JSON.stringify(st.json).includes('rpc-a.test')); // o endereço do provedor de RPC não é exposto
  const base = `/api/v1/index/tokens/${KMINT}`;
  assert.equal((await get(base)).json.data.counts.transactions, 11);
  assert.equal((await get(`${base}/holders?limit=2`)).json.data.items.length, 2);
  assert.equal((await get(`${base}/accounts`)).json.data.total, 4);
  assert.equal((await get(`${base}/supply`)).json.data.value, '990000000');
  assert.equal((await get(`${base}/transfers?kind=spl-mint`)).json.data.items.length, 1);
  assert.equal((await get(`${base}/transactions?limit=5`)).json.data.items.length, 5);
  assert.equal((await get(`${base}/trades`)).json.data.items[0].price, '0.01');
  assert.equal((await get(`${base}/pools`)).json.data.items[0].venue, 'Raydium CPMM');
  assert.equal((await get(`${base}/liquidity`)).json.data.items.length, 2);
  assert.ok((await get(`${base}/programs`)).json.data.items.length >= 3);
  const rec = (await get(`${base}/reconciliation`)).json.data;
  assert.deepEqual([rec.items[0].state, rec.lastChainRead.source], ['consistent', 'program-accounts']);
  assert.equal((await get(`${base}/transfers?kind=qualquer`)).status, 400);
  assert.equal((await get('/api/v1/index/tokens/nao-e-endereco')).status, 400);
  assert.equal((await get(`/api/v1/index/tokens/${A('Fantasma')}`)).status, 404); // mint que não existe na rede
  assert.equal((await get(`/api/v1/index/tokens/${A('NaoSeguido')}/holders`)).status, 404);
  const none = new ScanApp({ service });
  const r = await none.handle({ method: 'GET', url: base, headers: {}, ip: '9.9.9.9' });
  assert.equal(r.status, 404);
  assert.equal(JSON.parse(r.body).error.code, 'not_configured');
});
