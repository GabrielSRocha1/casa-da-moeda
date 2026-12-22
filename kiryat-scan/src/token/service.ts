import { ChainIntelError, isChainError } from '../model/errors.ts';
import { amountFromRaw, type Amount } from '../model/amount.ts';
import type { ChainIntelligence } from '../core/service.ts';
import type { Token, Transfer } from '../model/types.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { analyzeEvm, analyzeSolana } from './analyze.ts';
import { BURN_ADDRESSES, buckets, buildEntries, concentration, isBurnAddress, pct, scanIndex, type IndexScan, type IntelIndex, type RawHolder } from './holders.ts';
import { isDecimal, summarizeHistory, valueUsd } from './market.ts';
import { buildRisk } from './risk.ts';
import type {
  AddressLabelEntry, AddressLabels, Fact, HolderEntry, HolderSource, HoldersInfo, IssuanceInfo, MarketInfo, Origin, PermissionsInfo, PoolRow, PoolSource, PriceHistorySource, SupplyInfo, SupplySource,
  TokenProfile, TradeActivity, TransferRow, TransferStats
} from './types.ts';

export type IntelBackend = Pick<ChainIntelligence, 'listNetworks' | 'getToken' | 'getContract' | 'getTransfers' | 'getTokenBalances'>;

export interface TokenIntelOptions {
  backend: IntelBackend;
  /** Índices próprios por rede (hoje: Solana). Só `query` é usado. */
  localIndexes?: Record<string, { query: IntelIndex }>;
  holders?: HolderSource;
  pools?: PoolSource;
  prices?: PriceHistorySource;
  supply?: SupplySource;
  labels?: AddressLabels;
  now?: () => number;
  cacheMs?: number;
  sourceTimeoutMs?: number;
  /** Amostra de transferências recentes pedidas ao nó (padrão 100). */
  transferSample?: number;
  /** Máximo de registros do índice lidos para reconstruir saldos (padrão 200 000). */
  maxIndexTransfers?: number;
  thresholds?: Partial<{ top1Elevated: number; top1Caution: number; top10Caution: number; lowLiquidityUsd: number }>;
}
export interface ProfileOptions { priceDays?: number; holdersLimit?: number }

const LEGEND: Record<Origin, string> = {
  onchain: 'Lido da blockchain (ou reconstruído do índice próprio com verificação cruzada).',
  'third-party': 'Informado por uma fonte externa configurada pelo operador; o Kiryat não o verificou.',
  estimated: 'Calculado pelo Kiryat a partir de outros dados; o método e seus limites estão em "basis".',
  unavailable: 'Não há dado. O motivo está em "reason".',
};
const ZERO_LIKE = /^(0x0{40}|0x0{36}dead)$/i;

const onchain = <T>(value: T, source: string, extra: Partial<Fact<T>> = {}): Fact<T> => ({ origin: 'onchain', value, source, asOf: null, ...extra });
const third = <T>(value: T, source: string, asOf: string | null, extra: Partial<Fact<T>> = {}): Fact<T> => ({ origin: 'third-party', value, source, asOf, ...extra });
const est = <T>(value: T, basis: string, extra: Partial<Fact<T>> = {}): Fact<T> => ({ origin: 'estimated', value, source: 'kiryat', asOf: null, basis, ...extra });
const na = <T>(reason: string, extra: Partial<Fact<T>> = {}): Fact<T> => ({ origin: 'unavailable', value: null, source: null, asOf: null, reason, ...extra });

export class TokenIntelligence {
  private readonly o: TokenIntelOptions;
  private readonly cache: TtlCache;
  private readonly now: () => number;
  private readonly th: { top1Elevated: number; top1Caution: number; top10Caution: number; lowLiquidityUsd: number };

  constructor(o: TokenIntelOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.cache = new TtlCache(this.now, 200);
    this.th = { top1Elevated: 50, top1Caution: 20, top10Caution: 80, lowLiquidityUsd: 10_000, ...o.thresholds };
  }

  async profile(network: string, id: string, po: ProfileOptions = {}): Promise<TokenProfile> {
    const days = clamp(po.priceDays ?? 30, 1, 365);
    const hl = clamp(po.holdersLimit ?? 50, 1, 200);
    return this.cache.get(`p|${network}|${id}|${days}|${hl}`, this.o.cacheMs ?? 20_000, () => this.build(network, id, days, hl));
  }

  // ───────────────────────── montagem ─────────────────────────
  private async build(network: string, id: string, days: number, hl: number): Promise<TokenProfile> {
    const info = this.o.backend.listNetworks().find((n) => n.descriptor.networkId === network);
    if (!info) throw new ChainIntelError('not_found', `unknown network "${network}"`);
    if (!info.configured) throw new ChainIntelError('not_configured', `network "${network}" is not enabled in this instance`, { network });
    if (info.capabilities?.token.level === 'unsupported') throw new ChainIntelError('unsupported_feature', `${info.descriptor.name} adapter does not support token queries`, { network });
    const family = info.descriptor.family;
    const token = await this.o.backend.getToken(network, id); // entidade-base: erros sobem
    const tid = token.id;
    const src = `rpc:${network}`;
    const totalRaw = token.totalSupply?.raw != null ? BigInt(token.totalSupply.raw) : null;
    const dec = token.decimals;

    const idx = this.o.localIndexes?.[network]?.query ?? null;
    const idxScan = idx && family === 'solana' ? this.safe(() => scanIndex(idx, tid, this.o.maxIndexTransfers ?? 200_000)) : null;

    const [sample, burned, labelsBal, perms, holders, pools, price, hist, circ3] = await Promise.all([
      this.transferSample(network, tid),
      this.burnedBalance(network, family, tid, dec),
      this.lockedBalance(network, tid, dec),
      this.permissions(network, family, token),
      this.holdersOf(network, family, tid, dec, totalRaw, idxScan, hl),
      this.poolsOf(network, tid),
      this.priceOf(network, tid),
      this.historyOf(network, tid, days),
      this.circulatingFrom3p(network, tid, dec),
    ]);

    const identity = this.identity(network, token, src);
    const supply = this.supply(token, burned, labelsBal, circ3, src);
    const issuance = this.issuance(sample, idxScan, dec, family);
    const transfers = this.transfersFacts(sample, dec);
    const market = this.market(price, hist, supply, pools.pools, pools.activity, days);

    const conc = holders.top.value ? holders.concentration : null;
    const risk = buildRisk({
      permissions: perms.value ? { findings: perms.value.findings, analyzed: true } : { findings: [], analyzed: false, reason: perms.reason ?? 'análise indisponível' },
      concentration: conc && conc.value ? { value: conc.value, origin: conc.origin } : null,
      holdersComplete: holders.complete, holdersAvailable: !!holders.top.value, totalSupplyKnown: totalRaw !== null,
      liquidityUsd: market.liquidity.value?.value ?? null, poolSourceConfigured: !!this.o.pools, poolsFound: market.pools.value ? market.pools.value.length : null,
      mintedInWindow: issuance.events.value ? issuance.events.value.some((e) => e.kind === 'mint') : false, thresholds: this.th,
    });
    const used = new Set<string>([src]);
    for (const f of [holders.top, holders.count, market.price, market.pools, market.priceHistory, supply.circulating, idxScan ? issuance.events : null]) if (f?.source && (f.origin === 'onchain' || f.origin === 'third-party')) used.add(f.source);
    return {
      network, id: tid, generatedAt: new Date(this.now()).toISOString(), identity, supply,
      holders: { count: holders.count, top: holders.top, concentration: holders.concentration, buckets: holders.buckets },
      transfers, issuance, market, permissions: perms,
      risk: { origin: 'estimated', value: risk, source: 'kiryat', asOf: null, basis: 'Regras do Kiryat aplicadas aos fatos acima; limites numéricos são heurísticas documentadas, não padrões da indústria.' },
      provenance: { legend: LEGEND, sourcesUsed: [...used] },
    };
  }

  // ── identidade ──
  private identity(network: string, t: Token, src: string): TokenProfile['identity'] {
    const selfDecl = 'Nome e símbolo são autodeclarados pelo contrato: qualquer token pode usar qualquer nome ou símbolo.';
    const str = (v: string | null, what: string, warn: string[] = []): Fact<string> => (v ? onchain(v, src, warn.length ? { warnings: warn } : {}) : na(`${what} não retornado pelo contrato/mint`));
    return {
      network, contract: t.id,
      standard: str(t.standard, 'padrão'),
      name: str(t.name, 'nome', [selfDecl]),
      symbol: str(t.symbol, 'símbolo', [selfDecl]),
      decimals: t.decimals === null ? na('decimais não retornados') : onchain(t.decimals, src),
    };
  }

  // ── supply ──
  private supply(t: Token, burned: Fact<Amount>, locked: { amount: Amount | null; entries: number; reason?: string }, circ3: Fact<Amount>, src: string): SupplyInfo {
    const total: Fact<Amount> = t.totalSupply ? onchain(t.totalSupply, src, { basis: 'totalSupply informado pelo contrato/mint (já exclui o que foi queimado por função de burn).' }) : na('supply total não retornado');
    let circulating: SupplyInfo['circulating'];
    if (circ3.value) circulating = third({ amount: circ3.value, method: 'third-party' }, circ3.source!, circ3.asOf, { warnings: ['Valor informado por terceiros; não foi verificado on-chain.'] });
    else if (t.totalSupply && t.totalSupply.raw !== null) {
      const tot = BigInt(t.totalSupply.raw);
      const b = burned.value?.raw ? BigInt(burned.value.raw) : 0n;
      const l = locked.amount?.raw ? BigInt(locked.amount.raw) : 0n;
      const raw = tot > b + l ? tot - b - l : 0n;
      const amount = amountFromRaw(raw, t.decimals);
      const withLocked = locked.entries > 0 && !!locked.amount;
      circulating = est({ amount, method: withLocked ? 'total-minus-burned-and-locked' : 'upper-bound' }, withLocked ? `supply total − saldos em endereços de queima por convenção${burned.value ? '' : ' (não lidos)'} − saldos de ${locked.entries} endereço(s) rotulado(s) pelo operador como bloqueado/tesouraria.` : 'supply total − saldos em endereços de queima por convenção. NÃO considera vesting, tesouraria ou bloqueios desconhecidos: é um LIMITE SUPERIOR, não o supply circulante verificado.', { warnings: burned.value ? [] : ['Saldos de queima não puderam ser lidos; o limite superior pode estar acima.'] });
    } else circulating = na('sem supply total, o circulante não pode ser calculado', { requires: 'SupplySource configurada' });
    return { total, burned, circulating };
  }

  private async burnedBalance(network: string, family: string, tid: string, dec: number | null): Promise<Fact<Amount>> {
    const addrs = BURN_ADDRESSES[family];
    if (!addrs) return na(`sem endereços de queima por convenção conhecidos para a família ${family}`);
    let sum = 0n, ok = 0;
    const fails: string[] = [];
    await Promise.all(addrs.map(async (a) => {
      try {
        const r = await this.o.backend.getTokenBalances(network, a, { tokens: [tid], limit: 5 });
        const b = r.items.find((x) => x.asset.id?.toLowerCase() === tid.toLowerCase());
        if (b?.amount.raw) sum += BigInt(b.amount.raw);
        ok++;
      } catch (e) { fails.push(msg(e)); }
    }));
    if (ok === 0) return na(`saldos dos endereços de queima não puderam ser lidos (${fails[0] ?? 'erro'})`, { retriable: true });
    return onchain(amountFromRaw(sum, dec), `rpc:${network}`, { basis: `Soma dos saldos nos endereços de queima por convenção (${addrs.join(', ')}). Tokens destruídos por função de burn já saem do supply total e não aparecem aqui.`, ...(ok < addrs.length ? { warnings: [`${addrs.length - ok} endereço(s) de queima não puderam ser lidos.`] } : {}) });
  }

  private async lockedBalance(network: string, tid: string, dec: number | null): Promise<{ amount: Amount | null; entries: number; reason?: string }> {
    const entries: AddressLabelEntry[] = (this.o.labels?.list(network) ?? []).filter((e) => e.kind === 'locked' || e.kind === 'treasury').slice(0, 20);
    if (entries.length === 0) return { amount: null, entries: 0 };
    let sum = 0n, ok = 0;
    await Promise.all(entries.map(async (e) => {
      try { const r = await this.o.backend.getTokenBalances(network, e.address, { tokens: [tid], limit: 5 }); const b = r.items.find((x) => x.asset.id?.toLowerCase() === tid.toLowerCase()); if (b?.amount.raw) sum += BigInt(b.amount.raw); ok++; } catch { /* conta como não lido */ }
    }));
    return ok === entries.length ? { amount: amountFromRaw(sum, dec), entries: ok } : { amount: null, entries: 0, reason: 'nem todos os endereços rotulados puderam ser lidos' };
  }

  private async circulatingFrom3p(network: string, tid: string, dec: number | null): Promise<Fact<Amount>> {
    const s = this.o.supply;
    if (!s) return na('nenhuma fonte de supply circulante configurada', { requires: 'SupplySource' });
    const r = await this.guard(s.id, () => s.circulating(network, tid));
    if (!r.ok) return na(r.reason, { retriable: true });
    if (!r.value || !/^\d{1,40}$/.test(r.value.raw)) return na(`${s.id} não informou supply circulante`);
    return third(amountFromRaw(r.value.raw, dec), s.id, r.value.asOf);
  }

  // ── transferências ──
  private async transferSample(network: string, tid: string): Promise<{ rows: TransferRow[]; source: string; fail: string | null; window: string; raw: Transfer[] }> {
    const n = clamp(this.o.transferSample ?? 100, 10, 100);
    try {
      const p = await this.o.backend.getTransfers(network, { asset: tid, limit: n });
      const rows = p.items.map((t): TransferRow => ({ txHash: t.txHash, index: t.index, from: t.from, to: t.to, amount: t.amount.value, block: t.block?.number ?? null, time: t.timestamp?.iso ?? null, kind: kindOf(t) }));
      return { rows, source: `rpc:${network}`, fail: null, window: `as ${rows.length} transferências mais recentes retornadas pelo nó`, raw: p.items };
    } catch (e) {
      return { rows: [], source: `rpc:${network}`, fail: msg(e), window: '', raw: [] };
    }
  }

  private transfersFacts(s: { rows: TransferRow[]; source: string; fail: string | null; window: string; raw: Transfer[] }, dec: number | null): TokenProfile['transfers'] {
    if (s.fail) return { recent: na(`transferências indisponíveis: ${s.fail}`, { retriable: true }), stats: na('sem transferências para calcular estatísticas') };
    const uniq = new Set<string>();
    let vol = 0n, largest: { txHash: string; raw: bigint } | null = null;
    for (const t of s.raw) {
      if (t.from) uniq.add(t.from);
      if (t.to) uniq.add(t.to);
      if (t.amount.raw) { const r = BigInt(t.amount.raw); vol += r; if (!largest || r > largest.raw) largest = { txHash: t.txHash, raw: r }; }
    }
    const times = s.rows.map((r) => r.time).filter((x): x is string => !!x).sort();
    const stats: TransferStats = { sampleSize: s.rows.length, uniqueAddresses: uniq.size, largest: largest ? { txHash: largest.txHash, amount: amountFromRaw(largest.raw, dec).value } : null, volume: amountFromRaw(vol, dec).value, windowFrom: times[0] ?? null, windowTo: times.at(-1) ?? null };
    return {
      recent: onchain(s.rows, s.source, { basis: `Janela: ${s.window}. Não é o histórico completo.` }),
      stats: s.rows.length ? est(stats, 'Somas e contagens sobre a amostra de transferências recentes acima; não representam volume total nem holders únicos.') : na('nenhuma transferência retornada'),
    };
  }

  // ── emissão e queima ──
  private issuance(s: { rows: TransferRow[]; source: string; fail: string | null }, ix: IndexScan | null, dec: number | null, family: string): IssuanceInfo {
    if (ix) {
      const events: TransferRow[] = [...ix.mints, ...ix.burns].sort((a, b) => (BigInt(a.block) > BigInt(b.block) ? -1 : 1)).slice(0, 50).map((m) => ({ txHash: m.txHash, index: m.index, from: m.from, to: m.to, amount: amountFromRaw(m.raw, dec).value, block: m.block, time: m.time ? new Date(m.time * 1000).toISOString() : null, kind: m.kind as 'mint' | 'burn' }));
      const win = `blocos ${ix.window.from}–${ix.window.to} do índice Kiryat${ix.truncated ? ` (leitura truncada em ${ix.records} registros)` : ''}`;
      const sum = (a: { raw: string }[]): string => amountFromRaw(a.reduce((x, y) => x + BigInt(y.raw), 0n), dec).value;
      return {
        events: onchain(events, 'kiryat-index', { basis: `Eventos de mint/burn dentro da cobertura: ${win}.`, ...(ix.truncated ? { warnings: ['Leitura truncada: pode haver eventos fora da janela.'] } : {}) }),
        mintedInWindow: onchain(sum(ix.mints), 'kiryat-index', { basis: `Soma exata dos mints em ${win}; não é o total histórico.` }),
        burnedInWindow: onchain(sum(ix.burns), 'kiryat-index', { basis: `Soma exata dos burns em ${win}; não é o total histórico.` }),
      };
    }
    if (s.fail) { const r = `transferências indisponíveis: ${s.fail}`; return { events: na(r, { retriable: true }), mintedInWindow: na(r), burnedInWindow: na(r) }; }
    if (family !== 'evm') { const r = 'mint/burn só são identificados em transferências para/de endereços zero (EVM) ou pelo índice próprio (Solana)'; return { events: na(r, { requires: 'índice próprio ou indexador com instruções de mint/burn' }), mintedInWindow: na(r), burnedInWindow: na(r) }; }
    const ev = s.rows.filter((r) => r.kind !== 'transfer');
    const sum = (k: 'mint' | 'burn'): string => amountFromRaw(ev.filter((r) => r.kind === k).reduce((a, r) => a + toRaw(r.amount, dec), 0n), dec).value;
    const basis = `Mint = transferência a partir do endereço zero; burn = para zero/0x…dEaD. Janela: apenas as ${s.rows.length} transferências mais recentes inspecionadas — emissões antigas não aparecem.`;
    return { events: onchain(ev, s.source, { basis, warnings: ['Janela limitada às transferências recentes.'] }), mintedInWindow: onchain(sum('mint'), s.source, { basis }), burnedInWindow: onchain(sum('burn'), s.source, { basis }) };
  }

  // ── permissões ──
  private async permissions(network: string, family: string, t: Token): Promise<Fact<PermissionsInfo>> {
    const src = `rpc:${network}`;
    try {
      if (family === 'solana') {
        const r = analyzeSolana(t);
        return r.analyzed ? onchain({ findings: r.findings, method: 'Leitura direta da conta do mint (autoridades e extensões Token-2022). Resultado exato.' }, src) : na(r.reason ?? 'análise indisponível');
      }
      if (family === 'evm') {
        const main = await this.o.backend.getContract(network, t.id);
        const impl = main.implementation && main.standards.includes('eip1967-proxy') ? await this.o.backend.getContract(network, main.implementation).catch(() => null) : null;
        const r = analyzeEvm({ main, impl });
        return r.analyzed ? onchain({ findings: r.findings, method: 'Heurística por bytecode: seletores de função (PUSH4) comparados a assinaturas conhecidas de capacidades administrativas, mais leitura de owner()/paused() quando existem. Não é auditoria e não lê a lógica.' }, src, { warnings: ['Seletor presente ≠ função acessível ou em uso; seletor ausente ≠ garantia de ausência.'] }) : na(r.reason ?? 'análise indisponível');
      }
      return na(`análise de permissões ainda não implementada para a família ${family}`, { requires: 'adaptador com acesso ao bytecode/estado de administração do token' });
    } catch (e) { return na(`análise de permissões falhou: ${msg(e)}`, { retriable: true }); }
  }

  // ── holders ──
  private async holdersOf(network: string, family: string, tid: string, dec: number | null, totalRaw: bigint | null, ix: IndexScan | null, limit: number): Promise<{ top: Fact<HolderEntry[]>; count: Fact<number>; concentration: Fact<ReturnType<typeof concentration>>; buckets: Fact<ReturnType<typeof buckets>>; complete: boolean | null }> {
    const labels = new Map((this.o.labels?.list(network) ?? []).map((e) => [e.address.toLowerCase(), e]));
    const labelOf = (a: string): HolderEntry['label'] => {
      const l = labels.get(a.toLowerCase());
      if (l) return { label: l.label, kind: l.kind, source: l.source };
      return isBurnAddress(family, a) ? { label: 'endereço de queima', kind: 'burn', source: 'convention' } : null;
    };
    const finish = (rows: RawHolder[], origin: Origin, source: string, asOf: string | null, count: Fact<number>, basis: string, warnings: string[], complete: boolean | null) => {
      const all = buildEntries(rows, totalRaw, dec, labelOf);
      const top = all.slice(0, limit);
      const mk = <T>(v: T, extra: Partial<Fact<T>> = {}): Fact<T> => ({ origin, value: v, source, asOf, basis, ...(warnings.length ? { warnings } : {}), ...extra });
      return { top: mk(top), count, concentration: mk(concentration(all, totalRaw, dec), { basis: `${basis} Métricas sobre ${all.length} carteira(s) com saldo; participação sempre sobre o supply TOTAL.` }), buckets: mk(buckets(all, totalRaw)), complete };
    };
    const none = (reason: string, req?: string) => ({ top: na<HolderEntry[]>(reason, req ? { requires: req } : {}), count: na<number>(reason), concentration: na<ReturnType<typeof concentration>>(reason), buckets: na<ReturnType<typeof buckets>>(reason), complete: null as boolean | null });
    // 1) reconstrução pelo índice, aceita como on-chain só se fechar com o supply total
    if (ix) {
      const rows: RawHolder[] = [...ix.balances].filter(([, v]) => v > 0n).map(([address, raw]) => ({ address, raw }));
      const sum = rows.reduce((a, r) => a + r.raw, 0n);
      const closes = !ix.truncated && ix.negatives === 0 && totalRaw !== null && sum === totalRaw;
      if (closes) return finish(rows, 'onchain', 'kiryat-index', null, onchain(rows.length, 'kiryat-index', { basis: 'Carteiras com saldo > 0 reconstruídas do índice; a soma bate exatamente com o supply total on-chain.' }), `Saldos reconstruídos de ${ix.records} movimentações indexadas (blocos ${ix.window.from}–${ix.window.to}); soma = supply total (verificado).`, ix.holdersByTokenAccount ? ['Alguns saldos estão por conta de token (dono não identificado): uma mesma pessoa pode aparecer em várias linhas.'] : [], true);
      if (!this.o.holders) {
        const cover = totalRaw && totalRaw > 0n ? pct(sum, totalRaw) : null;
        return finish(rows, 'estimated', 'kiryat-index', null, est(rows.length, 'Limite inferior: só conta carteiras vistas pelo índice.'), `Reconstrução PARCIAL: o índice cobre os blocos ${ix.window.from}–${ix.window.to} e não fecha com o supply total${cover !== null ? ` (cobre ${cover}% do supply)` : ''}${ix.truncated ? '; leitura truncada' : ''}${ix.negatives ? `; ${ix.negatives} saldo(s) negativo(s) indicam histórico anterior à cobertura` : ''}.`, ['Dado parcial: concentrações reais podem ser diferentes.'], false);
      }
    }
    // 2) fonte de terceiros
    const hs = this.o.holders;
    if (hs) {
      const r = await this.guard(hs.id, () => hs.holders(network, tid, { limit: 200 }));
      if (!r.ok) return none(r.reason);
      const rows: RawHolder[] = r.value.items.filter((h) => /^\d{1,40}$/.test(h.raw)).map((h) => ({ address: String(h.address).slice(0, 128), raw: BigInt(h.raw), label: typeof h.label === 'string' ? h.label.slice(0, 80) : null }));
      return finish(rows, 'third-party', hs.id, r.value.asOf, r.value.count !== null && Number.isInteger(r.value.count) && r.value.count >= 0 ? third(r.value.count, hs.id, r.value.asOf) : na('a fonte não informou a contagem total'), `Lista informada por ${hs.id}; não verificada on-chain.`, [`Lista de terceiros (${rows.length} carteiras); o Kiryat não a verificou.`], null);
    }
    return none('não há como listar holders: exige indexador da cadeia completa ou fonte de terceiros', 'HolderSource ou índice próprio cobrindo toda a vida do token');
  }

  // ── mercado ──
  private async poolsOf(network: string, tid: string): Promise<{ pools: Fact<PoolRow[]>; activity: Fact<TradeActivity> }> {
    const s = this.o.pools;
    if (!s) return { pools: na('nenhuma fonte de pools configurada', { requires: 'PoolSource' }), activity: na('nenhuma fonte de atividade de negociação configurada', { requires: 'PoolSource com activity()' }) };
    const r = await this.guard(s.id, () => s.pools(network, tid));
    const pools: Fact<PoolRow[]> = r.ok ? third(r.value.items.slice(0, 50).map(cleanPool), s.id, r.value.asOf, { basis: `Pools identificadas por ${s.id}. Cobertura limitada à dessa fonte.` }) : na(r.reason, { retriable: true });
    let activity: Fact<TradeActivity>;
    if (!s.activity) activity = na(`${s.id} não oferece atividade de compra e venda`);
    else {
      const a = await this.guard(s.id, () => s.activity!(network, tid));
      activity = a.ok ? (a.value ? third(cleanActivity(a.value.data), s.id, a.value.asOf) : na(`${s.id} não tem atividade para este token`)) : na(a.reason, { retriable: true });
    }
    return { pools, activity };
  }
  private async priceOf(network: string, tid: string): Promise<Fact<{ value: string; unit: 'USD' }>> {
    const s = this.o.prices;
    if (!s) return na('nenhuma fonte de preços confiável configurada', { requires: 'PriceHistorySource' });
    const r = await this.guard(s.id, () => s.current(network, tid));
    if (!r.ok) return na(r.reason, { retriable: true });
    if (!r.value || !isDecimal(r.value.usd)) return na(`${s.id} não tem preço válido para este token`);
    return third({ value: r.value.usd, unit: 'USD' as const }, s.id, r.value.asOf);
  }
  private async historyOf(network: string, tid: string, days: number): Promise<Fact<ReturnType<typeof summarizeHistory> & { days: number }>> {
    const s = this.o.prices;
    if (!s) return na('nenhuma fonte de preços confiável configurada', { requires: 'PriceHistorySource' });
    const r = await this.guard(s.id, () => s.history(network, tid, { days }));
    if (!r.ok) return na(r.reason, { retriable: true });
    const sum = summarizeHistory(r.value.points);
    return sum.points.length ? third({ ...sum, days }, s.id, r.value.asOf, { basis: 'Pontos validados (preços positivos, sem duplicatas); a variação percentual é calculada pelo Kiryat sobre eles.' }) : na(`${s.id} não retornou histórico válido`);
  }
  private market(price: Fact<{ value: string; unit: 'USD' }>, hist: MarketInfo['priceHistory'], supply: SupplyInfo, pools: Fact<PoolRow[]>, activity: Fact<TradeActivity>, days: number): MarketInfo {
    void days;
    let marketCap: MarketInfo['marketCap'] = na('sem preço, a capitalização não pode ser calculada', { requires: 'PriceHistorySource' });
    let fdv: MarketInfo['fullyDilutedValue'] = na('sem preço ou sem supply total, o valor totalmente diluído não pode ser calculado');
    if (price.value) {
      const c = supply.circulating.value;
      const mc = c ? valueUsd(c.amount, price.value.value) : null;
      if (mc && c) marketCap = est({ value: mc, unit: 'USD' as const, basis: 'circulating' as const }, `preço (${price.source}) × supply circulante (${c.method === 'third-party' ? 'informado por terceiros' : c.method === 'upper-bound' ? 'LIMITE SUPERIOR: o circulante real pode ser menor' : 'total − queimado − bloqueado'}).`, { asOf: price.asOf, ...(c.method === 'upper-bound' ? { warnings: ['Capitalização possivelmente superestimada: o supply circulante não foi verificado.'] } : {}) });
      else marketCap = na('supply circulante indisponível');
      const t = supply.total.value;
      const f = t ? valueUsd(t, price.value.value) : null;
      if (f) fdv = est({ value: f, unit: 'USD' as const }, `preço (${price.source}) × supply TOTAL (valor totalmente diluído; não é capitalização de mercado).`, { asOf: price.asOf });
    }
    let liquidity: MarketInfo['liquidity'] = na('liquidez depende de pools informadas por uma fonte', { requires: 'PoolSource' });
    if (pools.value) {
      const vals = pools.value.map((p) => p.liquidityUsd).filter(isDecimal);
      if (vals.length) liquidity = third({ value: vals.reduce((a, v) => addDec(a, v), '0'), unit: 'USD' as const }, pools.source!, pools.asOf, { basis: `Soma da liquidez informada em ${vals.length} de ${pools.value.length} pool(s); pools sem valor não entram.` });
      else liquidity = na(pools.value.length ? 'a fonte não informou liquidez das pools' : 'nenhuma pool identificada pela fonte');
    }
    return { price, priceHistory: hist, marketCap, fullyDilutedValue: fdv, liquidity, pools, tradeActivity: activity };
  }

  // ── utilidades ──
  private safe<T>(fn: () => T): T | null { try { return fn(); } catch { return null; } }
  private async guard<T>(id: string, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
    const ms = this.o.sourceTimeoutMs ?? 8000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([fn(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); })]);
      return { ok: true, value };
    } catch (e) { return { ok: false, reason: `a fonte ${id} falhou: ${msg(e)}` }; }
    finally { if (timer) clearTimeout(timer); }
  }
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Number.isFinite(n) ? Math.trunc(n) : lo));
const msg = (e: unknown): string => (isChainError(e) ? `${e.code}: ${e.message}` : e instanceof Error ? e.message.slice(0, 160) : 'erro').replace(/[\u0000-\u001f]/g, ' ');
const kindOf = (t: Transfer): TransferRow['kind'] => (t.from && t.from.toLowerCase() === '0x' + '0'.repeat(40) ? 'mint' : t.to && ZERO_LIKE.test(t.to) ? 'burn' : 'transfer');
const toRaw = (value: string, dec: number | null): bigint => { const [i, f = ''] = value.split('.'); return BigInt(i + f.padEnd(dec ?? 0, '0').slice(0, dec ?? 0)); };
const addDec = (a: string, b: string): string => { const sa = (a.split('.')[1] ?? '').length, sb = (b.split('.')[1] ?? '').length; const s = Math.max(sa, sb); const n = (x: string): bigint => BigInt(x.replace('.', '') + '0'.repeat(s - (x.split('.')[1] ?? '').length)); const r = (n(a) + n(b)).toString().padStart(s + 1, '0'); return s ? `${r.slice(0, -s)}.${r.slice(-s)}` : r; };
const cap = (s: unknown, n = 80): string | null => (typeof s === 'string' && s ? s.slice(0, n).replace(/[\u0000-\u001f]/g, ' ') : null);
const cleanPool = (p: PoolRow): PoolRow => ({ address: cap(p.address, 128) ?? '', dex: cap(p.dex), pair: cap(p.pair), liquidityUsd: isDecimal(p.liquidityUsd) ? p.liquidityUsd : null, volume24hUsd: isDecimal(p.volume24hUsd) ? p.volume24hUsd : null, createdAt: cap(p.createdAt, 40) });
const cleanActivity = (a: TradeActivity): TradeActivity => ({ window: '24h', buys: Number.isInteger(a.buys) && a.buys! >= 0 ? a.buys : null, sells: Number.isInteger(a.sells) && a.sells! >= 0 ? a.sells : null, buyVolumeUsd: isDecimal(a.buyVolumeUsd) ? a.buyVolumeUsd : null, sellVolumeUsd: isDecimal(a.sellVolumeUsd) ? a.sellVolumeUsd : null });
