// API pública do Kiryat Global Connect. SÓ LEITURA: aceita GET e HEAD, não assina nada, não recebe corpo.
import { createServer } from 'node:http';
import { isAddress } from '../solana/keys.js';
import { verificationOf } from '../registry/identity.js';
import { DataError } from '../engines/data.js';
import { contractsView, registryCsv, tokenView } from './views.js';

/** Rotas de dados por token → função do serviço de dados. */
const DATA_ROUTES = {
  price: (d, t) => d.price(t), supply: (d, t) => d.supply(t), circulation: (d, t) => d.supply(t, 'circulation'), reserves: (d, t) => d.reserves(t),
  'proof-of-reserves': (d, t) => d.proofOfReserves(t), liquidity: (d, t) => d.liquidity(t), pools: (d, t) => d.pools(t), volume: (d, t) => d.volume(t),
  transactions: (d, t) => d.transactions(t), 'market-activity': (d, t) => d.marketActivity(t), security: (d, t) => d.security(t), authorities: (d, t) => d.security(t, 'authorities'),
};

const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'cross-origin-resource-policy': 'cross-origin',
};

/**
 * @param {{ store: object, registry: object, rpc?: object, data?: object, upstreams?: object[], cluster: string, program: string, scanUrl?: string|null, identUrl?: string|null,
 *           maxAgeMs?: number, clock?: () => Date }} o
 */
export function createApp(o) {
  const now = () => (o.clock ? o.clock() : new Date());
  const ctx = { cluster: o.cluster, scanUrl: o.scanUrl ?? null, identUrl: o.identUrl ?? null };
  const maxAgeMs = o.maxAgeMs ?? 15 * 60_000;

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

  async function route(method, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (p === '/health') return { body: { status: 'ok', time: now().toISOString() } };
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
        }),
      };
    }
    if (p === '/v1/tokens' || p === '/v1/registry' || p === '/v1/registry.csv' || p === '/v1/registry/mints.txt') {
      let records = o.store.list();
      const q = url.searchParams, ver = q.get('verification'), path = q.get('emissionPath');
      if (ver !== null && !['verified', 'unverified', 'unavailable'].includes(ver)) return { status: 400, body: { error: { code: 'INVALID_PARAMETER', message: 'verification deve ser verified, unverified ou unavailable.' } } };
      if (path !== null && !['vault', 'issuer_pool'].includes(path)) return { status: 400, body: { error: { code: 'INVALID_PARAMETER', message: 'emissionPath deve ser vault ou issuer_pool.' } } };
      if (ver) records = records.filter((t) => verificationOf(t) === ver);
      if (path) records = records.filter((t) => t.emissionPath === path);
      if (p === '/v1/registry/mints.txt') return { type: 'text/plain; charset=utf-8', text: records.map((t) => t.mint).join('\n') + (records.length ? '\n' : '') };
      const views = records.map((t) => tokenView(t, ctx));
      if (p === '/v1/registry.csv') return { type: 'text/csv; charset=utf-8', text: registryCsv(views, records), headers: { 'content-disposition': 'attachment; filename="kiryat-registry.csv"' } };
      if (p === '/v1/registry') return { body: envelope({ schema: 'kiryat.connect.registry/1', name: 'Kiryat Bit — registro de tokens', cluster: o.cluster, program: o.program, updatedAt: o.store.updatedAt(), count: views.length, tokens: views }) };
      // /v1/tokens: paginado
      const limitRaw = q.get('limit') ?? '50', cursor = q.get('cursor');
      if (!/^\d{1,3}$/.test(limitRaw) || +limitRaw < 1 || +limitRaw > 200) return { status: 400, body: { error: { code: 'INVALID_PARAMETER', message: 'limit deve ser um inteiro de 1 a 200.' } } };
      if (cursor !== null && !isAddress(cursor)) return { status: 400, body: { error: { code: 'INVALID_PARAMETER', message: 'cursor inválido.' } } };
      const start = cursor ? views.findIndex((v) => v.mint > cursor) : 0;
      const page = start < 0 ? [] : views.slice(start, start + +limitRaw);
      const more = start >= 0 && start + +limitRaw < views.length;
      return { body: envelope({ items: page, total: views.length, nextCursor: more ? page[page.length - 1].mint : null }) };
    }
    const m = /^\/v1\/tokens\/([^/]+)(\/contracts)?$/.exec(p);
    if (m) {
      if (!isAddress(m[1])) return { status: 400, body: { error: { code: 'INVALID_MINT', message: 'Endereço de mint inválido.' } } };
      const t = o.store.get(m[1]);
      if (!t) return notFound('Este mint não foi emitido pelo programa da Kiryat Bit nesta rede, ou ainda não foi detectado.');
      return { body: envelope(m[2] ? contractsView(t) : tokenView(t, ctx), { token: { network: 'solana', cluster: o.cluster, mint: t.mint } }) };
    }
    const dm = /^\/v1\/tokens\/([^/]+)\/([a-z-]+)$/.exec(p);
    if (dm && o.data && Object.hasOwn(DATA_ROUTES, dm[2])) {
      if (!isAddress(dm[1])) return { status: 400, body: { error: { code: 'INVALID_MINT', message: 'Endereço de mint inválido.' } } };
      const t = o.store.get(dm[1]);
      if (!t) return notFound('Este mint não foi emitido pelo programa da Kiryat Bit nesta rede, ou ainda não foi detectado.');
      try {
        const r = await DATA_ROUTES[dm[2]](o.data, t);
        return { body: { data: r.data, token: { network: 'solana', cluster: o.cluster, mint: t.mint, emissionPath: t.emissionPath }, meta: { generatedAt: now().toISOString(), verification: verificationOf(t), stale: r.stale, sources: r.sources, unavailable: r.unavailable } } };
      } catch (err) {
        if (err instanceof DataError) return { status: err.status, body: { error: { code: err.code, message: err.message, ...err.extra } } };
        throw err;
      }
    }
    return notFound('Rota não encontrada.');
  }

  async function handle(req, res) {
    const send = (status, type, text, extra = {}) => {
      res.writeHead(status, { ...HEADERS, 'content-type': type, 'cache-control': status === 200 ? 'public, max-age=10' : 'no-store', ...extra });
      res.end(req.method === 'HEAD' ? undefined : text);
    };
    const json = (status, body, extra) => send(status, 'application/json; charset=utf-8', JSON.stringify(body), extra);
    try {
      if (req.method === 'OPTIONS') return send(204, 'text/plain', '');
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Esta API é só de leitura (GET).' } }, { allow: 'GET, HEAD, OPTIONS' });
      if ((req.url ?? '').length > 512) return json(414, { error: { code: 'URI_TOO_LONG', message: 'Endereço longo demais.' } });
      const r = await route(req.method, new URL(req.url ?? '/', 'http://local'));
      if (r.text !== undefined) return send(r.status ?? 200, r.type, r.text, r.headers);
      return json(r.status ?? 200, r.body);
    } catch {
      return json(500, { error: { code: 'INTERNAL_ERROR', message: 'Erro interno.' } });
    }
  }

  return { handle, route, createServer: () => createServer(handle) };
}
