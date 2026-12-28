// Área administrativa do Kiryat Global Connect (Fase 7). SÓ LEITURA, como a API pública: aceita GET e HEAD,
// não tem nenhuma ação, não assina nada, não altera o registro. Serve para ACOMPANHAR o serviço.
//
// Proteções:
//  - servidor próprio, sempre em 127.0.0.1 (nunca passa pelo proxy público): o acesso é por túnel SSH;
//  - toda rota de dados exige chave no cabeçalho x-admin-key; no servidor fica só o SHA-256 da chave;
//  - tentativas com chave errada são limitadas por minuto;
//  - todo acesso fica no log, com o id da chave e o caminho (nunca a chave).
import { createServer } from 'node:http';
import { verificationOf } from '../registry/identity.js';
import { createKeyring, createLimiter } from '../api/limits.js';
import { integrationsView } from '../monitor/integrations.js';
import { ADMIN_CSS, ADMIN_HTML, ADMIN_JS } from './ui.js';

const HEADERS = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const STATIC = { '/admin': ['text/html; charset=utf-8', ADMIN_HTML], '/admin/app.js': ['text/javascript; charset=utf-8', ADMIN_JS], '/admin/app.css': ['text/css; charset=utf-8', ADMIN_CSS] };

/**
 * @param {{ keys: object[], monitor: object, metrics: object, store: object, registry: object, rpc?: object, upstreams?: object[],
 *           integrations?: object[], integrationsConfigured?: boolean, cluster: string, program: string,
 *           clock?: () => Date, log?: (entry: object) => void, failedPerMinute?: number }} o
 */
export function createAdminApp(o) {
  if (!o.keys?.length) throw new Error('área administrativa: nenhuma chave configurada');
  const now = () => (o.clock ? o.clock() : new Date());
  const keyring = createKeyring(o.keys), failures = createLimiter({ clock: o.clock, maxClients: 1000 });
  const failedPerMinute = o.failedPerMinute ?? 10;

  function overview() {
    const list = o.store.list(), scan = o.store.lastScan(), reg = o.registry.status(), tokens = o.monitor.tokens();
    const rpc = o.rpc ? o.rpc.health() : [], ups = (o.upstreams ?? []).map((u) => u.health());
    const open = o.monitor.open();
    const down = (code, subject) => open.some((a) => a.code === code && a.subject === subject);
    return {
      service: 'kiryat-connect', readOnly: true, cluster: o.cluster, program: o.program, generatedAt: now().toISOString(),
      tokens: {
        registered: list.length, present: list.filter((t) => t.presence === 'present').length,
        verified: list.filter((t) => verificationOf(t) === 'verified').length, unverified: list.filter((t) => verificationOf(t) === 'unverified').length,
        verificationUnavailable: list.filter((t) => verificationOf(t) === 'unavailable').length,
      },
      // "APIs funcionando": cada fonte de que o serviço depende, e se está respondendo agora
      sources: [
        { id: 'solana-rpc', working: !down('INDEXING_FAILED', 'registry') && rpc.length > 0, endpoints: rpc },
        ...ups.map((u) => ({ id: u.name, working: !down('API_UNAVAILABLE', u.name), ok: u.ok, failed: u.failed, lastOkAt: u.lastOkAt, lastError: u.lastError })),
      ],
      queries: o.metrics.snapshot(),
      integrations: integrationsView(o.integrations ?? [], !!o.integrationsConfigured),
      indexing: {
        state: down('INDEXING_FAILED', 'registry') ? 'failing' : scan ? 'ok' : 'starting', cycles: reg.cycles, running: reg.running,
        lastScan: scan ? { at: scan.at, slot: scan.slot, found: scan.found, rejected: scan.rejected } : null,
        lastError: reg.lastError ? { at: reg.lastError.at instanceof Date ? reg.lastError.at.toISOString() : reg.lastError.at, code: reg.lastError.code } : null,
      },
      lastDataUpdate: tokens.map((t) => t.readAt).filter(Boolean).sort().pop() ?? null,
      // falhas de sincronização: o que está aberto agora em leitura, indexação e fontes
      syncFailures: open.filter((a) => ['INDEXING_FAILED', 'CONTRACT_READ_FAILED', 'API_UNAVAILABLE', 'PRICE_STALE'].includes(a.code)),
      reserves: {
        tokensRead: tokens.filter((t) => t.read === 'ok').length, tokensNotRead: tokens.filter((t) => t.read !== 'ok').length,
        belowFullCoverage: open.filter((a) => a.code === 'RESERVE_DIVERGENCE').length,
        unexpectedBalanceChanges: open.filter((a) => a.code === 'UNEXPECTED_BALANCE_CHANGE').length,
        supplyInconsistencies: open.filter((a) => a.code === 'SUPPLY_INCONSISTENT').length,
      },
      alerts: o.monitor.status(),
    };
  }

  function route(url) {
    const p = url.pathname.replace(/\/+$/, '') || '/', q = url.searchParams;
    if (p === '/admin/v1/overview') return { body: overview() };
    if (p === '/admin/v1/alerts') {
      const state = q.get('state') ?? 'open';
      if (!['open', 'resolved', 'all'].includes(state)) return { status: 400, body: { error: { code: 'INVALID_PARAMETER', message: 'state deve ser open, resolved ou all.' } } };
      return { body: { generatedAt: now().toISOString(), ...(state !== 'resolved' ? { open: o.monitor.open() } : {}), ...(state !== 'open' ? { resolved: o.monitor.resolved() } : {}) } };
    }
    if (p === '/admin/v1/tokens') return { body: { generatedAt: now().toISOString(), tokens: o.monitor.tokens() } };
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } } };
  }

  function handle(req, res) {
    let status = 500, keyId = null;
    const send = (code, type, text, extra = {}) => { status = code; res.writeHead(code, { ...HEADERS, 'content-type': type, ...extra }); res.end(req.method === 'HEAD' ? undefined : text); };
    const json = (code, body, extra) => send(code, 'application/json; charset=utf-8', JSON.stringify(body), extra);
    const path = (req.url ?? '').split('?')[0].slice(0, 200);
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'A área administrativa é só de leitura (GET).' } }, { allow: 'GET, HEAD' });
      if ((req.url ?? '').length > 512) return json(414, { error: { code: 'URI_TOO_LONG', message: 'Endereço longo demais.' } });
      const url = new URL(req.url ?? '/', 'http://local');
      const page = STATIC[url.pathname.replace(/\/+$/, '') || '/'];
      if (page) return send(200, page[0], page[1]); // a página não traz dado nenhum; os dados exigem a chave
      if (!url.pathname.startsWith('/admin/v1/')) return json(404, { error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } });
      const client = req.socket?.remoteAddress ?? 'local';
      const presented = req.headers['x-admin-key'];
      const key = keyring.find(Array.isArray(presented) ? presented[0] : presented);
      if (!key) {
        const r = failures.hit(client, failedPerMinute);
        if (!r.allowed) return json(429, { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Tentativas demais. Aguarde.' } }, { 'retry-after': String(r.resetSeconds) });
        return json(401, { error: { code: 'ADMIN_KEY_REQUIRED', message: 'Chave administrativa ausente ou inválida.' } });
      }
      keyId = key.id;
      const r = route(url);
      return json(r.status ?? 200, r.body);
    } catch {
      if (!res.headersSent) return json(500, { error: { code: 'INTERNAL_ERROR', message: 'Erro interno.' } });
      res.destroy();
    } finally {
      // trilha de acesso: quem (id da chave), o quê e o resultado. Páginas estáticas não entram.
      if (path.startsWith('/admin/v1/')) o.log?.({ event: 'admin_access', path, status, key: keyId });
    }
  }

  return { handle, overview, createServer: () => { const s = createServer(handle); s.requestTimeout = 15_000; s.headersTimeout = 10_000; s.maxHeadersCount = 50; return s; } };
}
