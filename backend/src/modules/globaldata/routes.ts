import { createHash } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from '../../shared/logger.js';
import { units } from './core.js';
import { buildOpenApi } from './openapi.js';
import { EVENT_TYPES, WebhookError, type PartnerKey, type PartnerKeys, type Scope, type Webhooks } from './partners.js';
import { portalHtml } from './portal.js';
import type { PriceFeedService } from './price-feed.js';
import type { GlobalDataService, Observation, TokenView } from './service.js';

export interface GlobalDataHttpOptions {
  service: GlobalDataService;
  keys: PartnerKeys;
  /** null = webhooks não configurados (falta GLOBAL_DATA_SECRET_KEY): as rotas respondem 503. */
  webhooks: Webhooks | null;
  /** null = programa kiryat_price não configurado: /tokens/{mint}/feed responde 404. */
  priceFeed?: PriceFeedService | null;
  logger: Logger;
  /** Recusa HTTP sem TLS (308 em leitura pública; recusa quando há chave). */
  requireTls: boolean;
  /** Requisições por minuto, por IP, sem chave. */
  anonLimitPerMinute: number;
  publicUrl: string;
  cluster: string;
  programId: string;
  identityUrl: string;
  rateLimit?: boolean;
  autoDeliver?: boolean;
  clock?: () => number;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly headers: Record<string, string> = {}) { super(message); }
}
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const READ = ['GET', 'HEAD', 'OPTIONS'];
/** Caminhos conhecidos e os métodos que cada um aceita. O que não casar é 404; método fora da lista é 405. */
const ROUTES: { re: RegExp; methods: string[]; publicRead: boolean }[] = [
  { re: /^\/(tokens|tokenlist\.json|health|status|openapi\.json|docs)\/?$/, methods: READ, publicRead: true },
  { re: /^\/tokens\/[^/]+(\/(price|supply|reserves|identity|history|feed))?\/?$/, methods: READ, publicRead: true },
  { re: /^\/supply\/[^/]+\/(total|circulating)\/?$/, methods: READ, publicRead: true },
  { re: /^\/webhooks\/?$/, methods: ['POST', 'OPTIONS'], publicRead: false },
  { re: /^\/webhooks\/[^/]+\/?$/, methods: ['DELETE', 'OPTIONS'], publicRead: false },
];
const EXPOSE = 'ETag, X-Request-Id, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset';

interface Ctx { key: PartnerKey | null }
const ctxOf = (res: Response): Ctx => res.locals as Ctx;

/**
 * Kiryat Global Data API — montada em /v1. Somente leitura sobre os dados; POST/DELETE apenas para webhooks, com chave.
 * A API não assina, não cunha e não movimenta ativos: ela lê contas on-chain e as devolve.
 */
export function globalDataRouter(o: GlobalDataHttpOptions): Router {
  const r = Router();
  const now = o.clock ?? Date.now;
  const buckets = new Map<string, { count: number; reset: number }>();
  const requestId = (req: Request): string => String((req as Request & { id?: unknown }).id ?? '');
  const fail = (req: Request, res: Response, e: HttpError): void => {
    for (const [k, v] of Object.entries(e.headers)) res.setHeader(k, v);
    res.setHeader('Cache-Control', 'no-store');
    res.status(e.status).json({ code: e.code, message: e.message, requestId: requestId(req) });
  };
  const wrap = (h: (req: Request, res: Response) => Promise<void> | void) => (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve().then(() => h(req, res)).catch(next);
  };

  // 1) cabeçalhos de segurança + TLS
  r.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (!o.requireTls) return next();
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.secure) return next();
    // Sem TLS: uma chave nunca é aceita (e não se redireciona, para o cliente não repetir o envio em claro).
    if (req.headers.authorization) return fail(req, res, new HttpError(403, 'TLS_REQUIRED', 'Requisições com chave só são aceitas por HTTPS. Considere esta chave exposta e peça outra.'));
    if (req.method === 'GET' || req.method === 'HEAD') {
      const host = String(req.headers.host ?? '').replace(/[^A-Za-z0-9.:[\]-]/g, '');
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(308, `https://${host}${req.originalUrl}`);
      return;
    }
    fail(req, res, new HttpError(403, 'TLS_REQUIRED', 'Somente HTTPS.'));
  });

  // 2) rota conhecida? método permitido? CORS só nas leituras públicas
  r.use((req, res, next) => {
    const route = ROUTES.find((x) => x.re.test(req.path));
    if (!route) return fail(req, res, new HttpError(404, 'NOT_FOUND', 'Recurso não encontrado.'));
    if (!route.methods.includes(req.method)) return fail(req, res, new HttpError(405, 'METHOD_NOT_ALLOWED', `Método não permitido. Use: ${route.methods.join(', ')}.`, { Allow: route.methods.join(', ') }));
    if (route.publicRead) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', EXPOSE);
      res.setHeader('Vary', 'Accept-Encoding');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', route.methods.join(', '));
      if (route.publicRead) {
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Accept, Content-Type, If-None-Match, X-Request-Id');
        res.setHeader('Access-Control-Max-Age', '600');
      }
      res.status(204).end();
      return;
    }
    next();
  });

  // 3) chave (opcional nas leituras) + limite de uso
  const authAndLimit = async (req: Request, res: Response): Promise<void> => {
    const ip = req.ip ?? 'unknown';
    const take = (bucket: string, limit: number): void => {
      if (o.rateLimit === false) return;
      const t = now();
      let b = buckets.get(bucket);
      if (!b || b.reset <= t) { if (buckets.size > 20_000) buckets.clear(); b = { count: 0, reset: t + 60_000 }; buckets.set(bucket, b); }
      b.count++;
      const reset = Math.max(1, Math.ceil((b.reset - t) / 1000));
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - b.count)));
      res.setHeader('X-RateLimit-Reset', String(reset));
      if (b.count > limit) throw new HttpError(429, 'RATE_LIMITED', 'Limite de requisições excedido. Aguarde e tente de novo.', { 'Retry-After': String(reset) });
    };
    const header = req.headers.authorization;
    let key: PartnerKey | null = null;
    if (header !== undefined) {
      const m = /^Bearer\s+(\S+)$/i.exec(header);
      key = m ? await o.keys.verify(m[1]!) : null;
      if (!key) {
        take(`bad:${ip}`, 10); // tentativas com chave inválida têm limite próprio, por IP
        throw new HttpError(401, 'INVALID_API_KEY', 'Chave inválida ou revogada.', { 'WWW-Authenticate': 'Bearer' });
      }
    }
    ctxOf(res).key = key;
    if (key) take(`key:${key.id}`, key.limitPerMinute); else take(`ip:${ip}`, o.anonLimitPerMinute);
  };
  r.use((req, res, next) => { authAndLimit(req, res).then(() => next(), next); });

  const needScope = (res: Response, scope: Scope): PartnerKey => {
    const key = ctxOf(res).key;
    if (!key) throw new HttpError(401, 'API_KEY_REQUIRED', 'Esta operação exige chave de parceiro (Authorization: Bearer).', { 'WWW-Authenticate': 'Bearer' });
    if (!key.scopes.includes(scope)) throw new HttpError(403, 'INSUFFICIENT_SCOPE', `A chave não tem o escopo "${scope}".`);
    return key;
  };
  /** Resposta de leitura: ETag do conteúdo e 304 quando o cliente já tem a mesma versão. */
  const send = (req: Request, res: Response, body: string, type: string, maxAge = 10): void => {
    const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', `public, max-age=${maxAge}`);
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
    res.status(200).type(type).send(body);
  };
  const json = (req: Request, res: Response, data: unknown, maxAge?: number): void => send(req, res, JSON.stringify(data), 'application/json; charset=utf-8', maxAge);
  const mintOf = (req: Request): string => {
    const mint = String(req.params.mint ?? '');
    if (!B58.test(mint)) throw new HttpError(400, 'INVALID_MINT', 'Endereço de mint inválido.');
    if (!o.service.has(mint)) throw new HttpError(404, 'TOKEN_NOT_FOUND', 'Este mint não é acompanhado pelo Kiryat Global Data.');
    return mint;
  };
  /** Dado utilizável como ATUAL: nem vencido, nem ausente. */
  const current = (v: TokenView): boolean => v.status !== 'STALE' && v.status !== 'UNAVAILABLE';
  const kick = (): void => { if (o.autoDeliver === false) return; void o.webhooks?.processDue().catch(() => undefined); };

  // ───────── dados ─────────
  r.get('/tokens', wrap(async (req, res) => { const tokens = await o.service.list(); kick(); json(req, res, { network: `solana-${o.cluster}`, count: tokens.length, tokens }); }));
  r.get('/tokens/:mint', wrap(async (req, res) => { const { view } = await o.service.token(mintOf(req)); kick(); json(req, res, view); }));

  r.get('/tokens/:mint/price', wrap(async (req, res) => {
    const { view, obs } = await o.service.token(mintOf(req));
    json(req, res, {
      mint: view.mint, redemptionValueUsd: view.redemptionValueUsd, status: view.status, statusReason: view.statusReason, coveragePercent: view.coveragePercent,
      vaultPrice: current(view) ? vaultPrice(obs) : null, source: 'kiryat-onchain', slot: view.slot, updatedAt: view.updatedAt, proofAccounts: view.proofAccounts,
    });
  }));
  r.get('/tokens/:mint/supply', wrap(async (req, res) => {
    const { view, obs } = await o.service.token(mintOf(req));
    json(req, res, {
      mint: view.mint, decimals: view.decimals, totalSupply: view.totalSupply, lockedInPool: view.lockedInPool, availableForSale: view.availableForSale, circulating: view.circulating,
      raw: obs?.raw ? { totalSupply: obs.raw.totalSupply, lockedInPool: obs.raw.lockedInPool, availableForSale: obs.raw.availableForSale, circulating: obs.raw.circulating } : null,
      method: 'circulating = totalSupply − lockedInPool', status: view.status, statusReason: view.statusReason, slot: view.slot, updatedAt: view.updatedAt,
      proofAccounts: { mint: view.proofAccounts.mint, tokenVault: view.proofAccounts.tokenVault },
    });
  }));
  r.get('/tokens/:mint/reserves', wrap(async (req, res) => {
    const { view, obs } = await o.service.token(mintOf(req));
    json(req, res, {
      mint: view.mint, reserveUsd: view.reserveUsd, reserveAsset: obs?.reserveAsset ?? null, reserveMint: view.proofAccounts.reserveMint, reserveAccount: view.proofAccounts.quoteVault,
      coveragePercent: view.coveragePercent, method: 'coverage = reserveUsd ÷ circulating, arredondado para baixo; cada USDC/USDT oficial conta como 1 dólar',
      scope: 'onchain_only', bankBalance: null, bankBalanceNote: 'Saldo bancário não entra na cobertura on-chain e não é publicado por esta API.',
      status: view.status, statusReason: view.statusReason, slot: view.slot, updatedAt: view.updatedAt,
    });
  }));
  r.get('/tokens/:mint/identity', wrap(async (req, res) => {
    const { view, obs } = await o.service.token(mintOf(req));
    json(req, res, {
      mint: view.mint, name: view.name, symbol: view.symbol, decimals: view.decimals, logo: view.logo, metadataUri: obs?.metadataUri ?? null, network: `solana-${o.cluster}`,
      tokenProgram: obs?.identity.tokenProgram ?? null, mintAuthority: obs?.identity.mintAuthority ?? null, freezeAuthority: obs?.identity.freezeAuthority ?? null,
      metadataUpdateAuthority: obs?.identity.updateAuthority ?? null, vaultAuthority: obs?.identity.vaultAuthority ?? null, platformProgram: o.programId,
      onchainChecks: obs?.checks ?? [], source: 'kiryat-onchain',
      kiryatIdent: { url: o.identityUrl || null, note: 'A verificação de identidade do emissor é feita pelo Kiryat Ident e não é reproduzida aqui. Estes campos são fatos lidos da rede, não um selo.' },
      slot: view.slot, updatedAt: view.updatedAt,
    }, 60);
  }));
  r.get('/tokens/:mint/history', wrap(async (req, res) => {
    const mint = mintOf(req);
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, 'INVALID_LIMIT', 'limit deve ser um inteiro entre 1 e 200.');
    let before: Date | undefined;
    if (req.query.before !== undefined) { before = new Date(String(req.query.before)); if (Number.isNaN(before.getTime())) throw new HttpError(400, 'INVALID_BEFORE', 'before deve ser uma data ISO-8601.'); }
    await o.service.token(mint);
    const items = await o.service.history(mint, { limit, ...(before ? { before } : {}) });
    json(req, res, { mint, count: items.length, items, nextBefore: items.length === limit ? items[items.length - 1]!.updatedAt : null, note: 'Uma entrada por mudança de valor ou de status observada, da mais recente para a mais antiga.' });
  }));

  // PDA do programa kiryat_price: o que está gravado on-chain para este mint, e se bate com o cofre
  r.get('/tokens/:mint/feed', wrap(async (req, res) => {
    const mint = mintOf(req);
    if (!o.priceFeed) throw new HttpError(404, 'FEED_NOT_CONFIGURED', 'O programa Kiryat Global Price não está configurado neste ambiente.');
    try { json(req, res, { ...(await o.priceFeed.view(mint)), network: `solana-${o.cluster}`, source: 'kiryat-price-onchain' }, 5); } catch (e) {
      if (e instanceof HttpError) throw e;
      o.logger.warn({ mint, err: String((e as Error)?.message ?? e).slice(0, 80) }, 'Global Data: leitura do feed on-chain falhou');
      throw new HttpError(503, 'DATA_UNAVAILABLE', 'Não foi possível ler o feed on-chain agora.', { 'Retry-After': '15' });
    }
  }));

  // texto puro, para agregadores que pedem só o número. Sem dado atual, 503 — nunca um número vencido.
  const plain = (field: 'totalSupply' | 'circulating') => wrap(async (req: Request, res: Response) => {
    const { view } = await o.service.token(mintOf(req));
    const v = view[field];
    if (!current(view) || v === null) throw new HttpError(503, 'DATA_UNAVAILABLE', `Sem dado atual para este token (status ${view.status}).`, { 'Retry-After': '30' });
    send(req, res, v, 'text/plain; charset=utf-8');
  });
  r.get('/supply/:mint/total', plain('totalSupply'));
  r.get('/supply/:mint/circulating', plain('circulating'));

  r.get('/tokenlist.json', wrap(async (req, res) => {
    const tokens = (await o.service.list()).filter((t) => t.decimals !== null && t.symbol && t.name);
    json(req, res, {
      name: 'Kiryat Token List', timestamp: new Date(Math.max(0, ...tokens.map((t) => (t.updatedAt ? Date.parse(t.updatedAt) : 0)))).toISOString(), version: { major: 1, minor: 0, patch: 0 },
      tokens: tokens.map((t) => ({ chainId: o.cluster === 'mainnet' ? 101 : 103, address: t.mint, symbol: t.symbol, name: t.name, decimals: t.decimals, ...(t.logo ? { logoURI: t.logo } : {}) })),
    }, 300);
  }));

  r.get('/health', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ status: 'ok' }); });
  r.get('/status', wrap(async (req, res) => {
    const tokens = await o.service.list();
    const usable = tokens.filter(current).length;
    const body = {
      status: usable === tokens.length && tokens.length > 0 ? 'ok' : usable > 0 ? 'degraded' : 'unavailable', network: `solana-${o.cluster}`, program: o.programId, source: 'kiryat-onchain',
      maxAgeSeconds: Math.round(o.service.o.maxAgeMs / 1000), chain: { reachable: o.service.rpcState().ok, lastAttemptAt: o.service.rpcState().at },
      webhooks: { enabled: !!o.webhooks, events: EVENT_TYPES },
      tokens: tokens.map((t) => ({ mint: t.mint, status: t.status, slot: t.slot, updatedAt: t.updatedAt, ageSeconds: t.updatedAt ? Math.max(0, Math.round((now() - Date.parse(t.updatedAt)) / 1000)) : null })),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.status(body.status === 'unavailable' ? 503 : 200).json(body);
  }));

  const openapi = buildOpenApi({ publicUrl: o.publicUrl });
  r.get('/openapi.json', (req, res) => json(req, res, openapi, 300));
  r.get('/docs', (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    send(req, res, portalHtml({ publicUrl: o.publicUrl, cluster: o.cluster }), 'text/html; charset=utf-8', 300);
  });

  // ───────── webhooks (com chave; sem CORS) ─────────
  const hooks = (): Webhooks => {
    if (!o.webhooks) throw new HttpError(503, 'WEBHOOKS_NOT_CONFIGURED', 'Webhooks não estão habilitados neste ambiente.');
    return o.webhooks;
  };
  r.post('/webhooks', express.json({ limit: '10kb', type: () => true }), wrap(async (req, res) => {
    const key = needScope(res, 'webhooks');
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(400, 'INVALID_CONTENT_TYPE', 'Content-Type deve ser application/json.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const w = await hooks().create(key.id, { url: body.url, events: body.events });
      o.logger.info({ partnerKey: key.id, webhookId: w.id }, 'Global Data: webhook criado');
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ ...w, signature: { header: 'X-Kiryat-Signature', scheme: 'v1=HMAC-SHA256(secret, "<X-Kiryat-Timestamp>.<corpo>")' }, note: 'O secret aparece só nesta resposta. Guarde-o.' });
    } catch (e) { if (e instanceof WebhookError) throw new HttpError(e.status, e.code, e.message); throw e; }
  }));
  r.delete('/webhooks/:id', wrap(async (req, res) => {
    const key = needScope(res, 'webhooks');
    if (!(await hooks().remove(key.id, String(req.params.id)))) throw new HttpError(404, 'WEBHOOK_NOT_FOUND', 'Webhook não encontrado para esta chave.');
    o.logger.info({ partnerKey: key.id, webhookId: req.params.id }, 'Global Data: webhook removido');
    res.status(204).end();
  }));

  // ───────── erros ─────────
  r.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return fail(req, res, err);
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return fail(req, res, new HttpError(400, 'INVALID_JSON', 'Corpo JSON inválido.'));
    if (e?.type === 'entity.too.large') return fail(req, res, new HttpError(400, 'BODY_TOO_LARGE', 'Corpo grande demais.'));
    o.logger.error({ err: String((err as Error)?.message ?? err).slice(0, 200), requestId: requestId(req) }, 'Global Data: erro interno');
    fail(req, res, new HttpError(500, 'INTERNAL_ERROR', 'Erro interno.'));
  });
  return r;
}

/** Preço aplicado pelo CONTRATO do cofre: política on-chain, não cotação de mercado. null se a reserva não é dólar oficial. */
function vaultPrice(obs: Observation | null): Record<string, unknown> | null {
  if (!obs?.vault?.priceScaled || !obs.reserveAsset || obs.reserveDecimals === null) return null;
  const p = BigInt(obs.vault.priceScaled), fee = BigInt(obs.vault.sellFeeBps), dec = 9 + obs.reserveDecimals;
  return {
    basis: 'contract_policy_onchain', phase: obs.vault.phase, method: obs.vault.phase === 1 ? 'fixed_initial_price' : 'reserve_divided_by_circulating',
    buyPricePerTokenUsd: units(p, dec), sellFeeBps: obs.vault.sellFeeBps, netSellPerTokenUsd: units((p * (10_000n - fee)) / 10_000n, dec),
    paused: obs.vault.paused, note: 'Valor que o contrato do cofre aplica. A venda desconta a taxa; por isso não é resgate de 1 token por 1 dólar.',
  };
}
