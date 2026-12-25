// MÓDULO 6 — Proof of Reserves & Liabilities.
// Regras: nunca somar duas vezes o mesmo ativo; promessa de transferência não é reserva;
// saldo de carteira não é prova completa; "auditoria independente" só com evidência de auditor.
import { err, assert } from './core/errors.js';
import { parseDec, fmtDec, mulScaled, rawToScaled, ratioBps, SCALE } from './core/decimal.js';
import { randomId, hashObject } from './core/crypto.js';

/** Corta (nunca arredonda para cima) nas casas que o relatório usa: um ativo de reserva não ganha valor por arredondamento. */
const floorDec = (s) => { const [i, f = ''] = String(s).split('.'); const c = f.slice(0, SCALE).replace(/0+$/, ''); return c ? `${i}.${c}` : i; };

export const EVIDENCE_CLASSES = {
  onchain_verified: { rank: 4, label: 'Saldo on-chain lido por leitor Kiryat em carteira verificada do token' },
  bank_confirmed: { rank: 3, label: 'Saldo bancário confirmado por provedor/API (ex.: Pluggy via DPL)' },
  reported: { rank: 2, label: 'Informado manualmente ou não verificável — NÃO conta como reserva confirmada' },
  pending_transfer: { rank: 1, label: 'Promessa/transferência pendente — NÃO é reserva recebida' },
};

export function classifyItem(item, verifiedHolders) {
  if (item.source === 'promise' || item.pendingTransfer === true) return { cls: 'pending_transfer', note: 'Promessa de transferência não é reserva recebida.' };
  if (item.source === 'chain_reader') {
    const holder = item.location?.holder;
    const match = holder ? verifiedHolders.find((a) => a.network === item.location.network && a.address === holder) : null;
    // Cofre provado (PDA): não assina, então só vale o item gravado pela leitura própria do cofre (saldo e cotação sem valor digitado).
    const okHolder = !!match && (match.basis !== 'onchain_pda_proof' || item.vault?.address === holder);
    if (item.trusted !== true) return { cls: 'reported', note: 'Item não foi gravado pelo leitor on-chain da Kiryat.' };
    if (item.proof && (item.proof.block != null || item.proof.slot != null) && okHolder) return { cls: 'onchain_verified', note: null };
    return { cls: 'reported', note: !okHolder ? 'Titular não é um endereço de reserva deste token com posse provada por assinatura, nem o cofre provado na rede.' : 'Leitura sem prova de bloco/slot.' };
  }
  if (item.source === 'bank_api' && item.trusted === true && item.providerConfirmed === true && item.evidenceRef) return { cls: 'bank_confirmed', note: null };
  return { cls: 'reported', note: 'Origem manual ou não confirmada por provedor.' };
}

export function dedupeKeyOf(item) {
  const l = item.location ?? {};
  if (item.dedupeKey) return item.dedupeKey;
  if (item.category === 'onchain' && l.network && l.holder) return `onchain|${l.network}|${l.holder}|${item.asset}`;
  if (item.category === 'bank' && l.institution && l.accountRef) return `bank|${l.institution}|${l.accountRef}|${item.asset}`;
  return `label|${String(item.label ?? '').trim().toLowerCase()}|${item.asset}`;
}

export function validateItem(i) {
  assert(i && typeof i.label === 'string' && i.label, 'INVALID_ITEM', 'Item exige label.');
  assert(['onchain', 'bank', 'other'].includes(i.category), 'INVALID_ITEM', 'category deve ser onchain|bank|other.');
  assert(['chain_reader', 'bank_api', 'manual', 'promise'].includes(i.source), 'INVALID_ITEM', 'source inválido.');
  assert(i.asset, 'INVALID_ITEM', 'asset é obrigatório.');
  parseDec(i.amount); parseDec(i.unitValueUsd);
  assert(['market', 'contractual', 'declared'].includes(i.valuationBasis), 'INVALID_ITEM', 'valuationBasis deve ser market|contractual|declared (sem valor unitário implícito).');
  assert(i.asOf && !Number.isNaN(Date.parse(i.asOf)), 'INVALID_ITEM', 'asOf (ISO) é obrigatório.');
}

/** Cálculo puro e determinístico. */
export function computeReserveReport({ token, items, liabilities = {}, referenceMs, verifiedHolders = [], maxItemAgeMs = 48 * 3600_000, provenVault = null }) {
  const warnings = [];
  const classified = items.map((raw) => {
    const { cls, note } = classifyItem(raw, verifiedHolders);
    const amount = parseDec(raw.amount); const unit = parseDec(raw.unitValueUsd);
    return { ...raw, evidenceClass: cls, classNote: note, dedupeKey: dedupeKeyOf(raw), valueUsdScaled: mulScaled(amount, unit) };
  });

  // 1) espelhos (mesmos fundos referenciados por outro item)
  const mirrorsExcluded = []; const afterMirrors = [];
  const idSet = new Set(classified.map((c) => c.id));
  for (const c of classified) {
    if (c.sameFundsAs && (idSet.has(c.sameFundsAs) || classified.some((o) => o.dedupeKey === c.sameFundsAs))) mirrorsExcluded.push({ id: c.id, label: c.label, sameFundsAs: c.sameFundsAs });
    else afterMirrors.push(c);
  }
  // 2) duplicidade
  const groups = new Map();
  for (const c of afterMirrors) { if (!groups.has(c.dedupeKey)) groups.set(c.dedupeKey, []); groups.get(c.dedupeKey).push(c); }
  const kept = []; const duplicatesRemoved = [];
  for (const [k, g] of groups) {
    g.sort((a, b) => EVIDENCE_CLASSES[b.evidenceClass].rank - EVIDENCE_CLASSES[a.evidenceClass].rank || Date.parse(b.asOf) - Date.parse(a.asOf));
    kept.push(g[0]);
    for (const d of g.slice(1)) duplicatesRemoved.push({ id: d.id, label: d.label, dedupeKey: k, keptId: g[0].id });
  }

  // 3) buckets
  let onchainVerified = 0n, bankConfirmed = 0n, reported = 0n, pending = 0n, lockedVerified = 0n;
  const stale = [];
  for (const c of kept) {
    if (referenceMs - Date.parse(c.asOf) > maxItemAgeMs && c.evidenceClass !== 'pending_transfer') stale.push({ id: c.id, label: c.label, asOf: c.asOf });
    if (c.evidenceClass === 'onchain_verified') { onchainVerified += c.valueUsdScaled; if (c.locked) lockedVerified += c.valueUsdScaled; }
    else if (c.evidenceClass === 'bank_confirmed') { bankConfirmed += c.valueUsdScaled; if (c.locked) lockedVerified += c.valueUsdScaled; }
    else if (c.evidenceClass === 'reported') reported += c.valueUsdScaled;
    else pending += c.valueUsdScaled;
  }
  const verifiedTotal = onchainVerified + bankConfirmed;
  const available = verifiedTotal - lockedVerified;

  // 4) obrigações
  // Cofre provado: o estoque que ele guarda ainda não foi vendido e não pode ser apresentado para resgate. O desconto só vale com a
  // leitura do próprio cofre (item verificado e dentro da validade), que traz total emitido, estoque e reserva do MESMO momento.
  const vaultItem = provenVault ? kept.find((c) => c.evidenceClass === 'onchain_verified' && c.vault?.address === provenVault && c.location?.network === token.network
    && /^\d+$/.test(c.vault.stockRaw ?? '') && /^\d+$/.test(c.vault.totalSupplyRaw ?? '') && referenceMs - Date.parse(c.asOf) <= maxItemAgeMs) : null;
  const issued = rawToScaled(vaultItem ? vaultItem.vault.totalSupplyRaw : token.totalSupplyRaw, token.decimals);
  const inVault = vaultItem ? rawToScaled(vaultItem.vault.stockRaw, token.decimals) : null;
  const outstanding = inVault === null ? null : (issued > inVault ? issued - inVault : 0n);
  const eligible = liabilities.eligibleTokens != null && liabilities.eligibleTokens !== '' ? parseDec(liabilities.eligibleTokens) : issued; // campo vazio = não declarado
  if (eligible > issued) throw err('ELIGIBLE_EXCEEDS_ISSUED', 'Tokens elegíveis para resgate excedem os emitidos.', 400);
  const obligations = (liabilities.obligations ?? []).map((o) => { assert(o.description, 'INVALID_OBLIGATION', 'Obrigação exige description.'); return { description: o.description, valueUsd: fmtDec(parseDec(o.valueUsd)), _s: parseDec(o.valueUsd) }; });
  const obligationsTotal = obligations.reduce((a, o) => a + o._s, 0n);
  const redemption = token.pricing?.redemption;
  let liabilitiesEligible = null, liabilitiesIssued = null, liabilitiesOutstanding = null, coverageReason = null;
  if (token.verification?.contract?.status !== 'verified') coverageReason = 'SUPPLY_NOT_VERIFIED_ONCHAIN';
  else if (!redemption) coverageReason = 'NO_REDEMPTION_VALUE_DECLARED';
  else if (redemption.currency !== 'USD') coverageReason = 'REDEMPTION_CURRENCY_NOT_USD';
  else {
    const rv = parseDec(redemption.value);
    liabilitiesEligible = mulScaled(eligible, rv) + obligationsTotal;
    liabilitiesIssued = mulScaled(issued, rv) + obligationsTotal;
    if (outstanding !== null) {
      liabilitiesOutstanding = mulScaled(outstanding, rv) + obligationsTotal;
      if (liabilitiesOutstanding === 0n) coverageReason = 'NO_TOKENS_OUTSTANDING';
    }
  }
  // Cobertura oficial = sobre TODOS os tokens emitidos (supply lido da rede), menos o estoque do cofre PROVADO quando ele foi lido
  // na rede. "Elegíveis" é declarado pelo operador e por isso só aparece como número informativo, nunca como a cobertura confirmada.
  const base = liabilitiesOutstanding ?? liabilitiesIssued;
  const cov = (num) => (base == null ? null : ratioBps(num, base));
  const covEligible = (num) => (liabilitiesEligible == null ? null : ratioBps(num, liabilitiesEligible));
  const covIssued = (num) => (liabilitiesIssued == null ? null : ratioBps(num, liabilitiesIssued));
  const toNum = (b) => (b === null ? null : Number(b));

  if (reported > 0n) warnings.push({ code: 'REPORTED_NOT_VERIFIED', message: 'Há valores informados e não verificados; ficam fora da cobertura confirmada.', valueUsd: fmtDec(reported) });
  if (pending > 0n) warnings.push({ code: 'PENDING_TRANSFERS_EXCLUDED', message: 'Promessas/transferências pendentes não são reservas recebidas.', valueUsd: fmtDec(pending) });
  if (duplicatesRemoved.length || mirrorsExcluded.length) warnings.push({ code: 'DUPLICATES_REMOVED', count: duplicatesRemoved.length + mirrorsExcluded.length });
  if (coverageReason) warnings.push({ code: coverageReason, message: coverageReason === 'SUPPLY_NOT_VERIFIED_ONCHAIN' ? 'Cobertura não calculável: o supply ainda não foi lido da rede (verifique o contrato).' : coverageReason === 'NO_TOKENS_OUTSTANDING' ? 'Cobertura não calculável: não há tokens fora do cofre nem outras obrigações.' : 'Cobertura não calculável sem valor de resgate em USD declarado.' });
  if (stale.length) warnings.push({ code: 'STALE_ITEMS', items: stale });
  if (bankConfirmed === 0n && onchainVerified > 0n) warnings.push({ code: 'WALLET_BALANCES_ONLY', message: 'Saldo de carteira não é prova completa de reservas: não considera obrigações fora desta carteira nem custódia off-chain.' });
  if (verifiedTotal === 0n) warnings.push({ code: 'NO_VERIFIED_RESERVES' });

  const proofLevel = verifiedTotal === 0n ? 'insufficient'
    : bankConfirmed === 0n ? 'wallet_balances_only'
      : (reported > 0n || pending > 0n || duplicatesRemoved.length) ? 'partial' : 'verified_scope';

  const clean = kept.map((c) => ({
    id: c.id, label: c.label, category: c.category, asset: c.asset, amount: fmtDec(parseDec(c.amount)), unitValueUsd: fmtDec(parseDec(c.unitValueUsd)),
    valuationBasis: c.valuationBasis, valueUsd: fmtDec(c.valueUsdScaled), evidenceClass: c.evidenceClass, classNote: c.classNote, locked: !!c.locked, lockReason: c.lockReason ?? null,
    location: c.location ?? null, proof: c.proof ?? null, evidenceRef: c.evidenceRef ?? null, asOf: c.asOf,
    ...(c.valuation ? { valuation: c.valuation } : {}), ...(c.vault ? { vault: c.vault } : {}),
  }));
  const byVault = liabilitiesOutstanding != null || (outstanding !== null && coverageReason === 'NO_TOKENS_OUTSTANDING');

  return {
    asOf: new Date(referenceMs).toISOString(),
    token: { key: token.key, symbol: token.symbol, decimals: token.decimals },
    assets: {
      onchainVerifiedUsd: fmtDec(onchainVerified), bankConfirmedUsd: fmtDec(bankConfirmed), bankReportedUsd: fmtDec(reported),
      lockedVerifiedUsd: fmtDec(lockedVerified), availableVerifiedUsd: fmtDec(available), pendingExcludedUsd: fmtDec(pending),
      verifiedTotalUsd: fmtDec(verifiedTotal), items: clean,
    },
    liabilities: {
      tokensIssued: fmtDec(issued), tokensEligibleForRedemption: fmtDec(eligible),
      redemptionValuePerToken: redemption ? { value: redemption.value, currency: redemption.currency } : null,
      obligations: obligations.map(({ description, valueUsd }) => ({ description, valueUsd })),
      totalEligibleUsd: liabilitiesEligible == null ? null : fmtDec(liabilitiesEligible),
      totalIssuedUsd: liabilitiesIssued == null ? null : fmtDec(liabilitiesIssued),
      tokensInProvenVault: inVault === null ? null : fmtDec(inVault), tokensOutstanding: outstanding === null ? null : fmtDec(outstanding),
      totalOutstandingUsd: liabilitiesOutstanding == null ? null : fmtDec(liabilitiesOutstanding),
      vault: vaultItem ? { address: vaultItem.vault.address, programId: vaultItem.vault.programId ?? null, proof: 'onchain_pda_proof', slot: vaultItem.proof?.slot ?? null, readAt: vaultItem.asOf } : null,
    },
    coverage: {
      reason: coverageReason,
      confirmedBps: toNum(cov(verifiedTotal)),
      availableBps: toNum(cov(available)),
      confirmedPlusReportedBps: toNum(cov(verifiedTotal + reported)), // rotulado: inclui valores NÃO verificados
      confirmedVsIssuedBps: toNum(covIssued(verifiedTotal)),
      confirmedVsEligibleDeclaredBps: toNum(covEligible(verifiedTotal)), // informativo: "elegíveis" é declarado pelo operador
      basis: outstanding !== null ? 'issued_minus_proven_vault_stock' : 'issued_supply_onchain',
      note: (outstanding !== null
        ? 'confirmed = on-chain verificado + banco confirmado, sobre os tokens emitidos MENOS o estoque do cofre provado (lido na rede); confirmedVsIssued mostra a mesma conta sobre todos os emitidos;'
        : 'confirmed = on-chain verificado + banco confirmado, sobre TODOS os tokens emitidos;')
        + ' available = confirmed − bloqueados; confirmedPlusReported e confirmedVsEligibleDeclared incluem dados declarados e são apenas informativos.',
    },
    redemptionLiquidity: { fundsAvailableForRedemptionUsd: fmtDec(available), note: 'Ativos verificados e não bloqueados. Não implica que o resgate seja instantâneo.' },
    integrity: { duplicatesRemoved, mirrorsExcluded, oldestItemAsOf: kept.length ? kept.map((k) => k.asOf).sort()[0] : null },
    proofLevel,
    warnings,
  };
}

export class ReservesService {
  constructor({ store, audit, clock, tokens, manifests, chainReaders = {}, networks, config = {}, vaultReader = null }) {
    Object.assign(this, { store, audit, clock, tokens, manifests, chainReaders, networks, vaultReader });
    this.cfg = { maxReportAgeMs: 24 * 3600_000, maxItemAgeMs: 48 * 3600_000, ...config };
  }
  #now() { return new Date(this.clock()).toISOString(); }
  #items(key) { return this.store.get('reserveItems', key) ?? { key, items: [] }; }
  /** Cofre (PDA) reconhecido na conferência do contrato. Não assina; a prova é a leitura estrutural gravada em `control.pda`. */
  #provenVault(t) {
    const pda = t.verification?.contract?.status === 'verified' ? t.verification.contract.control?.pda : null;
    return pda?.applicable && pda.ok && pda.pool ? pda : null;
  }

  listItems(key) { this.tokens.getByKey(key); return this.#items(key).items; }

  /**
   * `trusted` só é verdadeiro quando o item vem de um caminho do próprio sistema (leitor on-chain, adapter de produto conectado).
   * Pela API administrativa (item digitado) só entram origens "manual" e "promise": ninguém fabrica "confirmado" preenchendo campos.
   */
  addItem(key, item, actor, { trusted = false } = {}) {
    this.tokens.getByKey(key); validateItem(item);
    if (!trusted && (item.source === 'chain_reader' || item.source === 'bank_api')) throw err('SOURCE_NOT_ALLOWED', 'Itens digitados só podem ter source "manual" ou "promise". Saldo on-chain: use collect-onchain; banco: exige integração conectada.', 400);
    const doc = this.#items(key);
    const saved = { ...item, trusted: trusted === true, id: item.id ?? randomId('kri', 6), addedAt: this.#now(), addedBy: actor };
    doc.items.push(saved);
    this.store.put('reserveItems', key, doc);
    this.audit.record({ actor, action: 'reserves.item_added', target: key, details: { id: saved.id, source: item.source } });
    return saved;
  }
  removeItem(key, id, actor) {
    const doc = this.#items(key);
    if (!doc.items.some((i) => i.id === id)) throw err('ITEM_NOT_FOUND', 'Item não encontrado.', 404);
    doc.items = doc.items.filter((i) => i.id !== id);
    this.store.put('reserveItems', key, doc);
    this.audit.record({ actor, action: 'reserves.item_removed', target: key, details: { id } });
  }

  /** Lê o saldo ON-CHAIN agora e grava o item com prova (bloco/slot). Nunca usa valor informado pelo chamador. */
  async collectOnchainItem(key, { network, holder, assetMint, assetSymbol, assetDecimals, unitValueUsd, valuationBasis, label, locked = false, lockReason = null }, actor) {
    const t = this.tokens.getByKey(key);
    const addr = this.networks.normalizeAddress(network, holder);
    const mint = this.networks.normalizeAddress(network, assetMint);
    const reader = this.chainReaders[this.networks.get(network).family];
    if (!reader) throw err('READER_NOT_AVAILABLE', 'Sem leitor on-chain.', 501);
    if (network === t.network && this.#provenVault(t)?.pool === addr) throw err('USE_VAULT_COLLECT', 'Este titular é o cofre provado do token: use "Ler a reserva do cofre na rede agora" (saldo e cotação sem valor digitado).', 400);
    // Decimais do ativo são LIDOS DA REDE; um valor enviado que divirja é recusado (não desloca a vírgula do saldo).
    const asset = await reader.readToken({ network, address: mint });
    if (assetDecimals != null && Number(assetDecimals) !== asset.decimals) throw err('ASSET_DECIMALS_MISMATCH', `Decimais informados (${assetDecimals}) diferem dos lidos da rede (${asset.decimals}).`, 400);
    const bal = await reader.readBalance({ network, holder: addr, token: mint });
    const amount = fmtDec(rawToScaled(bal.amountRaw, asset.decimals));
    return this.addItem(key, {
      label: label ?? `${assetSymbol} em ${addr}`, category: 'onchain', source: 'chain_reader', asset: assetSymbol,
      amount, unitValueUsd, valuationBasis, locked, lockReason,
      location: { network, holder: addr, asset: mint }, proof: { block: bal.block ?? null, slot: bal.slot ?? null, readAt: this.#now() },
      asOf: this.#now(),
    }, actor, { trusted: true });
  }

  /**
   * Reserva do COFRE provado: saldo da conta de reserva, estoque e total emitido lidos na rede agora; cotação em dólar do ativo de
   * reserva vinda do Kiryat Scan. Nenhum valor é digitado. Substitui a leitura anterior do cofre.
   */
  async collectVaultReserve(key, { assetSymbol = null } = {}, actor) {
    const t = this.tokens.getByKey(key);
    if (!this.vaultReader) throw err('VAULT_FEED_NOT_CONFIGURED', 'Leitura de cofre não configurada (KIRYAT_SCAN_URL).', 501);
    if (assetSymbol != null) assert(typeof assetSymbol === 'string' && /^[A-Za-z0-9.]{1,12}$/.test(assetSymbol), 'INVALID_ITEM', 'assetSymbol deve ter até 12 letras ou números.');
    const v = await this.vaultReader(key, actor);
    const reader = this.chainReaders[this.networks.get(t.network).family];
    const obs = await reader.readToken({ network: t.network, address: t.address });
    assert(typeof obs.totalSupplyRaw === 'string' && /^\d+$/.test(obs.totalSupplyRaw), 'ONCHAIN_SUPPLY_UNAVAILABLE', 'A rede não devolveu o supply total do token.', 502);
    assert(v.balances?.slot != null, 'VAULT_READ_WITHOUT_SLOT', 'A leitura do cofre veio sem o slot da rede.', 502);
    const doc = this.#items(key);
    doc.items = doc.items.filter((i) => !(i.vault && i.source === 'chain_reader'));
    this.store.put('reserveItems', key, doc);
    return this.addItem(key, {
      label: `Reserva do cofre (${assetSymbol ?? v.quoteAsset.mint})`, category: 'onchain', source: 'chain_reader', asset: assetSymbol ?? v.quoteAsset.mint,
      amount: floorDec(v.reserve.amount), unitValueUsd: floorDec(v.quoteAsset.usdPerUnit), valuationBasis: 'market', locked: false, lockReason: null,
      location: { network: t.network, holder: v.address, asset: v.quoteAsset.mint, account: v.reserve.account },
      proof: { block: null, slot: v.balances.slot, readAt: v.balances.readAt },
      valuation: { source: v.quoteAsset.usdSource, usdPerUnit: v.quoteAsset.usdPerUnit, asOf: v.policy.asOf },
      vault: { address: v.address, programId: v.programId, proof: 'onchain_pda_proof', stockRaw: v.stock.raw, totalSupplyRaw: obs.totalSupplyRaw },
      asOf: this.#now(),
    }, actor, { trusted: true });
  }

  buildReport(key, { liabilities = {}, auditEvidence = null, claimsIndependentAudit = false, note = null } = {}, actor) {
    const t = this.tokens.getByKey(key);
    if (claimsIndependentAudit && !auditEvidence) throw err('AUDIT_EVIDENCE_REQUIRED', 'Não é permitido afirmar auditoria independente sem evidência de auditor independente.', 400);
    let audit = { status: 'none', note: 'Nenhuma auditoria independente registrada.' };
    if (auditEvidence) {
      const e = auditEvidence;
      assert(e.auditorName && /^[0-9a-f]{64}$/i.test(e.reportSha256 ?? '') && /^https:\/\//.test(e.reportUri ?? '') && e.signedAt && e.independenceStatement === true, 'INVALID_AUDIT_EVIDENCE', 'Evidência exige auditorName, reportSha256 (64 hex), reportUri https, signedAt e independenceStatement=true.');
      audit = { status: 'evidenced', auditorName: e.auditorName, reportSha256: e.reportSha256.toLowerCase(), reportUri: e.reportUri, signedAt: e.signedAt, scope: e.scope ?? null, note: 'Evidência fornecida pelo emissor; a Kiryat não é auditora e não valida o conteúdo do relatório.' };
    }
    // Só conta como titular verificado o endereço cuja posse foi PROVADA (assinatura de desafio ou adapter de produto).
    // Endereço 'verificado' por evidência digitada não transforma o saldo de uma carteira qualquer em reserva confirmada.
    const verifiedHolders = this.tokens.verifiedAddresses(t).filter((a) => a.role !== 'pool' && a.verification.method !== 'manual_evidence');
    const pda = this.#provenVault(t);
    if (pda && !verifiedHolders.some((a) => a.network === t.network && a.address === pda.pool)) verifiedHolders.push({ network: t.network, address: pda.pool, role: 'vault', basis: 'onchain_pda_proof' });
    const report = computeReserveReport({ token: t, items: this.#items(key).items, liabilities, referenceMs: this.clock(), verifiedHolders, maxItemAgeMs: this.cfg.maxItemAgeMs, provenVault: pda?.pool ?? null });
    report.audit = audit; report.note = note;
    report.reportId = randomId('krep', 8);
    report.contentHash = hashObject({ ...report, reportId: undefined });
    const doc = this.store.get('reserveReports', key) ?? { key, reports: [] };
    doc.reports.push({ ...report, status: 'draft', builtBy: actor });
    this.store.put('reserveReports', key, doc);
    this.audit.record({ actor, action: 'reserves.report_built', target: key, details: { reportId: report.reportId, proofLevel: report.proofLevel } });
    return report;
  }

  /** Publica relatório assinado (manifesto tipo "reserves"). */
  publish(key, reportId, actor) {
    const doc = this.store.get('reserveReports', key);
    const r = doc?.reports.find((x) => x.reportId === reportId);
    if (!r) throw err('REPORT_NOT_FOUND', 'Relatório não encontrado.', 404);
    if (r.status === 'published') throw err('ALREADY_PUBLISHED', 'Relatório já publicado.', 409);
    const { status, builtBy, manifestId, ...reportBody } = r;
    const m = this.manifests.publishReserves(key, reportBody, actor);
    r.status = 'published'; r.manifestId = m.manifestId; r.publishedAt = m.publishedAt;
    this.store.put('reserveReports', key, doc);
    return { reportId, manifestId: m.manifestId, manifest: m };
  }

  history(key, { publishedOnly = true } = {}) {
    const doc = this.store.get('reserveReports', key);
    return (doc?.reports ?? []).filter((r) => !publishedOnly || r.status === 'published').map((r) => ({ reportId: r.reportId, asOf: r.asOf, status: r.status, proofLevel: r.proofLevel, coverage: r.coverage, manifestId: r.manifestId ?? null, publishedAt: r.publishedAt ?? null }));
  }
  latestPublished(key) {
    const doc = this.store.get('reserveReports', key);
    return [...(doc?.reports ?? [])].reverse().find((r) => r.status === 'published') ?? null;
  }
  latestDraft(key) { return [...(this.store.get('reserveReports', key)?.reports ?? [])].reverse()[0] ?? null; }

  /** Cobertura confirmada do último relatório PUBLICADO (para estimativas de preço). */
  getCoverage(key) {
    const r = this.latestPublished(key);
    if (!r) return null;
    const age = this.clock() - Date.parse(r.asOf);
    return { coverageConfirmedBps: r.coverage.confirmedBps, asOf: r.asOf, fresh: age <= this.cfg.maxReportAgeMs, reportId: r.reportId };
  }

  /** Visão pública: último relatório publicado + estado de frescor. Sem relatório → sem afirmações. */
  publicView(key) {
    const t = this.tokens.getByKey(key);
    const r = this.latestPublished(key);
    if (!r) return { token: { key: t.key, symbol: t.symbol }, status: 'no_published_report', message: 'Nenhum relatório de reservas publicado. Reservas NÃO estão confirmadas.', report: null };
    const ageMs = this.clock() - Date.parse(r.asOf);
    return { token: { key: t.key, symbol: t.symbol }, status: ageMs <= this.cfg.maxReportAgeMs ? 'current' : 'stale', ageSeconds: Math.round(ageMs / 1000), report: r };
  }
}
