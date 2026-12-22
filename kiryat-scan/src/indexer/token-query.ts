import { ChainIntelError } from '../model/errors.ts';
import type { FollowedAddress, FollowedMint, TokenReconciliation, TokenSnapshot } from './follow.ts';
import { DEFAULT_CATALOG, type ProgramCatalog, type ProgramKind } from './programs.ts';
import type { BalanceRecord, Checkpoint, IndexStore, LiquidityRecord, MintEventRecord, SwapRecord, TransferRecord, TxRecord } from './types.ts';

export interface TokenAccountState {
  account: string;
  owner: string | null;
  balance: string;
  closed: boolean;
  /** index: da última transação indexada que tocou a conta. snapshot: da última leitura direta da rede (conta sem transação indexada). */
  origin: 'index' | 'snapshot';
  height: string;
  signature: string | null;
}
export interface IndexedHolder { owner: string; balance: string; accounts: number; /** Fração do supply, em % com 4 casas; null sem supply conhecido. */ sharePct: string | null }
export interface SupplyChange { height: string; signature: string; kind: 'mint' | 'burn'; amount: string; account: string | null; owner: string | null; /** Supply logo depois; null se o índice não tem a criação do mint. */ supplyAfter: string | null; time: number | null }
export interface TradeRow extends SwapRecord { side: 'buy' | 'sell'; /** Preço de 1 unidade do token no outro token do par (texto decimal); null sem casas decimais conhecidas. */ price: string | null; priceIn: string }
export interface IndexedPool {
  pool: string;
  poolOwner: string;
  program: string;
  venue: string | null;
  /** amm: programa AMM do catálogo. platform-vault: cofre da plataforma (NÃO é liquidez de negociação). unknown-program: programa fora do catálogo. */
  category: 'amm' | 'platform-vault' | 'unknown-program';
  /** Reservas = último saldo indexado de cada cofre. */
  reserves: { vault: string; mint: string; decimals: number | null; amount: string; height: string }[];
  swaps: number;
  deposits: number;
  withdrawals: number;
  firstHeight: string;
  lastHeight: string;
}
export interface ProgramRow { program: string; name: string | null; kind: ProgramKind | null; transactions: number; firstHeight: string; lastHeight: string }
export interface Page<T> { items: T[]; nextCursor: string | null }

const clamp = (n: number | undefined, d: number, max: number): number => Math.min(max, Math.max(1, n ?? d));
/** a/b como texto decimal com até 12 casas, sem ponto flutuante. */
export function ratio(a: bigint, b: bigint): string | null {
  if (b === 0n) return null;
  const S = 10n ** 12n;
  const q = (a * S) / b;
  const int = q / S, frac = String(q % S).padStart(12, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : String(int);
}

/** Consultas sobre a atividade de token gravada no índice (pelo seguidor por token ou pelo motor de blocos). Só leitura. */
export class TokenIndexQuery {
  private readonly store: IndexStore;
  private readonly catalog: ProgramCatalog;
  constructor(store: IndexStore, catalog: ProgramCatalog = DEFAULT_CATALOG) {
    this.store = store;
    this.catalog = catalog;
  }
  private rows<T>(mint: string, kind: 't' | 'e' | 's' | 'l', coll: string): [string, T][] {
    const out: [string, T][] = [];
    for (const [k, pk] of this.store.scan<string>('byMint', { prefix: `${mint}:${kind}:` })) { const v = this.store.get<T>(coll, pk); if (v) out.push([k, v]); }
    return out;
  }
  private page<T>(rows: [string, T][], o: { limit?: number; cursor?: string }): Page<T> {
    const desc = rows.slice().reverse();
    const start = o.cursor === undefined ? 0 : desc.findIndex(([k]) => k < o.cursor!);
    if (o.cursor !== undefined && start < 0) return { items: [], nextCursor: null };
    const n = clamp(o.limit, 25, 200);
    const slice = desc.slice(start, start + n);
    return { items: slice.map(([, v]) => v), nextCursor: start + n < desc.length ? slice.at(-1)![0] : null };
  }

  tokens(): FollowedMint[] { return this.store.scan<FollowedMint>('fmint').map(([, v]) => v); }
  followed(mint: string): FollowedMint | null { return this.store.get<FollowedMint>('fmint', mint) ?? null; }
  snapshot(mint: string): TokenSnapshot | null { return this.store.get<TokenSnapshot>('snap', mint) ?? null; }
  reconciliations(mint: string, limit = 10): TokenReconciliation[] { return this.store.scan<TokenReconciliation>('recon', { prefix: `${mint}:`, reverse: true, limit: clamp(limit, 10, 20) }).map(([, v]) => v); }

  /** Estado atual de cada conta de token do mint. */
  accountStates(mint: string): TokenAccountState[] {
    const m = new Map<string, TokenAccountState>();
    for (const [, r] of this.store.scan<BalanceRecord>('byMint', { prefix: `${mint}:b:` })) m.set(r.account, { account: r.account, owner: r.owner, balance: r.post, closed: r.closed, origin: 'index', height: r.height, signature: r.signature });
    const snap = this.snapshot(mint);
    for (const a of snap?.accounts ?? []) if (!m.has(a.account)) m.set(a.account, { account: a.account, owner: a.owner, balance: a.amount, closed: false, origin: 'snapshot', height: snap!.slot, signature: null });
    return [...m.values()];
  }
  accounts(mint: string, o: { limit?: number; includeClosed?: boolean } = {}): { total: number; items: TokenAccountState[] } {
    const all = this.accountStates(mint).filter((a) => o.includeClosed || !a.closed).sort((x, y) => (BigInt(y.balance) > BigInt(x.balance) ? 1 : BigInt(y.balance) < BigInt(x.balance) ? -1 : x.account.localeCompare(y.account)));
    return { total: all.length, items: all.slice(0, clamp(o.limit, 50, 500)) };
  }
  /** Saldo por DONO (soma das contas de token de cada um), do maior para o menor. Só quem tem saldo. */
  holders(mint: string, o: { limit?: number } = {}): { total: number; supply: string | null; items: IndexedHolder[] } {
    const by = new Map<string, { balance: bigint; accounts: number }>();
    for (const a of this.accountStates(mint)) {
      if (a.closed || a.balance === '0') continue;
      const k = a.owner ?? a.account, cur = by.get(k) ?? { balance: 0n, accounts: 0 };
      by.set(k, { balance: cur.balance + BigInt(a.balance), accounts: cur.accounts + 1 });
    }
    const supply = this.currentSupply(mint).value;
    const sup = supply === null ? 0n : BigInt(supply);
    const items = [...by.entries()].sort((x, y) => (y[1].balance > x[1].balance ? 1 : y[1].balance < x[1].balance ? -1 : x[0].localeCompare(y[0])))
      .map(([owner, v]): IndexedHolder => ({ owner, balance: String(v.balance), accounts: v.accounts, sharePct: sup > 0n ? (Number((v.balance * 1_000_000n) / sup) / 10_000).toFixed(4) : null }));
    return { total: items.length, supply, items: items.slice(0, clamp(o.limit, 50, 500)) };
  }
  balance(mint: string, account: string): TokenAccountState | null {
    const last = this.store.scan<BalanceRecord>('byMint', { prefix: `${mint}:b:${account}:`, reverse: true, limit: 1 })[0]?.[1];
    if (last) return { account, owner: last.owner, balance: last.post, closed: last.closed, origin: 'index', height: last.height, signature: last.signature };
    return this.accountStates(mint).find((a) => a.account === account) ?? null;
  }

  mintEvents(mint: string): MintEventRecord[] { return this.rows<MintEventRecord>(mint, 'e', 'mintEvents').map(([, v]) => v); }
  creation(mint: string): MintEventRecord | null { return this.mintEvents(mint).find((e) => e.kind === 'created') ?? null; }

  /** Emissões e queimas em ordem cronológica, com o supply acumulado quando o índice tem a criação do mint. */
  supplyChanges(mint: string): SupplyChange[] {
    const complete = this.creation(mint) !== null;
    let s = 0n;
    const out: SupplyChange[] = [];
    for (const [, t] of this.rows<TransferRecord>(mint, 't', 'transfers')) {
      if (t.kind !== 'spl-mint' && t.kind !== 'spl-burn') continue;
      s += t.kind === 'spl-mint' ? BigInt(t.amount) : -BigInt(t.amount);
      out.push({ height: t.height, signature: t.signature, kind: t.kind === 'spl-mint' ? 'mint' : 'burn', amount: t.amount, account: t.kind === 'spl-mint' ? t.to : t.from, owner: t.kind === 'spl-mint' ? t.toOwner : t.fromOwner, supplyAfter: complete ? String(s) : null, time: t.time });
    }
    return out;
  }
  /** Supply atual: o derivado do índice (se o histórico começa na criação) ou, na falta, o da última leitura da rede. */
  currentSupply(mint: string): { value: string | null; origin: 'index' | 'snapshot' | null; indexDerived: string | null; chain: { amount: string; slot: string } | null } {
    const ch = this.supplyChanges(mint);
    const indexDerived = this.creation(mint) !== null ? (ch.at(-1)?.supplyAfter ?? '0') : null;
    const snap = this.snapshot(mint);
    const chain = snap ? { amount: snap.supply, slot: snap.supplySlot } : null;
    return { value: indexDerived ?? chain?.amount ?? null, origin: indexDerived !== null ? 'index' : chain ? 'snapshot' : null, indexDerived, chain };
  }
  supply(mint: string, o: { limit?: number; cursor?: string } = {}): ReturnType<TokenIndexQuery['currentSupply']> & { historyComplete: boolean; totalMinted: string; totalBurned: string; changes: Page<SupplyChange> } {
    const ch = this.supplyChanges(mint);
    const sum = (k: SupplyChange['kind']): string => String(ch.filter((c) => c.kind === k).reduce((a, c) => a + BigInt(c.amount), 0n));
    return { ...this.currentSupply(mint), historyComplete: this.creation(mint) !== null, totalMinted: sum('mint'), totalBurned: sum('burn'), changes: this.page(ch.map((c): [string, SupplyChange] => [`${c.height.padStart(16, '0')}:${c.signature}`, c]), o) };
  }

  transfers(mint: string, o: { kind?: TransferRecord['kind']; limit?: number; cursor?: string } = {}): Page<TransferRecord> {
    return this.page(this.rows<TransferRecord>(mint, 't', 'transfers').filter(([, t]) => o.kind === undefined || t.kind === o.kind), o);
  }
  trades(mint: string, o: { limit?: number; cursor?: string } = {}): Page<TradeRow> {
    return this.page(this.rows<SwapRecord>(mint, 's', 'swaps').map(([k, s]): [string, TradeRow] => {
      const side = s.bought.mint === mint ? 'buy' : 'sell';
      const tok = side === 'buy' ? s.bought : s.sold, other = side === 'buy' ? s.sold : s.bought;
      const price = tok.decimals === null || other.decimals === null ? null : ratio(BigInt(other.amount) * 10n ** BigInt(tok.decimals), BigInt(tok.amount) * 10n ** BigInt(other.decimals));
      return [k, { ...s, side, price, priceIn: other.mint }];
    }), o);
  }
  liquidity(mint: string, o: { limit?: number; cursor?: string } = {}): Page<LiquidityRecord> {
    return this.page(this.rows<LiquidityRecord>(mint, 'l', 'liquidity'), o);
  }
  pools(mint: string): IndexedPool[] {
    const m = new Map<string, IndexedPool & { vaults: Map<string, string> }>();
    const touch = (r: { pool: string; poolOwner: string; program: string; venue: string | null; height: string }, legs: { vault: string; mint: string }[]): IndexedPool & { vaults: Map<string, string> } => {
      let p = m.get(r.pool);
      if (!p) { p = { pool: r.pool, poolOwner: r.poolOwner, program: r.program, venue: r.venue, category: this.catalog.isAmm(r.program) ? 'amm' : this.catalog.get(r.program)?.kind === 'platform' ? 'platform-vault' : 'unknown-program', reserves: [], swaps: 0, deposits: 0, withdrawals: 0, firstHeight: r.height, lastHeight: r.height, vaults: new Map() }; m.set(r.pool, p); }
      if (BigInt(r.height) < BigInt(p.firstHeight)) p.firstHeight = r.height;
      if (BigInt(r.height) > BigInt(p.lastHeight)) p.lastHeight = r.height;
      for (const l of legs) p.vaults.set(l.vault, l.mint);
      return p;
    };
    for (const [, s] of this.rows<SwapRecord>(mint, 's', 'swaps')) touch(s, [s.sold, s.bought]).swaps++;
    for (const [, l] of this.rows<LiquidityRecord>(mint, 'l', 'liquidity')) { const p = touch(l, l.legs); if (l.kind === 'deposit') p.deposits++; else p.withdrawals++; }
    return [...m.values()].map(({ vaults, ...p }) => ({
      ...p,
      reserves: [...vaults].map(([vault, vm]) => { const b = this.store.scan<BalanceRecord>('byMint', { prefix: `${vm}:b:${vault}:`, reverse: true, limit: 1 })[0]?.[1]; return { vault, mint: vm, decimals: b?.decimals ?? null, amount: b?.post ?? '0', height: b?.height ?? p.lastHeight }; }),
    })).sort((a, b) => (BigInt(b.lastHeight) > BigInt(a.lastHeight) ? 1 : -1));
  }

  /** Assinaturas de todas as transações indexadas que tocaram o mint. */
  private signatures(mint: string): Set<string> {
    const s = new Set<string>();
    for (const kind of ['x', 't', 'e'] as const) for (const [k] of this.store.scan('byMint', { prefix: `${mint}:${kind}:` })) { const sig = k.split(':')[4]; if (sig) s.add(sig); }
    return s;
  }
  private txsOf(mint: string): TxRecord[] {
    const out: TxRecord[] = [];
    for (const sig of this.signatures(mint)) { const h = this.store.get<string>('txIdx', sig); const tx = h ? this.store.get<TxRecord>('txs', `${h}:${sig}`) : undefined; if (tx) out.push(tx); }
    return out.sort((a, b) => (BigInt(a.height) === BigInt(b.height) ? a.index - b.index : BigInt(a.height) < BigInt(b.height) ? -1 : 1));
  }
  transactions(mint: string, o: { limit?: number; cursor?: string } = {}): Page<TxRecord> {
    return this.page(this.txsOf(mint).map((t): [string, TxRecord] => [`${t.height.padStart(16, '0')}:${String(t.index).padStart(6, '0')}:${t.signature}`, t]), o);
  }
  /** Programas (smart contracts) chamados nas transações do mint, com o nome quando está no catálogo. */
  programs(mint: string): ProgramRow[] {
    const m = new Map<string, ProgramRow>();
    for (const t of this.txsOf(mint)) for (const p of t.programs) {
      const cur = m.get(p), k = this.catalog.get(p);
      if (!cur) m.set(p, { program: p, name: k?.name ?? null, kind: k?.kind ?? null, transactions: 1, firstHeight: t.height, lastHeight: t.height });
      else { cur.transactions++; cur.lastHeight = t.height; }
    }
    return [...m.values()].sort((a, b) => b.transactions - a.transactions || a.program.localeCompare(b.program));
  }

  summary(mint: string): Record<string, unknown> {
    const fm = this.followed(mint);
    if (!fm) throw new ChainIntelError('not_found', 'this mint is not in the token index');
    const cp = this.store.get<Checkpoint>('cp', 'main');
    const addrs = this.store.scan<FollowedAddress>('faddr').map(([, a]) => a).filter((a) => a.mint === mint);
    const pending = this.store.count('pend');
    const txs = this.txsOf(mint), tr = this.rows<TransferRecord>(mint, 't', 'transfers').map(([, t]) => t);
    const count = (k: TransferRecord['kind']): number => tr.filter((t) => t.kind === k).length;
    return {
      mint, state: fm.state, program: fm.program, decimals: fm.decimals,
      coverage: { finality: 'finalized', finalizedSlot: cp?.finalizedCursor ?? null, firstIndexedSlot: txs[0]?.height ?? null, lastIndexedSlot: txs.at(-1)?.height ?? null, pendingTransactions: pending, followedAccounts: addrs.filter((a) => a.role === 'account').length, backfillComplete: fm.state === 'ok' && pending === 0 && addrs.length > 0 && addrs.every((a) => a.done && a.walk === null), partial: fm.partial, historyFromCreation: this.creation(mint) !== null },
      creation: this.creation(mint),
      authorityChanges: this.mintEvents(mint).filter((e) => e.kind === 'authority'),
      supply: this.currentSupply(mint),
      counts: { transactions: txs.length, failedTransactions: txs.filter((t) => !t.success).length, transfers: count('spl-transfer'), mints: count('spl-mint'), burns: count('spl-burn'), tokenAccounts: this.accountStates(mint).length, holders: this.holders(mint, { limit: 1 }).total, trades: this.rows(mint, 's', 'swaps').length, liquidityEvents: this.rows(mint, 'l', 'liquidity').length, pools: this.pools(mint).length },
      lastReconciliation: this.reconciliations(mint, 1)[0] ?? null,
    };
  }
}
