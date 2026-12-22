// MÓDULO 8 — Publicação e descoberta internacional: processo de submissão, SEM afirmar reconhecimento automático.
// A inclusão em listas/catálogos depende do critério e da aprovação de cada plataforma.
import { err, assert } from './core/errors.js';
import { randomId } from './core/crypto.js';

// Os critérios abaixo são pontos de partida genéricos. CONFIRME os requisitos vigentes na documentação oficial de cada plataforma antes de submeter.
export const PLATFORMS = {
  metamask: { name: 'MetaMask (detecção/listas de tokens)', kind: 'wallet', required: ['network', 'address', 'name', 'symbol', 'decimals', 'logo'], networks: 'evm', note: 'Descoberta via listas de tokens e importação manual. Não há reconhecimento automático garantido.' },
  token_lists: { name: 'Listas de tokens compatíveis (Token Lists / Uniswap schema)', kind: 'list', required: ['network', 'address', 'name', 'symbol', 'decimals', 'logo'], networks: 'evm', note: 'Publicação de lista própria + PR/submissão a listas de terceiros.' },
  coingecko: { name: 'CoinGecko', kind: 'data_provider', required: ['website', 'logo', 'documentation', 'marketData'], networks: 'any', note: 'Exige mercado ativo/dados verificáveis conforme critérios da CoinGecko.' },
  coinmarketcap: { name: 'CoinMarketCap', kind: 'data_provider', required: ['website', 'logo', 'documentation', 'marketData'], networks: 'any', note: 'Critérios próprios de listagem; sujeito a aprovação.' },
  geckoterminal: { name: 'GeckoTerminal', kind: 'data_provider', required: ['pool', 'logo'], networks: 'any', note: 'Indexa pools DEX automaticamente; metadados podem ser enviados para atualização.' },
  explorer: { name: 'Exploradores da blockchain (Etherscan/Solscan etc.)', kind: 'explorer', required: ['website', 'logo', 'verifiedContract'], networks: 'any', note: 'Atualização de informações de token depende de verificação do explorador.' },
  wallet_other: { name: 'Outras wallets/aplicações de terceiros', kind: 'wallet', required: ['network', 'address', 'name', 'symbol', 'decimals', 'logo'], networks: 'any', note: 'Processo específico de cada parceiro.' },
  data_provider_other: { name: 'Outros provedores de dados de mercado', kind: 'data_provider', required: ['website', 'logo', 'documentation'], networks: 'any', note: 'Processo específico de cada provedor.' },
};

export const LISTING_STATUSES = ['draft', 'prepared', 'submitted', 'under_review', 'approved', 'rejected', 'withdrawn'];

export class ListingService {
  constructor({ store, audit, clock, tokens, manifests }) { Object.assign(this, { store, audit, clock, tokens, manifests }); }
  #now() { return new Date(this.clock()).toISOString(); }

  #checklist(t, platformId) {
    const p = PLATFORMS[platformId];
    const has = {
      network: !!t.network, address: !!t.address, name: !!t.name, symbol: !!t.symbol, decimals: Number.isInteger(t.decimals),
      logo: !!(t.metadata?.logo?.uris?.length || t.logo?.uri),
      website: !!t.website, documentation: t.documentation.length > 0,
      pool: t.pools.length > 0, verifiedContract: t.verification.contract.status === 'verified',
      marketData: false, // preenchido manualmente: exige evidência de mercado real
    };
    return p.required.map((r) => ({ item: r, ok: has[r], note: r === 'marketData' ? 'Exige dados de mercado reais e verificáveis (volume, pools); avaliar manualmente.' : undefined }));
  }

  /** Pacote de submissão: dados oficiais + referência ao manifesto assinado. Não envia nada a terceiros. */
  buildPackage(key, platformId) {
    const t = this.tokens.getByKey(key);
    if (!PLATFORMS[platformId]) throw err('UNKNOWN_PLATFORM', `Plataforma desconhecida: ${platformId}`, 404);
    const manifest = this.manifests.latest('token', key);
    return {
      platform: PLATFORMS[platformId],
      token: { network: t.network, address: t.address, name: t.name, symbol: t.symbol, decimals: t.decimals, website: t.website, description: t.description },
      logoUris: t.metadata?.logo?.uris ?? (t.logo?.uri ? [t.logo.uri] : []),
      metadataUris: t.metadata?.uris ?? [],
      documentation: t.documentation,
      pools: t.pools.filter((p) => p.verification.status === 'verified').map((p) => ({ network: p.network, address: p.address })),
      signedManifest: manifest ? { manifestId: manifest.manifestId, hash: manifest.hash, keyId: manifest.signature.keyId } : null,
      checklist: this.#checklist(t, platformId),
      reminder: 'Confirme os critérios vigentes da plataforma. A aceitação não é garantida.',
    };
  }

  create(key, platformId, { notes } , actor) {
    const t = this.tokens.getByKey(key);
    if (!PLATFORMS[platformId]) throw err('UNKNOWN_PLATFORM', `Plataforma desconhecida: ${platformId}`, 404);
    const id = randomId('klst', 8);
    const rec = {
      id, tokenKey: t.key, platform: platformId, status: 'draft', createdAt: this.#now(), updatedAt: this.#now(), notes: notes ?? null,
      checklist: this.#checklist(t, platformId), submission: null, outcome: null,
      integrationTest: { status: 'not_tested', testedAt: null, evidence: null },
      history: [{ at: this.#now(), status: 'draft', actor }],
    };
    this.store.put('listings', id, rec);
    this.audit.record({ actor, action: 'listing.created', target: id, details: { token: key, platform: platformId } });
    return rec;
  }

  #load(id) { const r = this.store.get('listings', id); if (!r) throw err('LISTING_NOT_FOUND', 'Solicitação não encontrada.', 404); return r; }
  get(id) { return this.#load(id); }
  list({ tokenKey, platform, status } = {}) {
    return this.store.list('listings').filter((l) => (!tokenKey || l.tokenKey === tokenKey) && (!platform || l.platform === platform) && (!status || l.status === status));
  }

  /** Transição de status com regras: aprovação exige evidência pública; "submitted" exige referência de envio. */
  transition(id, status, data, actor) {
    assert(LISTING_STATUSES.includes(status), 'INVALID_STATUS', 'Status inválido.');
    const r = this.#load(id);
    const order = { draft: 0, prepared: 1, submitted: 2, under_review: 3 };
    if (['approved', 'rejected', 'withdrawn'].includes(r.status)) throw err('LISTING_CLOSED', 'Solicitação encerrada.', 409);
    if (status === 'prepared') { r.package = this.buildPackage(r.tokenKey, r.platform); r.checklist = r.package.checklist; }
    if (status === 'submitted') {
      assert(r.status === 'prepared', 'MUST_PREPARE_FIRST', 'Prepare o pacote antes de submeter.', 409);
      assert(data?.submissionRef, 'SUBMISSION_REF_REQUIRED', 'Informe submissionRef (URL/ID do ticket/PR na plataforma).');
      r.submission = { ref: data.submissionRef, at: this.#now() };
    }
    if (status === 'under_review') assert(r.submission, 'NOT_SUBMITTED', 'Só é possível após submissão.', 409);
    if (status === 'approved') {
      assert(r.submission && data?.evidenceUrl, 'APPROVAL_EVIDENCE_REQUIRED', 'Aprovação exige submissão prévia e evidenceUrl público da plataforma.', 400);
      r.outcome = { result: 'approved', evidenceUrl: data.evidenceUrl, at: this.#now() };
    }
    if (status === 'rejected') r.outcome = { result: 'rejected', reason: data?.reason ?? null, at: this.#now() };
    r.status = status; r.updatedAt = this.#now();
    r.history.push({ at: this.#now(), status, actor });
    this.store.put('listings', id, r);
    this.audit.record({ actor, action: `listing.${status}`, target: id });
    return r;
  }

  /** Registra o resultado de um teste real de integração. Só "passed" com evidência. */
  recordIntegrationTest(id, { status, evidence, description }, actor) {
    assert(['passed', 'failed'].includes(status), 'INVALID_STATUS', 'status deve ser passed|failed.');
    assert(description && (status === 'failed' || evidence), 'EVIDENCE_REQUIRED', 'Teste aprovado exige evidence (URL/captura/hash) e description.');
    const r = this.#load(id);
    r.integrationTest = { status, evidence: evidence ?? null, description, testedAt: this.#now(), testedBy: actor };
    this.store.put('listings', id, r);
    this.audit.record({ actor, action: 'listing.integration_test', target: id, details: { status } });
    return r;
  }

  /** O que pode ser afirmado publicamente sobre reconhecimento por plataformas — apenas o comprovado. */
  recognitionStatus(tokenKey) {
    const ls = this.list({ tokenKey });
    return ls.map((l) => ({
      platform: l.platform, requestStatus: l.status,
      listed: l.status === 'approved',
      integrationConfirmed: l.integrationTest.status === 'passed' && l.status === 'approved',
      evidenceUrl: l.outcome?.evidenceUrl ?? null,
    }));
  }
}
