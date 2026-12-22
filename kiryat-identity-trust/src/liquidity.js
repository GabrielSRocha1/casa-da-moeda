// MÓDULO 7 — Liquidez e resgate.
// Distingue LIQUIDEZ DE NEGOCIAÇÃO (pools/DEX) de RECURSOS DISPONÍVEIS PARA RESGATE (reservas do emissor).
// Nunca afirma "liquidez suficiente": apenas expõe métricas, impacto de preço calculável e limitações.
import { err, assert } from './core/errors.js';
import { randomId, base58Encode } from './core/crypto.js';

const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const COUNTER_SYMBOL = { 'wrapped-sol': 'SOL', 'usd-stable': 'USD' };
import { rawToScaled, fmtDec } from './core/decimal.js';

/** Impacto de preço em pool de produto constante (x*y=k) com taxa em bps. Retorna null se não calculável. */
export function constantProductImpact({ baseReserve, quoteReserve, feeBps = 30, quoteTradeSize }) {
  if (!(baseReserve > 0 && quoteReserve > 0 && quoteTradeSize > 0)) return null;
  const f = 1 - feeBps / 10000;
  const spot = quoteReserve / baseReserve;
  // comprar base gastando `quoteTradeSize` de quote
  const dq = quoteTradeSize * f;
  const baseOut = baseReserve * dq / (quoteReserve + dq);
  const execPrice = quoteTradeSize / baseOut;
  const impactPct = (execPrice / spot - 1) * 100;
  // vender base de valor equivalente
  const baseIn = quoteTradeSize / spot;
  const db = baseIn * f;
  const quoteOut = quoteReserve * db / (baseReserve + db);
  const sellImpactPct = (1 - quoteOut / quoteTradeSize) * 100;
  return { buyImpactPct: Number(impactPct.toFixed(4)), sellImpactPct: Number(sellImpactPct.toFixed(4)), spotQuotePerBase: spot };
}

export class LiquidityService {
  constructor({ store, audit, clock, tokens, networks, chainReaders = {}, poolAdapter = null, poolFeed = null, reserves = null, config = {} }) {
    Object.assign(this, { store, audit, clock, tokens, networks, chainReaders, poolAdapter, poolFeed, reserves });
    this.cfg = { maxPoolAgeMs: 60 * 60_000, tradeSizesQuote: [100, 1_000, 10_000, 100_000], highImpactPct: 2, ...config };
  }
  #now() { return new Date(this.clock()).toISOString(); }

  #pools(key) { return this.store.get('liquidityPools', key) ?? { key, pools: [] }; }

  /** Registra pool. O endereço também deve estar em token.pools (verificado) para constar no manifesto. */
  addPool(key, input, actor) {
    const t = this.tokens.getByKey(key);
    const address = this.networks.normalizeAddress(input.network, input.address);
    assert(input.protocol, 'INVALID_POOL', 'protocol é obrigatório.');
    assert(['constant_product', 'other'].includes(input.model ?? 'other'), 'INVALID_POOL', 'model inválido.');
    assert(input.pair?.base && input.pair?.quote, 'INVALID_POOL', 'pair.base e pair.quote são obrigatórios.');
    const doc = this.#pools(key);
    if (doc.pools.some((p) => p.network === input.network && p.address === address)) throw err('POOL_EXISTS', 'Pool já cadastrado.', 409);
    const pool = {
      id: randomId('kpool', 6), network: input.network, address, protocol: input.protocol, model: input.model ?? 'other',
      feeBps: input.feeBps ?? null,
      pair: { base: { symbol: input.pair.base.symbol, address: input.pair.base.address, decimals: input.pair.base.decimals }, quote: { symbol: input.pair.quote.symbol, address: input.pair.quote.address, decimals: input.pair.quote.decimals, usdPerUnit: input.pair.quote.usdPerUnit ?? null } },
      reserves: null, volume24hUsd: null, redemptionLinked: !!input.redemptionLinked, addedAt: this.#now(),
    };
    doc.pools.push(pool); this.store.put('liquidityPools', key, doc);
    if (!t.pools.some((p) => p.network === input.network && p.address === address)) this.tokens.addAddress(key, 'pool', { network: input.network, address, label: input.protocol }, actor);
    this.audit.record({ actor, action: 'liquidity.pool_added', target: key, details: { pool: address } });
    return pool;
  }

  /** Informa reservas manualmente — marcado como NÃO verificado on-chain. */
  setManualReserves(key, poolId, { baseRaw, quoteRaw, volume24hUsd }, actor) {
    const doc = this.#pools(key); const p = doc.pools.find((x) => x.id === poolId);
    if (!p) throw err('POOL_NOT_FOUND', 'Pool não encontrado.', 404);
    assert(/^\d+$/.test(baseRaw) && /^\d+$/.test(quoteRaw), 'INVALID_RESERVES', 'Reservas brutas devem ser inteiros em string.');
    p.reserves = { baseRaw, quoteRaw, asOf: this.#now(), source: 'manual', verified: false };
    if (volume24hUsd != null) p.volume24hUsd = { value: String(volume24hUsd), source: 'manual', verified: false };
    this.store.put('liquidityPools', key, doc);
    this.audit.record({ actor, action: 'liquidity.manual_reserves', target: key, details: { poolId } });
    return p;
  }

  /** Lê reservas on-chain (EVM V2-compatível) ou via adapter do Kiryat Pool. */
  async refreshPool(key, poolId, actor = 'system') {
    const doc = this.#pools(key); const p = doc.pools.find((x) => x.id === poolId);
    if (!p) throw err('POOL_NOT_FOUND', 'Pool não encontrado.', 404);
    const family = this.networks.get(p.network).family;
    let r = null;
    if (this.poolAdapter?.supports?.({ network: p.network, address: p.address, protocol: p.protocol })) {
      const o = await this.poolAdapter.readPool({ network: p.network, address: p.address });
      r = { baseRaw: o.baseRaw, quoteRaw: o.quoteRaw, asOf: this.#now(), source: `adapter:${this.poolAdapter.name}`, verified: true, ref: o.ref ?? null };
      if (o.volume24hUsd != null) p.volume24hUsd = { value: String(o.volume24hUsd), source: `adapter:${this.poolAdapter.name}`, verified: true };
    } else if (family === 'evm' && p.model === 'constant_product' && this.chainReaders.evm?.readV2Pool) {
      const o = await this.chainReaders.evm.readV2Pool({ network: p.network, address: p.address });
      const baseIs0 = o.token0.toLowerCase() === p.pair.base.address.toLowerCase();
      const baseIs1 = o.token1.toLowerCase() === p.pair.base.address.toLowerCase();
      if (!baseIs0 && !baseIs1) throw err('POOL_PAIR_MISMATCH', 'O pool on-chain não contém o token base informado.', 409);
      r = { baseRaw: baseIs0 ? o.reserve0Raw : o.reserve1Raw, quoteRaw: baseIs0 ? o.reserve1Raw : o.reserve0Raw, asOf: this.#now(), source: 'onchain:evm_v2', verified: true };
    } else throw err('POOL_READER_NOT_AVAILABLE', 'Sem leitor on-chain/adapter para este pool. Use reservas manuais (marcadas como não verificadas).', 501);
    p.reserves = r;
    this.store.put('liquidityPools', key, doc);
    this.audit.record({ actor, action: 'liquidity.pool_refreshed', target: key, details: { poolId, source: r.source } });
    return p;
  }

  /** Lê uma conta de token na rede (finalized) e devolve mint e saldo, ou null se não for uma conta de token. */
  async #readVault(address) {
    const a = await this.chainReaders.solana.readAccountRaw({ network: 'solana', address, dataLength: 72 });
    if (!a || !TOKEN_PROGRAMS.includes(a.owner) || a.data.length < 72) return null;
    return { mint: base58Encode(a.data.subarray(0, 32)), raw: a.data.readBigUInt64LE(64).toString(), slot: a.slot };
  }

  /**
   * Pools AMM descobertos pelo Kiryat Scan. O Scan só é LIDO (API pública); cada pool indicado é conferido de novo aqui,
   * com o leitor de rede do próprio Ident: a conta do pool existe, pertence ao programa informado e os dois cofres são
   * contas de token dos mints esperados. Só então o pool é registrado, com o saldo que o IDENT leu. Pool que não passa
   * não é registrado. Um pool descoberto NÃO vira endereço verificado do token (isso exige prova de controle).
   */
  async syncDiscovered(key, actor = 'system') {
    const t = this.tokens.getByKey(key);
    if (!this.poolFeed) throw err('POOL_DISCOVERY_NOT_CONFIGURED', 'Descoberta de pools não configurada (KIRYAT_SCAN_URL).', 501);
    if (t.network !== 'solana') throw err('POOL_DISCOVERY_UNSUPPORTED_NETWORK', 'A descoberta de pools cobre apenas a rede solana.', 422);
    if (!this.chainReaders.solana?.readAccountRaw) throw err('POOL_READER_NOT_AVAILABLE', 'Sem leitor da Solana para conferir os pools.', 501);
    const feed = await this.poolFeed.forToken(t.address);
    const doc = this.#pools(key);
    const now = this.#now();
    const accepted = []; const rejected = [];
    for (const p of feed.pools) {
      const acct = await this.chainReaders.solana.readAccountRaw({ network: 'solana', address: p.poolId, dataLength: 1 });
      if (!acct) { rejected.push({ poolId: p.poolId, reason: 'pool_account_not_found' }); continue; }
      if (acct.owner !== p.programId) { rejected.push({ poolId: p.poolId, reason: 'program_mismatch', detail: `rede: ${acct.owner}` }); continue; }
      const [tv, cv] = [await this.#readVault(p.token.vault), await this.#readVault(p.counter.vault)];
      if (!tv || !cv || tv.mint !== t.address || cv.mint !== p.counter.mint) { rejected.push({ poolId: p.poolId, reason: 'vault_mismatch' }); continue; }
      let pool = doc.pools.find((x) => x.network === 'solana' && x.address === p.poolId);
      if (!pool) {
        pool = { id: randomId('kpool', 6), network: 'solana', address: p.poolId, protocol: p.protocol, model: p.model, feeBps: null,
          pair: { base: { symbol: t.symbol, address: t.address, decimals: p.token.decimals }, quote: { symbol: COUNTER_SYMBOL[p.counter.kind] ?? p.counter.mint.slice(0, 4), address: p.counter.mint, decimals: p.counter.decimals, usdPerUnit: null } },
          reserves: null, volume24hUsd: null, redemptionLinked: false, addedAt: now };
        doc.pools.push(pool);
      }
      pool.reserves = { baseRaw: tv.raw, quoteRaw: cv.raw, asOf: now, source: 'onchain:kiryat-ident', verified: true, slot: tv.slot };
      pool.discovery = { source: this.poolFeed.name, programId: p.programId, baseVault: p.token.vault, quoteVault: p.counter.vault, firstSeenAt: pool.discovery?.firstSeenAt ?? now, lastSeenAt: now };
      accepted.push(pool.id);
    }
    // POOL_NOT_FOUND só é registrado quando o Scan concluiu a consulta; "indisponível" ou "não acompanhado" não apagam nada
    doc.discovery = { source: this.poolFeed.name, status: feed.status, scanCheckedAt: feed.checkedAt, checkedAt: now, accepted: accepted.length, rejected };
    this.store.put('liquidityPools', key, doc);
    this.audit.record({ actor, action: 'liquidity.pools_discovered', target: key, details: { status: feed.status, accepted: accepted.length, rejected: rejected.length } });
    return { status: feed.status, accepted: doc.pools.filter((x) => accepted.includes(x.id)), rejected, checkedAt: now };
  }

  setRedemptionTerms(key, terms, actor) {
    assert(Array.isArray(terms.conditions) && terms.conditions.length, 'INVALID_TERMS', 'Informe conditions (lista).');
    const t = this.tokens.getByKey(key);
    const doc = { key: t.key, conditions: terms.conditions, minAmount: terms.minAmount ?? null, settlementWindow: terms.settlementWindow ?? null, eligibility: terms.eligibility ?? null, documentUri: terms.documentUri ?? null, updatedAt: this.#now() };
    this.store.put('redemptionTerms', key, doc);
    this.audit.record({ actor, action: 'liquidity.redemption_terms_set', target: key });
    return doc;
  }

  view(key) {
    const t = this.tokens.getByKey(key);
    const now = this.clock();
    const limitations = [{ code: 'TRADING_LIQUIDITY_IS_NOT_REDEMPTION_FUNDS', message: 'Liquidez de negociação em pools não equivale a recursos disponíveis para resgate pelo emissor.' }];
    const pools = this.#pools(key).pools.map((p) => {
      const rv = p.reserves;
      let depth = null; let reservesView = null; const pl = [];
      if (rv) {
        const base = Number(fmtDec(rawToScaled(rv.baseRaw, p.pair.base.decimals)));
        const quote = Number(fmtDec(rawToScaled(rv.quoteRaw, p.pair.quote.decimals)));
        reservesView = { base: { symbol: p.pair.base.symbol, amount: fmtDec(rawToScaled(rv.baseRaw, p.pair.base.decimals)) }, quote: { symbol: p.pair.quote.symbol, amount: fmtDec(rawToScaled(rv.quoteRaw, p.pair.quote.decimals)) }, asOf: rv.asOf, source: rv.source, verified: rv.verified };
        const ageMs = now - Date.parse(rv.asOf);
        if (ageMs > this.cfg.maxPoolAgeMs) pl.push({ code: 'STALE_POOL_DATA', ageSeconds: Math.round(ageMs / 1000) });
        if (!rv.verified) pl.push({ code: 'RESERVES_NOT_VERIFIED_ONCHAIN', message: 'Reservas do pool informadas manualmente.' });
        if (p.discovery) pl.push({ code: 'POOL_ADDRESS_NOT_PROVEN_BY_ISSUER', message: 'Pool localizado automaticamente e conferido na rede; o emissor não provou controle sobre ele.' });
        const usd = p.pair.quote.usdPerUnit != null ? Number(p.pair.quote.usdPerUnit) : null;
        if (p.model === 'constant_product' && usd) {
          depth = { model: 'constant_product', feeBps: p.feeBps ?? 30, quoteUsdPerUnit: p.pair.quote.usdPerUnit, quoteLiquidityUsd: Number((quote * usd).toFixed(2)), levels: [] };
          for (const usdSize of this.cfg.tradeSizesQuote) {
            const imp = constantProductImpact({ baseReserve: base, quoteReserve: quote, feeBps: p.feeBps ?? 30, quoteTradeSize: usdSize / usd });
            if (imp) depth.levels.push({ tradeSizeUsd: usdSize, ...imp });
            if (imp && Math.max(imp.buyImpactPct, imp.sellImpactPct) > this.cfg.highImpactPct) pl.push({ code: 'HIGH_PRICE_IMPACT', tradeSizeUsd: usdSize, impactPct: Math.max(imp.buyImpactPct, imp.sellImpactPct) });
          }
        } else pl.push({ code: 'DEPTH_NOT_CALCULABLE', message: p.model !== 'constant_product' ? 'Modelo do pool sem cálculo de profundidade implementado.' : 'Sem valor em USD do ativo de cotação.' });
      } else pl.push({ code: 'NO_RESERVE_DATA' });
      for (const l of pl) limitations.push({ pool: p.address, ...l });
      const verifiedAddr = t.pools.find((a) => a.network === p.network && a.address === p.address)?.verification.status === 'verified';
      return { id: p.id, network: p.network, address: p.address, protocol: p.protocol, model: p.model, addressVerified: verifiedAddr, pair: { base: p.pair.base.symbol, quote: p.pair.quote.symbol }, reserves: reservesView, depth, volume24h: p.volume24hUsd, redemptionLinked: p.redemptionLinked, lastUpdate: rv?.asOf ?? null };
    });
    const disc = this.#pools(key).discovery ?? null;
    if (!pools.length) limitations.push({ code: 'NO_POOL_REGISTERED', message: 'Nenhum pool registrado: não há dados de liquidez de negociação.' });
    if (!pools.length && disc?.status === 'POOL_NOT_FOUND') limitations.push({ code: 'POOL_NOT_FOUND', message: 'A busca automática concluiu e não encontrou pool AMM deste token.', checkedAt: disc.checkedAt });
    if (pools.length === 1) limitations.push({ code: 'SINGLE_POOL', message: 'Apenas um pool registrado.' });

    const terms = this.store.get('redemptionTerms', key);
    const rep = this.reserves?.latestPublished(key) ?? null;
    if (!terms) limitations.push({ code: 'REDEMPTION_TERMS_NOT_PUBLISHED' });
    if (!rep) limitations.push({ code: 'NO_PUBLISHED_RESERVES_REPORT', message: 'Sem relatório de reservas publicado: recursos de resgate não confirmados.' });
    return {
      token: { key: t.key, symbol: t.symbol, network: t.network },
      tradingLiquidity: { pools, discovery: disc ? { source: disc.source, status: disc.status, checkedAt: disc.checkedAt, accepted: disc.accepted, rejected: disc.rejected.length } : null },
      redemption: {
        terms: terms ?? null,
        fundsAvailableForRedemptionUsd: rep ? rep.redemptionLiquidity.fundsAvailableForRedemptionUsd : null,
        fundsSource: rep ? { reportId: rep.reportId, asOf: rep.asOf, proofLevel: rep.proofLevel } : null,
      },
      limitations,
      generatedAt: new Date(now).toISOString(),
      notice: 'A existência de um pool não comprova liquidez suficiente. Consulte profundidade, volume e condições de resgate.',
    };
  }
}
