import type { ExternalProviders } from '../external/providers.ts';
import type { TokenIndexQuery } from '../indexer/token-query.ts';
import { ChainIntelError, isChainError } from '../model/errors.ts';
import { tokenPoolsView, type PoolDiscovery, type TokenPools } from '../pools/index.ts';
import type { PriceEngine, PriceReport } from '../price/engine.ts';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const units = (raw: string, dec: number): string => { const s = raw.padStart(dec + 1, '0'); const f = dec ? s.slice(s.length - dec).replace(/0+$/, '') : ''; return s.slice(0, s.length - dec) + (f ? '.' + f : ''); };

/** Nome e símbolo conhecidos do registro sincronizado (valor da rede; o do Ident só quando a rede não tem). */
export interface KnownToken { name: string | null; symbol: string | null; origin: 'onchain' | 'kiryat-ident' | null; identityStatus: string | null }
export interface UniversalApiOptions {
  price: PriceEngine;
  discovery: PoolDiscovery;
  /** Nome/símbolo/status por mint, do registro de identidade sincronizado. Ausente = sem registro. */
  known?: (mint: string) => KnownToken | null;
  /** Índice por token (holders e transações). Sem ele, esses dois recursos respondem `available: false`. */
  index?: TokenIndexQuery;
  external?: ExternalProviders;
  /** Estado dos endpoints de RPC e dos indexadores, já sem dados administrativos. */
  indexers?: () => { finalizedSlot: string | null; lastError: boolean; mints: number } | null;
  now?: () => number;
}

/** Resposta padrão de um token. Campo sem informação confiável vem `null` — nunca zero nem US$ 1 no lugar. */
export interface TokenSummary {
  network: 'solana';
  mint: string;
  name: string | null;
  symbol: string | null;
  identityStatus: string | null;
  priceReferenceUsd: string | null;
  marketPriceUsd: string | null;
  reserveValueUsd: string | null;
  poolLiquidityUsd: string | null;
  circulatingSupply: string | null;
  totalSupply: string | null;
  volume24hUsd: string | null;
  priceSource: string | null;
  poolId: string | null;
  timestamp: string | null;
  dataConfidence: 'high' | 'medium' | 'low' | 'none';
  marketStatus: string;
  /** De onde veio cada campo e por que algum está vazio. */
  provenance: Record<string, unknown>;
}
export const SUMMARY_NOTICE = 'Campo sem informação confiável vem null. marketPriceUsd só é preenchido no estado PRICE_AVAILABLE; nos demais, o último valor observado aparece em provenance.marketPrice.unconfirmedUsd, com o motivo. Preço de referência, preço de mercado, reservas e liquidez são grandezas independentes.';

/**
 * Kiryat Universal Token & Market API: a mesma informação que o Scan já calcula (identidade, preço, pools, índice),
 * entregue por token num formato único. É uma fachada: não tem regra de preço própria.
 */
export class UniversalApi {
  private readonly o: UniversalApiOptions;
  private readonly now: () => number;
  constructor(o: UniversalApiOptions) { this.o = o; this.now = o.now ?? Date.now; }

  /** Valida o formato e exige que o mint seja acompanhado. Mint de fora não dispara nenhuma consulta. */
  mint(raw: string): string {
    if (!B58.test(raw)) throw new ChainIntelError('invalid_address', 'mint is not a valid Solana address');
    if (!this.o.discovery.tracked().includes(raw)) throw new ChainIntelError('not_found', 'TOKEN_NOT_TRACKED: this mint is not registered in Kiryat Ident nor listed by the operator');
    return raw;
  }

  private summarize(mint: string, r: PriceReport | null, tp: TokenPools | null): TokenSummary {
    const d = (r ?? {}) as Record<string, any>;
    const k = this.o.known?.(mint) ?? null;
    const listing = d.externalListing?.state === 'ok' && d.externalListing.known ? d.externalListing : null;
    const m = d.marketPrice ?? null, ref = d.referencePrice ?? null, res = d.reserveValue ?? null, liq = d.poolLiquidity ?? null, circ = d.circulatingSupply ?? null;
    const state: string = r ? r.state : 'PRICE_UNAVAILABLE';
    const confirmed = state === 'PRICE_AVAILABLE' && m?.usd ? (m.usd as string) : null;
    // volume: só o que uma fonte externa declarou para cada pool conferido; sem declaração, null
    const vols = (tp?.pools ?? []).map((p) => p.volume24hUsd[0]).filter((q): q is { source: string; value: string } => !!q && Number.isFinite(Number(q.value)) && Number(q.value) >= 0);
    const volume = vols.length ? String(Math.round(vols.reduce((s, q) => s + Number(q.value), 0) * 100) / 100) : null;
    const name = k?.name ?? listing?.name ?? null, symbol = k?.symbol ?? listing?.symbol ?? null;
    return {
      network: 'solana', mint, name, symbol,
      identityStatus: k?.identityStatus ?? d.identityStatus ?? tp?.identityStatus ?? null,
      priceReferenceUsd: ref?.usd ?? null,
      marketPriceUsd: confirmed,
      reserveValueUsd: res?.usd ?? null,
      poolLiquidityUsd: liq?.usd ?? null,
      circulatingSupply: circ?.amount ?? null,
      totalSupply: circ?.components?.totalSupplyRaw !== undefined && typeof circ.decimals === 'number' ? units(String(circ.components.totalSupplyRaw), circ.decimals) : null,
      volume24hUsd: volume,
      priceSource: confirmed ? m.source : ref?.usd ? ref.source : null,
      poolId: m?.pool ?? liq?.pool ?? null,
      timestamp: (confirmed ? m.timestamp : null) ?? d.generatedAt ?? tp?.checkedAt ?? null,
      dataConfidence: confirmed ? m.reliability : 'none',
      marketStatus: state,
      provenance: {
        name: name === null ? null : k?.name ? k.origin : 'third-party:jupiter-tokens',
        identity: k ? 'kiryat-ident (sincronizado e conferido na rede pelo Scan)' : null,
        priceReference: ref ? { source: ref.source, method: ref.method, reliability: ref.reliability, vault: ref.pool } : { reason: d.referenceUnavailableReason ?? (r ? 'NO_REFERENCE_POLICY_ONCHAIN' : 'NOT_COMPUTED_YET') },
        marketPrice: m ? { source: m.source, method: m.method, reliability: m.reliability, reasons: m.reasons, unconfirmedUsd: confirmed ? null : m.usd, unconfirmedBecause: confirmed ? null : state } : { reason: (d.stateReasons ?? [r ? 'PRICE_UNAVAILABLE' : 'NOT_COMPUTED_YET']).join(', ') },
        reserveValue: res ? { source: res.source, vault: res.vault } : { reason: 'NO_VERIFIED_RESERVE_ONCHAIN' },
        poolLiquidity: liq ? { source: liq.source, reasons: liq.reasons } : { reason: 'NOT_COMPUTED_YET' },
        supply: circ ? { source: circ.source, method: circ.method, complete: circ.complete } : { reason: 'SUPPLY_NOT_READ' },
        volume24h: volume === null ? { reason: 'NO_VOLUME_REPORTED_BY_ANY_SOURCE' } : { origin: 'third-party', sources: [...new Set(vols.map((q) => q.source))], note: 'Declarado por fonte externa; não conferido na rede.' },
      },
    };
  }

  /** Relatório de preço sem refazer a descoberta de pools (para listagens). null = o token ainda não foi examinado. */
  private async peek(mint: string): Promise<{ r: PriceReport | null; tp: TokenPools | null }> {
    const tp = this.o.discovery.get(mint);
    if (!tp) return { r: null, tp: null };
    try { return { r: await this.o.price.report(mint, { refresh: false }), tp }; } catch (e) { if (isChainError(e)) return { r: null, tp }; throw e; }
  }

  async list(q: { cursor?: string | undefined; limit?: number | undefined }): Promise<Record<string, unknown>> {
    if (q.cursor !== undefined && !B58.test(q.cursor)) throw new ChainIntelError('invalid_input', 'cursor is invalid');
    const limit = q.limit ?? 20;
    if (limit < 1 || limit > 50) throw new ChainIntelError('invalid_input', 'limit must be between 1 and 50');
    const all = this.o.discovery.tracked().slice().sort();
    const rest = q.cursor ? all.filter((m) => m > q.cursor!) : all;
    const page = rest.slice(0, limit);
    const items: TokenSummary[] = [];
    for (const mint of page) { const { r, tp } = await this.peek(mint); items.push(this.summarize(mint, r, tp)); }
    return { items, nextCursor: rest.length > page.length ? page[page.length - 1]! : null, total: all.length, notice: SUMMARY_NOTICE };
  }

  private async full(raw: string): Promise<{ mint: string; r: PriceReport; tp: TokenPools; d: Record<string, any> }> {
    const mint = this.mint(raw);
    const r = await this.o.price.report(mint);
    return { mint, r, tp: this.o.discovery.get(mint)!, d: r as Record<string, any> };
  }
  async token(raw: string): Promise<Record<string, unknown>> {
    const { mint, r, tp } = await this.full(raw);
    return { ...this.summarize(mint, r, tp), notice: SUMMARY_NOTICE };
  }
  async price(raw: string): Promise<Record<string, unknown>> {
    const { mint, r, tp, d } = await this.full(raw);
    const s = this.summarize(mint, r, tp);
    return {
      network: s.network, mint, marketStatus: s.marketStatus, marketStatusMeaning: d.stateMeaning, statusReasons: d.stateReasons,
      priceReferenceUsd: s.priceReferenceUsd, marketPriceUsd: s.marketPriceUsd, priceSource: s.priceSource, poolId: s.poolId, timestamp: s.timestamp, dataConfidence: s.dataConfidence,
      reference: d.referencePrice, referenceUnavailableReason: d.referenceUnavailableReason, market: d.marketPrice, usdQuotes: d.usdQuotes, attribution: d.attribution ?? [], notice: SUMMARY_NOTICE,
    };
  }
  async market(raw: string): Promise<Record<string, unknown>> {
    const { mint, r, tp, d } = await this.full(raw);
    const s = this.summarize(mint, r, tp);
    return {
      network: s.network, mint, marketStatus: s.marketStatus, marketStatusMeaning: d.stateMeaning, statusReasons: d.stateReasons, dataConfidence: s.dataConfidence,
      marketPriceUsd: s.marketPriceUsd, volume24hUsd: s.volume24hUsd, poolLiquidityUsd: s.poolLiquidityUsd, poolId: s.poolId, timestamp: s.timestamp,
      spotUsd: d.marketPrice?.spotUsd ?? null, twapUsd: d.marketPrice?.twapUsd ?? null, flags: d.marketPrice?.flags ?? [], poolsUsed: d.marketPrice?.poolsUsed ?? [],
      externalComparison: d.marketPrice?.externalComparison ?? [], externalQuotes: d.externalQuotesForToken, externalListing: d.externalListing ?? null,
      provenance: { marketPrice: s.provenance.marketPrice, volume24h: s.provenance.volume24h }, attribution: d.attribution ?? [], notice: SUMMARY_NOTICE,
    };
  }
  async liquidity(raw: string): Promise<Record<string, unknown>> {
    const { mint, d } = await this.full(raw);
    return { network: 'solana', mint, poolLiquidityUsd: d.poolLiquidity?.usd ?? null, timestamp: d.poolLiquidity?.timestamp ?? null, liquidity: d.poolLiquidity, notice: 'Liquidez de pool é o saldo dos cofres de pools AMM conferidos. Reserva do cofre da plataforma NÃO é liquidez.' };
  }
  async reserves(raw: string): Promise<Record<string, unknown>> {
    const { mint, d } = await this.full(raw);
    return {
      network: 'solana', mint, reserveValueUsd: d.reserveValue?.usd ?? null, priceReferenceUsd: d.referencePrice?.usd ?? null, timestamp: d.reserveValue?.timestamp ?? null,
      reserve: d.reserveValue, reference: d.referencePrice, unavailableReason: d.reserveValue ? null : d.referenceUnavailableReason ?? 'NO_VERIFIED_RESERVE_ONCHAIN',
      notice: 'Só entra reserva conferida na rede. Ter reserva não torna o token igual a US$ 1 e não é liquidez de negociação.',
    };
  }
  async supply(raw: string): Promise<Record<string, unknown>> {
    const { mint, r, tp, d } = await this.full(raw);
    const s = this.summarize(mint, r, tp);
    return { network: 'solana', mint, circulatingSupply: s.circulatingSupply, totalSupply: s.totalSupply, supply: d.circulatingSupply };
  }
  async pools(raw: string): Promise<Record<string, unknown>> {
    const mint = this.mint(raw);
    return tokenPoolsView(await this.o.discovery.ensure(mint));
  }
  private indexed(mint: string): TokenIndexQuery | null {
    const q = this.o.index;
    return q && q.followed(mint)?.state === 'ok' ? q : null;
  }
  holders(raw: string, limit: number | undefined): Record<string, unknown> {
    const mint = this.mint(raw);
    if (limit !== undefined && (limit < 1 || limit > 100)) throw new ChainIntelError('invalid_input', 'limit must be between 1 and 100');
    const q = this.indexed(mint);
    if (!q) return { network: 'solana', mint, available: false, reason: 'TOKEN_NOT_INDEXED', total: null, items: null, note: 'Este servidor não mantém o índice de contas deste token. Nenhum número é estimado.' };
    return { network: 'solana', mint, available: true, reason: null, ...q.holders(mint, limit !== undefined ? { limit } : {}), note: 'Saldo por DONO. Um dono pode ser um programa (pool, cofre), não uma pessoa. Só transações finalizadas.' };
  }
  transactions(raw: string, page: { cursor?: string | undefined; limit?: number | undefined }): Record<string, unknown> {
    const mint = this.mint(raw);
    if (page.limit !== undefined && (page.limit < 1 || page.limit > 100)) throw new ChainIntelError('invalid_input', 'limit must be between 1 and 100');
    const q = this.indexed(mint);
    if (!q) return { network: 'solana', mint, available: false, reason: 'TOKEN_NOT_INDEXED', items: null, nextCursor: null, note: 'Este servidor não mantém o índice de transações deste token.' };
    return { network: 'solana', mint, available: true, reason: null, ...q.transactions(mint, { ...(page.cursor ? { cursor: page.cursor } : {}), ...(page.limit !== undefined ? { limit: page.limit } : {}) }), note: 'Inclui transações que falharam (success=false). Só transações finalizadas.' };
  }

  /** Saúde da rede e das fontes, sem nenhum dado administrativo (sem URL de nó, sem chave, sem cota). */
  async health(): Promise<Record<string, unknown>> {
    const at = new Date(this.now()).toISOString();
    let slot: string | null = null, rpc: 'ok' | 'unavailable' = 'unavailable';
    try {
      const r = await this.o.discovery.read('getAccountInfo', [TOKEN_PROGRAM, { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 0 } }]);
      const s = Number(r?.context?.slot);
      if (Number.isFinite(s) && s > 0) { slot = String(s); rpc = 'ok'; }
    } catch { /* fica unavailable */ }
    const st = this.o.discovery.status();
    const providers = this.o.external ? this.o.external.status().providers.map((p) => ({ id: p.id, health: p.health })) : [];
    const down = providers.filter((p) => p.health === 'down' || p.health === 'auth_invalid').length;
    const idx = this.o.indexers?.() ?? null;
    return {
      network: 'solana', status: rpc !== 'ok' ? 'unavailable' : down > 0 || st.lastRun === null ? 'degraded' : 'ok', timestamp: at,
      rpc: { state: rpc, finalizedSlot: slot },
      pools: { trackedTokens: st.tracked, lastSyncAt: st.lastRun?.at ?? null, counts: st.counts },
      index: idx ? { state: idx.lastError ? 'degraded' : 'ok', finalizedSlot: idx.finalizedSlot, tokens: idx.mints } : null,
      providers,
    };
  }
}
