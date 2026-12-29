// Fase 8: testes de liberação. O que faltava da lista obrigatória do prompt mestre:
// criação de um token novo de ponta a ponta, segurança da superfície pública e a garantia estática de que o serviço
// não tem como assinar, enviar transação nem guardar chave privada.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../src/registry/store.js';
import { createRegistryService } from '../src/registry/service.js';
import { createOnchainEngine } from '../src/engines/onchain.js';
import { createDataService } from '../src/engines/data.js';
import { createHistory } from '../src/engines/history.js';
import { createApp } from '../src/api/server.js';
import { createMonitor } from '../src/monitor/alerts.js';
import { createRpc } from '../src/solana/rpc.js';
import { ROUTES } from '../src/api/openapi.js';
import { loadApiKeys } from '../src/api/limits.js';
import { loadIntegrations } from '../src/monitor/integrations.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PROGRAM, addr, fakeRpc, vaultToken, issuerPoolToken } from './fixtures.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = (dir) => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : []; });

async function service(tokens) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const clock = () => new Date(t);
  const accounts = Object.assign({}, ...tokens.map((x) => x.accounts));
  const rpc = fakeRpc(accounts), store = createStore({ clock });
  const registry = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', clock, logger: { info() {}, warn() {} } });
  const onchain = createOnchainEngine({ rpc, program: PROGRAM, clock }), history = createHistory({ clock, minGapMs: 60_000 });
  const monitor = createMonitor({ store, onchain, registry, clock });
  const app = createApp({ data: createDataService({ onchain, history }), store, registry, rpc, cluster: 'mainnet-beta', program: PROGRAM, clock, anonymousLimit: 10_000 });
  // o mesmo ciclo de main.js
  const tick = async () => { await registry.cycle(); await history.sample(store, onchain); await monitor.evaluate(); };
  await tick();
  const server = app.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const call = async (p, init) => { const res = await fetch(`http://127.0.0.1:${port}${p}`, init); const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* texto */ } return { res, text, body }; };
  /** Pedido cru, sem a normalização de caminho que o fetch faz. */
  const raw = (rawPath, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: rawPath, method, headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b })); });
    r.on('error', reject); r.end();
  });
  return { call, raw, rpc, store, accounts, monitor, tick, advance: (ms) => { t += ms; }, close: () => new Promise((r) => server.close(r)) };
}

test('token novo: criado na rede, entra sozinho no registro e em todas as rotas no ciclo seguinte, sem cadastro manual', async () => {
  const a = vaultToken('r1'), s = await service([a]);
  try {
    assert.equal((await s.call('/v1/tokens')).body.data.total, 1);
    const novo = vaultToken('r2-novo'), outro = issuerPoolToken('r3-novo');
    assert.equal((await s.call(`/v1/tokens/${novo.mint}/price`)).res.status, 404, 'antes de existir na rede, não existe na API');
    // o emissor cria dois tokens (um em cada caminho de emissão); ninguém cadastra nada no serviço
    Object.assign(s.accounts, novo.accounts, outro.accounts);
    s.advance(5 * 60_000); await s.tick();
    const list = (await s.call('/v1/tokens')).body.data;
    assert.equal(list.total, 3); assert.deepEqual(list.items.map((t) => t.mint).sort(), [a.mint, novo.mint, outro.mint].sort());
    assert.ok((await s.call('/v1/registry/mints.txt')).text.includes(novo.mint)); assert.ok((await s.call('/v1/registry.csv')).text.includes(outro.mint));
    for (const t of [novo, outro]) {
      for (const r of ['', '/contracts', '/price', '/supply', '/circulation', '/reserves', '/proof-of-reserves', '/liquidity', '/pools', '/security', '/authorities', '/price/history', '/supply/circulating', '/supply/total']) {
        assert.equal((await s.call(`/v1/tokens/${t.mint}${r}`)).res.status, 200, `${r} do token novo`);
      }
    }
    const price = (await s.call(`/v1/tokens/${novo.mint}/price`)).body;
    assert.equal(price.data.vaultPrice.value, '1'); assert.equal(price.token.emissionPath, 'vault');
    assert.equal((await s.call(`/v1/tokens/${outro.mint}`)).body.data.emissionPath, 'issuer_pool');
    assert.equal((await s.call(`/v1/tokens/${novo.mint}/price/history`)).body.data.count, 1, 'o histórico do token novo começa no mesmo ciclo');
    assert.equal((await s.call('/v1/market/prices')).body.data.items.length, 3);
    assert.deepEqual(s.monitor.tokens().map((t) => t.read), ['ok', 'ok', 'ok'], 'o monitor passa a vigiar os tokens novos');
    assert.equal(s.store.get(novo.mint).firstSeenAt, '2026-01-01T00:05:00.000Z');
  } finally { await s.close(); }
});

test('segurança: caminhos forjados, métodos de escrita, corpo, cabeçalhos e tamanho não passam', async () => {
  const v = vaultToken('r4'), s = await service([v]);
  try {
    // travessia de diretório e caminhos codificados nunca viram arquivo nem rota
    for (const p of ['/v1/../../etc/passwd', '/v1/tokens/..%2f..%2fetc%2fpasswd', '/v1/tokens/%2e%2e/%2e%2e', '/v1/%00', '//v1//tokens/../../x', '/v1/tokens/' + v.mint + '/../../../src/main.js', '/.env', '/v1/.env', '/package.json', '/src/config.js', '/admin', '/admin/v1/overview']) {
      const r = await s.raw(p);
      assert.ok([400, 404].includes(r.status), `${p} → ${r.status}`);
      assert.ok(!/root:|KIRYAT_CONNECT|createApp|"scripts"/.test(r.text), `${p} não devolve arquivo`);
    }
    // injeção em parâmetros: recusada pela validação, nunca refletida
    for (const q of ["verification=verified'%20OR%20'1'='1", 'verification=<script>alert(1)</script>', 'limit=1;DROP%20TABLE', 'cursor=../../x', 'emissionPath=${7*7}']) {
      const r = await s.raw('/v1/tokens?' + q);
      assert.equal(r.status, 400, q); assert.ok(!/script|DROP|49/.test(r.text), 'o valor recebido não volta na resposta');
    }
    // nenhuma rota aceita escrita, com ou sem corpo
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'TRACE', 'CONNECT'].filter((x) => x !== 'CONNECT')) {
      for (const p of ['/v1/tokens', `/v1/tokens/${v.mint}/price`, '/v1/system/status', '/health']) {
        const r = await s.raw(p, m, { 'content-type': 'application/json', 'content-length': '0' });
        assert.equal(r.status, 405, `${m} ${p}`); assert.equal(r.headers.allow, 'GET, HEAD, OPTIONS');
      }
    }
    assert.equal((await s.raw('/v1/tokens?' + 'a'.repeat(600))).status, 414);
    // HEAD não tem corpo; toda resposta traz os cabeçalhos de proteção
    const head = await s.raw(`/v1/tokens/${v.mint}/price`, 'HEAD');
    assert.equal(head.status, 200); assert.equal(head.text, '');
    for (const p of ['/health', '/v1/tokens', `/v1/tokens/${v.mint}/price`, '/v1/docs', '/v1/openapi.json', '/v1/nao-existe', `/v1/tokens/${v.mint}/supply/circulating`]) {
      const r = await s.raw(p);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', p); assert.equal(r.headers['access-control-allow-origin'], '*', p);
      assert.ok(!('set-cookie' in r.headers) && !('x-powered-by' in r.headers) && !('server' in r.headers), p);
    }
    // CORS: leitura pública de qualquer origem, sem credenciais e sem métodos de escrita
    const pre = await s.raw('/v1/tokens', 'OPTIONS', { origin: 'https://qualquer.exemplo', 'access-control-request-method': 'POST' });
    assert.equal(pre.status, 204); assert.ok(!/POST|PUT|DELETE/.test(pre.headers['access-control-allow-methods'] ?? ''));
    assert.ok(!('access-control-allow-credentials' in pre.headers));
  } finally { await s.close(); }
});

test('segurança: erro interno não vaza detalhe; nenhuma resposta traz chave, URL de RPC ou caminho do servidor', async () => {
  const v = vaultToken('r5'), s = await service([v]);
  try {
    let all = '';
    for (const r of ROUTES) all += (await s.call(r.path.replace('{mint}', v.mint))).text;
    s.rpc.state.fail = true; s.advance(20 * 60_000);
    for (const r of ROUTES) { const x = await s.call(r.path.replace('{mint}', v.mint)); all += x.text; assert.ok(x.res.status < 500 || x.res.status === 503, `${r.path} → ${x.res.status}`); }
    assert.ok(!/api-key=|helius-rpc|mainnet\.helius|\/var\/lib|\/etc\/kiryat|\/opt\/kiryat|\.js:\d+|node:internal|\bat async\b|TypeError|ReferenceError/i.test(all));
    assert.ok(!all.includes(addr('vault-authority')), 'carteira administradora nunca aparece inteira');
  } finally { await s.close(); }
});

test('só leitura por construção: o código não tem assinatura, envio de transação nem chave privada, e não tem dependências', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined); assert.equal(pkg.devDependencies, undefined);
  const forbidden = /sendTransaction|sendRawTransaction|simulateTransaction|requestAirdrop|signTransaction|signAllTransactions|signMessage|Keypair|secretKey|privateKey|createPrivateKey|createSign\b|\bmnemonic\b|bip39|seed ?phrase|child_process|\beval\(|new Function\(/i;
  const src = [...files(path.join(ROOT, 'src')), ...files(path.join(ROOT, 'scripts'))];
  assert.ok(src.length > 20);
  for (const f of src) {
    const text = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'); // comentários explicam o que NÃO se faz
    assert.ok(!forbidden.test(text), `${path.relative(ROOT, f)}: ${forbidden.exec(text)?.[0]}`);
  }
  // escrita em disco só nos módulos que guardam o estado do próprio serviço
  const writers = src.filter((f) => /writeFileSync|appendFileSync|renameSync/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).replaceAll('\\', '/')).sort();
  assert.deepEqual(writers, ['scripts/consistency-check.js', 'scripts/export-openapi.js', 'scripts/external-recognition.js', 'src/engines/history.js', 'src/monitor/alerts.js', 'src/registry/store.js']);
  // chamadas de saída do servidor: o RPC (métodos de leitura), o GET ao Ident e o GET às fontes internas.
  // (src/admin/ui.js usa fetch no NAVEGADOR de quem administra, para a própria área administrativa.)
  const callers = files(path.join(ROOT, 'src')).filter((f) => /\bfetch\b/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).replaceAll('\\', '/')).sort();
  assert.deepEqual(callers, ['src/admin/ui.js', 'src/registry/identity.js', 'src/solana/rpc.js', 'src/sources/upstream.js']);
  for (const f of ['src/registry/identity.js', 'src/sources/upstream.js']) assert.ok(!/method: '(POST|PUT|PATCH|DELETE)'/.test(readFileSync(path.join(ROOT, f), 'utf8')), f + ' só faz GET');
});

test('RPC: o cliente só expõe leitura e só conhece quatro métodos, todos de consulta', async () => {
  const sent = [];
  const rpc = createRpc({ endpoints: [{ name: 'x', url: 'https://rpc.exemplo.test' }], fetch: async (url, init) => { sent.push(JSON.parse(init.body).method); return { ok: true, status: 200, json: async () => ({ result: { context: { slot: 1 }, value: [] } }) }; } });
  // não existe função genérica de chamada: quem usa o cliente não consegue pedir outro método
  assert.deepEqual(Object.keys(rpc).sort(), ['accounts', 'genesisHash', 'health', 'programAccounts', 'slot']);
  await rpc.slot().catch(() => {}); await rpc.genesisHash().catch(() => {}); await rpc.accounts([addr('a')]).catch(() => {}); await rpc.programAccounts(PROGRAM, new Uint8Array(8)).catch(() => {});
  assert.deepEqual([...new Set(sent)].sort(), ['getGenesisHash', 'getMultipleAccounts', 'getProgramAccounts', 'getSlot']);
  const allow = /READ_METHODS = new Set\(\[([^\]]+)\]\)/.exec(readFileSync(path.join(ROOT, 'src/solana/rpc.js'), 'utf8'))[1];
  assert.deepEqual(allow.replace(/['\s]/g, '').split(',').sort(), ['getGenesisHash', 'getMultipleAccounts', 'getProgramAccounts', 'getSlot']);
});

test('arquivo de chaves fora do formato: a mensagem de erro não repete o conteúdo do arquivo (caso real da implantação)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-keys-')), file = path.join(dir, 'k.json');
  try {
    // exatamente o que foi gravado na VPS em 29/12/2026: a linha sem chaves nem colchetes
    const content = '"id":"operador","sha256":"' + 'ab'.repeat(32) + '"';
    for (const load of [loadApiKeys, loadIntegrations]) {
      writeFileSync(file, content);
      let err; try { load(file); } catch (e) { err = e; }
      assert.ok(err, 'arquivo inválido impede a subida');
      const shown = String(err.stack ?? err.message);
      assert.ok(!shown.includes('abab') && !shown.includes('operador'), 'nenhum trecho do arquivo na mensagem');
      assert.match(err.message, /não é JSON válido/);
      let missing; try { load(path.join(dir, 'nao-existe.json')); } catch (e) { missing = e; }
      assert.match(missing.message, /não foi possível ler \(ENOENT\)/);
    }
    writeFileSync(file, '{"id":"operador","sha256":"' + 'ab'.repeat(32) + '"}');
    assert.throws(() => loadApiKeys(file), /entre colchetes/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
