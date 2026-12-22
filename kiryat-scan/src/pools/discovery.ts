import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ChainIntelError, isChainError } from '../model/errors.ts';
import { realClock, type Clock } from '../providers/resilience.ts';
import { RpcError } from '../transport/http.ts';
import { base58Decode, base58Encode } from '../util/codecs.ts';
import { cmp, parse, pct } from '../util/decimal.ts';
import { asArr, asObj, str } from '../util/json.ts';
import { DEFAULT_CATALOG, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, SYSTEM_PROGRAM, type ProgramCatalog } from '../indexer/programs.ts';
import type { RpcManager } from '../indexer/rpc-manager.ts';
import { SolanaSource } from '../indexer/solana.ts';
import { ratio } from '../indexer/token-query.ts';
import { DEFAULT_SCOPE, type SourceBlock } from '../indexer/types.ts';
import { USDC_MINT, USDT_MINT, WSOL_MINT, type PoolCandidate, type PoolLeadSource } from './sources.ts';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const digits = (x: unknown): string | null => { const s = str(x); return s !== null && /^\d+$/.test(s) ? s : null; };
const units = (raw: string, dec: number): string => { const s = raw.padStart(dec + 1, '0'); const f = dec ? s.slice(s.length - dec).replace(/0+$/, '') : ''; return s.slice(0, s.length - dec) + (f ? '.' + f : ''); };

const RAYDIUM_V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', RAYDIUM_CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', DLMM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', METEORA_POOLS = 'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB', DAMM2 = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG', PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
/** Programas que cada DEX usa: o pool que uma fonte diz ser "da Raydium" tem de pertencer a um destes. */
const DEX_PROGRAMS: [RegExp, string[]][] = [
  [/raydium/i, [RAYDIUM_V4, RAYDIUM_CPMM, RAYDIUM_CLMM]],
  [/orca|whirlpool/i, [ORCA]],
  [/meteora/i, [DLMM, METEORA_POOLS, DAMM2]],
  [/pump/i, [PUMP_AMM]],
];
export type PoolModel = 'constant-product' | 'concentrated' | 'other';
/** Só em produto constante o preço é a razão entre os dois cofres. */
const MODEL: Record<string, PoolModel> = { [RAYDIUM_V4]: 'constant-product', [RAYDIUM_CPMM]: 'constant-product', [PUMP_AMM]: 'constant-product', [RAYDIUM_CLMM]: 'concentrated', [ORCA]: 'concentrated', [DLMM]: 'concentrated', [DAMM2]: 'concentrated' };

export type PoolStatus = 'POOLS_FOUND' | 'POOL_NOT_FOUND' | 'UNAVAILABLE';
export const POOL_STATUS_INFO: Record<PoolStatus, string> = {
  POOLS_FOUND: 'Ao menos um pool AMM foi localizado e conferido na rede por este Scan.',
  POOL_NOT_FOUND: 'Todas as fontes responderam e nenhum pool AMM deste token passou na conferência on-chain.',
  UNAVAILABLE: 'Não foi possível concluir a consulta (fonte ou rede fora do ar). Isto NÃO significa que não exista pool.',
};
export const POOL_NOTICE = 'Liquidez de pool é o saldo dos cofres do pool lido na rede; pode ser retirada a qualquer momento e não é garantia de resgate. Saldo em cofre da plataforma e em carteiras NÃO é liquidez de negociação.';

export interface PoolSide { mint: string; vault: string; decimals: number; raw: string; amount: string }
export type CounterKind = 'wrapped-sol' | 'usd-stable' | 'registered' | 'unknown';
export interface Quoted { source: string; value: string }
export interface PoolPoint { at: string; slot: string; tokenRaw: string; counterRaw: string; price: string | null }
export interface PoolOperation {
  signature: string;
  slot: string;
  time: number | null;
  /** Do ponto de vista do token: buy = alguém comprou o token do pool. */
  kind: 'buy' | 'sell' | 'add_liquidity' | 'remove_liquidity';
  actor: string | null;
  tokenRaw: string;
  counterRaw: string;
  /** Unidades do outro ativo por 1 unidade do token, nesta operação (só em compra/venda). */
  price: string | null;
  tokenReserveAfter: string;
  counterReserveAfter: string;
}
export interface PoolRecord {
  poolId: string;
  network: 'solana';
  /** Dono da conta do pool, lido na rede. */
  programId: string;
  protocol: string;
  model: PoolModel;
  token: PoolSide;
  counter: PoolSide & { kind: CounterKind };
  /** Autoridade dos dois cofres. */
  vaultAuthority: string | null;
  slot: string;
  checkedAt: string;
  /** A última conferência on-chain falhou: os valores são os da conferência anterior. */
  stale: boolean;
  price: { fromReserves: string | null; external: Quoted[]; divergencePct: number | null };
  /** Valores em dólar vêm SÓ de fontes externas e são exibidos com a fonte. */
  liquidityUsd: Quoted[];
  volume24hUsd: Quoted[];
  sources: string[];
  history: PoolPoint[];
  operations: PoolOperation[];
  lastSignature: string | null;
  firstSeenAt: string;
  /** Taxa de negociação informada por fonte externa (pontos-base). Ausente = nenhuma fonte informou. */
  fee?: { bps: number; source: string } | null;
}
export interface RejectedPool { poolId: string; sources: string[]; reason: 'pool_account_not_found' | 'not_an_amm_program' | 'program_mismatch' | 'pair_does_not_include_token' | 'sources_disagree_on_pair' | 'mints_not_in_pool_state' | 'reserve_accounts_unresolved'; detail: string | null }
export interface SourceRun { id: string; state: 'ok' | 'no_data' | 'error'; candidates: number; error: string | null }
export type HolderCategory = 'amm_pool' | 'platform_vault' | 'wallet' | 'other_program' | 'unknown_owner';
export interface Breakdown {
  slot: string;
  decimals: number;
  /** Tudo em unidades mínimas (inteiros em texto). Cada conta entra em UMA categoria; as categorias somam o supply. */
  supply: string;
  ammPools: string;
  platformVaults: string;
  wallets: string;
  otherPrograms: string;
  unknownOwners: string;
  /** Supply que está em contas não examinadas (fora das maiores). */
  notExamined: string;
  holdersSource: 'largest-accounts' | 'program-accounts' | 'unavailable';
  accounts: { account: string; owner: string | null; raw: string; category: HolderCategory; pool: string | null }[];
}
export interface TokenPools {
  assetId: string;
  network: 'solana';
  mint: string;
  /** O mint consta do registro do Kiryat Ident e foi conferido na rede (IDENTIFIED ou VERIFIED_BY_KIRYAT). */
  official: boolean;
  identityStatus: string | null;
  status: PoolStatus;
  /** A última consulta não concluiu: pools e totais são os da consulta anterior. */
  stale: boolean;
  checkedAt: string;
  sources: SourceRun[];
  pools: PoolRecord[];
  rejected: RejectedPool[];
  breakdown: Breakdown | null;
}
export interface PoolState { version: 1; tokens: Record<string, TokenPools> }
export interface PoolStore { load(): PoolState | null; save(s: PoolState): void }
export class MemoryPoolStore implements PoolStore { private s: PoolState | null = null; load(): PoolState | null { return this.s; } save(s: PoolState): void { this.s = structuredClone(s); } }
export class FilePoolStore implements PoolStore {
  private readonly file: string;
  constructor(file: string) { this.file = file; }
  load(): PoolState | null {
    if (!existsSync(this.file)) return null;
    try { const s = JSON.parse(readFileSync(this.file, 'utf8')) as PoolState; return s && s.version === 1 && typeof s.tokens === 'object' ? s : null; } catch { return null; }
  }
  save(s: PoolState): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, this.file);
  }
}
/** O que o módulo precisa saber do registro de identidade (a sincronização da Fase 07). */
export interface IdentityLookup { list(): { assetId: string; network: string; mintAddress: string; status: string }[] }
export interface PoolDiscoveryOptions {
  rpc: RpcManager;
  sources: PoolLeadSource[];
  store?: PoolStore;
  identity?: IdentityLookup;
  /** Mints acompanhados além dos registrados no Ident (decisão do operador). */
  extraMints?: string[];
  catalog?: ProgramCatalog;
  clock?: Clock;
  minIntervalMs?: number;
  /** Idade máxima de uma consulta antes de refazê-la sob demanda (padrão 120 s). */
  maxAgeMs?: number;
  /** Quantas transações novas do pool ler por consulta (padrão 10). */
  maxOperationsPerSync?: number;
  /** Teto de pools conferidos por token (padrão 25); as pistas de maior liquidez informada vêm primeiro. */
  maxPoolsPerToken?: number;
}
const OFFICIAL = new Set(['IDENTIFIED', 'VERIFIED_BY_KIRYAT']);
const MAX_HISTORY = 300, MAX_OPERATIONS = 200, MAX_POOLS_PER_TOKEN = 25;
class Reject extends Error { reason: RejectedPool['reason']; detail: string | null; constructor(reason: RejectedPool['reason'], detail: string | null = null) { super(reason); this.reason = reason; this.detail = detail; } }

/**
 * Descoberta de pools AMM. As fontes externas (Raydium, DexScreener, Jupiter) só dão PISTAS; um pool só é aceito depois de o Scan
 * conferir, na rede e em `finalized`: (1) a conta do pool existe; (2) o dono dela é um programa AMM conhecido e é o programa que a
 * fonte afirma; (3) os dois mints do par estão gravados no estado do pool; (4) há exatamente um cofre de cada mint referenciado
 * pelo estado do pool, e são contas de token de verdade. As reservas são os saldos desses cofres. Somente leitura.
 */
export class PoolDiscovery {
  private readonly o: Required<Pick<PoolDiscoveryOptions, 'minIntervalMs' | 'maxAgeMs' | 'maxOperationsPerSync' | 'maxPoolsPerToken'>>;
  private readonly rpc: RpcManager;
  private readonly sources: PoolLeadSource[];
  private readonly store: PoolStore;
  private readonly identity: IdentityLookup | undefined;
  private readonly extra: Set<string>;
  private readonly catalog: ProgramCatalog;
  private readonly clock: Clock;
  private readonly source: SolanaSource;
  private state: PoolState;
  private readonly inFlight = new Map<string, Promise<TokenPools>>();
  private nextAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private lastRun: { at: string; tokens: number; found: number; notFound: number; unavailable: number } | null = null;

  constructor(o: PoolDiscoveryOptions) {
    for (const m of o.extraMints ?? []) if (!B58.test(m)) throw new ChainIntelError('invalid_address', `not a Solana address: ${m.slice(0, 60)}`);
    this.rpc = o.rpc;
    this.sources = o.sources;
    this.store = o.store ?? new MemoryPoolStore();
    this.identity = o.identity;
    this.extra = new Set(o.extraMints ?? []);
    this.catalog = o.catalog ?? DEFAULT_CATALOG;
    this.clock = o.clock ?? realClock;
    this.source = new SolanaSource(o.rpc, 'solana', this.catalog);
    this.o = { minIntervalMs: o.minIntervalMs ?? 0, maxAgeMs: o.maxAgeMs ?? 120_000, maxOperationsPerSync: o.maxOperationsPerSync ?? 10, maxPoolsPerToken: Math.max(1, o.maxPoolsPerToken ?? MAX_POOLS_PER_TOKEN) };
    this.state = this.store.load() ?? { version: 1, tokens: {} };
  }
  private iso(): string { return new Date(this.clock.now()).toISOString(); }
  /** Leitura da rede com o mesmo ritmo e as mesmas repetições da descoberta (usada também pelo motor de preço). */
  read<T = any>(method: string, params: unknown[]): Promise<T> { return this.call<T>(method, params); }
  private async call<T = any>(method: string, params: unknown[]): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const wait = this.nextAt - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait);
      this.nextAt = this.clock.now() + this.o.minIntervalMs;
      try { return (await this.rpc.call<T>(method, params)).result; } catch (e) {
        if (attempt >= 3 || !(isChainError(e) && e.retriable)) throw e;
        await this.clock.sleep(1000 * 2 ** attempt);
      }
    }
  }

  private identityOf(mint: string): { status: string } | null {
    return this.identity?.list().find((a) => a.network === 'solana' && a.mintAddress === mint) ?? null;
  }
  /** Mints que este módulo acompanha: os do registro do Ident (rede solana) e os que o operador listou. */
  tracked(): string[] {
    const s = new Set(this.extra);
    for (const a of this.identity?.list() ?? []) if (a.network === 'solana') s.add(a.mintAddress);
    return [...s];
  }
  get(mint: string): TokenPools | null { return this.state.tokens[mint] ?? null; }
  list(): TokenPools[] { return Object.values(this.state.tokens); }
  /** Localiza um pool já conferido pelo seu ID, com o token a que está associado. */
  pool(poolId: string): { token: TokenPools; pool: PoolRecord } | null {
    for (const t of this.list()) { const p = t.pools.find((x) => x.poolId === poolId); if (p) return { token: t, pool: p }; }
    return null;
  }

  /** Consulta sob demanda: devolve o que há se for recente; senão refaz. Só para mints acompanhados. */
  /** A última descoberta deste mint ainda vale (`ensure` devolveria sem refazer a busca)? */
  isFresh(mint: string): boolean {
    const cur = this.get(mint);
    return !!cur && this.clock.now() - Date.parse(cur.checkedAt) < this.o.maxAgeMs;
  }
  async ensure(mint: string): Promise<TokenPools> {
    if (!B58.test(mint)) throw new ChainIntelError('invalid_address', 'mint is not a valid Solana address');
    if (!this.tracked().includes(mint)) throw new ChainIntelError('not_found', 'this mint is not tracked for pool discovery (not registered in Kiryat Ident nor listed by the operator)');
    const cur = this.get(mint);
    if (cur && this.clock.now() - Date.parse(cur.checkedAt) < this.o.maxAgeMs) return cur;
    return this.discover(mint);
  }
  discover(mint: string): Promise<TokenPools> {
    let p = this.inFlight.get(mint);
    if (!p) { p = this.run(mint).finally(() => this.inFlight.delete(mint)); this.inFlight.set(mint, p); }
    return p;
  }

  private async run(mint: string): Promise<TokenPools> {
    const at = this.iso();
    const prev = this.get(mint);
    const idn = this.identityOf(mint);
    const base = { assetId: `solana:${mint}`, network: 'solana' as const, mint, official: idn !== null && OFFICIAL.has(idn.status), identityStatus: idn?.status ?? null, checkedAt: at };
    const keepPrev = (sources: SourceRun[], rejected: RejectedPool[]): TokenPools => ({ ...base, status: 'UNAVAILABLE', stale: true, sources, pools: (prev?.pools ?? []).map((p) => ({ ...p, stale: true })), rejected, breakdown: prev?.breakdown ?? null });

    // 1) pistas das fontes externas
    const runs: SourceRun[] = [];
    const byPool = new Map<string, PoolCandidate[]>();
    // pools já conferidos continuam sendo lidos direto da rede, mesmo que nenhuma fonte os liste agora
    for (const p of prev?.pools ?? []) byPool.set(p.poolId, []);
    for (const s of this.sources) {
      try {
        const list = await s.find(mint);
        runs.push({ id: s.id, state: list.length ? 'ok' : 'no_data', candidates: list.length, error: null });
        // teto de pools por token: uma fonte não consegue fazer o servidor conferir uma lista sem fim
        const liq = (c: PoolCandidate): number => Number(c.external.liquidityUsd ?? -1);
        for (const c of [...list].sort((x, y) => liq(y) - liq(x))) { const cur = byPool.get(c.poolId); if (cur) cur.push(c); else if (byPool.size < this.o.maxPoolsPerToken) byPool.set(c.poolId, [c]); }
      } catch (e) {
        runs.push({ id: s.id, state: 'error', candidates: 0, error: (isChainError(e) ? `${e.code}: ${e.message}` : 'error').slice(0, 200) });
      }
    }

    // 2) conferência on-chain de cada pista
    const pools: PoolRecord[] = [];
    const rejected: RejectedPool[] = [];
    let chainFailed = false;
    let result: TokenPools;
    try {
      const mintInfo = await this.mintInfo(mint);
      for (const [poolId, cands] of byPool) {
        const known = prev?.pools.find((p) => p.poolId === poolId) ?? null;
        try {
          const core = await this.validate(poolId, cands, mint, known);
          pools.push(await this.enrich(core, cands, known, at));
        } catch (e) {
          if (e instanceof Reject) { rejected.push({ poolId, sources: [...new Set(cands.map((c) => c.source))], reason: e.reason, detail: e.detail }); continue; }
          if (e instanceof RpcError || isChainError(e)) { chainFailed = true; if (known) pools.push({ ...known, stale: true }); continue; }
          throw e;
        }
      }
      const fresh = pools.filter((p) => !p.stale);
      const anyError = runs.some((r) => r.state === 'error');
      // POOL_NOT_FOUND só quando TODAS as fontes responderam e a rede pôde ser lida; do contrário é "não foi possível concluir"
      const status: PoolStatus = fresh.length > 0 ? 'POOLS_FOUND' : chainFailed || anyError || this.sources.length === 0 ? 'UNAVAILABLE' : 'POOL_NOT_FOUND';
      if (status === 'UNAVAILABLE') result = keepPrev(runs, rejected);
      else result = { ...base, status, stale: false, sources: runs, pools, rejected, breakdown: await this.breakdown(mint, mintInfo, fresh).catch((e: unknown) => { if (e instanceof RpcError || isChainError(e)) return prev?.breakdown ?? null; throw e; }) };
    } catch (e) {
      if (!(e instanceof RpcError) && !isChainError(e)) throw e;
      if (isChainError(e) && e.code === 'not_found') throw e;
      result = keepPrev(runs, rejected);
    }
    this.state.tokens[mint] = result;
    this.store.save(this.state);
    return result;
  }

  private async mintInfo(mint: string): Promise<{ program: string; decimals: number; supply: string; slot: string }> {
    const r = asObj(await this.call('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'finalized' }]));
    const v = asObj(r.value), parsed = asObj(asObj(v.data).parsed), info = asObj(parsed.info);
    const owner = str(v.owner), dec = digits(info.decimals), supply = digits(info.supply), slot = digits(asObj(r.context).slot);
    if (r.value === null || r.value === undefined || (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) || str(parsed.type) !== 'mint' || dec === null || supply === null || slot === null) throw new ChainIntelError('not_found', 'this address is not a token mint on-chain');
    return { program: owner, decimals: Number(dec), supply, slot };
  }

  /** Conferência on-chain de um pool. Lança `Reject` com o motivo quando a pista não se sustenta. */
  private async validate(poolId: string, cands: PoolCandidate[], mint: string, known: PoolRecord | null): Promise<Omit<PoolRecord, 'price' | 'liquidityUsd' | 'volume24hUsd' | 'sources' | 'history' | 'operations' | 'lastSignature' | 'firstSeenAt'>> {
    const ai = asObj(await this.call('getAccountInfo', [poolId, { encoding: 'base64', commitment: 'finalized' }]));
    const v = asObj(ai.value);
    if (ai.value === null || ai.value === undefined) throw new Reject('pool_account_not_found');
    const owner = str(v.owner) ?? '';
    if (!this.catalog.isAmm(owner)) throw new Reject('not_an_amm_program', owner);
    for (const c of cands) {
      if (c.claimedProgram !== null && c.claimedProgram !== owner) throw new Reject('program_mismatch', `${c.source} says ${c.claimedProgram}, chain says ${owner}`);
      const exp = c.dex === null ? null : DEX_PROGRAMS.find(([re]) => re.test(c.dex!))?.[1] ?? null;
      if (exp !== null && !exp.includes(owner)) throw new Reject('program_mismatch', `${c.source} says dex "${c.dex}", chain says ${owner}`);
    }
    // os dois ativos do par
    const counters = new Set<string>();
    for (const c of cands) { if (!c.mints.includes(mint)) throw new Reject('pair_does_not_include_token', c.source); counters.add(c.mints[0] === mint ? c.mints[1] : c.mints[0]); }
    if (cands.length === 0 && known) counters.add(known.counter.mint);
    if (counters.size !== 1) throw new Reject('sources_disagree_on_pair', [...counters].join(' vs '));
    const counter = [...counters][0]!;
    const data = Buffer.from(str(asArr(v.data)[0]) ?? '', 'base64');
    const mb = base58Decode(mint), cb = base58Decode(counter);
    const find = (needle: Buffer | null): number[] => { const out: number[] = []; if (!needle || needle.length !== 32) return out; for (let i = data.indexOf(needle); i >= 0; i = data.indexOf(needle, i + 1)) out.push(i); return out; };
    const offs = [...find(mb), ...find(cb)];
    if (counter === mint || find(mb).length === 0 || find(cb).length === 0) throw new Reject('mints_not_in_pool_state');
    // cofres: endereços gravados no estado do pool, no mesmo alinhamento dos mints, que sejam contas de token de um dos dois mints
    const windows = new Set<string>();
    for (let o = 0; o + 32 <= data.length; o++) {
      if (!offs.some((m) => (o - m) % 32 === 0)) continue;
      const w = data.subarray(o, o + 32);
      if (w.every((x) => x === 0)) continue;
      const a = base58Encode(w);
      if (a !== mint && a !== counter && a !== poolId) windows.add(a);
    }
    const found: { account: string; mint: string; owner: string | null; raw: string; decimals: number }[] = [];
    let slot: string | null = null;
    const all = [...windows];
    for (let i = 0; i < all.length; i += 100) {
      const part = all.slice(i, i + 100);
      const r = asObj(await this.call('getMultipleAccounts', [part, { encoding: 'jsonParsed', commitment: 'finalized' }]));
      const s = digits(asObj(r.context).slot);
      if (s !== null && (slot === null || BigInt(s) < BigInt(slot))) slot = s;
      asArr(r.value).forEach((acc, j) => {
        const prog = str(asObj(acc).owner), parsed = asObj(asObj(asObj(acc).data).parsed), info = asObj(parsed.info), ta = asObj(info.tokenAmount);
        const m = str(info.mint), raw = digits(ta.amount), dec = digits(ta.decimals);
        if ((prog !== TOKEN_PROGRAM && prog !== TOKEN_2022_PROGRAM) || str(parsed.type) !== 'account' || raw === null || dec === null || (m !== mint && m !== counter)) return;
        found.push({ account: part[j]!, mint: m, owner: str(info.owner), raw, decimals: Number(dec) });
      });
    }
    const t = found.filter((f) => f.mint === mint), c = found.filter((f) => f.mint === counter);
    if (t.length !== 1 || c.length !== 1 || slot === null) throw new Reject('reserve_accounts_unresolved', `${t.length} vault(s) of the token and ${c.length} of the other asset referenced by the pool state`);
    if (t[0]!.owner !== c[0]!.owner) throw new Reject('reserve_accounts_unresolved', 'the two vaults have different authorities');
    const side = (f: typeof found[0]): PoolSide => ({ mint: f.mint, vault: f.account, decimals: f.decimals, raw: f.raw, amount: units(f.raw, f.decimals) });
    const kind: CounterKind = counter === WSOL_MINT ? 'wrapped-sol' : counter === USDC_MINT || counter === USDT_MINT ? 'usd-stable' : (() => { const i = this.identityOf(counter); return i && OFFICIAL.has(i.status) ? 'registered' as const : 'unknown' as const; })();
    return { poolId, network: 'solana', programId: owner, protocol: this.catalog.get(owner)!.name, model: MODEL[owner] ?? 'other', token: side(t[0]!), counter: { ...side(c[0]!), kind }, vaultAuthority: t[0]!.owner, slot, checkedAt: this.iso(), stale: false };
  }

  private priceOf(tokenRaw: string, tokenDec: number, counterRaw: string, counterDec: number): string | null {
    return ratio(BigInt(counterRaw) * 10n ** BigInt(tokenDec), BigInt(tokenRaw) * 10n ** BigInt(counterDec));
  }

  private async enrich(core: Awaited<ReturnType<PoolDiscovery['validate']>>, cands: PoolCandidate[], known: PoolRecord | null, at: string): Promise<PoolRecord> {
    const quoted = (k: keyof PoolCandidate['external']): Quoted[] => cands.filter((c) => c.external[k] !== null).map((c) => ({ source: c.source, value: c.external[k]! }));
    const fromReserves = core.model === 'constant-product' ? this.priceOf(core.token.raw, core.token.decimals, core.counter.raw, core.counter.decimals) : null;
    const external = quoted('priceCounterPerToken');
    const ref = external[0]?.value ?? null;
    const divergencePct = fromReserves !== null && ref !== null && cmp(parse(ref), parse('0')) > 0 ? pct(parse(fromReserves), parse(ref)) : null;
    const history = known ? [...known.history] : [];
    const last = history.at(-1);
    if (!last || last.tokenRaw !== core.token.raw || last.counterRaw !== core.counter.raw) history.push({ at, slot: core.slot, tokenRaw: core.token.raw, counterRaw: core.counter.raw, price: fromReserves });
    const rec: PoolRecord = {
      ...core, price: { fromReserves, external, divergencePct: divergencePct === null ? null : Math.round(Math.abs(divergencePct - 100) * 100) / 100 },
      liquidityUsd: quoted('liquidityUsd'), volume24hUsd: quoted('volume24hUsd'),
      // um pool conhecido que nenhuma fonte lista agora mantém a memória de quem o indicou
      sources: cands.length ? [...new Set(cands.map((c) => c.source))] : (known?.sources ?? []),
      history: history.slice(-MAX_HISTORY), operations: known?.operations ?? [], lastSignature: known?.lastSignature ?? null, firstSeenAt: known?.firstSeenAt ?? at,
      fee: (() => { const c = cands.find((x) => typeof x.feeBps === 'number'); return c ? { bps: c.feeBps!, source: c.source } : (known?.fee ?? null); })(),
    };
    // operações recentes: falha aqui não invalida o pool (as reservas já foram conferidas)
    try { await this.readOperations(rec); } catch (e) { if (!(e instanceof RpcError) && !isChainError(e)) throw e; }
    return rec;
  }

  /** Lê as transações finalizadas mais recentes do pool e extrai compras, vendas e movimentos de liquidez (mesma derivação do índice). */
  private async readOperations(p: PoolRecord): Promise<void> {
    const list = asArr(await this.call('getSignaturesForAddress', [p.poolId, { limit: this.o.maxOperationsPerSync, commitment: 'finalized', ...(p.lastSignature ? { until: p.lastSignature } : {}) }]));
    const pair = [p.token.vault, p.counter.vault].sort().join('+');
    const seen = new Set(p.operations.map((o) => o.signature));
    const fresh: PoolOperation[] = [];
    for (const s of list.slice().reverse()) {
      const signature = str(asObj(s).signature), slot = digits(asObj(s).slot);
      if (!signature || slot === null) throw new ChainIntelError('data_inconsistent', 'getSignaturesForAddress returned a malformed entry');
      if (asObj(s).err !== null && asObj(s).err !== undefined) continue; // transação que falhou não moveu nada
      if (seen.has(signature)) continue;
      const tx = await this.call('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
      if (tx === null || tx === undefined) continue;
      const bt = digits(asObj(tx).blockTime);
      const sb: SourceBlock = { height: slot, hash: '', parentHeight: null, parentHash: null, time: bt === null ? null : Number(bt), txCount: 1, payload: { transactions: [tx] }, source: '' };
      const d = this.source.derive(sb, DEFAULT_SCOPE);
      for (const sw of d.swaps ?? []) {
        if (sw.pool !== pair) continue;
        const buy = sw.bought.mint === p.token.mint, tok = buy ? sw.bought : sw.sold, oth = buy ? sw.sold : sw.bought;
        fresh.push({ signature, slot, time: sw.time, kind: buy ? 'buy' : 'sell', actor: sw.trader, tokenRaw: tok.amount, counterRaw: oth.amount, price: this.priceOf(tok.amount, p.token.decimals, oth.amount, p.counter.decimals), tokenReserveAfter: tok.reserveAfter, counterReserveAfter: oth.reserveAfter });
      }
      for (const l of d.liquidity ?? []) {
        if (l.pool !== pair) continue;
        const tok = l.legs.find((g) => g.mint === p.token.mint)!, oth = l.legs.find((g) => g.mint === p.counter.mint)!;
        fresh.push({ signature, slot, time: l.time, kind: l.kind === 'deposit' ? 'add_liquidity' : 'remove_liquidity', actor: l.provider, tokenRaw: tok.amount, counterRaw: oth.amount, price: null, tokenReserveAfter: tok.reserveAfter, counterReserveAfter: oth.reserveAfter });
      }
    }
    const newest = str(asObj(list[0]).signature);
    if (newest) p.lastSignature = newest;
    p.operations = [...p.operations, ...fresh].slice(-MAX_OPERATIONS);
  }

  /**
   * Onde está o supply. Cada CONTA de token é contada uma única vez: cofre de pool AMM conferido, cofre da plataforma
   * (dono é uma conta de um programa da plataforma), carteira (dono é uma conta comum), outro programa, ou dono sem conta.
   */
  private async breakdown(mint: string, info: { program: string; decimals: number; supply: string; slot: string }, pools: PoolRecord[]): Promise<Breakdown> {
    const vaults = new Map(pools.map((p) => [p.token.vault, p]));
    let top: { account: string; raw: string }[] = [];
    let holdersSource: Breakdown['holdersSource'] = 'largest-accounts';
    try {
      const r = asObj(await this.call('getTokenLargestAccounts', [mint, { commitment: 'finalized' }]));
      top = asArr(r.value).map((x) => ({ account: str(asObj(x).address) ?? '', raw: digits(asObj(x).amount) ?? '' })).filter((x) => x.account && x.raw);
    } catch (e) {
      if (!(e instanceof RpcError) && !isChainError(e)) throw e;
      try {
        const r = asObj(await this.call('getProgramAccounts', [info.program, { commitment: 'finalized', encoding: 'jsonParsed', withContext: true, filters: [{ memcmp: { offset: 0, bytes: mint } }] }]));
        top = asArr(r.value).map((x) => ({ account: str(asObj(x).pubkey) ?? '', raw: digits(asObj(asObj(asObj(asObj(asObj(asObj(x).account).data).parsed).info).tokenAmount).amount) ?? '' })).filter((x) => x.account && x.raw).sort((a, b) => (BigInt(b.raw) > BigInt(a.raw) ? 1 : -1)).slice(0, 20);
        holdersSource = 'program-accounts';
      } catch (e2) {
        if (!(e2 instanceof RpcError) && !isChainError(e2)) throw e2;
        top = []; holdersSource = 'unavailable';
      }
    }
    // os cofres dos pools entram sempre, mesmo fora das maiores contas; cada conta uma vez só
    const accounts = new Map<string, string>(top.map((t) => [t.account, t.raw]));
    for (const [v, p] of vaults) accounts.set(v, p.token.raw);
    const ids = [...accounts.keys()];
    const owners = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      const r = asObj(await this.call('getMultipleAccounts', [part, { encoding: 'jsonParsed', commitment: 'finalized' }]));
      asArr(r.value).forEach((acc, j) => { const inf = asObj(asObj(asObj(asObj(acc).data).parsed).info); if (str(inf.mint) === mint) { owners.set(part[j]!, str(inf.owner)); const raw = digits(asObj(inf.tokenAmount).amount); if (raw !== null) accounts.set(part[j]!, raw); } else accounts.delete(part[j]!); });
    }
    const uniqOwners = [...new Set([...owners.values()].filter((x): x is string => !!x))];
    const ownerProgram = new Map<string, string | null>();
    for (let i = 0; i < uniqOwners.length; i += 100) {
      const part = uniqOwners.slice(i, i + 100);
      const r = asObj(await this.call('getMultipleAccounts', [part, { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 0 } }]));
      asArr(r.value).forEach((acc, j) => ownerProgram.set(part[j]!, acc === null ? null : str(asObj(acc).owner)));
    }
    const sums: Record<HolderCategory, bigint> = { amm_pool: 0n, platform_vault: 0n, wallet: 0n, other_program: 0n, unknown_owner: 0n };
    const rows: Breakdown['accounts'] = [];
    for (const [account, raw] of accounts) {
      const owner = owners.get(account) ?? null;
      const prog = owner ? ownerProgram.get(owner) : undefined;
      const category: HolderCategory = vaults.has(account) ? 'amm_pool' : prog === SYSTEM_PROGRAM ? 'wallet' : prog && this.catalog.get(prog)?.kind === 'platform' ? 'platform_vault' : prog ? 'other_program' : 'unknown_owner';
      sums[category] += BigInt(raw);
      rows.push({ account, owner, raw, category, pool: vaults.get(account)?.poolId ?? null });
    }
    const examined = Object.values(sums).reduce((a, b) => a + b, 0n);
    const rest = BigInt(info.supply) - examined;
    return {
      slot: info.slot, decimals: info.decimals, supply: info.supply, ammPools: String(sums.amm_pool), platformVaults: String(sums.platform_vault), wallets: String(sums.wallet), otherPrograms: String(sums.other_program), unknownOwners: String(sums.unknown_owner),
      notExamined: String(rest < 0n ? 0n : rest), holdersSource, accounts: rows.sort((a, b) => (BigInt(b.raw) > BigInt(a.raw) ? 1 : BigInt(b.raw) < BigInt(a.raw) ? -1 : a.account.localeCompare(b.account))).slice(0, 40),
    };
  }

  /** Passa por todos os mints acompanhados. Falha de um não interrompe os demais. */
  async syncAll(): Promise<NonNullable<PoolDiscovery['lastRun']>> {
    const run = { at: this.iso(), tokens: 0, found: 0, notFound: 0, unavailable: 0 };
    for (const mint of this.tracked()) {
      run.tokens++;
      const r = await this.discover(mint).catch(() => null);
      if (r?.status === 'POOLS_FOUND') run.found++; else if (r?.status === 'POOL_NOT_FOUND') run.notFound++; else run.unavailable++;
    }
    this.lastRun = run;
    return run;
  }
  start(everyMs: number): void {
    if (this.running) return;
    this.running = true;
    const tick = (): void => { if (!this.running) return; void this.syncAll().catch(() => undefined).finally(() => { if (this.running) { this.timer = setTimeout(tick, everyMs); this.timer.unref?.(); } }); };
    tick();
  }
  stop(): void { this.running = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  status(): { sources: string[]; tracked: number; lastRun: PoolDiscovery['lastRun']; counts: Record<PoolStatus, number> } {
    const counts: Record<PoolStatus, number> = { POOLS_FOUND: 0, POOL_NOT_FOUND: 0, UNAVAILABLE: 0 };
    for (const t of this.list()) counts[t.status]++;
    return { sources: this.sources.map((s) => s.id), tracked: this.tracked().length, lastRun: this.lastRun, counts };
  }
}

/** Alterações de preço de um pool, da mais recente para a mais antiga: cada compra/venda com a variação sobre a anterior. */
export function priceChanges(p: PoolRecord): { signature: string; slot: string; time: number | null; kind: 'buy' | 'sell'; price: string; changePct: number | null }[] {
  const out: ReturnType<typeof priceChanges> = [];
  let prev: string | null = null;
  for (const o of p.operations) {
    if ((o.kind !== 'buy' && o.kind !== 'sell') || o.price === null) continue;
    const ch = prev !== null && cmp(parse(prev), parse('0')) > 0 ? pct(parse(o.price), parse(prev)) : null;
    out.push({ signature: o.signature, slot: o.slot, time: o.time, kind: o.kind, price: o.price, changePct: ch === null ? null : Math.round((ch - 100) * 100) / 100 });
    prev = o.price;
  }
  return out.reverse();
}
