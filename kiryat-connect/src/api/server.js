// API pública do Kiryat Global Connect. SÓ LEITURA: aceita GET e HEAD, não assina nada, não recebe corpo.
import { createServer } from 'node:http';
import { isAddress } from '../solana/keys.js';
import { verificationOf } from '../registry/identity.js';
import { DataError } from '../engines/data.js';
import { contractsView, registryCsv, tokenView } from './views.js';
import { clientIp, createKeyring, createLimiter } from './limits.js';
import { docsPage, openApiSpec } from './openapi.js';

/** Rotas de dados por token → função do serviço de dados. */
const DATA_ROUTES = {
  identity: (d, t) => d.identity(t), price: (d, t) => d.price(t), supply: (d, t) => d.supply(t), circulation: (d, t) => d.supply(t, 'circulation'), reserves: (d, t) => d.reserves(t),
  'proof-of-reserves': (d, t) => d.proofOfReserves(t), liquidity: (d, t) => d.liquidity(t), pools: (d, t) => d.pools(t), volume: (d, t) => d.volume(t),
  transactions: (d, t) => d.transactions(t), 'market-activity': (d, t) => d.marketActivity(t), security: (d, t) => d.security(t), authorities: (d, t) => d.security(t, 'authorities'),
};

const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': 'x-api-key', 'cross-origin-resource-policy': 'cross-origin',
  'access-control-expose-headers': 'RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After',
};
const bad = (message, code = 'INVALID_PARAMETER') => ({ status: 400, body: { error: { code, message } } });

/**
 * @param {{ store: object, registry: object, rpc?: object, data?: object, upstreams?: object[], cluster: string, program: string, scanUrl?: string|null, identUrl?: string|null,
 *           maxAgeMs?: number, clock?: () => Date, anonymousLimit?: number, keyLimit?: number, apiKeys?: object[], trustProxy?: boolean, serverUrl?: string,
 *           log?: (entry: object) => void, metrics?: { hit: Function } }} o
 *   `anonymousLimit`: pedidos por minuto por IP sem chave. `keyLimit`: padrão para chave sem limite próprio.
 */
export function createApp(o) {
  const now = () => (o.clock ? o.clock() : new Date());
  const ctx = { cluster: o.cluster, scanUrl: o.scanUrl ?? null, identUrl: o.identUrl ?? null };
  const maxAgeMs = o.maxAgeMs ?? 15 * 60_000;
  const limiter = createLimiter({ clock: o.clock }), keyring = createKeyring(o.apiKeys ?? []);
  const anonymousLimit = o.anonymousLimit ?? 60, keyLimit = o.keyLimit ?? 600;
  const spec = JSON.stringify(openApiSpec({ cluster: o.cluster, serverUrl: o.serverUrl })), docs = docsPage({ cluster: o.cluster, serverUrl: o.serverUrl });

  /** Estado do registro para o envelope: de quando é o dado e se passou da validade. */
  const registryMeta = () => {
    const scan = o.store.lastScan();
    const stale = !scan || now().getTime() - Date.parse(scan.at) > maxAgeMs;
    return {
      generatedAt: now().toISOString(), stale,
      sources: [{ id: 'solana-rpc', what: 'enumeração e conferência das contas do programa', asOf: scan?.at ?? null, slot: scan?.slot ?? null, state: !scan ? 'unavailable' : stale ? 'stale' : 'ok' }],
    };
  };
  const envelope = (data, extra = {}) => ({ data, meta: { ...registryMeta(), ...extra } });
  const notFound = (message) => ({ status: 404, body: { error: { code: 'NOT_FOUND', message } } });
  const dataEnvelope = (r, extra = {}) => ({ body: { data: r.data, ...extra.token, meta: { generatedAt: now().toISOString(), ...extra.meta, stale: r.stale, sources: r.sources, unavailable: r.unavailable } } });
  const guard = async (fn) => {
    try { return await fn(); } catch (err) {
      if (err instanceof DataError) return { status: err.status, body: { error: { code: err.code, message: err.message, ...err.extra } } };
      throw err;
    }
  };

  /** Filtros comuns das listas. Devolve { records } ou { error }. */
  function filtered(q) {
    const ver = q.get('verification'), path = q.get('emissionPath');
    if (ver !== null && !['verified', 'unverified', 'unavailable'].includes(ver)) return { error: bad('verification deve ser verified, unverified ou unavailable.') };
    if (path !== null && !['vault', 'issuer_pool'].includes(path)) return { error: bad('emissionPath deve ser vault ou issuer_pool.') };
    let records = o.store.list();
    if (ver) records = records.filter((t) => verificationOf(t) === ver);
    if (path) records = records.filter((t) => t.emissionPath === path);
    return { records };
  }
  /** Página por cursor (o mint do último item). Devolve { page, nextCursor } ou { error }. */
  function paged(q, items, max, def) {
    const limitRaw = q.get('limit') ?? String(def), cursor = q.get('cursor');
    if (!/^\d{1,4}$/.test(limitRaw) || +limitRaw < 1 || +limitRaw > max) return { error: bad(`limit deve ser um inteiro de 1 a ${max}.`) };
    if (cursor !== null && !isAddress(cursor)) return { error: bad('cursor inválido.') };
    const start = cursor ? items.findIndex((v) => v.mint > cursor) : 0;
    const page = start < 0 ? [] : items.slice(start, start + +limitRaw);
    return { page, nextCursor: start >= 0 && start + +limitRaw < items.length ? page[page.length - 1].mint : null };
  }
  const instant = (v, name) => {
    if (v === null) return { value: undefined };
    const ms = v.length <= 40 && /^\d{4}-\d{2}-\d{2}/.test(v) ? Date.parse(v) : NaN;
    return Number.isNaN(ms) ? { error: bad(`${name} deve ser data e hora ISO 8601.`) } : { value: ms };
  };

  async function route(method, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/', q = url.searchParams;
    if (p === '/health') return { body: { status: 'ok', time: now().toISOString() } };
    if (p === '/v1/openapi.json') return { type: 'application/json; charset=utf-8', text: spec, headers: { 'cache-control': 'public, max-age=300' } };
    if (p === '/v1/docs') return { type: 'text/html; charset=utf-8', text: docs, headers: { 'cache-control': 'public, max-age=300', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } };
    if (p === '/v1/system/status') {
      const scan = o.store.lastScan(), list = o.store.list(), meta = registryMeta();
      return {
        body: envelope({
          service: 'kiryat-connect', readOnly: true, cluster: o.cluster, program: o.program,
          registry: {
            state: meta.sources[0].state, tokens: list.length, present: list.filter((t) => t.presence === 'present').length,
            verified: list.filter((t) => verificationOf(t) === 'verified').length, lastScan: scan ? { at: scan.at, slot: scan.slot, found: scan.found, rejected: scan.rejected } : null,
            discovery: o.registry.status(),
          },
          rpc: o.rpc ? o.rpc.health() : [],
          upstreams: (o.upstreams ?? []).map((u) => u.health()),
          access: { anonymousPerMinute: anonymousLimit, partnerKeys: keyring.size > 0 },
        }),
      };
    }
    if (p === '/v1/tokens' || p === '/v1/registry' || p === '/v1/registry.csv' || p === '/v1/registry/mints.txt') {
      const f = filtered(q);
      if (f.error) return f.error;
      const records = f.records;
      if (p === '/v1/registry/mints.txt') return { type: 'text/plain; charset=utf-8', text: records.map((t) => t.mint).join('\n') + (records.length ? '\n' : '') };
      const views = records.map((t) => tokenView(t, ctx));
      if (p === '/v1/registry.csv') return { type: 'text/csv; charset=utf-8', text: registryCsv(views, records), headers: { 'content-disposition': 'attachment; filename="kiryat-registry.csv"' } };
      if (p === '/v1/registry') return { body: envelope({ schema: 'kiryat.connect.registry/1', name: 'Kiryat Bit — registro de tokens', cluster: o.cluster, program: o.program, updatedAt: o.store.updatedAt(), count: views.length, tokens: views }) };
      const pg = paged(q, views, 200, 50);
      if (pg.error) return pg.error;
      return { body: envelope({ items: pg.page, total: views.length, nextCursor: pg.nextCursor }) };
    }
    if (o.data && (p === '/v1/market/prices' || p === '/v1/market/overview')) {
      const f = filtered(q);
      if (f.error) return f.error;
      const present = f.records.filter((t) => t.presence === 'present');
      if (p === '/v1/market/overview') return guard(async () => dataEnvelope(await o.data.marketOverview(present.slice(0, 1000))));
      const pg = paged(q, present, 100, 50);
      if (pg.error) return pg.error;
      return guard(async () => {
        const r = await o.data.marketPrices(pg.page);
        return dataEnvelope({ ...r, data: { ...r.data, total: present.length, nextCursor: pg.nextCursor } });
      });
    }
    const m = /^\/v1\/tokens\/([^/]+)(\/contracts)?$/.exec(p);
    if (m) {
      if (!isAddress(m[1])) return bad('Endereço de mint inválido.', 'INVALID_MINT');
      const t = o.store.get(m[1]);
      if (!t) return notFound('Este mint não foi emitido pelo programa da Kiryat Bit nesta rede, ou ainda não foi detectado.');
      return { body: envelope(m[2] ? contractsView(t) : tokenView(t, ctx), { token: { network: 'solana', cluster: o.cluster, mint: t.mint } }) };
    }
    // Supply como um número só (texto decimal já com as casas). É JSON válido e também texto puro.
    const sm = /^\/v1\/tokens\/([^/]+)\/supply\/(circulating|total)$/.exec(p);
    if (sm && o.data) {
      if (!isAddress(sm[1])) return bad('Endereço de mint inválido.', 'INVALID_MINT');
      const t = o.store.get(sm[1]);
      if (!t) return notFound('Este mint não foi emitido pelo programa da Kiryat Bit nesta rede, ou ainda não foi detectado.');
      const format = q.get('format') ?? 'json';
      if (format !== 'json' && format !== 'text') return bad('format deve ser json ou text.');
      return guard(async () => {
        const f = await o.data.supplyFigure(t, sm[2]);
        return { type: format === 'text' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', text: f.amount, headers: { 'x-kiryat-stale': f.stale ? '1' : '0', ...(f.asOf ? { 'x-kiryat-as-of': f.asOf } : {}) } };
      });
    }
    const dm = /^\/v1\/tokens\/([^/]+)\/(price\/history|[a-z-]+)$/.exec(p);
    if (dm && o.data && (dm[2] === 'price/history' || Object.hasOwn(DATA_ROUTES, dm[2]))) {
      if (!isAddress(dm[1])) return bad('Endereço de mint inválido.', 'INVALID_MINT');
      const t = o.store.get(dm[1]);
      if (!t) return notFound('Este mint não foi emitido pelo programa da Kiryat Bit nesta rede, ou ainda não foi detectado.');
      const extra = { token: { token: { network: 'solana', cluster: o.cluster, mint: t.mint, emissionPath: t.emissionPath } }, meta: { verification: verificationOf(t) } };
      if (dm[2] === 'price/history') {
        const from = instant(q.get('from'), 'from'), to = instant(q.get('to'), 'to'), limitRaw = q.get('limit') ?? '200';
        if (from.error || to.error) return from.error ?? to.error;
        if (!/^\d{1,4}$/.test(limitRaw) || +limitRaw < 1 || +limitRaw > 1000) return bad('limit deve ser um inteiro de 1 a 1000.');
        if (from.value !== undefined && to.value !== undefined && from.value > to.value) return bad('from deve ser anterior a to.');
        return guard(async () => dataEnvelope(await o.data.priceHistory(t, { ...(from.value !== undefined ? { from: from.value } : {}), ...(to.value !== undefined ? { to: to.value } : {}), limit: +limitRaw }), extra));
      }
      return guard(async () => dataEnvelope(await DATA_ROUTES[dm[2]](o.data, t), extra));
    }
    return notFound('Rota não encontrada.');
  }

  async function handle(req, res) {
    const started = Date.now();
    let keyId = null, status = 500;
    const send = (code, type, text, extra = {}) => {
      status = code;
      res.writeHead(code, { ...HEADERS, 'content-type': type, 'cache-control': code === 200 ? 'public, max-age=10' : 'no-store', ...extra });
      res.end(req.method === 'HEAD' ? undefined : text);
    };
    const json = (code, body, extra) => send(code, 'application/json; charset=utf-8', JSON.stringify(body), extra);
    try {
      if (req.method === 'OPTIONS') return send(204, 'text/plain', '', { 'access-control-max-age': '86400' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Esta API é só de leitura (GET).' } }, { allow: 'GET, HEAD, OPTIONS' });
      if ((req.url ?? '').length > 512) return json(414, { error: { code: 'URI_TOO_LONG', message: 'Endereço longo demais.' } });
      const url = new URL(req.url ?? '/', 'http://local');
      let rate = {};
      if (url.pathname !== '/health') {
        // chave: opcional. Presente e inválida → 401 (nunca cai para anônimo em silêncio).
        const presented = req.headers['x-api-key'];
        let limit = anonymousLimit, client = 'ip:' + clientIp(req, o.trustProxy);
        if (presented !== undefined) {
          const key = keyring.find(Array.isArray(presented) ? presented[0] : presented);
          if (!key) return json(401, { error: { code: 'INVALID_API_KEY', message: 'Chave de API inválida. Sem o cabeçalho x-api-key o acesso é anônimo.' } });
          keyId = key.id; limit = key.limit ?? keyLimit; client = 'key:' + key.id;
        }
        const r = limiter.hit(client, limit);
        rate = { 'ratelimit-limit': String(r.limit), 'ratelimit-remaining': String(r.remaining), 'ratelimit-reset': String(r.resetSeconds) };
        if (!r.allowed) return json(429, { error: { code: 'RATE_LIMITED', message: 'Limite de uso excedido. Tente de novo depois do tempo indicado em Retry-After.' } }, { ...rate, 'retry-after': String(r.resetSeconds) });
      }
      const r = await route(req.method, url);
      if (r.text !== undefined) return send(r.status ?? 200, r.type, r.text, { ...rate, ...r.headers });
      return json(r.status ?? 200, r.body, rate);
    } catch {
      if (!res.headersSent) return json(500, { error: { code: 'INTERNAL_ERROR', message: 'Erro interno.' } });
      res.destroy();
    } finally {
      // registro de acesso: sem IP, sem chave, sem parâmetros (só o caminho e quem é o parceiro, pelo id)
      const path = (req.url ?? '').split('?')[0].slice(0, 200);
      o.metrics?.hit({ path, status, key: keyId });
      o.log?.({ event: 'request', method: req.method, path, status, ms: Date.now() - started, key: keyId });
    }
  }

  return { handle, route, createServer: () => { const s = createServer(handle); s.requestTimeout = 15_000; s.headersTimeout = 10_000; s.maxHeadersCount = 50; return s; } };
}
