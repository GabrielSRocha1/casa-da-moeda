import { and, desc, eq, lt } from 'drizzle-orm';
import { Connection, PublicKey } from '@solana/web3.js';
import type { Database } from '../../db/client.js';
import { gdHistory, gdTokenState } from '../../db/globaldata-schema.js';
import type { Logger } from '../../shared/logger.js';
import { compute, deriveAddresses, percent, units, vaultPriceScaled, type ChainRead, type GlobalComputation, type GlobalStatus, type ProofAccounts } from './core.js';

/** Lê, num único slot, as contas do cofre de um mint. Trocável em teste. */
export interface ChainSource {
  read(addr: Omit<ProofAccounts, 'reserveMint'>): Promise<ChainRead>;
}

/** Leitura real: uma chamada getMultipleAccounts (mesmo slot para todas), nível `finalized`. */
export class RpcChainSource implements ChainSource {
  private readonly conn: Connection;
  constructor(rpcUrl: string, private readonly timeoutMs = 8_000) {
    this.conn = new Connection(rpcUrl, 'finalized');
  }
  async read(addr: Omit<ProofAccounts, 'reserveMint'>): Promise<ChainRead> {
    const keys = [addr.mint, addr.pool, addr.tokenVault, addr.quoteVault, addr.metadata].map((k) => new PublicKey(k));
    let timer: NodeJS.Timeout | undefined;
    const res = await Promise.race([
      this.conn.getMultipleAccountsInfoAndContext(keys, 'finalized'),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('rpc_timeout')), this.timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
    const acc = (i: number) => { const a = res.value[i]; return a ? { owner: a.owner.toBase58(), data: new Uint8Array(a.data) } : null; };
    return { slot: res.context.slot, mint: acc(0), pool: acc(1), tokenVault: acc(2), quoteVault: acc(3), metadata: acc(4) };
  }
}

/** Leitura guardada: o cálculo com os inteiros como string, mais o slot e o horário em que a rede foi lida. */
export interface Observation {
  slot: number;
  observedAt: number;
  status: GlobalComputation['status'];
  statusReason: string | null;
  checks: GlobalComputation['checks'];
  proofAccounts: ProofAccounts;
  decimals: number | null;
  name: string | null;
  symbol: string | null;
  metadataUri: string | null;
  raw: { totalSupply: string; lockedInPool: string; availableForSale: string; circulating: string; reserve: string } | null;
  reserveDecimals: number | null;
  reserveAsset: string | null;
  coverageBps: string | null;
  identity: GlobalComputation['identity'];
  vault: { paused: boolean; frozen: boolean; phase: 1 | 2; sellFeeBps: number; priceScaled: string | null } | null;
}
const str = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : v.toString());
function toObservation(c: GlobalComputation, slot: number, observedAt: number): Observation {
  return {
    slot, observedAt, status: c.status, statusReason: c.statusReason, checks: c.checks, proofAccounts: c.proofAccounts, decimals: c.decimals, name: c.name, symbol: c.symbol,
    metadataUri: c.metadataUri, reserveDecimals: c.reserveDecimals, reserveAsset: c.reserveAsset, coverageBps: str(c.coverageBps), identity: c.identity,
    raw: c.raw ? { totalSupply: c.raw.totalSupply.toString(), lockedInPool: c.raw.lockedInPool.toString(), availableForSale: c.raw.availableForSale.toString(), circulating: c.raw.circulating.toString(), reserve: c.raw.reserve.toString() } : null,
    vault: c.vault ? { paused: c.vault.paused, frozen: c.vault.frozen, phase: c.vault.phase, sellFeeBps: c.vault.sellFeeBps, priceScaled: str(vaultPriceScaled(c)) } : null,
  };
}

/** Objeto público de um token. Valores numéricos sempre como string; `null` quando não há dado confiável. */
export interface TokenView {
  mint: string;
  symbol: string | null;
  name: string | null;
  logo: string | null;
  decimals: number | null;
  redemptionValueUsd: string | null;
  totalSupply: string | null;
  lockedInPool: string | null;
  availableForSale: string | null;
  circulating: string | null;
  reserveUsd: string | null;
  coveragePercent: string | null;
  status: GlobalStatus;
  statusReason: string | null;
  slot: number | null;
  updatedAt: string | null;
  proofAccounts: ProofAccounts;
}
export interface TokenChange { mint: string; previous: Observation | null; current: Observation }
export interface GlobalDataOptions {
  programId: string;
  cluster: string;
  mints: string[];
  logos?: Record<string, string>;
  usdMints?: Record<string, 'USDC' | 'USDT'>;
  /** Idade máxima da leitura; passou disso o status é STALE. */
  maxAgeMs: number;
  /** Com que frequência a rede é relida quando há consulta. */
  refreshMs: number;
  source: ChainSource;
  clock?: () => number;
  onChange?: (c: TokenChange) => Promise<void> | void;
}

const changed = (a: Observation | null, b: Observation): boolean =>
  !a || a.status !== b.status || a.statusReason !== b.statusReason || JSON.stringify(a.raw) !== JSON.stringify(b.raw) || a.coverageBps !== b.coverageBps;

export class GlobalDataService {
  private readonly mem = new Map<string, Observation>();
  private readonly lastTry = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly loaded = new Set<string>();
  private rpc: { ok: boolean; at: number | null } = { ok: false, at: null };
  private readonly now: () => number;

  constructor(private readonly db: Database, private readonly logger: Logger, readonly o: GlobalDataOptions) {
    this.now = o.clock ?? Date.now;
  }
  tracked(): string[] { return this.o.mints; }
  has(mint: string): boolean { return this.o.mints.includes(mint); }
  rpcState(): { ok: boolean; at: string | null } { return { ok: this.rpc.ok, at: this.rpc.at ? new Date(this.rpc.at).toISOString() : null }; }

  private async load(mint: string): Promise<void> {
    if (this.loaded.has(mint)) return;
    this.loaded.add(mint);
    const [row] = await this.db.select().from(gdTokenState).where(eq(gdTokenState.mint, mint)).limit(1);
    if (row && !this.mem.has(mint)) this.mem.set(mint, row.observation as Observation);
  }

  /** Relê a rede. Falha de RPC não apaga a leitura anterior: ela só envelhece, e ao vencer vira STALE. */
  refresh(mint: string): Promise<void> {
    let p = this.inFlight.get(mint);
    if (p) return p;
    p = (async () => {
      this.lastTry.set(mint, this.now());
      const addr = deriveAddresses(this.o.programId, mint);
      let read: ChainRead;
      try {
        read = await this.o.source.read(addr);
        this.rpc = { ok: true, at: this.now() };
      } catch (err) {
        this.rpc = { ok: false, at: this.now() };
        this.logger.warn({ mint, err: String((err as Error)?.message ?? err).slice(0, 80) }, 'Global Data: leitura da rede falhou');
        return;
      }
      const prev = this.mem.get(mint) ?? null;
      if (prev && read.slot < prev.slot) return; // nó atrasado: nunca troca uma leitura por outra mais antiga
      const obs = toObservation(compute(this.o.programId, mint, read, { cluster: this.o.cluster, ...(this.o.usdMints ? { usdMints: this.o.usdMints } : {}) }), read.slot, this.now());
      this.mem.set(mint, obs);
      const at = new Date(obs.observedAt);
      await this.db.insert(gdTokenState).values({ mint, slot: obs.slot, observation: obs, observedAt: at, updatedAt: at })
        .onConflictDoUpdate({ target: gdTokenState.mint, set: { slot: obs.slot, observation: obs, observedAt: at, updatedAt: at } });
      if (changed(prev, obs)) {
        await this.db.insert(gdHistory).values({
          mint, slot: obs.slot, observedAt: at, status: obs.status, statusReason: obs.statusReason, totalSupply: obs.raw?.totalSupply ?? null, lockedInPool: obs.raw?.lockedInPool ?? null,
          availableForSale: obs.raw?.availableForSale ?? null, circulating: obs.raw?.circulating ?? null, reserve: obs.reserveAsset ? obs.raw?.reserve ?? null : null, coverageBps: obs.coverageBps, decimals: obs.decimals, reserveDecimals: obs.reserveDecimals,
        }).onConflictDoNothing({ target: [gdHistory.mint, gdHistory.slot] });
        try { await this.o.onChange?.({ mint, previous: prev, current: obs }); } catch (err) { this.logger.warn({ mint, err: String((err as Error)?.message ?? err).slice(0, 80) }, 'Global Data: falha ao enfileirar eventos'); }
      }
    })().finally(() => this.inFlight.delete(mint));
    this.inFlight.set(mint, p);
    return p;
  }

  /** Leitura mais recente, relendo a rede se a última tentativa passou do intervalo. */
  async observe(mint: string): Promise<Observation | null> {
    await this.load(mint);
    const last = this.lastTry.get(mint);
    if (last === undefined || this.now() - last >= this.o.refreshMs) await this.refresh(mint);
    return this.mem.get(mint) ?? null;
  }
  isStale(obs: Observation): boolean { return this.now() - obs.observedAt > this.o.maxAgeMs; }

  view(mint: string, obs: Observation | null): TokenView {
    const proof = obs?.proofAccounts ?? { ...deriveAddresses(this.o.programId, mint), reserveMint: null };
    const logo = this.o.logos?.[mint] ?? null;
    if (!obs) {
      return { mint, symbol: null, name: null, logo, decimals: null, redemptionValueUsd: null, totalSupply: null, lockedInPool: null, availableForSale: null, circulating: null, reserveUsd: null,
        coveragePercent: null, status: 'UNAVAILABLE', statusReason: 'NO_VALID_READING_YET', slot: null, updatedAt: null, proofAccounts: proof };
    }
    const stale = this.isStale(obs);
    const status: GlobalStatus = stale ? 'STALE' : obs.status;
    const d = obs.decimals, r = obs.raw;
    const u = (v: string | undefined): string | null => (v === undefined || d === null ? null : units(BigInt(v), d));
    return {
      mint, symbol: obs.symbol, name: obs.name, logo, decimals: d,
      // 1,00 somente com cobertura ≥ 100% E resgate 1:1 — e nunca com dado vencido
      redemptionValueUsd: status === 'COVERED' ? '1.00' : null,
      totalSupply: u(r?.totalSupply), lockedInPool: u(r?.lockedInPool), availableForSale: u(r?.availableForSale), circulating: u(r?.circulating),
      reserveUsd: r && obs.reserveAsset && obs.reserveDecimals !== null ? units(BigInt(r.reserve), obs.reserveDecimals) : null,
      coveragePercent: obs.coverageBps === null ? null : percent(BigInt(obs.coverageBps)),
      status, statusReason: stale ? 'DATA_OLDER_THAN_MAX_AGE' : obs.statusReason, slot: obs.slot, updatedAt: new Date(obs.observedAt).toISOString(), proofAccounts: proof,
    };
  }
  async token(mint: string): Promise<{ view: TokenView; obs: Observation | null }> {
    const obs = await this.observe(mint);
    return { view: this.view(mint, obs), obs };
  }
  async list(): Promise<TokenView[]> {
    return Promise.all(this.o.mints.map(async (m) => (await this.token(m)).view));
  }
  async history(mint: string, q: { limit: number; before?: Date }): Promise<Record<string, unknown>[]> {
    const rows = await this.db.select().from(gdHistory)
      .where(q.before ? and(eq(gdHistory.mint, mint), lt(gdHistory.observedAt, q.before)) : eq(gdHistory.mint, mint))
      .orderBy(desc(gdHistory.observedAt)).limit(q.limit);
    const u = (v: string | null, dec: number | null): string | null => (v === null || dec === null ? null : units(BigInt(v), dec));
    return rows.map((h) => ({
      slot: h.slot, updatedAt: h.observedAt.toISOString(), status: h.status, statusReason: h.statusReason, totalSupply: u(h.totalSupply, h.decimals), lockedInPool: u(h.lockedInPool, h.decimals),
      availableForSale: u(h.availableForSale, h.decimals), circulating: u(h.circulating, h.decimals), reserveUsd: u(h.reserve, h.reserveDecimals), coveragePercent: h.coverageBps === null ? null : percent(BigInt(h.coverageBps)),
    }));
  }
}
