// Infraestrutura HTTP sem dependências: roteador, rate limit, cache com ETag, paginação, parsing seguro, CORS.
import { maskWallets } from '../core/mask.js';
import http from 'node:http';
import { KiryatError, err } from '../core/errors.js';
import { sha256Hex, randomId, timingSafeEqualStr } from '../core/crypto.js';
import { OAuthError } from '../service-auth.js';

const MAX_BODY = 256 * 1024;

export function compilePath(path) {
  const names = [];
  const parts = path.split('/').filter(Boolean).map((seg) => {
    if (seg.startsWith(':')) { names.push(seg.slice(1)); return null; }
    return seg;
  });
  return { parts, names };
}

export function matchRoute(route, segments) {
  if (route._c.parts.length !== segments.length) return null;
  const params = {};
  let pi = 0;
  for (let i = 0; i < segments.length; i++) {
    const p = route._c.parts[i];
    if (p === null) { try { params[route._c.names[pi++]] = decodeURIComponent(segments[i]); } catch { return null; } }
    else if (p !== segments[i]) return null;
  }
  return params;
}

export function paginate(items, query, defaults = { limit: 50, max: 100 }) {
  const page = Math.max(1, parseInt(query.page ?? '1', 10) || 1);
  const limit = Math.min(defaults.max, Math.max(1, parseInt(query.limit ?? String(defaults.limit), 10) || defaults.limit));
  const total = items.length;
  return { data: items.slice((page - 1) * limit, page * limit), meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

/** Token bucket em memória (instância única). Para múltiplas instâncias use um store compartilhado (Redis). */
export class RateLimiter {
  constructor({ clock = Date.now } = {}) { this.clock = clock; this.buckets = new Map(); }
  take(key, { limit, windowMs }) {
    const now = this.clock();
    let b = this.buckets.get(key);
    if (!b || now - b.start >= windowMs) { b = { start: now, count: 0 }; this.buckets.set(key, b); }
    b.count++;
    if (this.buckets.size > 50_000) for (const [k, v] of this.buckets) if (now - v.start >= windowMs) this.buckets.delete(k);
    return { allowed: b.count <= limit, remaining: Math.max(0, limit - b.count), retryAfterSec: Math.ceil((b.start + windowMs - now) / 1000), limit };
  }
}

/** Chaves de parceiro (leitura): elevam o limite de requisições; não dão acesso administrativo. */
export class PartnerKeys {
  constructor({ store, clock, audit }) { Object.assign(this, { store, clock, audit }); }
  create({ name, limitPerMinute = 1200 }, actor) {
    const id = randomId('kpk', 5); const secret = randomId('s', 24);
    this.store.put('partnerKeys', id, { id, name, limitPerMinute, keyHash: sha256Hex(secret), createdAt: new Date(this.clock()).toISOString(), revoked: false });
    this.audit.record({ actor, action: 'partner_key.created', target: id });
    return { id, name, limitPerMinute, apiKey: `${id}.${secret}`, notice: 'Guarde a chave agora: não será exibida novamente.' };
  }
  list() { return this.store.list('partnerKeys').map(({ keyHash, ...r }) => r); }
  revoke(id, actor) { const k = this.store.get('partnerKeys', id); if (!k) throw err('NOT_FOUND', 'Chave não encontrada.', 404); k.revoked = true; this.store.put('partnerKeys', id, k); this.audit.record({ actor, action: 'partner_key.revoked', target: id }); }
  resolve(header) {
    if (!header) return null;
    const [id, secret] = String(header).split('.');
    const k = id && secret ? this.store.get('partnerKeys', id) : null;
    return k && !k.revoked && timingSafeEqualStr(sha256Hex(secret), k.keyHash) ? k : null;
  }
}

export function createHttp({ routes, k, options = {} }) {
  const cfg = { publicLimitPerMinute: 120, adminLimitPerMinute: 120, serviceLimitPerMinute: 600, tokenLimitPerMinute: 30, trustProxy: false, proxyHops: 1, corsOrigin: '*', requireTls: false, ...options };
  const limiter = new RateLimiter({ clock: k.clock });
  const partners = new PartnerKeys({ store: k.store, clock: k.clock, audit: k.audit });
  const cache = new Map();
  for (const r of routes) r._c = compilePath(r.path);

  const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers }, body: JSON.stringify(body) });
  const baseHeaders = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'cross-origin' };

  async function handleRequest({ method, url, headers = {}, body = null, ip = 'unknown', secure = false }) {
    const reqId = randomId('req', 6);
    const h = Object.fromEntries(Object.entries(headers).map(([a, b]) => [a.toLowerCase(), Array.isArray(b) ? b[0] : b]));
    // Atrás de proxy confiável: o IP do cliente é a entrada que o ÚLTIMO proxy confiável acrescentou (contando da direita),
    // nunca a mais à esquerda — essa o próprio cliente escreve.
    if (cfg.trustProxy && h['x-forwarded-for']) {
      const chain = String(h['x-forwarded-for']).split(',').map((s) => s.trim()).filter(Boolean);
      const hops = Math.max(1, Number(cfg.proxyHops) || 1);
      if (chain.length >= hops) ip = chain[chain.length - hops];
    }
    const respond = (r) => ({ ...r, headers: { ...baseHeaders, 'x-request-id': reqId, ...r.headers } });
    let u;
    try { u = new URL(url, 'http://localhost'); }
    catch { return respond(json(400, { error: { code: 'INVALID_URL', message: 'URL inválida.' } })); }
    const segments = u.pathname.split('/').filter(Boolean);
    const query = Object.fromEntries(u.searchParams);
    try {
      if (method === 'OPTIONS') {
        return respond({ status: 204, headers: { 'access-control-allow-origin': cfg.corsOrigin, 'access-control-allow-methods': 'GET,OPTIONS', 'access-control-allow-headers': 'content-type,x-partner-key,if-none-match', 'access-control-max-age': '86400' }, body: '' });
      }
      let route = null; let params = null; let pathMatched = false;
      for (const r of routes) {
        const p = matchRoute(r, segments);
        if (!p) continue;
        pathMatched = true;
        if (r.method === method || (method === 'HEAD' && r.method === 'GET')) { route = r; params = p; break; }
      }
      // ---- servidor-servidor: só por HTTPS (conexão TLS direta, ou proxy confiável que declara https) ----
      if (route && (route.service || route.oauth) && cfg.requireTls && !(secure || (cfg.trustProxy && h['x-forwarded-proto'] === 'https'))) {
        throw route.oauth ? new OAuthError('invalid_request', 'Este endpoint só aceita HTTPS.', 400) : err('TLS_REQUIRED', 'Este endpoint só aceita HTTPS.', 400);
      }
      if (!route) return respond(json(pathMatched ? 405 : 404, { error: { code: pathMatched ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND', message: pathMatched ? 'Método não permitido.' : 'Rota não encontrada.' } }));

      // ---- rate limit ----
      let rl;
      if (route.public) {
        const partner = partners.resolve(h['x-partner-key']);
        rl = limiter.take(partner ? `pk|${partner.id}` : `ip|${ip}`, { limit: partner?.limitPerMinute ?? cfg.publicLimitPerMinute, windowMs: 60_000 });
      } else if (route.oauth) rl = limiter.take(`tok|${ip}`, { limit: cfg.tokenLimitPerMinute, windowMs: 60_000 });
      else if (route.service) rl = limiter.take(`svc|${ip}`, { limit: cfg.serviceLimitPerMinute, windowMs: 60_000 });
      else rl = limiter.take(`adm|${ip}`, { limit: cfg.adminLimitPerMinute, windowMs: 60_000 });
      const rlHeaders = { 'x-ratelimit-limit': String(rl.limit), 'x-ratelimit-remaining': String(rl.remaining) };
      if (!rl.allowed) return respond(json(429, { error: { code: 'RATE_LIMITED', message: 'Limite de requisições excedido.' } }, { ...rlHeaders, 'retry-after': String(rl.retryAfterSec) }));

      // ---- autenticação / autorização ----
      let user = null;
      if (route.service) {
        // Credencial de serviço (OAuth 2.0 client credentials). Nunca aceita sessão de operador, e vice-versa.
        const m = /^Bearer\s+(\S+)$/i.exec(h.authorization ?? '');
        user = k.serviceAuth.authenticate(m ? m[1] : null, ip);
        if (route.scope) k.serviceAuth.requireScope(user, route.scope);
      } else if (!route.public && !route.noAuth) {
        const m = /^Bearer\s+(\S+)$/i.exec(h.authorization ?? '');
        user = m ? k.auth.resolveSession(m[1], ip) : null;
        if (!user) throw err('UNAUTHORIZED', 'Sessão ausente ou expirada. Faça login em POST /api/v1/admin/session.', 401);
        k.auth.require(user, route.perm);
        if (route.stepUp) k.auth.stepUp(user, h['x-kiryat-otp']);
      }

      // ---- corpo ----
      let parsed = null;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && body != null && body !== '') {
        if (Buffer.byteLength(body) > MAX_BODY) throw err('PAYLOAD_TOO_LARGE', 'Corpo acima do limite.', 413);
        if (route.form) {
          if (!/application\/x-www-form-urlencoded/i.test(h['content-type'] ?? '')) throw new OAuthError('invalid_request', 'Use content-type: application/x-www-form-urlencoded.', 400);
          parsed = {};
          for (const [name, value] of new URLSearchParams(body)) { if (name in parsed) throw new OAuthError('invalid_request', `Parâmetro repetido: ${name}.`, 400); parsed[name] = value; }
        } else {
          if (!/application\/json/i.test(h['content-type'] ?? '')) throw err('UNSUPPORTED_MEDIA_TYPE', 'Use content-type: application/json.', 415);
          try { parsed = JSON.parse(body); } catch { throw err('INVALID_JSON', 'JSON inválido.', 400); }
        }
      }
      if (route.body && parsed === null && method !== 'DELETE') throw route.form ? new OAuthError('invalid_request', 'Corpo obrigatório.', 400) : err('BODY_REQUIRED', 'Corpo JSON obrigatório.', 400);

      // ---- cache (somente GET público) ----
      const cacheable = route.public && route.method === 'GET' && route.cacheSec > 0;
      const ckey = cacheable ? `${u.pathname}?${u.searchParams.toString()}` : null;
      if (cacheable) {
        const c = cache.get(ckey);
        if (c && c.version === k.store.version && k.clock() - c.at < route.cacheSec * 1000) {
          if (h['if-none-match'] === c.etag) return respond({ status: 304, headers: { etag: c.etag, ...c.headers, ...rlHeaders, 'x-cache': 'HIT' }, body: '' });
          return respond({ status: c.status, headers: { ...c.headers, etag: c.etag, ...rlHeaders, 'x-cache': 'HIT' }, body: method === 'HEAD' ? '' : c.body });
        }
      }

      const out = await route.handler({ k, params, query, body: parsed, user, ip, headers: h, partners, options: cfg });
      const status = out.status ?? 200;
      // Toda ESCRITA feita por credencial de serviço fica na trilha (leituras só são registradas quando negadas).
      if (route.service && method !== 'GET' && method !== 'HEAD') k.audit.record({ actor: user.id, action: 'service.call', target: route.path, ip, details: { method, scope: route.scope ?? null, status, jti: user.jti } });
      let res;
      if (out.raw !== undefined) res = { status, headers: { 'content-type': out.contentType ?? 'text/plain; charset=utf-8', ...(out.headers ?? {}) }, body: out.raw };
      // respostas públicas: carteiras de emissores saem mascaradas (documentos assinados ficam como foram assinados)
      else res = json(status, route.public ? maskWallets(out.body, k.issuers.list().flatMap((i) => (i.wallets ?? []).map((w) => w.address))) : out.body, out.headers);

      if (route.public) {
        res.headers['access-control-allow-origin'] = cfg.corsOrigin;
        res.headers['cache-control'] = cacheable ? `public, max-age=${route.cacheSec}` : 'no-store';
      } else res.headers['cache-control'] = 'no-store';
      Object.assign(res.headers, rlHeaders);
      if (cacheable && status === 200) {
        const etag = `"${sha256Hex(res.body).slice(0, 32)}"`;
        const { 'x-ratelimit-limit': _a, 'x-ratelimit-remaining': _b, ...cleanHeaders } = res.headers;
        cache.set(ckey, { version: k.store.version, at: k.clock(), status, headers: cleanHeaders, body: res.body, etag });
        if (cache.size > 2000) cache.delete(cache.keys().next().value);
        res.headers.etag = etag; res.headers['x-cache'] = 'MISS';
        if (h['if-none-match'] === etag) return respond({ status: 304, headers: { etag, ...rlHeaders }, body: '' });
      }
      if (method === 'HEAD') res.body = '';
      return respond(res);
    } catch (e) {
      if (e instanceof OAuthError) return respond(json(e.status, { error: e.error, error_description: e.message }, { 'cache-control': 'no-store', pragma: 'no-cache', ...(e.status === 401 ? { 'www-authenticate': 'Bearer' } : {}) }));
      if (e instanceof KiryatError) return respond(json(e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } }, e.status === 401 ? { 'www-authenticate': 'Bearer' } : {}));
      k.audit.record({ actor: 'system', action: 'http.internal_error', outcome: 'failure', details: { requestId: reqId, message: String(e?.message).slice(0, 200) } });
      return respond(json(500, { error: { code: 'INTERNAL_ERROR', message: 'Erro interno.', requestId: reqId } }));
    }
  }

  function nodeHandler(req, res) {
    const chunks = []; let size = 0; let aborted = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY + 1024) { aborted = true; res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
    req.on('end', async () => {
      if (aborted) return;
      try {
        const out = await handleRequest({ method: req.method, url: req.url, headers: req.headers, body: chunks.length ? Buffer.concat(chunks).toString('utf8') : null, ip: req.socket.remoteAddress ?? 'unknown', secure: !!req.socket.encrypted });
        res.writeHead(out.status, out.headers); res.end(out.body);
      } catch { // nunca deixa uma requisição derrubar o processo
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end('{"error":{"code":"INTERNAL_ERROR","message":"Erro interno."}}');
      }
    });
  }

  return { handleRequest, nodeHandler, partners, createServer: () => http.createServer(nodeHandler) };
}
