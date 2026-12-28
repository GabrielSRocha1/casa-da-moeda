// Motores de dados: uma função por rota. Cada uma junta a leitura direta da rede com o que o Scan e o Ident publicam.
// Regras: número só sai se foi lido ou calculado; o que falta vem null com o motivo em `unavailable`; valor declarado
// pelo emissor nunca aparece sem o valor de resgate e a cobertura ao lado.
import { percent } from './economics.js';
import { units } from '../solana/layouts.js';
import { maskAddress } from '../solana/keys.js';
import { verificationOf } from '../registry/identity.js';

const DEC = /^-?\d{1,40}(\.\d{1,40})?$/;
/** Texto decimal vindo de outra fonte: só passa se for mesmo um número em texto. */
const dec = (v) => (typeof v === 'string' && DEC.test(v) ? v : null);
const txt = (v, max = 600) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const amt = (raw, decimals) => ({ raw: raw.toString(), amount: units(raw, decimals) });

export class DataError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

/**
 * @param {{ onchain: object, scan?: object|null, ident?: object|null, history?: object|null }} o
 *   `scan` e `ident` são leitores criados por createUpstream; sem eles os campos correspondentes vêm null.
 */
export function createDataService(o) {
  function context() {
    const sources = [], unavailable = [];
    return { sources, unavailable, miss: (field, reason) => unavailable.push({ field, reason }) };
  }
  const done = (c, data) => ({ data, sources: c.sources, unavailable: c.unavailable, stale: c.sources.some((s) => s.state === 'stale') });

  /** Leitura da rede. Sem ela não há resposta: nenhum número é montado só com dado declarado. */
  async function chain(t, c) {
    const r = await o.onchain.read(t);
    c.sources.push({ id: 'solana-rpc', route: null, what: 'contas do token lidas direto na rede', asOf: r.snapshot?.readAt ?? null, slot: r.snapshot?.slot ?? null, state: r.state, ...(r.reason ? { reason: r.reason } : {}) });
    if (!r.snapshot) throw new DataError(503, 'ONCHAIN_UNAVAILABLE', 'A leitura da rede está indisponível agora. Nenhum valor é publicado sem ela.', { reason: r.reason });
    return r.snapshot;
  }
  /** Leitura de uma rota pública do Scan ou do Ident. Devolve o corpo ou null. */
  async function up(source, id, route, mint, c) {
    if (!source) { c.sources.push({ id, route, asOf: null, slot: null, state: 'unavailable', reason: 'SOURCE_NOT_CONFIGURED' }); return null; }
    const r = await source.get(route.replace('{mint}', mint));
    const missing = r.state !== 'unavailable' && r.status === 404;
    c.sources.push({ id, route, asOf: r.asOf, slot: null, state: r.state, ...(r.reason ? { reason: r.reason } : missing ? { reason: 'NOT_FOUND_AT_SOURCE' } : {}) });
    return r.state === 'unavailable' || missing || !r.body || typeof r.body !== 'object' ? null : r.body;
  }
  const scanRoute = (t, c, name) => up(o.scan, 'kiryat-scan', `/api/v1/tokens/{mint}/${name}`, t.mint, c).then((b) => (b?.data && typeof b.data === 'object' ? b.data : null));
  const identRoute = (t, c, name) => up(o.ident, 'kiryat-ident', `/api/v1/tokens/solana/{mint}/${name}`, t.mint, c);

  const anyStale = (reads, r) => ({ ...r, stale: r.stale || reads.some((x) => x.state === 'stale') });
  const unitOf = (t) => t.reserveAsset ?? t.contracts.reserveMint;
  const price = (scaled, s) => units(scaled, 9 + s.reserveDecimals);
  const coverage = (t, s) => ({
    percent: percent(s.coverageBps), reserve: amt(s.reserve, s.reserveDecimals), required: amt(s.requiredReserve, s.reserveDecimals), unit: unitOf(t),
    origin: 'computed', method: 'saldo da conta de reserva ÷ (circulante × preço do contrato)',
    ...(s.coverageBps == null ? { reason: 'NO_CIRCULATING_SUPPLY' } : {}),
  });

  return {
    async price(t) {
      const c = context(), s = await chain(t, c);
      const [id, sc] = await Promise.all([identRoute(t, c, 'price'), scanRoute(t, c, 'price')]);
      const nominal = dec(id?.nominalValue?.value), declaredRedemption = dec(id?.redemptionValue?.value);
      const usd = sc && txt(sc.priceSource)?.startsWith('onchain:vault') ? dec(sc.priceReferenceUsd) : null;
      const market = dec(sc?.marketPriceUsd);
      if (!nominal) c.miss('issuerReferencePrice', id ? 'NOT_DECLARED' : 'IDENT_UNAVAILABLE');
      if (!usd) c.miss('vaultPrice.usd', sc ? 'NOT_PROVIDED_BY_SCAN' : 'SCAN_UNAVAILABLE');
      if (!market) c.miss('marketPrice', sc ? (list(sc.statusReasons, 5).map((r) => txt(r, 60)).filter(Boolean)[0] ?? 'PRICE_UNAVAILABLE') : 'SCAN_UNAVAILABLE');
      c.miss('backingRatioDeclared', 'NOT_DECLARED');
      return done(c, {
        issuerReferencePrice: {
          type: 'issuer_reference_price', value: nominal, currency: nominal ? txt(id.nominalValue.currency, 10) : null, origin: nominal ? 'declared' : null,
          source: nominal ? 'kiryat-ident' : null, declaredAt: nominal ? txt(id.nominalValue.declaredAt, 40) : null,
          note: 'Valor declarado pelo emissor. Não é preço de mercado e não é garantia de resgate.',
        },
        netRedemptionValue: {
          contract: { value: price(s.netRedemptionScaled, s), unit: unitOf(t), sellFeeBps: s.sellFeeBps, origin: 'computed', method: 'preço do contrato menos a taxa de venda do contrato' },
          declared: declaredRedemption ? { value: declaredRedemption, currency: txt(id.redemptionValue.currency, 10), conditions: txt(id.redemptionValue.conditions), origin: 'declared', source: 'kiryat-ident' } : null,
          note: 'O resgate depende do saldo da conta de reserva no momento da venda.',
        },
        vaultPrice: {
          value: price(s.priceScaled, s), unit: unitOf(t), origin: s.priceBasis === 'fixed_issuance_price' ? 'onchain' : 'computed', basis: s.priceBasis, phase: s.phase,
          usd: usd ? { value: usd, origin: 'computed', source: 'kiryat-scan', method: txt(sc.reference?.method, 120) } : null,
          note: 'Preço que o contrato pratica, na moeda de reserva deste token. Não é preço de mercado.',
        },
        reserveAsset: t.reserveAsset, reserveMint: t.contracts.reserveMint,
        coverage: coverage(t, s),
        marketPrice: { value: market, currency: market ? 'USD' : null, origin: market ? 'observed' : null, source: sc ? 'kiryat-scan' : null, status: txt(sc?.marketStatus, 60) ?? 'UNAVAILABLE' },
        backingRatioDeclared: null,
        disclaimer: 'Valor declarado, valor de resgate, preço do contrato e preço de mercado são grandezas diferentes. Nenhuma delas é garantia das outras.',
      });
    },

    /**
     * Um número só, para os formulários de agregadores que pedem um endereço de supply (Fase 6). Vem da mesma leitura
     * da rede das rotas `supply` e `circulation`; sem leitura não há número (503), nunca um valor de reserva.
     */
    async supplyFigure(t, which) {
      const c = context(), s = await chain(t, c);
      return { amount: units(which === 'total' ? s.supply : s.circulating, s.decimals), stale: c.sources.some((x) => x.state === 'stale'), asOf: c.sources[0]?.asOf ?? null };
    },

    async supply(t, only) {
      const c = context(), s = await chain(t, c);
      const circulating = {
        ...amt(s.circulating, s.decimals), origin: s.path === 'vault' ? 'computed' : 'onchain',
        method: s.path === 'vault' ? 'supply do mint menos o estoque guardado no cofre' : 'circulante contabilizado pelo contrato do pool',
      };
      const limitations = [
        'Bloqueios, vesting e carteiras do emissor não são detectados: contam como circulação.',
        'Tokens queimados por envio a endereços de queima não são descontados aqui.',
      ];
      if (only === 'circulation') return done(c, { circulating, decimals: s.decimals, limitations });
      const sc = await scanRoute(t, c, 'supply');
      const scanTotal = dec(sc?.supply?.components?.totalSupplyRaw), scanCirc = dec(sc?.supply?.raw);
      if (!scanTotal) c.miss('crossCheck', sc ? 'NOT_PROVIDED_BY_SCAN' : 'SCAN_UNAVAILABLE');
      return done(c, {
        totalSupply: { ...amt(s.supply, s.decimals), origin: 'onchain' },
        lockedInVault: { ...amt(s.locked, s.decimals), origin: 'onchain', account: t.contracts.lockedTokenVault, note: 'Estoque ainda não vendido. Não circula.' },
        circulating, decimals: s.decimals,
        supplyFixed: s.authorities.mint === null,
        ...(s.accounted ? { contractAccounting: { totalSupply: amt(s.accounted.totalSupply, s.decimals), circulating: amt(s.accounted.circulating, s.decimals), matchesBalances: s.supplyConsistent } } : {}),
        // conferência com o Kiryat Scan: leituras independentes, em slots diferentes
        crossCheck: scanTotal ? { source: 'kiryat-scan', totalSupplyRaw: scanTotal, circulatingRaw: scanCirc, matches: scanTotal === s.supply.toString() && scanCirc === s.circulating.toString() } : null,
        limitations,
      });
    },

    async reserves(t) {
      const c = context(), s = await chain(t, c);
      const [sc, id] = await Promise.all([scanRoute(t, c, 'reserves'), identRoute(t, c, 'reserves')]);
      const usd = dec(sc?.reserveValueUsd);
      if (!usd) c.miss('reserve.usd', sc ? 'NOT_PROVIDED_BY_SCAN' : 'SCAN_UNAVAILABLE');
      return done(c, {
        reserve: {
          account: t.contracts.reserveVault, mint: t.contracts.reserveMint, asset: t.reserveAsset, ...amt(s.reserve, s.reserveDecimals), origin: 'onchain',
          usd: usd ? { value: usd, origin: 'computed', source: 'kiryat-scan' } : null,
        },
        coverage: coverage(t, s),
        ...(s.accounted ? { contractAccounting: { reserve: amt(s.accounted.reserve, s.reserveDecimals), matchesBalance: s.accounted.reserve === s.reserve } } : {}),
        ...(t.contracts.feeVault ? { feeVault: { account: t.contracts.feeVault, ...(s.feeVaultBalance == null ? { raw: null, amount: null } : amt(s.feeVaultBalance, s.reserveDecimals)), note: 'Taxas acumuladas. Não fazem parte da reserva.' } } : {}),
        proofOfReserves: { status: id ? txt(id.status, 60) : 'unavailable', published: !!(id && id.report) },
        note: 'Saldo lido na rede, na moeda de reserva deste token. Reservas fora da rede não entram aqui. Ter reserva não torna o token igual a 1 dólar.',
      });
    },

    async proofOfReserves(t) {
      const c = context();
      const id = await identRoute(t, c, 'reserves');
      if (!id) c.miss('report', 'IDENT_UNAVAILABLE');
      return done(c, {
        status: id ? txt(id.status, 60) : 'unavailable', message: id ? txt(id.message) : null,
        report: id && id.report && typeof id.report === 'object' ? id.report : null, origin: id?.report ? 'declared' : null, source: id ? 'kiryat-ident' : null,
        note: 'Relatório publicado e assinado pelo emissor no Kiryat Ident. Sem relatório, as reservas fora da rede não estão confirmadas. O saldo na rede está em /reserves.',
      });
    },

    async liquidity(t) {
      const c = context(), s = await chain(t, c);
      const sc = await scanRoute(t, c, 'liquidity');
      const poolUsd = dec(sc?.poolLiquidityUsd);
      if (!sc) c.miss('trading', 'SCAN_UNAVAILABLE');
      return done(c, {
        issuance: {
          model: t.terms.model, pool: t.contracts.pool, origin: 'onchain',
          stock: { ...amt(s.locked, s.decimals), note: 'Tokens ainda não vendidos. Não circulam.' },
          reserve: { ...amt(s.reserve, s.reserveDecimals), unit: unitOf(t) },
          buy: { pricePerToken: price(s.priceScaled, s), unit: unitOf(t), feeBps: s.buyFeeBps, paused: s.buyPaused },
          sellBack: { netPerToken: price(s.netRedemptionScaled, s), unit: unitOf(t), feeBps: s.sellFeeBps, pausable: false, capacityTokens: amt(s.buybackCapacity, s.decimals) },
          note: 'Compra e recompra pelo contrato do emissor. Não é liquidez de mercado; a recompra depende do saldo da reserva.',
        },
        trading: sc ? { poolLiquidityUsd: poolUsd, pools: list(sc.liquidity?.pools, 50).length, reasons: list(sc.liquidity?.reasons, 5).map((r) => txt(r, 60)).filter(Boolean), origin: poolUsd ? 'computed' : null, source: 'kiryat-scan' } : null,
        limitations: ['Liquidez de negociação em pools não é recurso disponível para resgate.', 'A reserva do contrato não é liquidez de mercado.'],
      });
    },

    async pools(t) {
      const c = context();
      const sc = await scanRoute(t, c, 'pools');
      if (!sc) c.miss('trading', 'SCAN_UNAVAILABLE');
      return done(c, {
        issuance: [{ pool: t.contracts.pool, emissionPath: t.emissionPath, reserveMint: t.contracts.reserveMint, program: t.contracts.program, origin: 'onchain' }, ...(t.otherPools ?? []).map((p) => ({ ...p, program: t.contracts.program, origin: 'onchain' }))],
        trading: sc ? { status: txt(sc.status, 60), statusMeaning: txt(sc.statusMeaning), checkedAt: txt(sc.checkedAt, 40), pools: list(sc.pools, 50), rejected: list(sc.rejected, 50).length, source: 'kiryat-scan' } : null,
        note: 'Pool de emissão é o contrato do emissor. Pool de negociação é AMM de terceiros, conferido pelo Kiryat Scan.',
      });
    },

    async volume(t) {
      const c = context();
      const sc = await scanRoute(t, c, 'market');
      const v = dec(sc?.volume24hUsd);
      if (!v) c.miss('volume24hUsd', sc ? txt(sc.provenance?.volume24h?.reason, 60) ?? 'NOT_AVAILABLE' : 'SCAN_UNAVAILABLE');
      return done(c, { volume24hUsd: v, currency: v ? 'USD' : null, origin: v ? 'observed' : null, source: sc ? 'kiryat-scan' : null, marketStatus: txt(sc?.marketStatus, 60) ?? 'UNAVAILABLE', note: 'Volume só é publicado quando observado. Sem negociação conferida, vem null.' });
    },

    async transactions(t) {
      const c = context();
      const sc = await scanRoute(t, c, 'transactions');
      const available = sc?.available === true;
      if (!available) c.miss('items', sc ? txt(sc.reason, 60) ?? 'NOT_AVAILABLE' : 'SCAN_UNAVAILABLE');
      return done(c, { available, items: available ? list(sc.items, 100) : null, source: sc ? 'kiryat-scan' : null, note: 'Primeira página do índice do Kiryat Scan. Para a lista completa use a API do Scan.' });
    },

    async marketActivity(t) {
      const c = context();
      const [m, tx] = await Promise.all([scanRoute(t, c, 'market'), scanRoute(t, c, 'transactions')]);
      const v = dec(m?.volume24hUsd), p = dec(m?.marketPriceUsd);
      if (!p) c.miss('marketPriceUsd', m ? list(m.statusReasons, 5).map((r) => txt(r, 60)).filter(Boolean)[0] ?? 'PRICE_UNAVAILABLE' : 'SCAN_UNAVAILABLE');
      if (!v) c.miss('volume24hUsd', m ? txt(m.provenance?.volume24h?.reason, 60) ?? 'NOT_AVAILABLE' : 'SCAN_UNAVAILABLE');
      if (tx?.available !== true) c.miss('trades', tx ? txt(tx.reason, 60) ?? 'NOT_AVAILABLE' : 'SCAN_UNAVAILABLE');
      return done(c, {
        marketStatus: txt(m?.marketStatus, 60) ?? 'UNAVAILABLE', marketPriceUsd: p, volume24hUsd: v, poolLiquidityUsd: dec(m?.poolLiquidityUsd),
        trades: { available: tx?.available === true }, origin: p || v ? 'observed' : null, source: m ? 'kiryat-scan' : null,
      });
    },

    async security(t, only) {
      const c = context(), s = await chain(t, c);
      const a = s.authorities;
      // Decisão do responsável (2026-12-28): carteiras administradoras saem mascaradas (6 caracteres do meio).
      // O FATO (existe administrador, o programa é atualizável) é sempre publicado.
      const authorities = {
        mint: a.mint, freeze: a.freeze,
        pool: s.path === 'vault' ? { hasAdmin: a.vault !== null, admin: maskAddress(a.vault), adminTransferPending: a.vaultPending !== null } : { hasPauseAuthority: a.pause !== null, pauseAuthority: maskAddress(a.pause), hasFeeAuthority: a.fee !== null, feeAuthority: maskAddress(a.fee), feeAuthorityTransferPending: a.feePending !== null },
        origin: 'onchain', note: 'mint e freeze: null = a autoridade não existe na rede. Carteiras administradoras do contrato aparecem mascaradas: só 6 caracteres do meio do endereço.',
      };
      const prog = await o.onchain.programInfo();
      c.sources.push({ id: 'solana-rpc', route: null, what: 'conta do programa da plataforma', asOf: null, slot: null, state: prog.state, ...(prog.reason ? { reason: prog.reason } : {}) });
      const contract = { program: t.contracts.program, upgradeable: prog.upgradeable, upgradeAuthority: maskAddress(prog.upgradeAuthority), lastDeploySlot: prog.lastDeploySlot, origin: prog.state === 'unavailable' ? null : 'onchain' };
      if (prog.state === 'unavailable') c.miss('contract.upgradeable', prog.reason);
      if (only === 'authorities') return done(c, { ...authorities, programUpgradeable: contract.upgradeable, programUpgradeAuthority: contract.upgradeAuthority });
      const ext = s.extensions, has = (name) => (ext ? ext.some((e) => e.name === name) : null);
      if (!ext) c.miss('token.extensions', 'EXTENSIONS_NOT_READABLE');
      return done(c, {
        token: {
          standard: t.standard, tokenProgram: t.tokenProgram, supplyFixed: a.mint === null, canFreezeAccounts: a.freeze !== null,
          extensions: ext,
          flags: { permanentDelegate: has('permanent_delegate'), transferHook: has('transfer_hook'), transferFee: has('transfer_fee'), nonTransferable: has('non_transferable'), defaultAccountState: has('default_account_state'), mintCloseAuthority: has('mint_close_authority') },
          origin: 'onchain',
        },
        authorities, contract,
        rules: {
          buyFeeBps: s.buyFeeBps, sellFeeBps: s.sellFeeBps, buyPausable: true, buyPaused: s.buyPaused, sellPausable: false,
          origin: 'contract_source', source: s.path === 'vault' ? 'verum_protocol/src/vault' : 'verum_protocol/src/pool',
          note: 'Regras lidas do código do contrato. Valem enquanto o programa não for atualizado: veja contract.upgradeable.',
        },
        note: 'Fatos lidos na rede. Não é auditoria nem nota de risco.',
      });
    },

    async identity(t) {
      const c = context();
      const id = await identRoute(t, c, 'identity');
      const reg = t.identity?.state === 'registered' ? t.identity : null, meta = t.onchainMetadata;
      const issuer = id?.issuer && typeof id.issuer === 'object' ? id.issuer : null;
      if (!id) c.miss('issuer', 'IDENT_UNAVAILABLE');
      return done(c, {
        mint: t.mint, decimals: t.decimals, standard: t.standard, emissionPath: t.emissionPath, verification: verificationOf(t),
        declared: reg ? { name: txt(reg.name, 120), symbol: txt(reg.symbol, 40), logo: reg.logo ?? null, website: reg.website ?? null, tokenId: txt(reg.tokenId, 60), status: txt(reg.status, 40), origin: 'declared', source: 'kiryat-ident' } : null,
        onchainMetadata: meta ? { name: meta.name, symbol: meta.symbol, uri: meta.uri, origin: 'declared', note: 'Gravado na rede pelo criador do token. Não é prova de identidade.' } : null,
        // só campos públicos de identidade do emissor; endereços de carteira do emissor não são repassados
        issuer: issuer ? {
          name: txt(issuer.name, 120), verification: { status: txt(issuer.verification?.status, 40), level: txt(issuer.verification?.level, 40), notice: txt(issuer.verification?.notice) },
          legalCertification: txt(issuer.legalCertification?.status, 40),
          officialDomains: list(issuer.officialDomains, 10).map((x) => ({ domain: txt(x?.domain, 120), status: txt(x?.verification?.status, 40) })).filter((x) => x.domain),
          origin: 'declared', source: 'kiryat-ident',
        } : null,
        note: 'Verificação é do Kiryat Ident (técnica: domínio e endereços). Não é certificação jurídica nem aval regulatório.',
      });
    },

    async priceHistory(t, q) {
      const c = context();
      const r = o.history ? o.history.query(t.mint, q) : { points: [], firstAt: null, total: 0 };
      c.sources.push({ id: 'kiryat-connect-history', route: null, what: 'leituras da rede guardadas por este serviço', asOf: r.points[0]?.at ?? null, slot: r.points[0]?.slot ?? null, state: o.history ? 'ok' : 'unavailable', ...(o.history ? {} : { reason: 'HISTORY_NOT_CONFIGURED' }) });
      if (!r.total) c.miss('points', o.history ? 'NO_HISTORY_YET' : 'HISTORY_NOT_CONFIGURED');
      return done(c, {
        points: r.points, count: r.points.length, order: 'newest_first', historyStartsAt: r.firstAt, origin: 'computed',
        fields: { price: 'preço do contrato na moeda de reserva (unit)', netRedemption: 'preço menos a taxa de venda', coveragePercent: 'reserva ÷ (circulante × preço)' },
        note: 'O histórico começa quando este serviço entrou no ar. Não há série anterior e nenhum ponto é estimado ou preenchido.',
      });
    },

    /** Lote: preço do contrato, resgate e cobertura de vários tokens, num pedido só à rede. */
    async marketPrices(tokens) {
      const c = context();
      const reads = await o.onchain.readMany(tokens);
      const worst = reads.some((r) => r.state === 'unavailable') ? (reads.every((r) => r.state === 'unavailable') ? 'unavailable' : 'partial') : reads.some((r) => r.state === 'stale') ? 'stale' : 'ok';
      c.sources.push({ id: 'solana-rpc', route: null, what: 'contas dos tokens lidas direto na rede', asOf: reads.find((r) => r.snapshot)?.snapshot.readAt ?? null, slot: reads.find((r) => r.snapshot)?.snapshot.slot ?? null, state: tokens.length ? worst : 'ok' });
      const items = tokens.map((t, i) => {
        const r = reads[i], s = r.snapshot, unit = unitOf(t);
        const id = t.identity?.state === 'registered' ? t.identity : null;
        const head = { mint: t.mint, symbol: txt(id?.symbol, 40) ?? t.onchainMetadata?.symbol ?? null, verification: verificationOf(t), emissionPath: t.emissionPath, state: r.state };
        if (!s) { c.miss(t.mint, r.reason); return { ...head, vaultPrice: null, netRedemptionValue: null, coveragePercent: null, circulating: null, reserve: null, unit, slot: null, asOf: null }; }
        return { ...head, vaultPrice: price(s.priceScaled, s), netRedemptionValue: price(s.netRedemptionScaled, s), coveragePercent: percent(s.coverageBps), circulating: units(s.circulating, s.decimals), reserve: units(s.reserve, s.reserveDecimals), unit, slot: s.slot, asOf: s.readAt };
      });
      // dado antigo de qualquer token marca a resposta inteira, mesmo com outro token indisponível
      return anyStale(reads, done(c, { items, note: 'Preço do contrato na moeda de reserva de cada token (unit). Não é preço de mercado. O valor declarado pelo emissor está em /tokens/{mint}/price.' }));
    },

    async marketOverview(tokens) {
      const c = context();
      const reads = await o.onchain.readMany(tokens);
      c.sources.push({ id: 'solana-rpc', route: null, what: 'contas dos tokens lidas direto na rede', asOf: reads.find((r) => r.snapshot)?.snapshot.readAt ?? null, slot: reads.find((r) => r.snapshot)?.snapshot.slot ?? null, state: reads.some((r) => !r.snapshot) ? 'partial' : reads.some((r) => r.state === 'stale') ? 'stale' : 'ok' });
      const count = (f) => tokens.filter(f).length, by = new Map();
      let undercovered = 0, unread = 0;
      tokens.forEach((t, i) => {
        const s = reads[i].snapshot;
        if (!s) { unread++; return; }
        if (s.coverageBps !== null && s.coverageBps < 10_000n) undercovered++;
        const k = t.contracts.reserveMint, e = by.get(k) ?? { reserveMint: k, asset: t.reserveAsset, decimals: s.reserveDecimals, tokens: 0, reserve: 0n, required: 0n };
        e.tokens++; e.reserve += s.reserve; e.required += s.requiredReserve; by.set(k, e);
      });
      if (unread) c.miss('reserves', `${unread}_TOKENS_NOT_READ`);
      return anyStale(reads, done(c, {
        tokens: { total: tokens.length, verified: count((t) => verificationOf(t) === 'verified'), unverified: count((t) => verificationOf(t) === 'unverified'), vault: count((t) => t.emissionPath === 'vault'), issuerPool: count((t) => t.emissionPath === 'issuer_pool') },
        coverage: { read: tokens.length - unread, below100Percent: undercovered, origin: 'computed' },
        reserves: [...by.values()].sort((a, b) => a.reserveMint.localeCompare(b.reserveMint)).map((e) => ({ reserveMint: e.reserveMint, asset: e.asset, tokens: e.tokens, reserve: units(e.reserve, e.decimals), requiredForFullBuyback: units(e.required, e.decimals), origin: 'onchain' })),
        note: 'Somas por moeda de reserva, sem conversão para dólar. Tokens presentes no registro que entraram no filtro pedido.',
      }));
    },
  };
}
