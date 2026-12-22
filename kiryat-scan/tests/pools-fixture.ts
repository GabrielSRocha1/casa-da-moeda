/** Rede e fontes simuladas para os testes de pools (Fase 09) e do motor de preço (Fase 10). Nenhuma rede real. */
import { generateKeyPairSync } from 'node:crypto';
import { FakeTransport, type Req, type Reply } from './helpers.ts';
import { TestClock } from './indexer-fixture.ts';
import { RpcManager } from '../src/indexer/index.ts';
import { ChainIntelError } from '../src/model/errors.ts';
import { PoolDiscovery, WSOL_MINT, type PoolCandidate, type PoolLeadSource, type PoolStore } from '../src/pools/index.ts';
import { base58Decode, base58Encode } from '../src/util/codecs.ts';

export const SYS = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
export const CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
export const CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
export const PLATFORM = 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn';
export const addr = (): string => base58Encode(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
export const pk = (a: string): Buffer => Buffer.from(base58Decode(a)!);
export const READ_ONLY = new Set(['getAccountInfo', 'getMultipleAccounts', 'getSignaturesForAddress', 'getTransaction', 'getTokenLargestAccounts', 'getProgramAccounts']);

export interface TokenAcct { mint: string; owner: string; amount: bigint }
/** Rede simulada. */
export class Chain {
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
export class Leads implements PoolLeadSource {
  readonly id: string;
  list: PoolCandidate[] = [];
  fail = false;
  constructor(id = 'fonte-a') { this.id = id; }
  async find(): Promise<PoolCandidate[]> { if (this.fail) throw new ChainIntelError('upstream_unavailable', 'fora do ar', { retriable: true }); return this.list; }
  lead(poolId: string, mints: [string, string], o: Partial<PoolCandidate> = {}): void { this.list.push({ poolId, source: this.id, mints, claimedProgram: null, dex: null, external: { priceCounterPerToken: null, priceUsd: null, liquidityUsd: null, volume24hUsd: null }, ...o }); }
}
export function rig(o: { store?: PoolStore; identity?: { assetId: string; network: string; mintAddress: string; status: string }[]; sources?: PoolLeadSource[] } = {}) {
  const chain = new Chain(), clock = new TestClock(), leads = new Leads();
  const KT = chain.mint(6, 1_000_000_000n), WS = chain.mint(9, 10n ** 18n, WSOL_MINT);
  const identity = o.identity ?? [];
  const d = new PoolDiscovery({ rpc: new RpcManager({ endpoints: [{ id: 'a', url: 'https://rpc-a.test' }], transport: new FakeTransport(chain.handler), clock, cooldownMs: 1 }), sources: o.sources ?? [leads], clock, extraMints: [KT], identity: { list: () => identity }, ...(o.store ? { store: o.store } : {}) });
  return { chain, clock, leads, d, KT, WS, identity };
}
