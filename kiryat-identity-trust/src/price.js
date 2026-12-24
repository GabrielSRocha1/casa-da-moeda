// MÓDULO 5 — Price Intelligence. Cinco categorias SEMPRE separadas:
//  1) nominalValue   — valor nominal declarado pelo emissor
//  2) redemptionValue — valor de resgate contratual
//  3) marketPrice    — preço negociado, medido em fontes de mercado
//  4) referencePrice — preço de referência calculado (≥2 fontes, outliers removidos)
//  5) estimatedPrice — estimativa sem mercado ativo (rotulada como estimativa)
//  6) vaultPrice     — preço que o contrato do cofre pratica, lido na rede (política do ativo; não é preço de mercado)
// `displayPrice` não é uma sétima grandeza: só aponta qual das acima uma tela deve usar para avaliar um saldo
// (mercado quando existe; senão o preço do cofre), sempre com o `kind` de origem.
// Nunca há preço padrão/fictício: sem fonte confiável, os campos de mercado são null.
import { err } from './core/errors.js';
import { parseDec, fmtDec, mulScaled } from './core/decimal.js';

export const DEFAULT_PRICE_CONFIG = {
  maxAgeMs: 15 * 60_000,       // cotação mais velha que isto não conta como preço de mercado
  minLiquidityUsd: 1_000,       // pools com menos liquidez são rejeitados
  outlierPct: 10,               // desvio máximo vs. mediana (com ≥3 fontes)
  minSourcesForReference: 2,
  staleMaxMs: 6 * 3600_000,     // snapshot mais velho que isto deixa de ser servido como mercado
  refreshTtlMs: 60_000,
  sourceTimeoutMs: 8_000,
};

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (n) => { const s = n.toPrecision(12); return String(Number(s)); };

// ---------------- adapters de fonte ----------------
// Contrato: { id, name, kind, quote({network,address}) -> {price:number, currency:'USD', asOf:ms, liquidityUsd?, volume24hUsd?, poolAddress?, url?, asOfBasis?} }
// Todos devem lançar erro quando não houver dado — nunca devolver preço padrão.
// Opcional: vaultQuote({network,address}) -> {price:'decimal', currency:'USD', asOf:ms, vaultAddress, programId?, phase?, feeBps?, method?, url?}
const GT_NET = { solana: 'solana', ethereum: 'eth', bsc: 'bsc', polygon: 'polygon_pos', arbitrum: 'arbitrum', base: 'base', optimism: 'optimism', avalanche: 'avax' };
const DS_NET = { solana: 'solana', ethereum: 'ethereum', bsc: 'bsc', polygon: 'polygon', arbitrum: 'arbitrum', base: 'base', optimism: 'optimism', avalanche: 'avalanche' };
const CG_NET = { solana: 'solana', ethereum: 'ethereum', bsc: 'binance-smart-chain', polygon: 'polygon-pos', arbitrum: 'arbitrum-one', base: 'base', optimism: 'optimistic-ethereum', avalanche: 'avalanche' };

async function getJson(fetchFn, url, headers, timeoutMs) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers: { accept: 'application/json', ...headers }, signal: ctl.signal });
    if (!res.ok) throw err('SOURCE_HTTP_ERROR', `HTTP ${res.status}`, 502);
    return await res.json();
  } finally { clearTimeout(t); }
}

export function geckoTerminalSource({ fetchFn = globalThis.fetch, clock = Date.now, timeoutMs = 8000 } = {}) {
  return {
    id: 'geckoterminal', name: 'GeckoTerminal', kind: 'dex_aggregator',
    async quote({ network, address }) {
      const net = GT_NET[network]; if (!net) throw err('SOURCE_UNSUPPORTED_NETWORK', network);
      const url = `https://api.geckoterminal.com/api/v2/networks/${net}/tokens/${address}`;
      const a = (await getJson(fetchFn, url, {}, timeoutMs))?.data?.attributes;
      const price = Number(a?.price_usd);
      if (!Number.isFinite(price) || price <= 0) throw err('SOURCE_NO_PRICE', 'Sem preço.');
      return { price, currency: 'USD', asOf: clock(), asOfBasis: 'fetch_time', liquidityUsd: a.total_reserve_in_usd != null ? Number(a.total_reserve_in_usd) : undefined, volume24hUsd: a.volume_usd?.h24 != null ? Number(a.volume_usd.h24) : undefined, url };
    },
  };
}

export function dexScreenerSource({ fetchFn = globalThis.fetch, clock = Date.now, timeoutMs = 8000 } = {}) {
  return {
    id: 'dexscreener', name: 'DEX Screener', kind: 'dex_aggregator',
    async quote({ network, address }) {
      const chain = DS_NET[network]; if (!chain) throw err('SOURCE_UNSUPPORTED_NETWORK', network);
      const url = `https://api.dexscreener.com/latest/dex/tokens/${address}`;
      const pairs = ((await getJson(fetchFn, url, {}, timeoutMs))?.pairs ?? [])
        .filter((p) => p.chainId === chain && p.baseToken?.address?.toLowerCase() === address.toLowerCase() && Number(p.priceUsd) > 0)
        .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
      if (!pairs.length) throw err('SOURCE_NO_PRICE', 'Sem par com preço em USD.');
      const p = pairs[0];
      return { price: Number(p.priceUsd), currency: 'USD', asOf: clock(), asOfBasis: 'fetch_time', liquidityUsd: p.liquidity?.usd, volume24hUsd: p.volume?.h24, poolAddress: p.pairAddress, url };
    },
  };
}

export function coinGeckoSource({ fetchFn = globalThis.fetch, clock = Date.now, apiKey = null, pro = false, timeoutMs = 8000 } = {}) {
  return {
    id: 'coingecko', name: 'CoinGecko', kind: 'aggregator',
    async quote({ network, address }) {
      const p = CG_NET[network]; if (!p) throw err('SOURCE_UNSUPPORTED_NETWORK', network);
      const host = pro ? 'pro-api.coingecko.com' : 'api.coingecko.com';
      const url = `https://${host}/api/v3/simple/token_price/${p}?contract_addresses=${address}&vs_currencies=usd&include_last_updated_at=true&include_24hr_vol=true`;
      const headers = apiKey ? { [pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: apiKey } : {};
      const j = await getJson(fetchFn, url, headers, timeoutMs);
      const e = j[address.toLowerCase()] ?? j[address];
      if (!e || !(e.usd > 0)) throw err('SOURCE_NO_PRICE', 'Sem preço.');
      return { price: e.usd, currency: 'USD', asOf: e.last_updated_at ? e.last_updated_at * 1000 : clock(), asOfBasis: e.last_updated_at ? 'source_timestamp' : 'fetch_time', volume24hUsd: e.usd_24h_vol, url };
    },
  };
}

// ---------------- agregação pura ----------------
export function aggregateQuotes(results, cfg, now) {
  const considered = []; const excluded = [];
  for (const r of results) {
    if (!r.ok) { excluded.push({ source: r.sourceId, reason: 'SOURCE_ERROR', detail: r.error }); continue; }
    const q = r.quote;
    if (!(Number.isFinite(q.price) && q.price > 0)) { excluded.push({ source: r.sourceId, reason: 'INVALID_PRICE' }); continue; }
    if (q.currency !== 'USD') { excluded.push({ source: r.sourceId, reason: 'UNSUPPORTED_CURRENCY' }); continue; }
    if (!Number.isFinite(q.asOf) || now - q.asOf > cfg.maxAgeMs) { excluded.push({ source: r.sourceId, reason: 'STALE_QUOTE' }); continue; }
    if (q.asOf - now > 60_000) { excluded.push({ source: r.sourceId, reason: 'FUTURE_TIMESTAMP' }); continue; }
    if (q.liquidityUsd != null && q.liquidityUsd < cfg.minLiquidityUsd) { excluded.push({ source: r.sourceId, reason: 'LOW_LIQUIDITY', liquidityUsd: q.liquidityUsd }); continue; }
    considered.push({ source: r.sourceId, ...q });
  }
  let usable = considered;
  if (considered.length >= 3) {
    const med = median(considered.map((c) => c.price));
    usable = [];
    for (const c of considered) {
      if (Math.abs(c.price - med) / med * 100 > cfg.outlierPct) excluded.push({ source: c.source, reason: 'OUTLIER', price: c.price, median: med });
      else usable.push(c);
    }
  }
  return { usable, excluded };
}

function confidenceFor(usable, cfg) {
  if (!usable.length) return 'none';
  const prices = usable.map((u) => u.price);
  const med = median(prices);
  const spreadPct = usable.length > 1 ? (Math.max(...prices) - Math.min(...prices)) / med * 100 : null;
  const sharedPool = usable.length > 1 && usable.every((u) => u.poolAddress && u.poolAddress === usable[0].poolAddress);
  const liqKnown = usable.every((u) => u.liquidityUsd != null);
  if (usable.length === 1) return 'low';
  if (spreadPct > 5) return 'low';
  if (usable.length >= 3 && spreadPct <= 1 && liqKnown && !sharedPool) return 'high';
  return 'medium';
}

export class PriceService {
  constructor({ store, clock, tokens, sources = [], config = {}, audit, getCoverage = null }) {
    Object.assign(this, { store, clock, tokens, sources, audit, getCoverage });
    this.cfg = { ...DEFAULT_PRICE_CONFIG, ...config };
    this.inflight = new Map();
  }

  /** Consulta todas as fontes em paralelo e grava um snapshot. Falhas isoladas não derrubam o serviço. */
  async refresh(key, actor = 'system') {
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = (async () => {
      const t = this.tokens.getByKey(key);
      const now = this.clock();
      const results = await Promise.all(this.sources.map(async (s) => {
        try {
          const quote = await Promise.race([
            s.quote({ network: t.network, address: t.address }),
            new Promise((_, rej) => setTimeout(() => rej(err('SOURCE_TIMEOUT', 'timeout')), s.timeoutMs ?? this.cfg.sourceTimeoutMs).unref?.()),
          ]);
          return { sourceId: s.id, sourceName: s.name, ok: true, quote };
        } catch (e) { return { sourceId: s.id, sourceName: s.name, ok: false, error: e.code ?? e.message }; }
      }));
      const { usable, excluded } = aggregateQuotes(results, this.cfg, now);
      // Preço do cofre: categoria à parte, da primeira fonte que o informar. Falha aqui não afeta o preço de mercado.
      let vault = null; const vaultErrors = [];
      for (const s of this.sources.filter((x) => typeof x.vaultQuote === 'function')) {
        try {
          const q = await Promise.race([
            s.vaultQuote({ network: t.network, address: t.address }),
            new Promise((_, rej) => setTimeout(() => rej(err('SOURCE_TIMEOUT', 'timeout')), s.timeoutMs ?? this.cfg.sourceTimeoutMs).unref?.()),
          ]);
          if (!q || q.currency !== 'USD' || typeof q.price !== 'string' || !/^\d+(\.\d+)?$/.test(q.price) || !(Number(q.price) > 0) || !Number.isFinite(q.asOf) || q.asOf - now > 60_000) { vaultErrors.push({ source: s.id, reason: 'INVALID_VAULT_QUOTE' }); continue; }
          vault = { source: s.id, price: q.price, currency: 'USD', asOf: q.asOf, asOfBasis: q.asOfBasis ?? null, vaultAddress: q.vaultAddress ?? null, programId: q.programId ?? null, phase: q.phase ?? null, feeBps: q.feeBps ?? null, method: q.method ?? null, url: q.url ?? null };
          break;
        } catch (e) { vaultErrors.push({ source: s.id, reason: e.code ?? 'SOURCE_ERROR' }); }
      }
      const snap = {
        key, takenAt: new Date(now).toISOString(), takenAtMs: now,
        usable: usable.map(({ source, price, currency, asOf, liquidityUsd, volume24hUsd, poolAddress, asOfBasis, url }) => ({ source, price, currency, asOf, liquidityUsd, volume24hUsd, poolAddress, asOfBasis, url })),
        excluded, sourcesQueried: this.sources.map((s) => s.id),
        vault, vaultErrors,
      };
      const hist = this.store.get('priceSnapshots', key) ?? { key, snapshots: [] };
      hist.snapshots.push(snap); hist.snapshots = hist.snapshots.slice(-200);
      this.store.put('priceSnapshots', key, hist);
      this.audit?.record({ actor, action: 'price.refreshed', target: key, details: { usable: usable.length, excluded: excluded.length } });
      return snap;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  latestSnapshot(key) { const h = this.store.get('priceSnapshots', key); return h?.snapshots.at(-1) ?? null; }
  /** Último snapshot que teve ao menos uma cotação utilizável (falhas posteriores não apagam o último dado bom). */
  latestGoodSnapshot(key) { const h = this.store.get('priceSnapshots', key); return [...(h?.snapshots ?? [])].reverse().find((s) => s.usable.length > 0) ?? null; }
  history(key, limit = 50) { return (this.store.get('priceSnapshots', key)?.snapshots ?? []).slice(-limit).reverse(); }

  /** Visão pública. Atualiza em linha se o snapshot estiver velho; em falha, serve o último (marcado stale). */
  async get(key, { autoRefresh = true } = {}) {
    const t = this.tokens.getByKey(key);
    let latest = this.latestSnapshot(key);
    let refreshError = null;
    const now = this.clock();
    if (autoRefresh && this.sources.length && (!latest || now - latest.takenAtMs > this.cfg.refreshTtlMs)) {
      try { latest = await this.refresh(key); } catch (e) { refreshError = e.code ?? e.message; }
    }
    const good = this.latestGoodSnapshot(key);
    const snap = good ?? latest;
    // O preço do cofre vem sempre da consulta mais recente (não do último snapshot com mercado).
    const out = this.compose(t, snap, refreshError, latest?.vault ?? null);
    if (latest && good && latest !== good && latest.takenAtMs > good.takenAtMs) {
      out.warnings.push({ code: 'LATEST_REFRESH_WITHOUT_USABLE_QUOTES', message: 'A atualização mais recente não obteve cotações utilizáveis; exibindo o último dado bom.', excluded: latest.excluded, attemptedAt: latest.takenAt });
    }
    return out;
  }

  compose(t, snap, refreshError = null, vaultQuote = snap?.vault ?? null) {
    const now = this.clock();
    const warnings = [];
    const nominal = t.pricing?.nominal ? { ...t.pricing.nominal, kind: 'declared_nominal', note: 'Valor declarado pelo emissor. Não é preço de mercado e não é garantia de resgate.' } : null;
    const redemption = t.pricing?.redemption ? { ...t.pricing.redemption, kind: 'contractual_redemption', note: 'Valor de resgate conforme condições contratuais. Depende de elegibilidade e disponibilidade de fundos de resgate.' } : null;

    let market = null; let reference = null; let estimated = null; let confidence = 'none';
    let snapshotAgeMs = null;
    if (snap) {
      snapshotAgeMs = now - snap.takenAtMs;
      const cfg = this.cfg;
      // Reaplica a regra de idade: a cotação pode ter envelhecido desde o snapshot.
      const usable = snap.usable.filter((u) => now - u.asOf <= cfg.staleMaxMs);
      const fresh = usable.filter((u) => now - u.asOf <= cfg.maxAgeMs);
      const stale = fresh.length === 0 && usable.length > 0;
      const set = fresh.length ? fresh : [];
      if (refreshError) warnings.push({ code: 'REFRESH_FAILED', detail: refreshError });
      if (stale) warnings.push({ code: 'STALE_DATA', message: 'Cotações existentes estão acima do limite de idade e não são apresentadas como preço de mercado.' });
      if (set.length) {
        confidence = confidenceFor(set, cfg);
        const prices = set.map((s) => s.price);
        const sources = set.map((s) => ({ source: s.source, price: fmt(s.price), asOf: new Date(s.asOf).toISOString(), asOfBasis: s.asOfBasis ?? null, liquidityUsd: s.liquidityUsd ?? null, volume24hUsd: s.volume24hUsd ?? null, poolAddress: s.poolAddress ?? null }));
        const sharedPool = set.length > 1 && set.every((u) => u.poolAddress && u.poolAddress === set[0].poolAddress);
        if (sharedPool) warnings.push({ code: 'SHARED_UNDERLYING_POOL', message: 'As fontes refletem o mesmo pool; não são evidências independentes.' });
        market = { kind: 'market', value: fmt(median(prices)), currency: 'USD', asOf: new Date(Math.min(...set.map((s) => s.asOf))).toISOString(), methodology: set.length > 1 ? 'median_of_fresh_quotes' : 'single_source_quote', confidence, sources };
        if (set.length >= cfg.minSourcesForReference && !sharedPool) {
          const spread = (Math.max(...prices) - Math.min(...prices)) / median(prices) * 100;
          reference = { kind: 'reference', value: fmt(median(prices)), currency: 'USD', asOf: market.asOf, methodology: `median_of_${set.length}_independent_sources_outliers_removed(>${cfg.outlierPct}%)`, spreadPct: Number(spread.toFixed(4)), confidence, sources: sources.map((s) => s.source) };
        } else warnings.push({ code: 'REFERENCE_UNAVAILABLE', message: `Preço de referência exige ≥${cfg.minSourcesForReference} fontes independentes e frescas.` });
        if (set.length === 1) warnings.push({ code: 'SINGLE_SOURCE', message: 'Apenas uma fonte disponível; confiança baixa.' });
      }
    } else if (this.sources.length === 0) warnings.push({ code: 'NO_SOURCES_CONFIGURED', message: 'Nenhuma fonte de preço configurada.' });
    else warnings.push({ code: 'NO_SNAPSHOT', message: 'Ainda não há cotação coletada.' });

    if (!market) {
      // Sem mercado ativo: só estima se houver valor de resgate e cobertura CONFIRMADA publicada.
      const cov = this.getCoverage?.(t.key);
      if (redemption && cov?.coverageConfirmedBps != null && cov.fresh) {
        const redeemScaled = parseDec(redemption.value);
        const factor = BigInt(Math.min(Number(cov.coverageConfirmedBps), 10000));
        estimated = {
          kind: 'estimated', isEstimate: true, value: fmtDec(mulScaled(redeemScaled, factor * 100n)), currency: redemption.currency,
          methodology: 'redemption_value_x_min(confirmed_coverage,100%)', confidence: 'low',
          inputs: { redemptionValue: redemption.value, confirmedCoverageBps: Number(cov.coverageConfirmedBps), reportAsOf: cov.asOf },
          note: 'Estimativa sem mercado ativo. Não é preço negociado nem garantia de resgate.',
        };
      }
    }

    // Preço do cofre: só enquanto a leitura está dentro do prazo de uma cotação (o mesmo limite do preço de mercado).
    let vault = null;
    if (vaultQuote) {
      if (now - vaultQuote.asOf <= this.cfg.maxAgeMs) {
        vault = {
          kind: 'vault_policy', value: vaultQuote.price, currency: 'USD', asOf: new Date(vaultQuote.asOf).toISOString(), asOfBasis: vaultQuote.asOfBasis,
          source: vaultQuote.source, vaultAddress: vaultQuote.vaultAddress, programId: vaultQuote.programId, phase: vaultQuote.phase, sellFeeBps: vaultQuote.feeBps, methodology: vaultQuote.method,
          note: 'Preço que o contrato do cofre pratica, lido na rede. É uma política do ativo: não é preço de mercado nem valor líquido de resgate (a venda ao cofre desconta taxa).',
        };
      } else warnings.push({ code: 'STALE_VAULT_PRICE', message: 'A leitura do preço do cofre está acima do limite de idade e não é apresentada.' });
    }
    const display = market ? { kind: 'market', value: market.value, currency: market.currency, asOf: market.asOf, confidence: market.confidence }
      : vault ? { kind: 'vault_policy', value: vault.value, currency: vault.currency, asOf: vault.asOf, note: vault.note }
        : null;

    return {
      token: { key: t.key, network: t.network, address: t.address, symbol: t.symbol },
      nominalValue: nominal,
      redemptionValue: redemption,
      marketPrice: market,
      referencePrice: reference,
      estimatedPrice: estimated,
      vaultPrice: vault,
      displayPrice: display,
      confidence,
      generatedAt: new Date(now).toISOString(),
      snapshot: snap ? { takenAt: snap.takenAt, ageSeconds: Math.round(snapshotAgeMs / 1000), sourcesQueried: snap.sourcesQueried, excluded: snap.excluded } : null,
      warnings,
      disclaimer: 'Valor nominal, valor de resgate, preço de mercado e preço do cofre são grandezas distintas. Paridade declarada (ex.: 1:1) não é preço de mercado.',
    };
  }
}
