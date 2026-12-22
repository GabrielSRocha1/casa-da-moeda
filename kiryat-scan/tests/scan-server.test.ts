import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROUTES, ScanApp, ScanService, openApiSpec } from '../src/scan/index.ts';
import { APP_CSS, APP_HTML, APP_JS, LOGO_SVG } from '../src/scan/ui.ts';
import { ADDR, ETH, TOKEN, TXH, stub } from './scan-fixture.ts';

function app(o: { rate?: { limit: number; windowMs: number }; now?: () => number } = {}) {
  const s = stub();
  const service = new ScanService({ backend: s.backend, cache: { fastMs: 0, slowMs: 0 } });
  const a = new ScanApp({ service, ...(o.rate ? { rateLimit: o.rate } : {}), ...(o.now ? { now: o.now } : {}) });
  const get = async (url: string, headers: Record<string, string> = {}, ip = '1.1.1.1', method = 'GET') => {
    const r = await a.handle({ method, url, headers, ip });
    return { ...r, json: r.body.startsWith('{') || r.body.startsWith('[') ? JSON.parse(r.body) : null };
  };
  return { a, get, s };
}

describe('Kiryat Scan — API pública', () => {
  it('envelope { data, meta } com disponibilidade e fontes por seção', async () => {
    const { get } = app();
    const r = await get(`/api/v1/networks/${ETH}/transactions/${TXH}`);
    assert.equal(r.status, 200);
    assert.ok(r.json.data.tx);
    assert.equal(r.json.meta.network, ETH);
    assert.equal(r.json.meta.availability.tx, 'ok');
    assert.ok(['ok', 'partial', 'unsupported', 'unavailable', 'error'].includes(r.json.meta.availability.transfers));
    assert.ok(r.json.meta.sources.includes('rpc'));
    assert.equal(r.headers['access-control-allow-origin'], '*');
    assert.match(r.headers['content-type']!, /json/);
  });
  it('todas as rotas respondem 200 com dados do fixture', async () => {
    const { get } = app();
    const urls = [
      '/api/v1/health', '/api/v1/networks', `/api/v1/home?network=${ETH}`, `/api/v1/search?q=${TXH}&resolve=true`,
      `/api/v1/networks/${ETH}/blocks/latest`, `/api/v1/networks/${ETH}/blocks/100?limit=10&cursor=10`, `/api/v1/networks/${ETH}/transactions/${TXH}`,
      `/api/v1/networks/${ETH}/addresses/${ADDR}`, `/api/v1/networks/${ETH}/addresses/${ADDR}/history?status=failed`, `/api/v1/networks/${ETH}/addresses/${ADDR}/transfers?direction=out`,
      `/api/v1/networks/${ETH}/addresses/${ADDR}/nfts`, `/api/v1/addresses/${ADDR}/activity`, `/api/v1/networks/${ETH}/contracts/${TOKEN}`,
      `/api/v1/networks/${ETH}/contracts/${TOKEN}/events`, `/api/v1/networks/${ETH}/tokens/${TOKEN}`, '/api/v1/openapi.json',
    ];
    for (const u of urls) { const r = await get(u); assert.equal(r.status, 200, `${u} → ${r.status} ${r.body.slice(0, 120)}`); }
  });
  it('erros mapeados: 400 entrada, 404 não encontrado/rede desabilitada, 503 fonte fora; corpo sem detalhes internos', async () => {
    const { get, s } = app();
    assert.equal((await get('/api/v1/search?q=')).status, 400);
    assert.equal((await get('/api/v1/search?q=abc&network=ethereum&resolve=true')).status, 200);
    assert.equal((await get(`/api/v1/networks/${ETH}/transactions/${'0x' + '00'.repeat(32)}`)).status, 404);
    assert.equal((await get('/api/v1/networks/nao-existe/blocks/1')).status, 404);
    const off = await get(`/api/v1/networks/bitcoin/blocks/1`);
    assert.equal(off.status, 404); assert.equal(off.json.error.code, 'not_configured');
    assert.equal((await get(`/api/v1/networks/${ETH}/addresses/xyz`)).status, 400);
    assert.equal((await get(`/api/v1/networks/${ETH}/blocks/100?limit=abc`)).status, 400);
    assert.equal((await get(`/api/v1/networks/${ETH}/addresses/${ADDR}/history?fromBlock=1;drop`)).status, 400);
    s.d.failing.add('getTransaction');
    const down = await get(`/api/v1/networks/${ETH}/transactions/${TXH}`);
    assert.equal(down.status, 503); assert.equal(down.json.error.retriable, true);
    assert.doesNotMatch(down.body, /stack|at .*\.ts|node_modules/);
  });
  it('erro inesperado vira 500 genérico sem vazar mensagem interna', async () => {
    const s = stub();
    s.backend.getBlock = async () => { throw new Error('SEGREDO interno /home/x'); };
    const a = new ScanApp({ service: new ScanService({ backend: s.backend }) });
    const r = await a.handle({ method: 'GET', url: `/api/v1/networks/${ETH}/blocks/1`, headers: {}, ip: 'x' });
    assert.equal(r.status, 500);
    assert.doesNotMatch(r.body, /SEGREDO|home/);
  });
  it('somente leitura: POST/PUT/DELETE → 405; OPTIONS → 204 com CORS', async () => {
    const { get } = app();
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal((await get('/api/v1/networks', {}, '1.1.1.1', m)).status, 405);
    const o = await get('/api/v1/networks', {}, '1.1.1.1', 'OPTIONS');
    assert.equal(o.status, 204);
    assert.equal(o.headers['access-control-allow-methods'], 'GET, OPTIONS');
  });
  it('ETag e If-None-Match → 304; Cache-Control por rota', async () => {
    const { get } = app();
    const a = await get('/api/v1/networks');
    assert.match(a.headers['cache-control']!, /max-age=30/);
    const b = await get('/api/v1/networks', { 'if-none-match': a.headers.etag! });
    assert.equal(b.status, 304);
    assert.equal(b.body, '');
  });
  it('limite de requisições por IP com cabeçalhos RateLimit-* e Retry-After; outro IP não é afetado; janela renova', async () => {
    let t = 0;
    const { get } = app({ rate: { limit: 3, windowMs: 10_000 }, now: () => t });
    for (let i = 0; i < 3; i++) assert.equal((await get('/api/v1/health', {}, '9.9.9.9')).status, 200);
    const r = await get('/api/v1/health', {}, '9.9.9.9');
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers['retry-after']) >= 1);
    assert.equal(r.json.error.retriable, true);
    assert.equal((await get('/api/v1/health', {}, '8.8.8.8')).status, 200);
    t += 10_001;
    assert.equal((await get('/api/v1/health', {}, '9.9.9.9')).status, 200);
    assert.equal((await get('/api/v1/health', {}, '9.9.9.9')).headers['ratelimit-remaining'], '1');
  });
  it('entradas hostis: percent-encoding inválido, caminho enorme, rota desconhecida, versão errada', async () => {
    const { get } = app();
    assert.equal((await get(`/api/v1/networks/${ETH}/transactions/%E0%A4%A`)).status, 400);
    assert.equal((await get('/api/v1/' + 'a'.repeat(2000))).status, 414);
    assert.equal((await get('/api/v1/nada')).status, 404);
    assert.equal((await get('/api/v2/networks')).status, 404);
    assert.equal((await get(`/api/v1/networks/${ETH}/transactions/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await get(`/api/v1/search?q=${'x'.repeat(300)}`)).status, 400);
  });
  it('OpenAPI 3.1 cobre exatamente as rotas servidas (documentação == código)', () => {
    const spec = openApiSpec() as any;
    assert.equal(spec.openapi, '3.1.0');
    assert.deepEqual(Object.keys(spec.paths).sort(), ROUTES.map((r) => r.pattern).sort());
    for (const r of ROUTES) {
      const op = spec.paths[r.pattern].get;
      const pathParams = [...r.pattern.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const p of pathParams) assert.ok(op.parameters.some((x: any) => x.name === p && x.in === 'path' && x.required), `${r.pattern} sem doc de ${p}`);
      assert.ok(op.summary);
    }
  });
  it('página /docs é gerada das rotas, escapa conteúdo e não usa recursos externos', async () => {
    const { get } = app();
    const r = await get('/docs');
    assert.equal(r.status, 200);
    assert.match(r.body, /somente leitura/);
    for (const rt of ROUTES) assert.ok(r.body.includes('/api/v1' + rt.pattern.replace(/&/g, '&amp;')), rt.pattern);
    assert.doesNotMatch(r.body, /<script|https?:\/\/(?!SEU)/i);
    assert.match(r.headers['content-security-policy']!, /default-src 'none'/);
  });
});

describe('Kiryat Scan — interface', () => {
  it('rotas da SPA servem o HTML (URLs compartilháveis) e ativos têm ETag/cache', async () => {
    const { get } = app();
    for (const u of ['/', `/n/${ETH}/tx/${TXH}`, `/n/${ETH}/address/${ADDR}?tab=txs`, '/search?q=abc', '/status']) {
      const r = await get(u);
      assert.equal(r.status, 200); assert.match(r.headers['content-type']!, /html/); assert.match(r.body, /Kiryat Scan/);
    }
    const js = await get('/app.js');
    assert.match(js.headers['content-type']!, /javascript/);
    assert.equal((await get('/app.js', { 'if-none-match': js.headers.etag! })).status, 304);
    assert.equal((await get('/logo.svg')).status, 200);
  });
  it('segurança da UI: CSP restritiva, sem CDN/recursos externos, sem innerHTML/eval, sem script inline', async () => {
    const { get } = app();
    const r = await get('/');
    assert.match(r.headers['content-security-policy']!, /script-src 'self'/);
    assert.equal(r.headers['x-frame-options'], 'DENY');
    for (const f of [APP_HTML, APP_CSS, APP_JS]) assert.doesNotMatch(f, /https?:\/\/|\/\/cdn|googleapis|unpkg|jsdelivr|@import/i);
    assert.doesNotMatch(APP_JS, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|setAttribute\(['"]style/);
    assert.doesNotMatch(APP_HTML, /<script>[^<]|\son\w+=/);
    assert.doesNotMatch(APP_HTML, /<style/);
    assert.match(LOGO_SVG, /<svg/);
  });
  it('responsividade e acessibilidade básicas presentes no CSS/HTML', () => {
    assert.match(APP_CSS, /@media \(max-width:640px\)/);
    assert.match(APP_CSS, /prefers-reduced-motion/);
    assert.match(APP_CSS, /prefers-color-scheme:light/);
    assert.match(APP_HTML, /name="viewport"/);
    assert.match(APP_HTML, /class="skip"/);
    assert.match(APP_JS, /aria-label/);
  });
  it('a UI só chama endpoints que existem na API (sem botão sem função)', () => {
    const used = [...APP_JS.matchAll(/api\('([^']*)'/g)].map((m) => m[1]!).concat([...APP_JS.matchAll(/api\('(\/[^']*)'\s*\+/g)].map((m) => m[1]!));
    const patterns = ROUTES.map((r) => r.pattern.replace(/\{\w+\}/g, ''));
    for (const u of used) assert.ok(patterns.some((p) => p.startsWith(u.replace(/\/$/, '')) || u.startsWith(p.split('/').slice(0, 2).join('/'))), `endpoint não documentado: ${u}`);
    assert.ok(readFileSync(new URL('../src/scan/ui/app.js', import.meta.url), 'utf8').length > 10_000);
  });
});
