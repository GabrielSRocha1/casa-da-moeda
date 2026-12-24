import { ChainIntelError } from '../model/errors.ts';
import type { Balance, Transfer } from '../model/types.ts';
import type { ScanBackend } from '../scan/service.ts';
import type { PriceSource } from '../scan/types.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { add, cmp, fmt, isDec, mul, parse, pct, sum, ZERO } from '../util/decimal.ts';
import { chainConfidence, combine, NONE, priceConfidence } from './reliability.ts';
import { rejectSecrets } from './secrets.ts';
import type { Confidence, DistItem, EntrySnapshot, FxSource, Holding, ListResult, Movement, PFact, PortfolioEntry, PortfolioSnapshot, TxRow } from './types.ts';

export interface PortfolioServiceOptions {
  backend: ScanBackend;
  /** Preço USD por ativo (operador-fornecido). Sem isto não há avaliação. */
  prices?: PriceSource;
  /**
   * Identidade de um token pelo ENDEREÇO (registro Kiryat, já conferido na rede). Preenche nome, situação e — só quando a
   * rede não informou — o símbolo. Nunca casa por símbolo: símbolos são autodeclarados e podem ser falsificados.
   */
  known?: (network: string, id: string) => { name: string | null; symbol: string | null; identityStatus: string } | null;
  /** Cotação USD→moeda fiduciária (operador-fornecida). Sem isto, só USD. */
  fx?: FxSource;
  now?: () => number;
  /** Cache de leituras (padrão 20 s). Deixe curto: não prometemos tempo real, mas também não escondemos a idade. */
  cacheTtlMs?: number;
  /** Idade máxima de um preço para ser considerado "dentro do prazo" (padrão 15 min). */
  priceFreshMs?: number;
  maxEntries?: number;
  maxTokensPerEntry?: number;
  /** Máximo de páginas de saldos de token por endereço (padrão 4 × 100). */
  maxBalancePages?: number;
}
const bad = (m: string): ChainIntelError => new ChainIntelError('invalid_input', m);
const FIAT = /^[A-Z]{3}$/;

/** Chave estável do ativo, SEM usar o símbolo (símbolos são autodeclarados e podem ser falsificados). */
export const assetKey = (network: string, id: string | null): string => `${network}|${id ?? 'native'}`;
const FIAT_DP = 2, USD_DP = 2;

export class PortfolioService {
  private readonly o: Required<Pick<PortfolioServiceOptions, 'cacheTtlMs' | 'priceFreshMs' | 'maxEntries' | 'maxTokensPerEntry' | 'maxBalancePages'>> & PortfolioServiceOptions;
  private readonly now: () => number;
  private readonly cache: TtlCache;
  private readonly seen = new Map<string, number>();

  constructor(o: PortfolioServiceOptions) {
    this.o = { cacheTtlMs: 20_000, priceFreshMs: 15 * 60_000, maxEntries: 20, maxTokensPerEntry: 25, maxBalancePages: 4, ...o };
    this.now = o.now ?? Date.now;
    this.cache = new TtlCache(this.now, 500);
  }

  capabilities(): { prices: string | null; fx: string | null; maxEntries: number; maxTokensPerEntry: number } {
    return { prices: this.o.prices?.id ?? null, fx: this.o.fx?.id ?? null, maxEntries: this.o.maxEntries, maxTokensPerEntry: this.o.maxTokensPerEntry };
  }

  /** `net:endereço[:tok1+tok2],…` — o endereço de redes sem ":" no endereço. Rejeita segredos antes de qualquer processamento. */
  parseItems(raw: string): PortfolioEntry[] {
    rejectSecrets([raw, ...raw.split(/[,:+]/)]);
    if (!raw.trim()) throw bad('items is required');
    const out: PortfolioEntry[] = [];
    for (const part of raw.split(',')) {
      const seg = part.trim().split(':');
      if (seg.length < 2 || seg.length > 3) throw bad('each item must be network:address[:token+token]');
      const [network, address, toks] = seg as [string, string, string | undefined];
      if (!/^[a-z0-9-]{2,40}$/.test(network)) throw bad('invalid network id');
      const tokens = toks ? toks.split('+').filter(Boolean) : undefined;
      out.push({ network, address, ...(tokens?.length ? { tokens } : {}) });
    }
    return out;
  }

  private entries(es: PortfolioEntry[]): PortfolioEntry[] {
    if (!Array.isArray(es) || !es.length) throw bad('at least one address is required');
    if (es.length > this.o.maxEntries) throw bad(`at most ${this.o.maxEntries} addresses per request`);
    rejectSecrets(es.flatMap((e) => [e.address, ...(e.tokens ?? []), e.label ?? '']));
    const seen = new Set<string>();
    const out: PortfolioEntry[] = [];
    for (const e of es) {
      if (typeof e.network !== 'string' || typeof e.address !== 'string') throw bad('invalid item');
      if (e.address.length > 200) throw bad('address too long');
      const tokens = (e.tokens ?? []).slice(0, this.o.maxTokensPerEntry);
      let canon: string;
      try { canon = this.o.backend.normalizeAddress(e.network, e.address).canonical; } catch (x) { if (x instanceof ChainIntelError) throw x; throw bad('invalid address'); }
      const k = `${e.network}|${canon}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ network: e.network, address: canon, ...(e.label ? { label: e.label.slice(0, 80) } : {}), ...(tokens.length ? { tokens } : {}) });
    }
    return out;
  }

  private async cached<T>(k: string, fn: () => Promise<T>, refresh: boolean): Promise<{ v: T; at: number; hit: boolean }> {
    let ran = false;
    const ttl = refresh ? 0 : this.o.cacheTtlMs;
    const v = await this.cache.get(refresh ? `${k}#${this.now()}` : k, ttl, async () => { ran = true; const r = await fn(); this.seen.set(k, this.now()); return r; });
    if (this.seen.size > 2000) this.seen.clear();
    return { v, at: this.seen.get(k) ?? this.now(), hit: !ran };
  }

  // ───────── snapshot ─────────
  async snapshot(input: PortfolioEntry[], opt: { fiat?: string; refresh?: boolean } = {}): Promise<PortfolioSnapshot> {
    const es = this.entries(input);
    const fiatReq = (opt.fiat ?? 'USD').toUpperCase();
    if (!FIAT.test(fiatReq)) throw bad('fiat must be a 3-letter ISO-4217 code');
    const startedAt = this.now();
    const nets = new Map(this.o.backend.listNetworks().map((n) => [n.descriptor.networkId, n]));
    const reads = await Promise.all(es.map((e) => this.readEntry(e, nets.get(e.network), !!opt.refresh)));

    if (this.o.known) for (const r of reads) for (const h of r.snap.holdings) {
      if (h.kind !== 'token' || !h.id) continue;
      let k: ReturnType<NonNullable<PortfolioServiceOptions['known']>> = null;
      try { k = this.o.known(h.network, h.id); } catch { k = null; }
      if (k) { h.name = k.name; h.identityStatus = k.identityStatus; if (!h.symbol && k.symbol) h.symbol = k.symbol; }
    }
    // preço por ativo (uma consulta por ativo único)
    const keys = new Map<string, { network: string; id: string | null }>();
    for (const r of reads) for (const h of r.snap.holdings) keys.set(h.assetKey, { network: h.network, id: h.id });
    const prices = new Map<string, { usd: string; asOf: string | null; source: string; kind: 'market' | 'reference' | null } | null>();
    if (this.o.prices) {
      const ps = this.o.prices;
      await Promise.all([...keys].map(async ([k, v]) => {
        try {
          const p = await ps.usd(v.network, v.id);
          prices.set(k, p && isDec(p.usd) && cmp(parse(p.usd), ZERO) >= 0 ? { usd: p.usd, asOf: p.asOf ?? null, source: p.source ?? ps.id, kind: p.kind ?? null } : null);
        } catch { prices.set(k, null); }
      }));
    }
    // fiat
    let fx: { rate: string; asOf: string | null } | null = null;
    let fiatNote: string | null = null;
    if (fiatReq !== 'USD') {
      if (!this.o.fx) fiatNote = `Cotação de ${fiatReq} indisponível: nenhuma fonte de câmbio configurada. Valores exibidos em USD.`;
      else {
        try { const r = await this.o.fx.rate(fiatReq); if (r && isDec(r.rate) && cmp(parse(r.rate), ZERO) > 0) fx = r; else fiatNote = `A fonte de câmbio não tem cotação para ${fiatReq}. Valores exibidos em USD.`; }
        catch { fiatNote = `Falha ao consultar a fonte de câmbio para ${fiatReq}. Valores exibidos em USD.`; }
      }
    }
    const fxRate = fx ? parse(fx.rate) : null;

    const holdings: Holding[] = [];
    const confs: Confidence[] = [];
    const priceConfs: Confidence[] = [];
    for (const r of reads) {
      for (const h of r.snap.holdings) {
        const p = prices.get(h.assetKey) ?? null;
        if (p) {
          h.priceUsd = p.usd; h.priceSource = p.source; h.priceKind = p.kind; h.priceAsOf = p.asOf;
          const v = mul(parse(h.amount.value), parse(p.usd));
          h.valueUsd = fmt(v, USD_DP + 4);
          if (fxRate) h.valueFiat = fmt(mul(v, fxRate), FIAT_DP + 2);
          priceConfs.push(priceConfidence(p.asOf ? Date.parse(p.asOf) : null, this.now(), this.o.priceFreshMs));
        }
        holdings.push(h);
      }
      if (r.snap.wallet.origin === 'onchain') confs.push(r.snap.wallet.confidence);
    }
    const priced = holdings.filter((h) => h.valueUsd !== null);
    const unpricedH = holdings.filter((h) => h.valueUsd === null && cmp(parse(h.amount.value), ZERO) > 0);
    const totalUsd = sum(priced.map((h) => parse(h.valueUsd!)));
    const totalFiat = fxRate ? sum(priced.map((h) => parse(h.valueFiat!))) : null;
    const failed = reads.filter((r) => r.snap.wallet.origin === 'unavailable').length;
    const notices: string[] = [
      'Consultar um endereço público NÃO significa controlar a carteira. O Kiryat nunca pede seed phrase ou chave privada e não armazena credenciais.',
      'Os saldos são leituras pontuais via RPC e podem estar atrasados; cada dado traz fonte, horário da leitura e nível de confiabilidade. Não são saldos em tempo real.',
    ];
    if (!this.o.prices) notices.push('Nenhuma fonte de preços configurada: não há avaliação em moeda fiduciária, apenas quantidades.');
    else if (unpricedH.length) notices.push(`${unpricedH.length} posição(ões) sem preço informado pela fonte: ficam fora dos totais e das distribuições por valor.`);
    const refN = priced.filter((h) => h.priceKind === 'reference').length;
    if (refN) notices.push(`${refN} posição(ões) avaliada(s) pelo preço de referência do cofre (política do contrato, lida na rede). Não é preço de mercado nem valor líquido de resgate: a venda ao cofre desconta taxa.`);
    if (reads.some((r) => r.snap.tokens.value?.listing === 'explicit-only')) notices.push('Em algumas redes só é possível listar os tokens informados explicitamente; outros tokens do endereço podem existir e não aparecem aqui.');

    const totalConf = priced.length || !this.o.prices
      ? combine([...confs, ...priceConfs], ['valor estimado = quantidade lida × preço de terceiros' + (fx ? ' × câmbio de terceiros' : '')], 'medium')
      : NONE;
    const totals: PFact<{ usd: string; fiat: { currency: string; value: string } | null }> = priced.length
      ? { origin: 'estimated', value: { usd: fmt(totalUsd, USD_DP), fiat: totalFiat && fx ? { currency: fiatReq, value: fmt(totalFiat, FIAT_DP) } : null }, source: `kiryat:${this.o.prices!.id}${fx ? '+' + this.o.fx!.id : ''}`, asOf: new Date(this.now()).toISOString(), basis: 'Σ (quantidade on-chain × preço de terceiros)' + (fx ? ' × câmbio de terceiros' : '') + '. Posições sem preço ficam de fora.', confidence: { ...totalConf, reasons: fx && fx.asOf ? [...totalConf.reasons, `câmbio ${this.o.fx!.id} de ${fx.asOf}`] : totalConf.reasons } }
      : { origin: 'unavailable', value: null, source: null, asOf: null, reason: this.o.prices ? 'nenhuma posição com preço' : 'sem fonte de preços', requires: 'PriceSource configurada pelo operador', confidence: NONE };

    const dist = (by: (h: Holding) => { key: string; label: string }): PFact<DistItem[]> => {
      if (!priced.length) return { origin: 'unavailable', value: null, source: null, asOf: null, reason: totals.reason ?? 'sem preços', requires: 'PriceSource configurada pelo operador', confidence: NONE };
      const m = new Map<string, { label: string; usd: ReturnType<typeof parse>; fiat: ReturnType<typeof parse>; n: number }>();
      for (const h of priced) {
        const k = by(h);
        const cur = m.get(k.key) ?? { label: k.label, usd: ZERO, fiat: ZERO, n: 0 };
        cur.usd = add(cur.usd, parse(h.valueUsd!)); if (h.valueFiat) cur.fiat = add(cur.fiat, parse(h.valueFiat)); cur.n++;
        m.set(k.key, cur);
      }
      const items: DistItem[] = [...m].map(([key, v]) => ({ key, label: v.label, valueUsd: fmt(v.usd, USD_DP), valueFiat: fxRate ? fmt(v.fiat, FIAT_DP) : null, sharePct: pct(v.usd, totalUsd), holdings: v.n })).sort((a, b) => cmp(parse(b.valueUsd), parse(a.valueUsd)) || a.key.localeCompare(b.key));
      return { origin: 'estimated', value: items, source: totals.source, asOf: totals.asOf, basis: 'Participação sobre o total das posições com preço; ativos sem preço não entram.', confidence: totals.confidence };
    };
    const netName = (id: string) => nets.get(id)?.descriptor.name ?? id;
    const byNetwork = dist((h) => ({ key: h.network, label: netName(h.network) }));
    // ativos agrupados por (rede, id) — nunca pelo símbolo
    const byAsset = dist((h) => ({ key: h.assetKey, label: `${h.symbol ?? (h.kind === 'native' ? 'nativo' : 'token sem símbolo')} · ${netName(h.network)}` }));

    const gen = this.now();
    const ages = reads.map((r) => r.at);
    return {
      generatedAt: new Date(gen).toISOString(),
      freshness: { cached: reads.every((r) => r.hit) && reads.length > 0, ageMs: Math.max(0, gen - Math.min(...ages, gen)), notice: 'Leitura pontual; não é tempo real. A idade acima é a da leitura mais antiga usada.' },
      fiat: { requested: fiatReq, applied: fx ? fiatReq : 'USD', rate: fx?.rate ?? null, source: fx ? this.o.fx!.id : null, note: fiatNote },
      entries: reads.map((r) => r.snap),
      totals: totals as PortfolioSnapshot['totals'],
      coverage: { holdings: holdings.length, priced: priced.length, unpriced: unpricedH.map((h) => ({ network: h.network, id: h.id, symbol: h.symbol })), entriesOk: reads.length - failed, entriesFailed: failed },
      byNetwork, byAsset, notices: [...notices, ...(startedAt ? [] : [])],
    };
  }

  private async readEntry(e: PortfolioEntry, info: ReturnType<ScanBackend['listNetworks']>[number] | undefined, refresh: boolean): Promise<{ snap: EntrySnapshot; at: number; hit: boolean }> {
    const key = `${e.network}|${e.address}`;
    const base = { key, network: e.network, networkName: info?.descriptor.name ?? e.network, address: e.address, label: e.label ?? null, nativeSymbol: info?.descriptor.nativeAsset.symbol ?? '', verification: info?.verification ?? null };
    const unavailable = <T,>(reason: string, retriable = true): PFact<T> => ({ origin: 'unavailable', value: null, source: null, asOf: null, reason, retriable, confidence: NONE });
    if (!info || !info.configured) {
      const reason = !info ? 'rede desconhecida' : 'rede não habilitada neste servidor';
      return { snap: { ...base, readAt: null, wallet: unavailable(reason, false), tokens: unavailable(reason, false), holdings: [] }, at: this.now(), hit: false };
    }
    const tokensKey = (e.tokens ?? []).slice().sort().join('+');
    const r = await this.cached(`snap:${key}:${tokensKey}`, async () => {
      const b = this.o.backend;
      const w = await b.getWallet(e.network, e.address);
      const holdings: Holding[] = [];
      const mk = (bal: { asset: Balance['asset']; amount: Balance['amount']; atBlock: string | null }, kind: 'native' | 'token'): Holding => ({ key: `${key}|${bal.asset.id ?? 'native'}`, assetKey: assetKey(e.network, bal.asset.id), network: e.network, address: e.address, kind, id: bal.asset.id, symbol: bal.asset.symbol ?? (kind === 'native' ? info.descriptor.nativeAsset.symbol : null), name: null, identityStatus: null, decimals: bal.asset.decimals, amount: bal.amount, atBlock: bal.atBlock, priceUsd: null, priceSource: null, priceKind: null, priceAsOf: null, valueUsd: null, valueFiat: null });
      if (w.nativeBalance) holdings.push(mk({ asset: { kind: 'native', id: null, symbol: info.descriptor.nativeAsset.symbol, decimals: info.descriptor.nativeAsset.decimals, standard: null }, amount: w.nativeBalance, atBlock: null }, 'native'));
      const cap = info.capabilities?.tokenBalances;
      let listing: 'complete' | 'explicit-only' = cap?.level === 'partial' ? 'explicit-only' : 'complete';
      let truncated = false;
      let tokErr: string | null = null;
      if (cap && cap.level === 'unsupported') tokErr = cap.reason ?? 'tokens não suportados nesta rede';
      else if (listing === 'explicit-only' && !e.tokens?.length) { /* sem lista explícita: só nativo */ }
      else {
        try {
          let cursor: string | undefined; let pages = 0;
          do {
            const pg = await b.getTokenBalances(e.network, e.address, { limit: 100, ...(cursor ? { cursor } : {}), ...(e.tokens?.length ? { tokens: e.tokens } : {}) });
            for (const bal of pg.items) if (bal.asset.kind === 'token') holdings.push(mk(bal, 'token'));
            cursor = pg.nextCursor ?? undefined; pages++;
          } while (cursor && pages < this.o.maxBalancePages);
          truncated = !!cursor;
        } catch (x) { tokErr = x instanceof ChainIntelError ? x.message : 'falha ao listar tokens'; }
      }
      return { w, holdings, listing, truncated, tokErr };
    }, refresh).catch((x: unknown) => ({ err: x instanceof ChainIntelError ? x : null }));
    if ('err' in r) {
      const code = r.err?.code ?? 'internal';
      return { snap: { ...base, readAt: null, wallet: unavailable(`falha ao ler o endereço (${code}): ${(r.err?.message ?? 'erro inesperado').slice(0, 160)}`, r.err?.retriable ?? true), tokens: unavailable('endereço não lido'), holdings: [] }, at: this.now(), hit: false };
    }
    const { w, holdings, listing, truncated, tokErr } = r.v;
    const readAt = new Date(r.at).toISOString();
    const conf = chainConfidence({ status: info.status, verification: info.verification, listing, truncated });
    const src = `rpc:${e.network}`;
    const hasList = !tokErr;
    return {
      at: r.at, hit: r.hit,
      snap: {
        ...base, readAt, holdings,
        wallet: { origin: 'onchain', value: { exists: w.exists, isContract: w.isContract, sequence: w.sequence }, source: src, asOf: readAt, confidence: chainConfidence({ status: info.status, verification: info.verification }) , basis: 'saldo nativo lido do nó RPC da rede (leitura pontual)' },
        tokens: hasList
          ? { origin: 'onchain', value: { listing, trackedTokens: e.tokens ?? [], truncated }, source: src, asOf: readAt, confidence: conf, basis: listing === 'complete' ? 'todas as contas de token do endereço' : 'somente tokens informados explicitamente (a rede não permite descobrir todos sem indexador)', ...(listing === 'explicit-only' ? { requires: 'indexador de tokens para listar todos os ativos do endereço' } : {}) }
          : { origin: 'unavailable', value: null, source: null, asOf: null, reason: tokErr!, retriable: true, confidence: NONE },
      },
    };
  }

  // ───────── movimentações e transações ─────────
  async movements(input: PortfolioEntry[], opt: { limit?: number; refresh?: boolean } = {}): Promise<ListResult<Movement>> {
    const es = this.entries(input);
    const per = Math.min(Math.max(opt.limit ?? 25, 1), 100);
    const nets = new Map(this.o.backend.listNetworks().map((n) => [n.descriptor.networkId, n]));
    const out: Movement[] = [];
    const status: ListResult<Movement>['perAddress'] = [];
    await Promise.all(es.map(async (e) => {
      const key = `${e.network}|${e.address}`;
      const info = nets.get(e.network);
      if (!info?.configured) { status.push({ key, state: 'unavailable', reason: 'rede não habilitada', source: null }); return; }
      try {
        const r = await this.cached(`mv:${key}:${per}`, () => this.o.backend.getTransfers(e.network, { address: e.address, limit: per }), !!opt.refresh);
        for (const t of r.v.items) {
          const m = this.toMovement(e, t, info.descriptor.nativeAsset.symbol);
          if (m) out.push(m);
        }
        const partial = info.capabilities?.transfers.level !== 'supported' || r.v.warnings.length > 0 || r.v.nextCursor !== null;
        status.push({ key, state: partial ? 'partial' : 'ok', ...(partial ? { reason: [info.capabilities?.transfers.reason, ...r.v.warnings, r.v.nextCursor ? `há mais movimentos além dos ${per} exibidos` : ''].filter(Boolean).join(' · ').slice(0, 400) } : {}), source: `rpc:${e.network}` });
      } catch (x) { status.push({ key, state: 'unavailable', reason: x instanceof ChainIntelError ? x.message.slice(0, 200) : 'falha ao consultar', source: null }); }
    }));
    out.sort((a, b) => (Date.parse(b.time ?? '') || 0) - (Date.parse(a.time ?? '') || 0) || a.txHash.localeCompare(b.txHash) || a.index.localeCompare(b.index));
    // o mesmo movimento pode aparecer duas vezes se os dois lados estão no portfólio: mantemos uma linha por (endereço, tx, índice)
    return { items: out, perAddress: status.sort((a, b) => a.key.localeCompare(b.key)), shownPerAddress: per };
  }
  private toMovement(e: PortfolioEntry, t: Transfer, nativeSymbol: string): Movement | null {
    if (t.asset.kind === 'nft') return null;
    const from = t.from === e.address, to = t.to === e.address;
    if (!from && !to) return null;
    return { network: e.network, address: e.address, txHash: t.txHash, index: t.index, time: t.timestamp?.iso ?? null, block: t.block?.number ?? null, direction: from && to ? 'self' : from ? 'out' : 'in', kind: t.asset.kind === 'native' ? 'native' : 'token', assetId: t.asset.id, symbol: t.asset.symbol ?? (t.asset.kind === 'native' ? nativeSymbol : null), amount: t.amount.value, counterparty: from && to ? e.address : from ? t.to : t.from };
  }

  async transactions(input: PortfolioEntry[], opt: { limit?: number; refresh?: boolean } = {}): Promise<ListResult<TxRow>> {
    const es = this.entries(input);
    const per = Math.min(Math.max(opt.limit ?? 25, 1), 100);
    const nets = new Map(this.o.backend.listNetworks().map((n) => [n.descriptor.networkId, n]));
    const out: TxRow[] = [];
    const status: ListResult<TxRow>['perAddress'] = [];
    await Promise.all(es.map(async (e) => {
      const key = `${e.network}|${e.address}`;
      const info = nets.get(e.network);
      if (!info?.configured) { status.push({ key, state: 'unavailable', reason: 'rede não habilitada', source: null }); return; }
      if (info.capabilities?.history.level === 'unsupported') { status.push({ key, state: 'unavailable', reason: `histórico não suportado: ${info.capabilities.history.reason ?? ''}${info.capabilities.history.requires ? ` (requer: ${info.capabilities.history.requires})` : ''}`.slice(0, 400), source: null }); return; }
      try {
        const r = await this.cached(`tx:${key}:${per}`, () => this.o.backend.getHistory(e.network, e.address, { limit: per }), !!opt.refresh);
        for (const t of r.v.items) out.push({ network: e.network, address: e.address, hash: t.hash, status: t.status, block: t.block?.number ?? null, time: t.timestamp?.iso ?? null });
        const partial = info.capabilities?.history.level !== 'supported' || r.v.warnings.length > 0 || r.v.nextCursor !== null;
        status.push({ key, state: partial ? 'partial' : 'ok', ...(partial ? { reason: [info.capabilities?.history.reason, ...r.v.warnings, r.v.nextCursor ? `há mais transações além das ${per} exibidas` : ''].filter(Boolean).join(' · ').slice(0, 400) } : {}), source: `rpc:${e.network}` });
      } catch (x) { status.push({ key, state: 'unavailable', reason: x instanceof ChainIntelError ? x.message.slice(0, 200) : 'falha ao consultar', source: null }); }
    }));
    out.sort((a, b) => (Date.parse(b.time ?? '') || 0) - (Date.parse(a.time ?? '') || 0) || a.hash.localeCompare(b.hash));
    return { items: out, perAddress: status.sort((a, b) => a.key.localeCompare(b.key)), shownPerAddress: per };
  }
}
