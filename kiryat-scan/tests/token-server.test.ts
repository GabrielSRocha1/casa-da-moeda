import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ScanApp, ScanService, openApiSpec } from '../src/scan/index.ts';
import { TokenIntelligence } from '../src/token/index.ts';
import { APP_JS } from '../src/scan/ui.ts';
import { ETH, TOKEN, stub } from './scan-fixture.ts';

function app() {
  const s = stub();
  const service = new ScanService({ backend: s.backend, cache: { fastMs: 0, slowMs: 0 } });
  const a = new ScanApp({ service });
  const get = async (url: string) => { const r = await a.handle({ method: 'GET', url, headers: {}, ip: '2.2.2.2' }); return { ...r, json: r.body.startsWith('{') ? JSON.parse(r.body) : null }; };
  return { get, service };
}

describe('Token Intelligence — API e páginas do Scan', () => {
  it('GET /tokens/{id}/intelligence: envelope com origem por seção em meta.availability', async () => {
    const { get } = app();
    const r = await get(`/api/v1/networks/${ETH}/tokens/${TOKEN}/intelligence`);
    assert.equal(r.status, 200);
    assert.equal(r.json.data.identity.name.origin, 'onchain');
    assert.equal(r.json.meta.availability['identity.name'], 'onchain');
    assert.equal(r.json.meta.availability['market.price'], 'unavailable');
    assert.equal(r.json.meta.availability.risk, 'estimated');
    assert.equal(r.json.data.risk.value.disclaimer.includes('NÃO afirma'), true);
    assert.ok(r.json.meta.sources.includes(`rpc:${ETH}`));
    assert.equal(r.headers['access-control-allow-origin'], '*');
  });
  it('bytecode não vaza nas páginas de contrato', async () => {
    const { get } = app();
    const r = await get(`/api/v1/networks/${ETH}/contracts/${TOKEN}`);
    assert.equal(r.status, 200);
    assert.ok(!r.body.includes('bytecode'));
  });
  it('GET /tokens/compare: 200 com 2 tokens, 400 com entrada inválida, nada de ranking', async () => {
    const { get } = app();
    const ok = await get(`/api/v1/tokens/compare?items=${ETH}:${TOKEN},${ETH}:0xdead`);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.tokens.length, 2);
    assert.equal(ok.json.data.tokens[1].error.code, 'not_found');
    assert.ok(ok.json.data.rows.length > 20);
    assert.equal((await get('/api/v1/tokens/compare?items=solo')).status, 400);
    assert.equal((await get('/api/v1/tokens/compare')).status, 400);
  });
  it('erros mapeados: rede não habilitada 404, token inexistente 404, parâmetro inválido 400', async () => {
    const { get } = app();
    assert.equal((await get(`/api/v1/networks/bitcoin/tokens/x/intelligence`)).status, 404);
    assert.equal((await get(`/api/v1/networks/${ETH}/tokens/0xdead/intelligence`)).status, 404);
    assert.equal((await get(`/api/v1/networks/${ETH}/tokens/${TOKEN}/intelligence?priceDays=abc`)).status, 400);
  });
  it('OpenAPI documenta as rotas novas e o esquema Fact', () => {
    const spec = openApiSpec() as { paths: Record<string, unknown>; components: { schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }> } };
    assert.ok(spec.paths['/networks/{network}/tokens/{id}/intelligence']);
    assert.ok(spec.paths['/tokens/compare']);
    assert.deepEqual(spec.components.schemas.Fact!.properties!.origin!.enum, ['onchain', 'third-party', 'estimated', 'unavailable']);
  });
  it('rota /compare serve a SPA; a UI usa só textContent e tem página de comparação e abas', async () => {
    const { get } = app();
    const r = await get('/compare?items=a:b');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type']!, /html/);
    assert.match(APP_JS, /async function pageCompare/);
    for (const t of ['Visão geral', 'Holders', 'Transferências', 'Emissão e queima', 'Mercado', 'Permissões e risco']) assert.ok(APP_JS.includes(t), t);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(APP_JS));
  });
  it('instância própria de TokenIntelligence com fontes pode ser injetada no Scan', async () => {
    const s = stub();
    const intel = new TokenIntelligence({ backend: s.backend, prices: { id: 'px', async current() { return { usd: '2', asOf: '2026-12-14T00:00:00Z' }; }, async history() { return { asOf: null, points: [] }; } } });
    const service = new ScanService({ backend: s.backend, intel, cache: { fastMs: 0, slowMs: 0 } });
    const p = await service.tokenIntelligence(ETH, TOKEN);
    assert.equal(p.market.price.value!.value, '2');
    assert.equal(p.market.price.source, 'px');
  });
});
