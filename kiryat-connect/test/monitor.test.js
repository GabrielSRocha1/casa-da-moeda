// Fase 7: alertas (com a falha PROVOCADA em cada um), contadores de consultas, submissões e área administrativa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../src/registry/store.js';
import { createRegistryService } from '../src/registry/service.js';
import { createOnchainEngine } from '../src/engines/onchain.js';
import { createDataService } from '../src/engines/data.js';
import { createUpstream } from '../src/sources/upstream.js';
import { createApp } from '../src/api/server.js';
import { createMonitor, ALERTS } from '../src/monitor/alerts.js';
import { createMetrics, routeOf } from '../src/monitor/metrics.js';
import { loadIntegrations, integrationsView, PLATFORMS } from '../src/monitor/integrations.js';
import { createAdminApp } from '../src/admin/server.js';
import { loadConfig } from '../src/config.js';
import { PROGRAM, USDC, addr, fakeRpc, mintAccount, tokenAccount, vaultToken, issuerPoolToken } from './fixtures.js';

const MIN = 60_000;
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Serviço completo em memória, com relógio e falhas controláveis. */
async function world(tokens, o = {}) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const clock = () => new Date(t);
  const accounts = Object.assign({}, ...tokens.map((x) => x.accounts));
  const rpc = fakeRpc(accounts), store = createStore({ clock });
  const registry = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', clock, logger: { info() {}, warn() {} } });
  const onchain = createOnchainEngine({ rpc, program: PROGRAM, clock });
  const source = { down: false };
  const scan = createUpstream({ name: 'scan', baseUrl: 'https://scan.exemplo.test', ttlMs: 0, staleMs: 0, clock, fetch: async () => { if (source.down) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); return { status: 200, text: async () => '{"status":"ok"}' }; } });
  const logs = [];
  const logger = { info: (e) => logs.push(e), warn: (e) => logs.push(e) };
  const make = (extra = {}) => createMonitor({ store, onchain, registry, upstreams: o.upstreams === false ? [] : [scan], clock, logger, maxAgeMs: 15 * MIN, ...extra });
  const monitor = make(o.monitor);
  /** Um ciclo do serviço: registro e depois alertas, como em main.js. O bloco muda para a leitura contar como nova. */
  const cycle = async (m = monitor) => { rpc.state.slot++; await registry.cycle(); return m.evaluate(); };
  const codes = (m = monitor) => m.open().map((a) => a.code).sort();
  return { rpc, store, registry, onchain, monitor, make, cycle, codes, accounts, logs, source, clock, advance: (ms) => { t += ms; } };
}
const setReserve = (w, v, amount) => { w.accounts[v.reserveVault] = tokenAccount({ mint: USDC, authority: v.pool, amount }); };

test('sem falha não há alerta; o resumo por token traz a cobertura lida', async () => {
  const v = vaultToken('m1'), w = await world([v]);
  const r = await w.cycle();
  assert.deepEqual([r.opened.length, r.resolved.length, w.monitor.open().length], [0, 0, 0]);
  assert.deepEqual(w.monitor.tokens().map((t) => [t.mint, t.read, t.coveragePercent, t.reserve, t.requiredReserve, t.circulating]), [[v.mint, 'ok', '100.00', '100', '100', '100']]);
  assert.equal(w.monitor.status().open, 0); assert.ok(w.monitor.status().lastEvaluation);
});

test('divergência de reservas e alteração inesperada de saldo: abrem com a queda da reserva e fecham cada uma a seu tempo', async () => {
  const v = vaultToken('m2'), w = await world([v]);
  await w.cycle();
  // falha provocada: 75 dos 100 USDC saem da reserva sem nenhuma recompra (o circulante não muda)
  setReserve(w, v, 25_000_000n); w.advance(5 * MIN);
  const hit = await w.cycle();
  assert.deepEqual(w.codes(), ['RESERVE_DIVERGENCE', 'UNEXPECTED_BALANCE_CHANGE']);
  const div = w.monitor.open().find((a) => a.code === 'RESERVE_DIVERGENCE'), chg = w.monitor.open().find((a) => a.code === 'UNEXPECTED_BALANCE_CHANGE');
  assert.deepEqual([div.severity, div.mint, div.details.coveragePercent, div.details.reserve, div.details.required], ['critical', v.mint, '25.00', '25', '100']);
  assert.deepEqual([chg.details.reserveBefore, chg.details.reserveAfter, chg.details.circulatingBefore, chg.details.circulatingAfter], ['100', '25', '100', '100']);
  assert.equal(hit.opened.length, 2);
  assert.ok(w.logs.some((l) => l.event === 'alert_opened' && l.code === 'RESERVE_DIVERGENCE' && l.subject === v.mint), 'o alerta vai para o log');
  // continua igual no ciclo seguinte: mesmo alerta, não um novo
  w.advance(5 * MIN); const again = await w.cycle();
  assert.equal(again.opened.length, 0); assert.equal(w.monitor.open().find((a) => a.code === 'RESERVE_DIVERGENCE').seen, 2);
  assert.equal(w.monitor.open().find((a) => a.code === 'RESERVE_DIVERGENCE').openedAt, div.openedAt);
  // a reserva volta: a divergência fecha; o fato da alteração continua aberto pelo período de retenção
  setReserve(w, v, 100_000_000n); w.advance(5 * MIN);
  const back = await w.cycle();
  assert.deepEqual(back.resolved.map((a) => a.code), ['RESERVE_DIVERGENCE']); assert.deepEqual(w.codes(), ['UNEXPECTED_BALANCE_CHANGE']);
  assert.equal(w.monitor.resolved()[0].code, 'RESERVE_DIVERGENCE'); assert.ok(w.monitor.resolved()[0].resolvedAt);
  w.advance(24 * 60 * MIN); await w.cycle();
  assert.deepEqual(w.codes(), [], 'depois de 24 h o fato pontual sai da lista de abertos');
});

test('recompra normal não é alteração inesperada: reserva e circulante caem juntos', async () => {
  const v = vaultToken('m3'), w = await world([v]);
  await w.cycle();
  // 10 tokens voltam ao cofre e 10 USDC saem da reserva
  w.accounts[v.lockedTokenVault] = tokenAccount({ mint: v.mint, authority: v.pool, amount: 910_000_000n }); setReserve(w, v, 90_000_000n);
  w.advance(5 * MIN); await w.cycle();
  assert.deepEqual(w.codes(), []);
  assert.equal(w.monitor.tokens()[0].circulating, '90');
});

test('falha de leitura, falha de indexação e preço desatualizado: abrem com o RPC fora e fecham na volta', async () => {
  const v = vaultToken('m4'), w = await world([v], { upstreams: false });
  await w.cycle();
  w.rpc.state.fail = true; w.advance(5 * MIN); await w.cycle();
  assert.deepEqual(w.codes(), ['CONTRACT_READ_FAILED', 'INDEXING_FAILED'], 'falha recente: leitura e indexação, mas o dado ainda não venceu');
  const read = w.monitor.open().find((a) => a.code === 'CONTRACT_READ_FAILED');
  assert.deepEqual([read.mint, read.details.reason, read.details.state], [v.mint, 'RPC_UNAVAILABLE', 'stale']);
  assert.equal(w.monitor.open().find((a) => a.code === 'INDEXING_FAILED').details.reason, 'RPC_UNAVAILABLE');
  // passa da validade (15 min): o preço conta como desatualizado
  w.advance(15 * MIN); await w.cycle();
  assert.deepEqual(w.codes(), ['CONTRACT_READ_FAILED', 'INDEXING_FAILED', 'PRICE_STALE']);
  assert.equal(w.monitor.open().find((a) => a.code === 'PRICE_STALE').details.lastGoodReadAt, '2026-01-01T00:00:00.000Z');
  assert.equal(w.monitor.tokens()[0].read, 'unavailable');
  w.rpc.state.fail = false; w.advance(MIN); const back = await w.cycle();
  assert.deepEqual(w.codes(), []); assert.equal(back.resolved.length, 3);
  assert.ok(w.logs.some((l) => l.event === 'alert_resolved' && l.code === 'PRICE_STALE'));
});

test('inconsistência de supply: supply cresce depois da emissão encerrada (cofre) e supply diferente de estoque + circulante (pool)', async () => {
  const v = vaultToken('m5', { completed: true }), w = await world([v]);
  await w.cycle(); assert.deepEqual(w.codes(), []);
  w.accounts[v.mint] = mintAccount({ supply: 1_000_000_001n }); w.advance(5 * MIN); await w.cycle();
  const a = w.monitor.open().find((x) => x.code === 'SUPPLY_INCONSISTENT');
  assert.deepEqual([a.severity, a.details.reason, a.details.before, a.details.after], ['critical', 'SUPPLY_GREW_AFTER_ISSUANCE_CLOSED', '1000', '1000.000001']);

  const p = issuerPoolToken('m6'), w2 = await world([p], { upstreams: false });
  await w2.cycle(); assert.deepEqual(w2.codes(), [], 'pool coerente não alerta');
  const mintAcc = w2.accounts[p.mint];
  w2.accounts[p.mint] = { ...mintAcc, data: Uint8Array.from(mintAcc.data) };
  new DataView(w2.accounts[p.mint].data.buffer).setBigUint64(36, 1_000_000_777n, true); // supply do mint ≠ estoque + circulante
  w2.advance(5 * MIN); await w2.cycle();
  assert.equal(w2.monitor.open().find((x) => x.code === 'SUPPLY_INCONSISTENT')?.details.reason, 'SUPPLY_DIFFERS_FROM_STOCK_PLUS_CIRCULATING');
});

test('API indisponível: fonte fora do ar abre o alerta com o nome da fonte; na volta fecha', async () => {
  const v = vaultToken('m7'), w = await world([v]);
  await w.cycle(); assert.deepEqual(w.codes(), []);
  w.source.down = true; w.advance(5 * MIN); await w.cycle();
  const a = w.monitor.open()[0];
  assert.deepEqual([w.codes(), a.subject, a.severity, a.details.reason], [['API_UNAVAILABLE'], 'scan', 'warning', 'ECONNREFUSED']);
  w.source.down = false; w.advance(5 * MIN); await w.cycle();
  assert.deepEqual(w.codes(), []);
});

test('todos os alertas pedidos existem, e o monitor nunca lança', async () => {
  assert.deepEqual(Object.keys(ALERTS).sort(), ['API_UNAVAILABLE', 'CONTRACT_READ_FAILED', 'INDEXING_FAILED', 'PRICE_STALE', 'RESERVE_DIVERGENCE', 'SUPPLY_INCONSISTENT', 'UNEXPECTED_BALANCE_CHANGE']);
  const v = vaultToken('m8'), w = await world([v]);
  const broken = createMonitor({ store: w.store, registry: w.registry, onchain: { readMany: async () => { throw new Error('quebrou'); } }, clock: w.clock });
  await w.registry.cycle();
  assert.deepEqual(await broken.evaluate(), { skipped: false, error: 'MONITOR_FAILED' });
});

test('arquivo de alertas: "aberto desde" sobrevive a um reinício e linha truncada não derruba', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-alerts-')), file = path.join(dir, 'alerts.jsonl');
  try {
    const v = vaultToken('m9'), w = await world([v], { monitor: { file } });
    await w.cycle(); setReserve(w, v, 25_000_000n); w.advance(5 * MIN); await w.cycle();
    const openedAt = w.monitor.open().find((a) => a.code === 'RESERVE_DIVERGENCE').openedAt;
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.type, l.alert.code]).sort(), [['opened', 'RESERVE_DIVERGENCE'], ['opened', 'UNEXPECTED_BALANCE_CHANGE']]);
    appendFileSync(file, '{"type":"opened","at":"2026-01-'); // queda no meio da gravação
    w.advance(5 * MIN);
    const reborn = w.make({ file });
    assert.equal(reborn.open().find((a) => a.code === 'RESERVE_DIVERGENCE').openedAt, openedAt);
    await w.cycle(reborn);
    assert.equal(reborn.open().find((a) => a.code === 'RESERVE_DIVERGENCE').openedAt, openedAt, 'continua o mesmo alerta, não abre outro');
    assert.ok(reborn.open().some((a) => a.code === 'UNEXPECTED_BALANCE_CHANGE'), 'o fato pontual continua aberto dentro do período');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('contadores: rota genérica sem endereço, classes de resposta, parceiros, e nenhum dado pessoal', () => {
  const mint = addr('mint:x');
  assert.equal(routeOf(`/v1/tokens/${mint}/price?x=1`), '/v1/tokens/{mint}/price');
  assert.equal(routeOf('/v1/tokens/'), '/v1/tokens'); assert.equal(routeOf('/health'), '/health');
  assert.equal(routeOf('/wp-login.php'), 'outros'); assert.equal(routeOf('/v1/<script>'), 'outros');
  const m = createMetrics({ clock: () => new Date('2026-01-01T00:00:00Z'), maxRoutes: 2 });
  m.hit({ path: `/v1/tokens/${mint}/price`, status: 200, key: null }); m.hit({ path: `/v1/tokens/${mint}/price`, status: 200, key: 'parceiro-a' });
  m.hit({ path: '/v1/tokens', status: 429, key: null }); m.hit({ path: '/v1/registry', status: 400, key: null }); m.hit({ path: '/v1/x', status: 500, key: null });
  const s = m.snapshot();
  assert.deepEqual([s.requests, s.ok, s.clientErrors, s.rateLimited, s.serverErrors, s.anonymous], [5, 2, 1, 1, 1, 4]);
  assert.deepEqual(s.byRoute[0], { route: '/v1/tokens/{mint}/price', requests: 2, errors: 0 });
  assert.equal(s.byRoute.length, 3, 'a tabela de rotas é limitada: o excedente vira "outros"');
  assert.deepEqual(s.byPartner, [{ id: 'parceiro-a', requests: 1 }]);
  assert.ok(!JSON.stringify(s).includes(mint), 'nenhum endereço consultado fica guardado');
});

test('submissões externas: sem arquivo é tudo NOT_STARTED; estado sem prova é recusado; constar no índice não é integração', () => {
  const none = integrationsView([], false);
  assert.deepEqual([none.configured, none.integratedPlatforms, none.submissionsOpen, none.platforms.length], [false, 0, 0, PLATFORMS.length]);
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-int-')), file = path.join(dir, 'i.json'), mint = addr('mint:i');
  const write = (v) => writeFileSync(file, JSON.stringify(v));
  try {
    const base = { platform: 'jupiter', mint, state: 'INDEXED', evidence: 'integracao/evidencias/reconhecimento-externo-global-connect-2026-12-28.json', checkedAt: '2026-12-28T22:00:00Z' };
    write([base, { ...base, platform: 'coingecko', state: 'SUBMITTED', evidence: 'protocolo 123' }]);
    const v = integrationsView(loadIntegrations(file), true);
    assert.deepEqual([v.integratedPlatforms, v.submissionsOpen], [0, 1], 'INDEXED e SUBMITTED não contam como integrada');
    write([{ ...base, state: 'PRICE_AVAILABLE', evidence: 'https://exemplo.test/preco' }]);
    assert.equal(integrationsView(loadIntegrations(file), true).integratedPlatforms, 1);
    for (const bad of [{ ...base, evidence: '' }, { ...base, state: 'VERIFIED_BY_PROVIDER', evidence: undefined }, { ...base, state: 'LISTED' }, { ...base, platform: 'binance' }, { ...base, mint: 'x' }, { ...base, checkedAt: 'ontem' }]) {
      write([bad]); assert.throws(() => loadIntegrations(file), /arquivo de integrações/);
    }
    write([base, base]); assert.throws(() => loadIntegrations(file), /repetidos/);
    write({}); assert.throws(() => loadIntegrations(file), /lista/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function adminWorld(o = {}) {
  const v = vaultToken('adm'), w = await world([v]);
  const metrics = createMetrics({ clock: w.clock }), logs = [];
  const pub = createApp({ data: createDataService({ onchain: w.onchain }), store: w.store, registry: w.registry, rpc: w.rpc, cluster: 'mainnet-beta', program: PROGRAM, clock: w.clock, metrics });
  await w.cycle();
  const admin = createAdminApp({ keys: [{ id: 'operador', hash: Buffer.from(sha('chave-administrativa-de-teste'), 'hex'), limit: null }], monitor: w.monitor, metrics, store: w.store, registry: w.registry, rpc: w.rpc, upstreams: [], cluster: 'mainnet-beta', program: PROGRAM, clock: w.clock, log: (e) => logs.push(e), failedPerMinute: 3, ...o });
  const servers = [pub.createServer().listen(0, '127.0.0.1'), admin.createServer().listen(0, '127.0.0.1')];
  await Promise.all(servers.map((s) => once(s, 'listening')));
  const base = (i) => `http://127.0.0.1:${servers[i].address().port}`;
  const call = async (i, p, init = {}) => { const res = await fetch(base(i) + p, init); const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* página */ } return { res, text, body }; };
  const KEY = { 'x-admin-key': 'chave-administrativa-de-teste' };
  return { ...w, v, logs, KEY, pub: (p, i) => call(0, p, i), adm: (p, i) => call(1, p, i), close: () => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))) };
}

test('área administrativa: sem chave não há dado; com chave, o painel; só leitura; acesso registrado sem a chave', async () => {
  const s = await adminWorld();
  try {
    for (const p of ['/admin/v1/overview', '/admin/v1/alerts', '/admin/v1/tokens']) {
      const no = await s.adm(p);
      assert.deepEqual([no.res.status, no.body.error.code], [401, 'ADMIN_KEY_REQUIRED'], p);
    }
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await s.adm('/admin/v1/overview', { method: m, headers: s.KEY })).res.status, 405, m);
    await s.pub(`/v1/tokens/${s.v.mint}/price`); await s.pub('/v1/tokens'); await s.pub('/v1/nao-existe');
    const ok = await s.adm('/admin/v1/overview', { headers: s.KEY });
    assert.equal(ok.res.status, 200); assert.equal(ok.res.headers.get('cache-control'), 'no-store');
    const o = ok.body;
    assert.deepEqual([o.readOnly, o.tokens.registered, o.tokens.present, o.indexing.state, o.reserves.tokensRead, o.reserves.belowFullCoverage, o.alerts.open], [true, 1, 1, 'ok', 1, 0, 0]);
    assert.deepEqual([o.queries.requests, o.queries.ok, o.queries.clientErrors], [3, 2, 1]);
    assert.ok(o.queries.byRoute.some((r) => r.route === '/v1/tokens/{mint}/price'));
    assert.deepEqual([o.integrations.configured, o.integrations.integratedPlatforms], [false, 0]);
    assert.equal(o.sources[0].id, 'solana-rpc'); assert.equal(o.sources[0].working, true); assert.ok(o.lastDataUpdate);
    const tokens = await s.adm('/admin/v1/tokens', { headers: s.KEY });
    assert.deepEqual([tokens.body.tokens[0].mint, tokens.body.tokens[0].coveragePercent], [s.v.mint, '100.00']);
    assert.equal((await s.adm('/admin/v1/alerts?state=tudo', { headers: s.KEY })).res.status, 400);
    assert.equal((await s.adm('/admin/v1/outra', { headers: s.KEY })).res.status, 404);
    assert.equal((await s.adm('/v1/tokens', { headers: s.KEY })).res.status, 404, 'a API pública não é servida pela porta administrativa');
    assert.equal((await s.pub('/admin/v1/overview', { headers: s.KEY })).res.status, 404, 'a área administrativa não existe na porta pública');
    // o que sai do painel não traz a carteira administradora nem a chave
    const all = ok.text + tokens.text + (await s.adm('/admin/v1/alerts?state=all', { headers: s.KEY })).text;
    assert.ok(!all.includes(addr('vault-authority')) && !all.includes('chave-administrativa'));
    assert.ok(s.logs.some((l) => l.event === 'admin_access' && l.key === 'operador' && l.status === 200 && l.path === '/admin/v1/overview'));
    assert.ok(s.logs.some((l) => l.event === 'admin_access' && l.key === null && l.status === 401));
    assert.ok(!JSON.stringify(s.logs).includes('chave-administrativa'), 'a chave nunca vai para o log');
  } finally { await s.close(); }
});

test('área administrativa: falha provocada aparece no painel; tentativas com chave errada são limitadas', async () => {
  const s = await adminWorld();
  try {
    setReserve(s, s.v, 40_000_000n); s.advance(5 * MIN); await s.cycle();
    const o = (await s.adm('/admin/v1/overview', { headers: s.KEY })).body;
    assert.deepEqual([o.alerts.open, o.alerts.critical, o.reserves.belowFullCoverage, o.reserves.unexpectedBalanceChanges], [2, 2, 1, 1]);
    const al = (await s.adm('/admin/v1/alerts', { headers: s.KEY })).body;
    assert.deepEqual(al.open.map((a) => a.code).sort(), ['RESERVE_DIVERGENCE', 'UNEXPECTED_BALANCE_CHANGE']); assert.equal(al.resolved, undefined);
    s.rpc.state.fail = true; s.advance(5 * MIN); await s.cycle();
    const o2 = (await s.adm('/admin/v1/overview', { headers: s.KEY })).body;
    assert.deepEqual([o2.indexing.state, o2.indexing.lastError.code, o2.sources[0].working], ['failing', 'RPC_UNAVAILABLE', false]);
    assert.ok(o2.syncFailures.some((a) => a.code === 'INDEXING_FAILED') && o2.syncFailures.some((a) => a.code === 'CONTRACT_READ_FAILED'));
    // chave errada: 3 tentativas por minuto neste teste; depois 429. A chave certa continua entrando.
    const wrong = { headers: { 'x-admin-key': 'x'.repeat(32) } };
    assert.deepEqual([(await s.adm('/admin/v1/overview', wrong)).res.status, (await s.adm('/admin/v1/overview', wrong)).res.status, (await s.adm('/admin/v1/overview', wrong)).res.status], [401, 401, 401]);
    const blocked = await s.adm('/admin/v1/overview', wrong);
    assert.equal(blocked.res.status, 429); assert.ok(blocked.res.headers.get('retry-after'));
    assert.equal((await s.adm('/admin/v1/overview', { headers: s.KEY })).res.status, 200);
  } finally { await s.close(); }
});

test('página administrativa: estática, sem dado, sem recurso externo e com política de conteúdo restrita', async () => {
  const s = await adminWorld();
  try {
    const page = await s.adm('/admin');
    assert.equal(page.res.status, 200); assert.match(page.res.headers.get('content-type'), /^text\/html/);
    const csp = page.res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'/); assert.ok(!csp.includes('unsafe'));
    assert.equal(page.res.headers.get('x-frame-options'), 'DENY');
    const js = await s.adm('/admin/app.js'), css = await s.adm('/admin/app.css');
    assert.match(js.res.headers.get('content-type'), /^text\/javascript/); assert.match(css.res.headers.get('content-type'), /^text\/css/);
    const all = page.text + js.text + css.text;
    assert.ok(!/https?:\/\//.test(all), 'nenhum endereço externo'); assert.ok(!all.includes(s.v.mint), 'a página não traz dado');
    assert.ok(!/innerHTML|localStorage|sessionStorage|document\.cookie|eval\(/.test(js.text), 'sem HTML interpretado e sem guardar a chave');
    assert.ok(!/<script(?![^>]*src=)/.test(page.text), 'sem script embutido na página');
    new Function(js.text); // o script da página é JavaScript válido
  } finally { await s.close(); }
});

test('configuração: área administrativa só com porta e chaves juntas; sem as duas fica desligada', () => {
  const base = { KIRYAT_CONNECT_RPC_URLS: 'https://rpc.exemplo.test' };
  assert.equal(loadConfig(base).adminPort, null);
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_ADMIN_PORT: '8793' }), /devem ser definidos juntos/);
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_ADMIN_KEYS_FILE: '/x/k.json' }), /devem ser definidos juntos/);
  const c = loadConfig({ ...base, KIRYAT_CONNECT_ADMIN_PORT: '8793', KIRYAT_CONNECT_ADMIN_KEYS_FILE: '/x/k.json', KIRYAT_CONNECT_DATA_FILE: '/var/lib/kc/registry.json' });
  assert.equal(c.adminPort, 8793); assert.equal(path.normalize(c.alertsFile), path.normalize('/var/lib/kc/alerts.jsonl'));
  assert.throws(() => createAdminApp({ keys: [] }), /nenhuma chave/);
});
