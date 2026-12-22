import { ChainIntelError, isChainError } from '../model/errors.ts';
import { realClock, type Clock } from '../providers/resilience.ts';
import { RpcError } from '../transport/http.ts';
import { asArr, asObj, str } from '../util/json.ts';
import { DEFAULT_CATALOG, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type ProgramCatalog } from './programs.ts';
import { pad, putHeight } from './records.ts';
import type { RpcManager } from './rpc-manager.ts';
import { SolanaSource } from './solana.ts';
import { DEFAULT_SCOPE, emptyBatch, type BalanceRecord, type Checkpoint, type IndexStore, type MintEventRecord, type SourceBlock, type TransferRecord, type TxRecord } from './types.ts';

/** Mesmo limite de versão de transação do leitor de blocos. */
const MAX_TX_VERSION = 1;
const digits = (x: unknown): string | null => { const s = str(x); return s !== null && /^\d+$/.test(s) ? s : null; };
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface FollowedMint {
  mint: string;
  /** ok: mint conferido na rede e sendo seguido. not_found / not_a_mint / invalid_address: recusado (nada é indexado). */
  state: 'ok' | 'not_found' | 'not_a_mint' | 'invalid_address';
  program: string | null;
  decimals: number | null;
  addedAt: string;
  /** O limite de contas seguidas foi atingido: o histórico por conta fica parcial (a reconciliação continua valendo). */
  partial: boolean;
}
export interface FollowedAddress {
  address: string;
  mint: string;
  role: 'mint' | 'account';
  /** Assinatura mais recente já coletada: a próxima varredura para nela. */
  head: string | null;
  /** Varredura em andamento (retomável): `top` vira o novo head quando ela termina. */
  walk: { top: string; before: string } | null;
  /** Já chegou ao início do histórico ao menos uma vez. */
  done: boolean;
  checkedAt: string | null;
  /** Ordem da última conferência (rodízio justo entre as contas). */
  turn?: number;
}
interface Pending { slot: string; signature: string; tries: number }
export interface TokenAccountOnChain { account: string; owner: string | null; amount: string }
export interface TokenSnapshot { mint: string; slot: string; supply: string; supplySlot: string; /** program-accounts: lista completa lida da rede. known-accounts: só as contas que o índice já conhecia. */ source: 'program-accounts' | 'known-accounts'; accounts: TokenAccountOnChain[]; takenAt: string }
export interface TokenReconciliation {
  mint: string;
  at: string;
  /** consistent: o índice bate com a rede. mismatch: há diferença (listada). incomplete: o índice ainda não alcançou o ponto da leitura. */
  state: 'consistent' | 'mismatch' | 'incomplete';
  slot: string;
  accountsSource: TokenSnapshot['source'];
  accountsChecked: number;
  mismatches: { account: string; index: string | null; chain: string | null }[];
  /** Contas que existem na rede e o índice não conhecia (passam a ser seguidas quando `repair`). */
  missingInIndex: string[];
  /**
   * Falhas de continuidade: o saldo "antes" de um movimento não é o saldo "depois" do movimento anterior da mesma conta,
   * ou seja, falta uma transação no meio do histórico. Com `repair`, o histórico da conta é varrido de novo.
   */
  gaps: { account: string; afterSignature: string | null; beforeSignature: string; expected: string; found: string }[];
  supply: { chain: string; index: string | null; match: boolean | null };
  /** Soma dos saldos lidos da rede = supply (só com lista completa e SPL Token). */
  accountsSumMatchesSupply: boolean | null;
  repaired: number;
  pending: number;
}
export interface CycleReport { at: string; finalizedSlot: string; pages: number; discovered: number; processedTxs: number; processedSlots: number; newAccounts: number; waiting: number; pending: number; ms: number }
export interface FollowerStatus {
  network: string;
  finalizedSlot: string | null;
  pending: number;
  /** `unchecked`: o mint está configurado, mas nenhum ciclo rodou ainda para conferi-lo na rede. */
  mints: (Omit<FollowedMint, 'state'> & { state: FollowedMint['state'] | 'unchecked'; accounts: number; backfillComplete: boolean })[];
  lastCycle: CycleReport | null;
  lastError: { at: string; message: string } | null;
  endpoints: ReturnType<RpcManager['health']>;
}
export interface FollowerOptions {
  rpc: RpcManager;
  store: IndexStore;
  network?: string;
  mints: string[];
  clock?: Clock;
  catalog?: ProgramCatalog;
  /** Quantas contas de token seguir por mint (padrão 500). */
  maxAccountsPerMint?: number;
  /** Tamanho da página de assinaturas (padrão 1000, o máximo do RPC). */
  pageLimit?: number;
  maxPagesPerCycle?: number;
  maxTxPerCycle?: number;
  /** Intervalo mínimo entre chamadas ao RPC (respeita o limite do provedor). Padrão 0. */
  minIntervalMs?: number;
}

/**
 * Índice por token: descobre as transações pelas assinaturas do mint e de cada conta de token (getSignaturesForAddress),
 * lê cada uma em `finalized` e grava com o mesmo formato do motor de blocos. Só o que está finalizado entra: não há fork a desfazer.
 *
 * Nada se perde numa interrupção: a lista do que falta processar é gravada junto com o avanço do ponto de leitura, e cada slot é
 * regravado por inteiro (idempotente). Avisos externos (webhook, WebSocket) só adiantam o próximo ciclo (`nudge`): nunca são fonte de dado.
 */
export class TokenFollower {
  readonly network: string;
  readonly store: IndexStore;
  private readonly rpc: RpcManager;
  private readonly source: SolanaSource;
  private readonly clock: Clock;
  private readonly o: Required<Pick<FollowerOptions, 'maxAccountsPerMint' | 'pageLimit' | 'maxPagesPerCycle' | 'maxTxPerCycle' | 'minIntervalMs'>>;
  private nextAt = 0;
  private turn = 0;
  private readonly mints: string[];
  private inFlight: Promise<CycleReport> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private finalized: string | null = null;
  private last: CycleReport | null = null;
  private lastError: { at: string; message: string } | null = null;

  constructor(o: FollowerOptions) {
    for (const m of o.mints) if (!B58.test(m)) throw new ChainIntelError('invalid_address', `not a Solana address: ${m.slice(0, 60)}`);
    this.rpc = o.rpc;
    this.store = o.store;
    this.network = o.network ?? 'solana';
    this.clock = o.clock ?? realClock;
    this.mints = [...new Set(o.mints)];
    this.source = new SolanaSource(o.rpc, this.network, o.catalog ?? DEFAULT_CATALOG);
    this.o = { maxAccountsPerMint: o.maxAccountsPerMint ?? 500, pageLimit: o.pageLimit ?? 1000, maxPagesPerCycle: o.maxPagesPerCycle ?? 60, maxTxPerCycle: o.maxTxPerCycle ?? 200, minIntervalMs: o.minIntervalMs ?? 0 };
  }
  private iso(): string { return new Date(this.clock.now()).toISOString(); }
  /** Chamada ao RPC no ritmo configurado; falha passageira (limite, nó fora) é repetida com espera crescente. */
  private async call<T = unknown>(method: string, params: unknown[]): Promise<{ result: T; endpointId: string }> {
    for (let attempt = 0; ; attempt++) {
      const wait = this.nextAt - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait);
      this.nextAt = this.clock.now() + this.o.minIntervalMs;
      try {
        return await this.rpc.call<T>(method, params);
      } catch (e) {
        if (attempt >= 3 || !(isChainError(e) && e.retriable)) throw e;
        await this.clock.sleep(1000 * 2 ** attempt);
      }
    }
  }

  /** Um ciclo: descobre assinaturas novas e processa o que estiver pendente. Chamadas simultâneas compartilham o mesmo ciclo. */
  cycle(): Promise<CycleReport> {
    this.inFlight ??= this.run().then((r) => { this.last = r; this.lastError = null; return r; }, (e: unknown) => {
      this.lastError = { at: this.iso(), message: (e instanceof Error ? e.message : 'error').slice(0, 300) };
      throw e;
    }).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async ensureMints(): Promise<void> {
    for (const mint of this.mints) {
      const cur = this.store.get<FollowedMint>('fmint', mint);
      if (cur?.state === 'ok') continue;
      let result: unknown;
      let invalid = false;
      try {
        ({ result } = await this.call<any>('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'finalized' }]));
      } catch (e) {
        if (!(e instanceof RpcError) || e.rpcCode !== -32602) throw e;
        invalid = true; // parece um endereço, mas a rede o recusa (não decodifica para 32 bytes)
      }
      const v = asObj(result).value;
      const owner = str(asObj(v).owner), parsed = asObj(asObj(asObj(v).data).parsed);
      const isMint = (owner === TOKEN_PROGRAM || owner === TOKEN_2022_PROGRAM) && str(parsed.type) === 'mint';
      const dec = str(asObj(parsed.info).decimals);
      const rec: FollowedMint = { mint, state: invalid ? 'invalid_address' : v === null || v === undefined ? 'not_found' : isMint ? 'ok' : 'not_a_mint', program: isMint ? owner : null, decimals: isMint && dec !== null ? Number(dec) : null, addedAt: cur?.addedAt ?? this.iso(), partial: false };
      const b = emptyBatch();
      b.puts.push({ c: 'fmint', k: mint, v: rec });
      if (rec.state === 'ok') b.puts.push({ c: 'faddr', k: mint, v: { address: mint, mint, role: 'mint', head: null, walk: null, done: false, checkedAt: null } satisfies FollowedAddress });
      await this.store.commit(b);
    }
  }

  private async run(): Promise<CycleReport> {
    const t0 = this.clock.now();
    await this.ensureMints();
    const fin = digits((await this.call('getSlot', [{ commitment: 'finalized' }])).result);
    if (fin === null) throw new ChainIntelError('data_inconsistent', 'getSlot returned a non-integer', { network: this.network });
    let pages = 0, discovered = 0;
    // 1) descoberta — as contas há mais tempo sem conferência primeiro
    const addrs = this.store.scan<FollowedAddress>('faddr').map(([, a]) => a).sort((x, y) => (x.turn ?? 0) - (y.turn ?? 0));
    this.turn = Math.max(this.turn, ...addrs.map((a) => a.turn ?? 0));
    for (const first of addrs) {
      if (pages >= this.o.maxPagesPerCycle) break;
      let a = first;
      for (;;) {
        if (pages >= this.o.maxPagesPerCycle) break;
        const { result } = await this.call('getSignaturesForAddress', [a.address, { limit: this.o.pageLimit, commitment: 'finalized', ...(a.head ? { until: a.head } : {}), ...(a.walk ? { before: a.walk.before } : {}) }]);
        pages++;
        const list = asArr(result);
        const b = emptyBatch();
        const seen = new Set<string>();
        let lastSig: string | null = null, firstSig: string | null = null;
        for (const s of list) {
          const signature = str(asObj(s).signature), slot = digits(asObj(s).slot);
          if (!signature || slot === null) throw new ChainIntelError('data_inconsistent', 'getSignaturesForAddress returned a malformed entry', { network: this.network });
          firstSig ??= signature;
          lastSig = signature;
          const k = `${pad(slot)}:${signature}`;
          if (seen.has(k) || this.store.get('txIdx', signature) !== undefined || this.store.get('pend', k) !== undefined) continue;
          seen.add(k);
          b.puts.push({ c: 'pend', k, v: { slot, signature, tries: 0 } satisfies Pending });
        }
        discovered += seen.size;
        const top = a.walk?.top ?? firstSig;
        const ended = list.length < this.o.pageLimit;
        a = ended ? { ...a, head: top ?? a.head, walk: null, done: true, checkedAt: this.iso(), turn: ++this.turn } : { ...a, walk: { top: top!, before: lastSig! }, checkedAt: this.iso(), turn: ++this.turn };
        b.puts.push({ c: 'faddr', k: a.address, v: a });
        await this.store.commit(b); // pendências e ponto de leitura na MESMA gravação
        if (ended) break;
      }
    }
    // 2) processamento, slot a slot (o slot inteiro é regravado: repetir não duplica)
    const bySlot = new Map<string, Pending[]>();
    for (const [, p] of this.store.scan<Pending>('pend', { limit: this.o.maxTxPerCycle })) (bySlot.get(p.slot) ?? bySlot.set(p.slot, []).get(p.slot)!).push(p);
    let processedTxs = 0, processedSlots = 0, newAccounts = 0, waiting = 0;
    for (const [slot, pend] of bySlot) {
      const r = await this.processSlot(slot, pend);
      if (r === null) { waiting += pend.length; continue; }
      processedTxs += pend.length; processedSlots++; newAccounts += r;
    }
    // 3) ponto de controle: tudo aqui é finalizado
    const firstTx = this.store.scan<TxRecord>('txs', { limit: 1 })[0]?.[1];
    const cp: Checkpoint = { cursor: fin, finalizedCursor: fin, startHeight: firstTx?.height ?? fin, status: 'running', blockedReason: null, updatedAt: this.iso() };
    const b = emptyBatch();
    b.puts.push({ c: 'cp', k: 'main', v: cp });
    await this.store.commit(b);
    this.finalized = fin;
    return { at: this.iso(), finalizedSlot: fin, pages, discovered, processedTxs, processedSlots, newAccounts, waiting, pending: this.store.count('pend'), ms: this.clock.now() - t0 };
  }

  /** Lê e grava um slot. Devolve quantas contas novas passou a seguir, ou null se alguma transação ainda não está disponível (fica pendente). */
  private async processSlot(slot: string, pend: Pending[]): Promise<number | null> {
    const existing = this.store.scan<TxRecord>('txs', { prefix: `${pad(slot)}:` }).map(([, t]) => t.signature);
    const sigs = [...new Set([...existing, ...pend.map((p) => p.signature)])];
    const txs: any[] = [];
    let endpoint = '';
    for (const signature of sigs) {
      const r = await this.call<any>('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: MAX_TX_VERSION }]);
      endpoint = r.endpointId;
      if (r.result === null || r.result === undefined) {
        // a listagem disse "finalizada", mas este nó ainda não a serve: não grava nada parcial, tenta de novo no próximo ciclo
        const b = emptyBatch();
        for (const p of pend) b.puts.push({ c: 'pend', k: `${pad(p.slot)}:${p.signature}`, v: { ...p, tries: p.tries + 1 } satisfies Pending });
        await this.store.commit(b);
        return null;
      }
      if (digits(asObj(r.result).slot) !== slot) throw new ChainIntelError('data_inconsistent', `transaction ${signature} is in slot ${digits(asObj(r.result).slot)}, not ${slot}`, { network: this.network });
      txs.push(r.result);
    }
    // ordem real dentro do slot
    if (txs.some((t) => digits(t.transactionIndex) === null)) {
      const { result } = await this.call<any>('getBlock', [Number(slot), { transactionDetails: 'signatures', rewards: false, commitment: 'finalized', maxSupportedTransactionVersion: MAX_TX_VERSION }]);
      const order = new Map(asArr(asObj(result).signatures).map((s, i) => [str(s) ?? '', i]));
      for (const t of txs) {
        const i = order.get(str(asArr(asObj(t.transaction).signatures)[0]) ?? '');
        if (i === undefined) throw new ChainIntelError('data_inconsistent', `slot ${slot}: transaction is not in the block's signature list`, { network: this.network });
        t.transactionIndex = i;
      }
    }
    txs.sort((x, y) => Number(digits(x.transactionIndex)) - Number(digits(y.transactionIndex)));
    const bt = digits(txs[0]?.blockTime);
    const sb: SourceBlock = { height: slot, hash: '', parentHeight: null, parentHash: null, time: bt === null ? null : Number(bt), txCount: txs.length, payload: { transactions: txs }, source: endpoint };
    const d = this.source.derive(sb, DEFAULT_SCOPE);
    const b = emptyBatch();
    putHeight(this.store, b, slot, d, null);
    for (const p of pend) b.dels.push({ c: 'pend', k: `${pad(p.slot)}:${p.signature}` });
    // contas de token dos mints seguidos passam a ser seguidas também (é o que torna o histórico completo)
    let added = 0;
    const counts = new Map<string, number>();
    for (const [, a] of this.store.scan<FollowedAddress>('faddr')) counts.set(a.mint, (counts.get(a.mint) ?? 0) + 1);
    const adding = new Set<string>();
    for (const r of d.balances ?? []) {
      const fm = this.store.get<FollowedMint>('fmint', r.mint);
      if (!fm || fm.state !== 'ok' || adding.has(r.account) || this.store.get('faddr', r.account) !== undefined) continue;
      if ((counts.get(r.mint) ?? 0) >= this.o.maxAccountsPerMint + 1) { if (!fm.partial) b.puts.push({ c: 'fmint', k: r.mint, v: { ...fm, partial: true } satisfies FollowedMint }); continue; }
      counts.set(r.mint, (counts.get(r.mint) ?? 0) + 1);
      adding.add(r.account);
      b.puts.push({ c: 'faddr', k: r.account, v: { address: r.account, mint: r.mint, role: 'account', head: null, walk: null, done: false, checkedAt: null } satisfies FollowedAddress });
      added++;
    }
    await this.store.commit(b);
    return added;
  }

  /** Repete ciclos até não haver mais nada a descobrir nem a processar (ou até `maxCycles`). */
  async settle(maxCycles = 20): Promise<{ cycles: number; settled: boolean }> {
    for (let i = 1; i <= maxCycles; i++) {
      const r = await this.cycle();
      const allDone = this.store.scan<FollowedAddress>('faddr').every(([, a]) => a.done && a.walk === null);
      if (r.pending === 0 && r.discovered === 0 && r.newAccounts === 0 && allDone) return { cycles: i, settled: true };
    }
    return { cycles: maxCycles, settled: false };
  }

  /** Saldo de cada conta segundo o índice, considerando só o que aconteceu até `slot`. */
  private indexBalancesAt(mint: string, slot: string): Map<string, string> {
    const out = new Map<string, string>();
    const lim = BigInt(slot);
    for (const [, r] of this.store.scan<BalanceRecord>('byMint', { prefix: `${mint}:b:` })) if (BigInt(r.height) <= lim) out.set(r.account, r.post);
    return out;
  }
  /** Continuidade do histórico de cada conta até `slot`. */
  private gapsAt(mint: string, slot: string, fromCreation: boolean): TokenReconciliation['gaps'] {
    const out: TokenReconciliation['gaps'] = [];
    const lim = BigInt(slot);
    const last = new Map<string, BalanceRecord>();
    for (const [, r] of this.store.scan<BalanceRecord>('byMint', { prefix: `${mint}:b:` })) {
      if (BigInt(r.height) > lim) continue;
      const prev = last.get(r.account);
      // a primeira aparição só precisa começar do zero quando o índice tem a história desde a criação do mint
      const expected = prev ? (prev.closed ? '0' : prev.post) : fromCreation ? '0' : r.pre;
      if (r.pre !== expected) out.push({ account: r.account, afterSignature: prev?.signature ?? null, beforeSignature: r.signature, expected, found: r.pre });
      last.set(r.account, r);
    }
    return out;
  }
  private indexSupplyAt(mint: string, slot: string): string | null {
    const created = this.store.scan<string>('byMint', { prefix: `${mint}:e:` }).some(([, k]) => this.store.get<MintEventRecord>('mintEvents', k)?.kind === 'created');
    if (!created) return null; // sem a criação no índice, o histórico não começa do zero
    let s = 0n;
    const lim = BigInt(slot);
    for (const [, k] of this.store.scan<string>('byMint', { prefix: `${mint}:t:` })) {
      const t = this.store.get<TransferRecord>('transfers', k);
      if (!t || BigInt(t.height) > lim) continue;
      if (t.kind === 'spl-mint') s += BigInt(t.amount);
      else if (t.kind === 'spl-burn') s -= BigInt(t.amount);
    }
    return String(s);
  }

  /**
   * Reconciliação com a rede: lê supply e contas de token em `finalized` e compara com o que o índice diz para o mesmo slot.
   * A leitura da rede é a referência; o índice nunca é "corrigido" com ela — a diferença é registrada e, com `repair`, as contas
   * que faltavam passam a ser seguidas para que o histórico delas seja indexado.
   */
  async reconcile(mint: string, o: { repair?: boolean } = {}): Promise<TokenReconciliation> {
    if (!this.mints.includes(mint)) throw new ChainIntelError('not_found', 'this mint is not being indexed');
    await this.settle();
    const fm = this.store.get<FollowedMint>('fmint', mint);
    if (!fm || fm.state !== 'ok' || fm.program === null) throw new ChainIntelError('not_found', 'this mint is not being indexed');
    const sup = asObj((await this.call<any>('getTokenSupply', [mint, { commitment: 'finalized' }])).result);
    const supply = digits(asObj(sup.value).amount), supplySlot = digits(asObj(sup.context).slot);
    if (supply === null || supplySlot === null) throw new ChainIntelError('data_inconsistent', 'getTokenSupply returned an unexpected shape', { network: this.network });
    let source: TokenSnapshot['source'] = 'program-accounts';
    let slot: string | null = null;
    const chain: TokenAccountOnChain[] = [];
    try {
      const r = asObj((await this.call<any>('getProgramAccounts', [fm.program, { commitment: 'finalized', encoding: 'jsonParsed', withContext: true, filters: [{ memcmp: { offset: 0, bytes: mint } }] }])).result);
      slot = digits(asObj(r.context).slot);
      for (const it of asArr(r.value)) {
        const parsed = asObj(asObj(asObj(asObj(it).account).data).parsed), info = asObj(parsed.info);
        if (str(parsed.type) !== 'account' || str(info.mint) !== mint) continue;
        const account = str(asObj(it).pubkey), amount = digits(asObj(info.tokenAmount).amount);
        if (!account || amount === null) throw new ChainIntelError('data_inconsistent', 'getProgramAccounts returned a malformed token account', { network: this.network });
        chain.push({ account, owner: str(info.owner), amount });
      }
    } catch (e) {
      if (!(e instanceof RpcError) && !(isChainError(e) && e.code !== 'data_inconsistent')) throw e;
      // o nó não lista contas por programa: confere, uma a uma, as contas que o índice conhece
      source = 'known-accounts';
      chain.length = 0;
      const known = this.store.scan<FollowedAddress>('faddr').map(([, a]) => a).filter((a) => a.mint === mint && a.role === 'account').map((a) => a.address);
      for (let i = 0; i < known.length; i += 100) {
        const part = known.slice(i, i + 100);
        const r = asObj((await this.call<any>('getMultipleAccounts', [part, { commitment: 'finalized', encoding: 'jsonParsed' }])).result);
        const s = digits(asObj(r.context).slot);
        if (s !== null && (slot === null || BigInt(s) < BigInt(slot))) slot = s;
        asArr(r.value).forEach((v, j) => {
          const info = asObj(asObj(asObj(asObj(v).data).parsed).info);
          const amount = v === null ? null : digits(asObj(info.tokenAmount).amount);
          if (amount !== null && str(info.mint) === mint) chain.push({ account: part[j]!, owner: str(info.owner), amount });
        });
      }
      slot ??= supplySlot;
    }
    if (slot === null) throw new ChainIntelError('data_inconsistent', 'account listing returned no slot', { network: this.network });
    const settled = await this.settle();
    const pending = this.store.count('pend');
    const reached = this.finalized !== null && BigInt(this.finalized) >= BigInt(slot) && BigInt(this.finalized) >= BigInt(supplySlot);
    const idx = this.indexBalancesAt(mint, slot);
    const chainMap = new Map(chain.map((c) => [c.account, c.amount]));
    const mismatches: TokenReconciliation['mismatches'] = [];
    const missingInIndex: string[] = [];
    for (const c of chain) {
      const i = idx.get(c.account);
      if (i === undefined) missingInIndex.push(c.account);
      else if (i !== c.amount) mismatches.push({ account: c.account, index: i, chain: c.amount });
    }
    // conta que o índice dá com saldo e a rede não tem mais (fechada) — só dá para afirmar com a lista completa
    for (const [account, i] of idx) if (!chainMap.has(account) && i !== '0') mismatches.push({ account, index: i, chain: source === 'program-accounts' ? '0' : null });
    const indexSupply = this.indexSupplyAt(mint, supplySlot);
    const supplyMatch = indexSupply === null ? null : indexSupply === supply;
    const gaps = this.gapsAt(mint, slot, indexSupply !== null);
    let repaired = 0;
    const b = emptyBatch();
    if (o.repair !== false) {
      for (const account of missingInIndex) if (this.store.get('faddr', account) === undefined) { b.puts.push({ c: 'faddr', k: account, v: { address: account, mint, role: 'account', head: null, walk: null, done: false, checkedAt: null } satisfies FollowedAddress }); repaired++; }
      // conta com buraco no histórico: varre tudo de novo (o que já está indexado é reconhecido e pulado)
      for (const account of new Set(gaps.map((g) => g.account))) { const a = this.store.get<FollowedAddress>('faddr', account); if (a) { b.puts.push({ c: 'faddr', k: account, v: { ...a, head: null, walk: null, done: false } satisfies FollowedAddress }); repaired++; } }
    }
    const at = this.iso();
    const snap: TokenSnapshot = { mint, slot, supply, supplySlot, source, accounts: chain, takenAt: at };
    const rep: TokenReconciliation = {
      mint, at, slot, accountsSource: source, accountsChecked: chain.length, mismatches: mismatches.slice(0, 200), missingInIndex: missingInIndex.slice(0, 200), gaps: gaps.slice(0, 200),
      state: !reached || !settled.settled || pending > 0 ? 'incomplete' : mismatches.length > 0 || missingInIndex.length > 0 || gaps.length > 0 || supplyMatch === false ? 'mismatch' : 'consistent',
      supply: { chain: supply, index: indexSupply, match: supplyMatch },
      accountsSumMatchesSupply: source === 'program-accounts' && fm.program === TOKEN_PROGRAM ? (String(chain.reduce((s, c) => s + BigInt(c.amount), 0n)) === supply ? true : slot === supplySlot ? false : null) : null,
      repaired, pending,
    };
    b.puts.push({ c: 'snap', k: mint, v: snap });
    b.puts.push({ c: 'recon', k: `${mint}:${pad(String(this.clock.now()))}`, v: rep });
    const old = this.store.scan('recon', { prefix: `${mint}:` });
    for (const [k] of old.slice(0, Math.max(0, old.length - 19))) b.dels.push({ c: 'recon', k });
    await this.store.commit(b);
    return rep;
  }

  /** Aviso externo de que pode haver novidade (webhook, WebSocket): só adianta o próximo ciclo. */
  nudge(): void {
    if (this.running) void this.cycle().catch(() => undefined);
  }
  /** Acompanha continuamente (servidor residente). Falha de um ciclo não interrompe os seguintes. */
  start(everyMs: number): void {
    if (this.running) return;
    this.running = true;
    const tick = (): void => {
      if (!this.running) return;
      void this.cycle().catch(() => undefined).finally(() => { if (this.running) { this.timer = setTimeout(tick, everyMs); this.timer.unref?.(); } });
    };
    tick();
  }
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
  }
  status(): FollowerStatus {
    const addrs = this.store.scan<FollowedAddress>('faddr').map(([, a]) => a);
    const pending = this.store.count('pend');
    return {
      network: this.network, finalizedSlot: this.finalized ?? this.store.get<Checkpoint>('cp', 'main')?.finalizedCursor ?? null, pending,
      mints: this.mints.map((m) => {
        const fm = this.store.get<FollowedMint>('fmint', m) ?? { mint: m, state: 'unchecked' as const, program: null, decimals: null, addedAt: '', partial: false };
        const mine = addrs.filter((a) => a.mint === m);
        return { ...fm, accounts: mine.filter((a) => a.role === 'account').length, backfillComplete: fm.state === 'ok' && pending === 0 && mine.length > 0 && mine.every((a) => a.done && a.walk === null) };
      }),
      lastCycle: this.last, lastError: this.lastError, endpoints: this.rpc.health(),
    };
  }
}
