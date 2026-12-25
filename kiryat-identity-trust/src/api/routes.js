// Tabela de rotas (pública e administrativa). Públicas: somente leitura, jamais movimentam ativos.
// Adapte o prefixo com options.basePath para encaixar no Kiryat Explorer existente SEM duplicar APIs (ver docs).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { err } from '../core/errors.js';
import { paginate } from './http.js';
import { sha256Hex } from '../core/crypto.js';
import { ManifestService } from '../manifest.js';
import { PLATFORMS } from '../listings.js';
import { integrationStatus, handleTokenIssued, syncReserveItems } from '../integrations/products.js';
import { assetRecord, validateTokenIssuedV2, TOKEN_ISSUED_V2, ASSET_SCHEMA, FEED_SCHEMA, FEED_ITEM_SCHEMA, identityProfile, registryFeed } from '../registry.js';
import { buildEvmTokenListEntry, buildSolanaTokenListEntry } from '../metadata.js';
import { FileCdnStorage } from '../storage.js';
import { STEP_UP_PERMISSIONS, ROLES } from '../auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PANEL_HTML = fs.existsSync(path.join(here, '../admin/panel.html')) ? fs.readFileSync(path.join(here, '../admin/panel.html'), 'utf8') : '<h1>painel indisponível</h1>';
const panelScriptHash = (() => { const m = /<script>([\s\S]*?)<\/script>/.exec(PANEL_HTML); return m ? 'sha256-' + Buffer.from(sha256Hex(m[1]), 'hex').toString('base64') : null; })();
export const PANEL_CSP = `default-src 'none'; script-src '${panelScriptHash}'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

// Página pública (somente leitura): HTML + JS + CSS próprios, sem dado embutido — tudo vem de /api/v1 em tempo de execução.
const pub = (f) => { const p = path.join(here, '../public', f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
const PUBLIC_UI = { html: pub('index.html'), js: pub('app.js'), css: pub('app.css') };
// Ícone da aba (o "K" do Kiryat em verde): usado pela página pública e pelo painel, por isso a rota não depende da página pública.
const LOGO_SVG = pub('logo.svg');
export const PUBLIC_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ---------- visões públicas ----------
export function tokenSummary(k, t) {
  return {
    tokenId: t.tokenId, key: t.key, name: t.name, symbol: t.symbol, network: t.network, address: t.address, decimals: t.decimals,
    status: k.tokens.effectiveStatus(t), issuerId: t.issuerId, website: t.website,
    logo: t.metadata?.logo?.uris?.[0] ?? t.logo?.uri ?? null,
    links: { self: `/api/v1/tokens/${t.network}/${t.address}` },
  };
}
const pubAddr = (a) => ({ role: a.role, network: a.network, address: a.address, label: a.label, verification: { status: a.verification.status, method: a.verification.method, verifiedAt: a.verification.verifiedAt, evidence: a.verification.evidence } });
export function tokenDetail(k, t) {
  const c = t.verification.contract;
  return {
    ...tokenSummary(k, t), standard: t.standard, networkId: t.networkId, chainId: t.chainId,
    totalSupplyRaw: t.totalSupplyRaw, circulatingSupply: t.circulatingSupply, issuerAddress: t.issuerAddress,
    description: t.description, documentation: t.documentation, createdAt: t.createdAt, registeredAt: t.registeredAt, updatedAt: t.updatedAt,
    statusReason: t.statusReason ?? null,
    reserveAddresses: t.reserveAddresses.map(pubAddr), pools: t.pools.map(pubAddr),
    metadata: t.metadata ? { version: t.metadata.version, standard: t.metadata.standard, sha256: t.metadata.sha256, uris: t.metadata.uris, logo: t.metadata.logo, publishedAt: t.metadata.publishedAt, verification: { status: t.metadata.verification.status, checkedAt: t.metadata.verification.checkedAt } } : null,
    supplySource: t.supplySource ?? null,
    roles: k.tokens.roles(t),
    provenance: t.provenance ?? null,
    authorityHistory: t.authorityHistory ?? [],
    contractVerification: { status: c.status, checkedAt: c.checkedAt, standard: c.standard ?? null, mismatches: c.mismatches, warnings: c.warnings, control: c.control ?? null },
    openReviewFlags: t.reviewFlags.filter((f) => f.status === 'open').length,
    notice: 'Registro oficial Kiryat. Verificação técnica: não é recomendação de investimento nem certificação jurídica.',
  };
}

function resolveToken(k, params) { return k.tokens.get(params.network, params.address); }
const nf = (v) => { if (!v) throw err('NOT_FOUND', 'Não encontrado.', 404); return v; };

export function buildRoutes(k, options = {}) {
  const R = [];
  const base = options.basePath ?? '/api/v1';
  const P = (p, summary, tags, handler, extra = {}) => R.push({ method: 'GET', path: base + p, public: true, cacheSec: 15, summary, tags, handler, ...extra });
  const A = (method, p, perm, summary, handler, extra = {}) => R.push({ method, path: base + '/admin' + p, perm, summary, tags: ['Admin'], handler, stepUp: method !== 'GET' && STEP_UP_PERMISSIONS.includes(perm), body: ['POST', 'PUT', 'PATCH'].includes(method) && !extra.noBody, ...extra });
  const actorOf = (c) => c.user.id;
  /** Rotas servidor-servidor: autenticadas por access token OAuth (nunca por sessão de operador) e limitadas por scope. */
  const S = (method, p, scope, summary, handler, extra = {}) => R.push({ method, path: base + '/service' + p, service: true, scope, summary, tags: ['Service'], handler, body: ['POST', 'PUT', 'PATCH'].includes(method) && !extra.noBody, ...extra });

  // ================= PÚBLICAS =================
  P('/tokens', 'Lista paginada de tokens Kiryat', ['Tokens'], ({ k, query }) => {
    const list = k.tokens.list({ status: query.status, network: query.network, issuerId: query.issuerId, q: query.q }).map((t) => tokenSummary(k, t));
    return { body: paginate(list, query) };
  }, { query: ['page', 'limit', 'status', 'network', 'issuerId', 'q'] });

  P('/tokens/verified', 'Lista de tokens verificados', ['Tokens'], ({ k, query }) => ({
    body: paginate(k.tokens.list({ status: 'verified', network: query.network }).map((t) => tokenSummary(k, t)), query),
  }), { query: ['page', 'limit', 'network'] });

  R.push({ method: 'POST', path: base + '/tokens/check', public: true, body: true, summary: 'Verifica se um candidato é oficial, suspeito de imitação ou desconhecido', tags: ['Anti-falsificação'],
    handler: ({ k, body }) => ({ body: k.tokens.checkCandidate(body ?? {}) }) });

  P('/tokens/:network/:address', 'Registro oficial do token', ['Tokens'], async ({ k, params }) => { const key = resolveToken(k, params).key; await k.tokens.refreshCirculatingIfStale(key); return { body: tokenDetail(k, k.tokens.getByKey(key)) }; });

  P('/tokens/:network/:address/identity', 'Identidade: emissor, manifesto assinado e selos', ['Tokens'], ({ k, params }) => {
    const t = resolveToken(k, params);
    const m = k.manifests.latest('token', t.key);
    const issuerTokens = k.tokens.list({ issuerId: t.issuerId }).map((x) => tokenSummary(k, x));
    return { body: {
      token: tokenSummary(k, t),
      issuer: k.issuers.publicView(t.issuerId, { tokens: issuerTokens, history: k.changes.list('issuer', t.issuerId) }),
      manifest: m ? { manifest: m, verification: k.manifests.verify(m) } : null,
      trust: k.trust.profile(t.key),
      externalRecognition: k.listings.recognitionStatus(t.key),
      openReviewFlags: t.reviewFlags.filter((f) => f.status === 'open').length,
      notice: 'Verificação técnica de domínio e endereços; não é certificação jurídica do emissor. Reconhecimento por plataformas externas só consta quando aprovado e comprovado.',
    } };
  });

  P('/tokens/:network/:address/price', 'Price Intelligence (nominal, resgate, mercado, referência, estimativa)', ['Preço'], async ({ k, params }) => ({ body: await k.price.get(resolveToken(k, params).key) }), { cacheSec: 5 });

  P('/tokens/:network/:address/liquidity', 'Liquidez de negociação e condições de resgate', ['Liquidez'], async ({ k, params }) => { const key = resolveToken(k, params).key; await k.liquidity.refreshVaultIfStale(key); return { body: k.liquidity.view(key) }; });

  P('/tokens/:network/:address/reserves', 'Proof of Reserves & Liabilities (último relatório publicado)', ['Reservas'], ({ k, params }) => {
    const v = k.reserves.publicView(resolveToken(k, params).key);
    if (v.report) { const { builtBy, ...r } = v.report; v.report = r; }
    return { body: v };
  });

  P('/tokens/:network/:address/history', 'Histórico de alterações, manifestos, revogações e relatórios', ['Tokens'], ({ k, params, query }) => {
    const t = resolveToken(k, params);
    return { body: {
      token: t.key,
      changes: paginate(k.changes.list('token', t.key).reverse(), query),
      manifests: k.manifests.history('token', t.key),
      reserveReports: k.reserves.history(t.key),
      revocations: k.manifests.listRevocations().filter((r) => r.subject === `token:${t.key}`).map(({ scope, target, reason, revokedAt, hash }) => ({ scope, target, reason, revokedAt, hash })),
    } };
  }, { query: ['page', 'limit'] });

  P('/tokens/:network/:address/manifest', 'Manifesto oficial assinado (mais recente)', ['Manifestos'], ({ k, params }) => {
    const t = resolveToken(k, params);
    const m = nf(k.manifests.latest('token', t.key));
    return { body: { manifest: m, verification: k.manifests.verify(m) } };
  });

  P('/issuers/:issuerId', 'Emissor: domínios, carteiras, chaves, histórico (verificação técnica)', ['Emissores'], ({ k, params }) => {
    const i = k.issuers.get(params.issuerId);
    const toks = k.tokens.list({ issuerId: i.id }).map((x) => tokenSummary(k, x));
    return { body: k.issuers.publicView(i.id, { tokens: toks, history: k.changes.list('issuer', i.id) }) };
  });

  P('/manifests/keys', 'Chaves públicas de assinatura Kiryat (com status)', ['Manifestos'], ({ k }) => ({ body: { keys: k.manifests.listKeys() } }), { cacheSec: 60 });
  P('/manifests/:manifestId', 'Manifesto por ID', ['Manifestos'], ({ k, params }) => {
    const m = nf(k.manifests.get(params.manifestId));
    return { body: { manifest: m, verification: k.manifests.verify(m) } };
  });
  R.push({ method: 'POST', path: base + '/manifests/verify', public: true, body: true, summary: 'Verifica um manifesto (assinatura, hash, chave, revogação)', tags: ['Manifestos'], handler: ({ k, body }) => ({ body: k.manifests.verify(body) }) });

  P('/lists/token-list/:network', 'Lista de tokens verificados (schema Token Lists / Solana)', ['Listas'], ({ k, params }) => {
    const net = k.networks.get(params.network);
    const toks = k.tokens.list({ status: 'verified', network: params.network }).filter((t) => t.metadata?.verification?.status === 'ok');
    const entries = toks.map((t) => (net.family === 'solana' ? buildSolanaTokenListEntry(t, t.metadata.logo.uris[0]) : buildEvmTokenListEntry(t, t.metadata.logo.uris[0])));
    return { body: {
      name: `Kiryat Verified Tokens (${net.name})`, timestamp: new Date(k.clock()).toISOString(),
      version: { major: 1, minor: 0, patch: k.store.logLength('changes') }, keywords: ['kiryat', 'verified'],
      tokens: entries,
      extensions: { disclaimer: 'Inclusão nesta lista é decisão Kiryat. Wallets/plataformas de terceiros não a consomem automaticamente.' },
    } };
  });

  P('/platforms', 'Plataformas externas e observações do processo de listagem', ['Listagens'], () => ({ body: { platforms: PLATFORMS, notice: 'A inclusão depende do critério e da aprovação de cada plataforma.' } }), { cacheSec: 300 });
  P('/networks', 'Redes suportadas e redes com adapter pendente', ['Redes'], ({ k }) => ({ body: { networks: k.networks.list() } }), { cacheSec: 300 });

  P('/health', 'Estado do serviço e das integrações', ['Operação'], ({ k }) => ({ body: {
    status: 'ok', time: new Date(k.clock()).toISOString(),
    signer: k.signer ? { configured: true, keyId: k.signer.keyId } : { configured: false },
    storages: k.storages.map((s) => s.name), readers: Object.keys(k.chainReaders),
    integrations: integrationStatus(k.integrations), auditChain: k.audit.verify(),
  } }), { cacheSec: 10 });

  R.push({ method: 'GET', path: '/.well-known/kiryat-keys.json', public: true, cacheSec: 60, summary: 'Chaves públicas (well-known)', tags: ['Manifestos'], handler: ({ k }) => ({ body: { keys: k.manifests.listKeys() } }) });
  R.push({ method: 'GET', path: base + '/openapi.json', public: true, cacheSec: 300, summary: 'Especificação OpenAPI 3.1', tags: ['Operação'], handler: async () => ({ body: (await import('./openapi.js')).buildOpenApi(R, base) }) });

  if (LOGO_SVG) R.push({ method: 'GET', path: '/assets/logo.svg', public: true, hidden: true, cacheSec: 86400, summary: 'Ícone do Kiryat Ident', tags: ['Página'], handler: () => ({ raw: LOGO_SVG, contentType: 'image/svg+xml', headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'x-content-type-options': 'nosniff' } }) });
  // ================= PÁGINA PÚBLICA =================
  if (PUBLIC_UI.html && PUBLIC_UI.js && PUBLIC_UI.css) {
    const page = () => ({ raw: PUBLIC_UI.html, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': PUBLIC_CSP } });
    R.push({ method: 'GET', path: '/', public: true, hidden: true, summary: 'Página pública: lista de tokens', tags: ['Página'], handler: page });
    R.push({ method: 'GET', path: '/t/:network/:address', public: true, hidden: true, summary: 'Página pública do token', tags: ['Página'], handler: page });
    R.push({ method: 'GET', path: '/assets/app.js', public: true, hidden: true, cacheSec: 300, summary: 'Script da página pública', tags: ['Página'], handler: () => ({ raw: PUBLIC_UI.js, contentType: 'text/javascript; charset=utf-8' }) });
    R.push({ method: 'GET', path: '/assets/app.css', public: true, hidden: true, cacheSec: 300, summary: 'Estilo da página pública', tags: ['Página'], handler: () => ({ raw: PUBLIC_UI.css, contentType: 'text/css; charset=utf-8' }) });
  }

  // ================= ARQUIVOS PUBLICADOS (destino "cdn") =================
  // Serve os metadados gravados pelo destino de pasta (KIRYAT_STORAGE_CDN_DIR). Só leitura, só arquivos nomeados pelo
  // próprio SHA-256, e o conteúdo é conferido contra o nome antes de sair. O SVG vai com CSP `sandbox`: aberto direto
  // no navegador, não executa script nem alcança o painel, que mora nesta mesma origem.
  const cdn = (k.storages ?? []).find((s) => s instanceof FileCdnStorage);
  if (cdn) {
    R.push({ method: 'GET', path: '/files/:name', public: true, hidden: true, cacheSec: 300, summary: 'Arquivo de metadados publicado (imutável, nomeado pelo SHA-256)', tags: ['Metadados'], handler: async ({ params }) => {
      const m = /^([0-9a-f]{64})\.(svg|json)$/.exec(params.name ?? '');
      if (!m) throw err('NOT_FOUND', 'Não encontrado.', 404);
      const bytes = await cdn.get(params.name);
      if (sha256Hex(bytes) !== m[1]) throw err('STORAGE_CORRUPTED', 'O arquivo guardado não confere com o próprio hash.', 500);
      return { raw: bytes, contentType: m[2] === 'svg' ? 'image/svg+xml' : 'application/json; charset=utf-8', headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } };
    } });
  }

  // ================= PAINEL / SESSÃO =================
  R.push({ method: 'GET', path: '/admin', noAuth: true, summary: 'Painel administrativo (HTML)', tags: ['Admin'], handler: () => ({ raw: PANEL_HTML, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': PANEL_CSP, 'cache-control': 'no-store' } }) });
  R.push({ method: 'POST', path: base + '/admin/session', noAuth: true, body: true, summary: 'Login: chave de API + TOTP → token de sessão', tags: ['Admin'], handler: ({ k, body, ip }) => ({ body: k.auth.login({ apiKey: body.apiKey, otp: body.otp, ip }) }) });
  A('DELETE', '/session', 'read.admin', 'Logout', ({ k, headers, user }) => { k.auth.logout(/Bearer\s+(\S+)/i.exec(headers.authorization)[1], user.id); return { body: { ok: true } }; });
  A('GET', '/me', 'read.admin', 'Usuário da sessão', ({ user }) => ({ body: { ...user, permissions: ROLES[user.role], stepUpPermissions: STEP_UP_PERMISSIONS } }));
  A('GET', '/overview', 'read.admin', 'Resumo do painel', ({ k }) => {
    const toks = k.tokens.all(); const byStatus = {};
    for (const t of toks) { const s = k.tokens.effectiveStatus(t); byStatus[s] = (byStatus[s] ?? 0) + 1; }
    return { body: { issuers: k.issuers.list().length, tokens: toks.length, tokensByStatus: byStatus, listings: k.listings.list().length, openReviewFlags: toks.reduce((n, t) => n + t.reviewFlags.filter((f) => f.status === 'open').length, 0), integrations: integrationStatus(k.integrations), signer: k.signer ? k.signer.keyId : null, storages: k.storages.length } };
  });

  // ================= ADMIN: EMISSORES =================
  A('GET', '/issuers', 'read.admin', 'Listar emissores', ({ k, query }) => ({ body: paginate(k.issuers.list().map(({ id, name, verification, authorizedNetworks, createdAt, wallets, officialDomains }) => ({ id, name, status: verification.status, authorizedNetworks, createdAt, domains: officialDomains.map((d) => ({ domain: d.domain, status: d.verification.status })), wallets: wallets.map((w) => ({ network: w.network, address: w.address, label: w.label, status: w.verification.status, method: w.verification.method })) })), query) }));
  A('POST', '/issuers', 'issuer.write', 'Registrar emissor', ({ k, body, user }) => ({ status: 201, body: k.issuers.create(body, actorOf({ user })) }));
  A('GET', '/issuers/:id', 'read.admin', 'Emissor (visão interna)', ({ k, params }) => ({ body: k.issuers.get(params.id) }));
  A('PATCH', '/issuers/:id', 'issuer.write', 'Atualizar emissor', ({ k, params, body, user }) => ({ body: k.issuers.update(params.id, body, user.id) }));
  A('POST', '/issuers/:id/domains', 'issuer.write', 'Adicionar domínio oficial', ({ k, params, body, user }) => ({ status: 201, body: k.issuers.addDomain(params.id, body.domain, user.id) }));
  A('POST', '/issuers/:id/domains/verify', 'issuer.verify', 'Verificar domínio (DNS TXT ou well-known)', async ({ k, params, body, user }) => ({ body: await k.issuers.verifyDomain(params.id, body.domain, user.id) }));
  A('POST', '/issuers/:id/domains/remove', 'issuer.write', 'Remover domínio', ({ k, params, body, user }) => ({ body: k.issuers.removeDomain(params.id, body.domain, user.id) }));
  A('POST', '/issuers/:id/wallets', 'issuer.write', 'Adicionar carteira institucional', ({ k, params, body, user }) => ({ status: 201, body: k.issuers.addWallet(params.id, body, user.id) }));
  A('POST', '/issuers/:id/wallets/challenge', 'issuer.verify', 'Criar desafio de assinatura', ({ k, params, body }) => ({ body: k.issuers.createWalletChallenge(params.id, body) }));
  A('POST', '/issuers/:id/wallets/verify-signature', 'issuer.verify', 'Verificar carteira por assinatura (Solana)', ({ k, params, body, user }) => ({ body: k.issuers.verifyWalletSignature(params.id, body, user.id) }));
  A('POST', '/issuers/:id/wallets/attest', 'issuer.verify', 'Atestar carteira manualmente (exige evidência)', ({ k, params, body, user }) => ({ body: k.issuers.attestWalletManually(params.id, body, user.id) }));
  A('POST', '/issuers/:id/attestations/:attestationId/review', 'issuer.verify', 'Aprovar ou rejeitar atestado de identidade', ({ k, params, body, user }) => ({ body: k.issuers.reviewIdentityAttestation(params.id, params.attestationId, body, user.id) }));
  A('POST', '/issuers/:id/keys', 'issuer.write', 'Cadastrar chave pública do emissor (Ed25519)', ({ k, params, body, user }) => ({ status: 201, body: k.issuers.addPublicKey(params.id, body.publicKeyPem, user.id) }));
  A('POST', '/issuers/:id/keys/revoke', 'revoke', 'Revogar chave pública do emissor', ({ k, params, body, user }) => ({ body: k.issuers.revokePublicKey(params.id, body.keyId, body.reason, user.id) }));
  A('POST', '/issuers/:id/suspend', 'suspend', 'Suspender emissor', ({ k, params, body, user }) => ({ body: k.issuers.suspend(params.id, body.reason, user.id) }));
  A('POST', '/issuers/:id/reinstate', 'suspend', 'Reativar emissor suspenso', ({ k, params, user }) => ({ body: k.issuers.reinstate(params.id, user.id) }), { noBody: true });
  A('POST', '/issuers/:id/revoke', 'revoke', 'Revogar emissor (irreversível) e seus manifestos', ({ k, params, body, user }) => {
    const i = k.issuers.revoke(params.id, body.reason, user.id);
    const revoked = [];
    if (k.signer) {
      if (k.manifests.latest('issuer', i.id)) k.manifests.revokeSubject('issuer', i.id, body.reason, user.id);
      for (const t of k.tokens.list({ issuerId: i.id })) if (k.manifests.latest('token', t.key)) { k.manifests.revokeSubject('token', t.key, `Emissor revogado: ${body.reason}`, user.id); revoked.push(t.key); }
    }
    return { body: { issuer: i, manifestsRevokedForTokens: revoked, signerConfigured: !!k.signer } };
  });
  A('POST', '/issuers/:id/manifest/publish', 'manifest.publish', 'Publicar manifesto assinado do emissor', ({ k, params, user }) => ({ status: 201, body: k.manifests.publishIssuer(params.id, user.id) }), { noBody: true });

  // ================= ADMIN: TOKENS =================
  const T = '/tokens/:network/:address';
  A('GET', '/tokens', 'read.admin', 'Listar tokens (todos os status)', ({ k, query }) => ({ body: paginate(k.tokens.list({ status: query.status, network: query.network, issuerId: query.issuerId, q: query.q }).map((t) => ({ ...tokenSummary(k, t), registryStatus: t.status, contract: t.verification.contract.status, metadata: t.metadata?.verification.status ?? 'none', openFlags: t.reviewFlags.filter((f) => f.status === 'open').length })), query) }));
  A('GET', T, 'read.admin', 'Token (visão interna completa)', async ({ k, params }) => { const key = resolveToken(k, params).key; await k.tokens.refreshCirculatingIfStale(key); const t = k.tokens.getByKey(key); return { body: { ...t, promotionBlockers: k.tokens.promotionBlockers(t), circulatingMaxAgeHours: k.tokens.circulatingMaxAgeMs / 3600_000, circulatingFresh: k.tokens.circulatingIsFresh(t) } }; });
  A('POST', '/tokens', 'token.write', 'Cadastrar token', ({ k, body, user }) => ({ status: 201, body: k.tokens.register(body, user.id) }));
  A('PATCH', T, 'token.write', 'Atualizar metadados descritivos do token', ({ k, params, body, user }) => ({ body: k.tokens.update(resolveToken(k, params).key, body, user.id) }));
  A('POST', T + '/verify-contract', 'token.verify', 'Verificar contrato/mint on-chain e tentar promoção', async ({ k, params, user }) => {
    const t = resolveToken(k, params);
    const contract = await k.tokens.verifyContract(t.key, user.id);
    return { body: { contract, promotion: k.tokens.promote(t.key, user.id) } };
  }, { noBody: true });
  A('POST', T + '/review-flags/:flagId/resolve', 'token.verify', 'Resolver alerta de semelhança', ({ k, params, body, user }) => ({ body: k.tokens.resolveReviewFlag(resolveToken(k, params).key, params.flagId, body, user.id) }));
  A('POST', T + '/addresses', 'address.manage', 'Cadastrar endereço de reserva/vault/tesouraria/pool', ({ k, params, body, user }) => ({ status: 201, body: k.tokens.addAddress(resolveToken(k, params).key, body.role, body, user.id) }));
  A('POST', T + '/addresses/challenge', 'address.manage', 'Criar desafio de assinatura do endereço', ({ k, params, body }) => ({ body: k.tokens.createAddressChallenge(resolveToken(k, params).key, body.role, body) }));
  A('POST', T + '/addresses/verify-signature', 'address.manage', 'Verificar endereço por assinatura (Solana)', async ({ k, params, body, user }) => {
    const key = resolveToken(k, params).key;
    const r = k.tokens.verifyAddressBySignature(key, body.role, body, user.id);
    // Endereço novo de reserva/vault/tesouraria muda o circulante: recalcula já. Se a rede falhar, a verificação do endereço vale do mesmo jeito.
    if (body.role !== 'pool' && r.verification.contract.status === 'verified') { try { await k.tokens.computeCirculatingSupply(key, user.id); return { body: k.tokens.getByKey(key) }; } catch { /* fica o valor anterior */ } }
    return { body: r };
  });
  A('POST', T + '/metadata/publish', 'metadata.publish', 'Gerar e publicar logo+JSON em armazenamento redundante', async ({ k, params, user }) => ({ status: 201, body: await k.metadata.publish(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('POST', T + '/metadata/verify', 'metadata.publish', 'Reler URIs e conferir hash dos metadados', async ({ k, params, user }) => ({ body: await k.metadata.verifyPublished(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('POST', T + '/manifest/publish', 'manifest.publish', 'Publicar manifesto assinado do token', ({ k, params, user }) => ({ status: 201, body: k.manifests.publishToken(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('POST', T + '/suspend', 'suspend', 'Suspender token', ({ k, params, body, user }) => ({ body: k.tokens.suspend(resolveToken(k, params).key, body.reason, user.id) }));
  A('POST', T + '/revoke', 'revoke', 'Revogar token (irreversível) e seus manifestos', ({ k, params, body, user }) => {
    const t = resolveToken(k, params);
    const out = k.tokens.revoke(t.key, body.reason, user.id);
    let revocation = null;
    if (k.signer && k.manifests.latest('token', t.key)) revocation = k.manifests.revokeSubject('token', t.key, body.reason, user.id);
    return { body: { token: out, manifestRevocation: revocation, signerConfigured: !!k.signer } };
  });
  A('POST', T + '/circulating/compute', 'token.verify', 'Atualizar supply circulante (lido da rede)', async ({ k, params, user }) => ({ body: await k.tokens.computeCirculatingSupply(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('POST', T + '/price/refresh', 'price.refresh', 'Atualizar cotações agora', async ({ k, params, user }) => ({ body: await k.price.refresh(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('GET', T + '/price/history', 'read.admin', 'Histórico de snapshots de preço', ({ k, params, query }) => ({ body: { snapshots: k.price.history(resolveToken(k, params).key, Math.min(200, parseInt(query.limit ?? '50', 10) || 50)) } }));
  A('GET', T + '/trust', 'read.admin', 'Perfil de selos e pendências', ({ k, params }) => ({ body: k.trust.profile(resolveToken(k, params).key) }));
  A('POST', T + '/badges/backing-seal', 'badge.grant', 'Conceder selo de lastro (pré-condições verificadas agora)', ({ k, params, body, user }) => ({ status: 201, body: k.trust.grantBackingSeal(resolveToken(k, params).key, body, user.id) }));
  A('POST', T + '/badges/backing-seal/revoke', 'badge.grant', 'Revogar selo de lastro', ({ k, params, body, user }) => { k.trust.revokeBackingSeal(resolveToken(k, params).key, body.reason, user.id); return { body: { ok: true } }; });

  // liquidez
  A('POST', T + '/pools', 'liquidity.write', 'Registrar pool', ({ k, params, body, user }) => ({ status: 201, body: k.liquidity.addPool(resolveToken(k, params).key, body, user.id) }));
  A('POST', T + '/pools/discover', 'liquidity.write', 'Buscar pools AMM no Kiryat Scan e conferir cada um na rede', async ({ k, params, user }) => ({ body: await k.liquidity.syncDiscovered(resolveToken(k, params).key, user.id) }));
  A('POST', T + '/pools/:poolId/refresh', 'liquidity.write', 'Ler reservas do pool on-chain/adapter', async ({ k, params, user }) => ({ body: await k.liquidity.refreshPool(resolveToken(k, params).key, params.poolId, user.id) }), { noBody: true });
  A('POST', T + '/pools/:poolId/reserves', 'liquidity.write', 'Informar reservas do pool manualmente (marcadas não verificadas)', ({ k, params, body, user }) => ({ body: k.liquidity.setManualReserves(resolveToken(k, params).key, params.poolId, body, user.id) }));
  A('POST', T + '/vault/refresh', 'liquidity.write', 'Ler o cofre do token na rede (estoque, reserva, preço e taxa)', async ({ k, params, user }) => ({ body: await k.liquidity.refreshVault(resolveToken(k, params).key, user.id) }), { noBody: true });
  A('PUT', T + '/redemption-terms', 'liquidity.write', 'Definir condições de resgate', ({ k, params, body, user }) => ({ body: k.liquidity.setRedemptionTerms(resolveToken(k, params).key, body, user.id) }));

  // reservas
  A('GET', T + '/reserves/items', 'read.admin', 'Itens de reserva em edição', ({ k, params }) => ({ body: { items: k.reserves.listItems(resolveToken(k, params).key) } }));
  A('POST', T + '/reserves/items', 'reserves.write', 'Adicionar item de reserva (classe de evidência é derivada pelo sistema)', ({ k, params, body, user }) => ({ status: 201, body: k.reserves.addItem(resolveToken(k, params).key, body, user.id) }));
  A('POST', T + '/reserves/items/remove', 'reserves.write', 'Remover item de reserva', ({ k, params, body, user }) => { k.reserves.removeItem(resolveToken(k, params).key, body.id, user.id); return { body: { ok: true } }; });
  A('POST', T + '/reserves/collect-onchain', 'reserves.write', 'Ler saldo on-chain agora e registrar item com prova', async ({ k, params, body, user }) => ({ status: 201, body: await k.reserves.collectOnchainItem(resolveToken(k, params).key, body, user.id) }));
  A('POST', T + '/reserves/collect-vault', 'reserves.write', 'Ler a reserva do cofre provado na rede (cotação do Kiryat Scan, sem valor digitado)', async ({ k, params, body, user }) => ({ status: 201, body: await k.reserves.collectVaultReserve(resolveToken(k, params).key, { assetSymbol: body?.assetSymbol || null }, user.id) }));
  A('POST', T + '/reserves/sync/:product', 'reserves.write', 'Sincronizar itens do Reserve Monitor/Vault', async ({ k, params, user }) => ({ body: await syncReserveItems(k, resolveToken(k, params).key, params.product, user.id) }), { noBody: true });
  A('POST', T + '/reserves/report', 'reserves.write', 'Calcular relatório (rascunho)', ({ k, params, body, user }) => ({ status: 201, body: k.reserves.buildReport(resolveToken(k, params).key, body, user.id) }));
  A('GET', T + '/reserves/reports', 'read.admin', 'Relatórios (rascunhos e publicados)', ({ k, params }) => ({ body: { reports: k.reserves.history(resolveToken(k, params).key, { publishedOnly: false }) } }));
  A('POST', T + '/reserves/report/:reportId/publish', 'reserves.publish', 'Publicar relatório assinado', ({ k, params, user }) => ({ status: 201, body: k.reserves.publish(resolveToken(k, params).key, params.reportId, user.id) }), { noBody: true });

  // ================= ADMIN: LISTAGENS / INTEGRAÇÃO / OPERAÇÃO =================
  A('GET', '/listings', 'read.admin', 'Solicitações de listagem', ({ k, query }) => ({ body: paginate(k.listings.list({ tokenKey: query.tokenKey, platform: query.platform, status: query.status }), query) }));
  A('POST', '/listings', 'listing.write', 'Criar solicitação de listagem', ({ k, body, user }) => ({ status: 201, body: k.listings.create(body.tokenKey, body.platform, body, user.id) }));
  A('GET', '/listings/:id', 'read.admin', 'Solicitação (com pacote)', ({ k, params }) => ({ body: k.listings.get(params.id) }));
  A('GET', '/listings/:id/package', 'read.admin', 'Pacote de submissão atualizado', ({ k, params }) => ({ body: k.listings.buildPackage(k.listings.get(params.id).tokenKey, k.listings.get(params.id).platform) }));
  A('POST', '/listings/:id/transition', 'listing.write', 'Mudar status (aprovação exige evidência)', ({ k, params, body, user }) => ({ body: k.listings.transition(params.id, body.status, body, user.id) }));
  A('POST', '/listings/:id/integration-test', 'listing.write', 'Registrar teste real de integração', ({ k, params, body, user }) => ({ body: k.listings.recordIntegrationTest(params.id, body, user.id) }));
  A('GET', '/integrations', 'read.admin', 'Estado dos adapters dos produtos Kiryat', ({ k }) => ({ body: { integrations: integrationStatus(k.integrations) } }));
  A('POST', '/integrations/token-issued', 'integration.run', 'Evento kiryat.token.issued/1 (Casa da Moeda)', async ({ k, body, user }) => ({ status: 201, body: await handleTokenIssued(body, k, `integration:${user.id}`, { allowPromote: k.auth.can(user, 'token.verify') }) }));
  A('POST', '/manifests/:manifestId/revoke', 'revoke', 'Revogar manifesto', ({ k, params, body, user }) => ({ body: k.manifests.revokeManifest(params.manifestId, body.reason, user.id) }));
  A('GET', '/platform-keys', 'read.admin', 'Chaves de assinatura da plataforma', ({ k }) => ({ body: { keys: k.manifests.listKeys() } }));
  A('POST', '/platform-keys/revoke', 'revoke', 'Revogar chave de assinatura (compromised=true invalida tudo que ela assinou)', ({ k, body, user }) => ({ body: k.manifests.revokeKey(body.keyId, body, user.id) }));
  A('GET', '/audit', 'audit.read', 'Trilha de auditoria', ({ k, query }) => ({ body: { entries: k.audit.list({ limit: Math.min(500, parseInt(query.limit ?? '100', 10) || 100), action: query.action }) } }));
  A('GET', '/audit/verify', 'audit.read', 'Verificar integridade da cadeia de auditoria', ({ k }) => ({ body: k.audit.verify() }));
  A('GET', '/users', 'user.manage', 'Usuários administrativos', ({ k }) => ({ body: { users: k.auth.listUsers() } }));
  A('POST', '/users', 'user.manage', 'Criar usuário (chave e segredo TOTP exibidos uma vez)', ({ k, body, user }) => ({ status: 201, body: k.auth.createUser(body, user.id) }));
  A('POST', '/users/:id/disable', 'user.manage', 'Desativar usuário', ({ k, params, user }) => { k.auth.setDisabled(params.id, true, user.id); return { body: { ok: true } }; }, { noBody: true });
  A('POST', '/users/:id/enable', 'user.manage', 'Reativar usuário', ({ k, params, user }) => { k.auth.setDisabled(params.id, false, user.id); return { body: { ok: true } }; }, { noBody: true });
  A('POST', '/users/:id/role', 'user.manage', 'Alterar papel', ({ k, params, body, user }) => { k.auth.setRole(params.id, body.role, user.id); return { body: { ok: true } }; });
  A('POST', '/users/:id/rotate-key', 'user.manage', 'Rotacionar chave de API', ({ k, params, user }) => ({ body: k.auth.rotateApiKey(params.id, user.id) }), { noBody: true });
  A('GET', '/partner-keys', 'user.manage', 'Chaves de parceiros (leitura)', ({ partners }) => ({ body: { keys: partners.list() } }));
  A('POST', '/partner-keys', 'user.manage', 'Criar chave de parceiro', ({ partners, body, user }) => ({ status: 201, body: partners.create(body, user.id) }));
  A('POST', '/partner-keys/:id/revoke', 'user.manage', 'Revogar chave de parceiro', ({ partners, params, user }) => { partners.revoke(params.id, user.id); return { body: { ok: true } }; }, { noBody: true });

  // ---------- autenticação servidor-servidor (OAuth 2.0 client credentials + JWT) ----------
  R.push({ method: 'POST', path: '/oauth/token', oauth: true, noAuth: true, form: true, body: true, summary: 'OAuth 2.0 client credentials (private_key_jwt) → access token JWT de curta duração', tags: ['Service'],
    handler: ({ k, body, ip }) => ({ body: k.serviceAuth.issueToken({ grantType: body.grant_type, assertionType: body.client_assertion_type, assertion: body.client_assertion, scope: body.scope, ip }), headers: { pragma: 'no-cache' } }) });
  R.push({ method: 'GET', path: '/.well-known/jwks.json', public: true, cacheSec: 300, summary: 'Chave pública que assina os access tokens de serviço (JWKS)', tags: ['Service'], handler: ({ k }) => ({ body: k.serviceAuth.jwks() }) });
  // ---- rotas de serviço (o cliente só enxerga e altera o que ELE cadastrou) ----
  const EXT_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/;
  const ownIssuer = (k, user, id) => {
    const i = k.issuers.get(id);
    if (i.origin?.clientId !== user.clientId) throw err('FORBIDDEN_ISSUER', 'Este emissor não foi cadastrado por este cliente.', 403);
    return i;
  };
  const svcIssuerView = (i) => ({ issuerId: i.id, name: i.name, verification: { status: i.verification.status, identityBasis: i.verification.identityBasis ?? null }, wallets: i.wallets.map((w) => ({ network: w.network, address: w.address, verification: { status: w.verification.status, method: w.verification.method } })), identityAttestations: (i.identityAttestations ?? []).map((a) => ({ id: a.id, provider: a.provider, status: a.status })) });

  S('POST', '/issuers', 'issuers:register', 'Cadastrar candidato a emissor (idempotente por externalRef); nasce NÃO verificado', ({ k, body, user }) => {
    if (typeof body.externalRef !== 'string' || !EXT_REF.test(body.externalRef) || !/[A-Za-z]/.test(body.externalRef) || body.externalRef.split(/[._:-]/).some((s) => /^\d{8,}$/.test(s))) throw err('INVALID_EXTERNAL_REF', 'externalRef deve ser um identificador opaco (8–80), nunca documento, e-mail ou nome.');
    if (!['natural_person', 'legal_entity'].includes(body.subjectType)) throw err('INVALID_SUBJECT_TYPE', 'subjectType: natural_person ou legal_entity.');
    const id = 'kiss_' + sha256Hex(`${user.clientId}|${body.externalRef}`).slice(0, 20);
    let created = false;
    if (!k.store.has('issuers', id)) {
      k.issuers.create({ id, name: body.name, authorizedNetworks: body.authorizedNetworks ?? [], origin: { clientId: user.clientId, externalRef: body.externalRef, subjectType: body.subjectType } }, user.id);
      created = true;
    }
    return { status: created ? 201 : 200, body: { ...svcIssuerView(ownIssuer(k, user, id)), created } };
  });
  S('GET', '/issuers/:id', 'issuers:register', 'Situação do candidato a emissor cadastrado por este cliente', ({ k, params, user }) => ({ body: svcIssuerView(ownIssuer(k, user, params.id)) }));
  S('POST', '/issuers/:id/wallets/challenge', 'issuers:register', 'Gerar o desafio que a carteira do emissor deve assinar (cadastra a carteira se ainda não existir)', ({ k, params, body, user }) => {
    const i = ownIssuer(k, user, params.id);
    const addr = k.networks.normalizeAddress(body.network, body.address);
    if (!i.wallets.some((w) => w.network === body.network && w.address === addr)) k.issuers.addWallet(i.id, { network: body.network, address: addr, label: body.label ?? null }, user.id);
    return { body: k.issuers.createWalletChallenge(i.id, { network: body.network, address: addr }) };
  });
  S('POST', '/issuers/:id/wallets/verify', 'issuers:register', 'Entregar a assinatura feita pela carteira (a conferência é criptográfica, feita aqui)', ({ k, params, body, user }) => {
    const i = ownIssuer(k, user, params.id);
    k.issuers.verifyWalletSignature(i.id, { network: body.network, address: body.address, signature: body.signature }, user.id);
    return { body: svcIssuerView(k.issuers.get(i.id)) };
  });
  S('POST', '/issuers/:id/attestations', 'issuers:register', 'Enviar atestado de identidade (sem dado pessoal); fica pendente até decisão de operador', ({ k, params, body, user }) => {
    const i = ownIssuer(k, user, params.id);
    // O provedor do atestado é sempre o próprio cliente: um sistema não atesta em nome de outro.
    const a = k.issuers.addIdentityAttestation(i.id, { ...body, provider: user.clientId }, user.id);
    return { status: 201, body: { id: a.id, status: a.status } };
  });
  S('POST', '/tokens/issued', 'tokens:register', 'Evento de token criado (kiryat.token.issued/2). Campos obrigatórios validados; idempotente por ativo; tudo é reconferido na rede; nunca promove', async ({ k, body, user }) => {
    if (body?.schema !== undefined && body.schema !== TOKEN_ISSUED_V2) throw err('UNSUPPORTED_SCHEMA', `schema aceito nesta rota: ${TOKEN_ISSUED_V2}`, 400, { supported: [TOKEN_ISSUED_V2] });
    const ev = validateTokenIssuedV2(body, k.networks);
    ownIssuer(k, user, ev.issuerId);
    const idemKey = `${user.clientId}:${ev.eventId}`;
    const prev = k.store.get('integrationEvents', idemKey);
    if (prev) return { status: 200, body: { ...prev, eventId: ev.eventId, idempotent: true, asset: prev.tokenKey && k.store.has('tokens', prev.tokenKey) ? assetRecord(k, k.tokens.getByKey(prev.tokenKey)) : null } };
    // O ativo já está no registro por outro caminho (operador ou outro cliente): não se cria um segundo registro.
    if (k.store.has('tokens', ev.assetId)) throw err('ASSET_ALREADY_REGISTERED', `Ativo já registrado: ${ev.assetId}`, 409, { assetId: ev.assetId });
    // O mint precisa EXISTIR na rede antes de entrar no registro. Falha de leitura não é "mint inválido": é 503 e quem enviou tenta de novo.
    const reader = k.chainReaders[k.networks.get(ev.token.network).family];
    if (reader) {
      try { await reader.readToken({ network: ev.token.network, address: ev.token.address }); }
      catch (e) {
        if (['MINT_NOT_FOUND', 'NOT_A_MINT', 'ACCOUNT_NOT_FOUND'].includes(e.code)) throw err('MINT_NOT_FOUND_ONCHAIN', 'O endereço informado não é um mint existente nesta rede.', 422, { assetId: ev.assetId, cause: e.code });
        throw err('CHAIN_UNAVAILABLE', 'Não foi possível consultar a rede agora; reenvie o evento.', 503, { retryable: true });
      }
    }
    // A plataforma de origem é quem está autenticado — o corpo não escolhe outra.
    const out = await handleTokenIssued({ eventId: idemKey, issuerId: ev.issuerId, token: ev.token, provenance: { ...ev.provenance, platform: user.clientId } }, k, user.id, { allowPromote: false, publishMetadata: false });
    // Cadastro recusado → 422 com o motivo; nada fica gravado e o mesmo eventId pode ser reenviado depois de corrigido.
    // Duas entregas do MESMO evento ao mesmo tempo (ex.: a primeira demorou e quem enviou repetiu): a segunda encontra o ativo
    // já sendo registrado. Não é recusa — é "ainda processando": responde 503 e a próxima tentativa recebe o resultado idempotente.
    if (out.registered === false && out.steps[0]?.code === 'TOKEN_EXISTS') throw err('EVENT_IN_PROGRESS', 'Este evento ainda está sendo processado; reenvie em instantes.', 503, { retryable: true, assetId: ev.assetId });
    if (out.registered === false) return { status: 422, body: { ...out, eventId: ev.eventId, asset: null } };
    return { status: 201, body: { ...out, eventId: ev.eventId, asset: assetRecord(k, k.tokens.getByKey(out.tokenKey)) } };
  });
  S('GET', '/registry/assets', 'tokens:read', `Listagem do registro (${FEED_SCHEMA}) para sincronização: registro canônico + perfil de identidade + revisão de cada ativo`, ({ k, query }) => {
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw err('INVALID_QUERY', 'limit deve ser um inteiro de 1 a 200.', 400);
    if (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 120 || !/^[a-z0-9-]+:[A-Za-z0-9]+$/.test(query.cursor))) throw err('INVALID_QUERY', 'cursor inválido.', 400);
    return { body: registryFeed(k, { cursor: query.cursor ?? null, limit }, sha256Hex) };
  }, { query: ['cursor', 'limit'] });
  S('GET', '/registry/assets/:network/:address/identity', 'tokens:read', `Perfil de identidade de um ativo (${FEED_ITEM_SCHEMA}); 404 quando não há identidade registrada`, ({ k, params }) => {
    let key; try { key = k.networks.tokenKey(params.network, params.address); } catch (e) { throw err('INVALID_ASSET_ID', 'Rede ou endereço de mint inválido.', 400, { cause: e.code ?? null }); }
    if (!k.store.has('tokens', key)) throw err('ASSET_NOT_REGISTERED', `Sem identidade registrada para ${key}.`, 404, { assetId: key });
    return { body: identityProfile(k, k.tokens.getByKey(key), sha256Hex) };
  });
  S('GET', '/registry/assets/:network/:address', 'tokens:read', `Registro canônico do ativo (${ASSET_SCHEMA}); 404 quando o ativo não tem identidade registrada`, ({ k, params }) => {
    let key; try { key = k.networks.tokenKey(params.network, params.address); } catch (e) { throw err('INVALID_ASSET_ID', 'Rede ou endereço de mint inválido.', 400, { cause: e.code ?? null }); }
    if (!k.store.has('tokens', key)) throw err('ASSET_NOT_REGISTERED', `Sem identidade registrada para ${key}.`, 404, { assetId: key });
    return { body: assetRecord(k, k.tokens.getByKey(key)) };
  });
  const ownToken = (k, user, params) => { const t = resolveToken(k, params); ownIssuer(k, user, t.issuerId); return t; };
  S('POST', '/tokens/:network/:address/verify-contract', 'tokens:register', 'Refazer a conferência on-chain de um token cadastrado por este cliente (ex.: após o emissor assinar a carteira)', async ({ k, params, user }) => {
    const t = ownToken(k, user, params);
    const contract = await k.tokens.verifyContract(t.key, user.id);
    return { body: { tokenKey: t.key, status: k.tokens.getByKey(t.key).status, contract: { status: contract.status, checkedAt: contract.checkedAt, mismatches: contract.mismatches, control: contract.control } } };
  }, { noBody: true });
  S('GET', '/tokens/:network/:address', 'tokens:read', 'Identidade, papéis e status de um token (sem cache)', async ({ k, params }) => { const key = resolveToken(k, params).key; await k.tokens.refreshCirculatingIfStale(key); return { body: tokenDetail(k, k.tokens.getByKey(key)) }; });
  S('GET', '/tokens/:network/:address/control', 'verification:read', 'Detalhe da prova de controle: método, evidências on-chain, histórico de autoridades e proveniência', ({ k, params }) => {
    const t = resolveToken(k, params); const c = t.verification.contract;
    return { body: { tokenKey: t.key, status: k.tokens.effectiveStatus(t), contract: { status: c.status, checkedAt: c.checkedAt, standard: c.standard ?? null, mismatches: c.mismatches, warnings: c.warnings }, control: c.control ?? null, roles: k.tokens.roles(t), authorityHistory: t.authorityHistory ?? [], provenance: t.provenance ?? null, promotionBlockers: k.tokens.promotionBlockers(t) } };
  });
  S('GET', '/whoami', null, 'Identidade e scopes do token apresentado (teste de credencial)', ({ user }) => ({ body: { clientId: user.clientId, name: user.name, scopes: user.scopes } }));

  A('GET', '/service-clients', 'read.admin', 'Clientes de serviço (só chaves públicas)', ({ k }) => ({ body: { enabled: k.serviceAuth.enabled, issuer: k.serviceAuth.issuer, clients: k.serviceAuth.list() } }));
  A('POST', '/service-clients', 'user.manage', 'Criar cliente de serviço', ({ k, body, user }) => ({ status: 201, body: k.serviceAuth.createClient(body, user.id) }));
  A('POST', '/service-clients/:id/keys', 'user.manage', 'Cadastrar chave pública (rotação)', ({ k, params, body, user }) => ({ status: 201, body: k.serviceAuth.addKey(params.id, body.publicKeyPem, user.id) }));
  A('POST', '/service-clients/:id/keys/revoke', 'user.manage', 'Revogar chave pública (invalida tokens já emitidos)', ({ k, params, body, user }) => ({ body: k.serviceAuth.revokeKey(params.id, body.kid, user.id) }));
  A('POST', '/service-clients/:id/scopes', 'user.manage', 'Alterar scopes permitidos', ({ k, params, body, user }) => ({ body: k.serviceAuth.setScopes(params.id, body.allowedScopes, user.id) }));
  A('POST', '/service-clients/:id/disable', 'user.manage', 'Revogar cliente (efeito imediato)', ({ k, params, user }) => ({ body: k.serviceAuth.setDisabled(params.id, true, user.id) }), { noBody: true });
  A('POST', '/service-clients/:id/enable', 'user.manage', 'Reativar cliente', ({ k, params, user }) => ({ body: k.serviceAuth.setDisabled(params.id, false, user.id) }), { noBody: true });

  void ManifestService;
  return R;
}
