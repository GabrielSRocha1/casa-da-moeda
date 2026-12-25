// Regressões das falhas apontadas na análise de 2026-12-22 (ver docs/VERIFICACAO_AO_VIVO.md) que não cabiam nos outros arquivos.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/api/app.js';
import { metaplexMetadataAddress, parseMetaplexMetadata, isOnCurve } from '../src/chain/solana-pda.js';
import { SolanaReader, SOLANA_PROGRAMS } from '../src/chain/readers.js';
import { base58Decode } from '../src/core/crypto.js';
import { setup, makeVerifiedToken, ACTOR, newSolWallet } from './helpers.js';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

test('HTTP: URL malformada responde 400 e não derruba o processo', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  for (const url of ['//', 'http://[', '//%']) {
    const r = await app.handleRequest({ method: 'GET', url, headers: {}, ip: '1.1.1.1' });
    assert.ok([400, 404].includes(r.status), `${url} → ${r.status}`);
  }
  // pelo socket de verdade: a requisição ruim não mata o servidor, a seguinte é atendida
  const server = app.createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const get = (path) => new Promise((resolve, reject) => { const q = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.on('error', reject); q.end(); });
  try {
    assert.ok([400, 404].includes(await get('//')));
    assert.equal(await get('/api/v1/health'), 200);
  } finally { server.close(); }
});

test('HTTP: X-Forwarded-For — o IP é o que o proxy confiável acrescentou, não o que o cliente escreveu', async () => {
  const hit = async (opts, xff) => {
    const ctx = setup(); const app = createApp(ctx.k, { publicLimitPerMinute: 2, ...opts });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await app.handleRequest({ method: 'GET', url: '/api/v1/health', headers: { 'x-forwarded-for': xff(i) }, ip: '10.0.0.9' })).status);
    return codes;
  };
  // cliente forja a entrada da esquerda a cada requisição; o proxy acrescenta o IP real à direita → continua limitado
  assert.deepEqual(await hit({ trustProxy: true }, (i) => `9.9.9.${i}, 203.0.113.7`), [200, 200, 429]);
  // dois proxies confiáveis: o cliente é a 2ª entrada a partir da direita
  assert.deepEqual(await hit({ trustProxy: true, proxyHops: 2 }, (i) => `9.9.9.${i}, 203.0.113.7, 10.1.1.1`), [200, 200, 429]);
  // sem confiar em proxy o cabeçalho é ignorado (vale o IP do socket)
  assert.deepEqual(await hit({}, (i) => `9.9.9.${i}`), [200, 200, 429]);
});

test('Veredito público: emissor suspenso ou revogado rebaixa o token (nunca "official_verified")', async () => {
  const ctx = setup(); const { k } = ctx; const t = await makeVerifiedToken(ctx);
  const check = () => k.tokens.checkCandidate({ network: 'solana', address: t.mint }).verdict;
  assert.equal(check(), 'official_verified');
  k.issuers.suspend(t.issuer.id, 'investigação', ACTOR);
  assert.equal(check(), 'suspended');
  k.issuers.reinstate(t.issuer.id, ACTOR);
  assert.equal(check(), 'official_verified');
  k.issuers.revoke(t.issuer.id, 'fraude', ACTOR);
  assert.equal(check(), 'revoked');
});

test('Solana: PDA de metadados confere com contas reais da mainnet; layout Metaplex lido com autoridade e mutabilidade', () => {
  assert.equal(metaplexMetadataAddress(USDC), '5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq'); // mainnet
  assert.equal(metaplexMetadataAddress('AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9'), 'Cy8p8ccegn6eeeDSmuHCF7gLDpRAZhKFwY8mAKSDphgd'); // mainnet
  assert.equal(metaplexMetadataAddress('não é base58'), null);
  assert.equal(isOnCurve(Buffer.from(base58Decode('5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq'))), false);
  const auth = newSolWallet().address;
  const acc = account(USDC, auth, 'USD Coin', 'USDC', 'https://x.test/m.json', { mutable: false });
  assert.deepEqual(parseMetaplexMetadata(acc, USDC), { updateAuthority: auth, name: 'USD Coin', symbol: 'USDC', uri: 'https://x.test/m.json', isMutable: false });
  assert.equal(parseMetaplexMetadata(account(USDC, auth, 'A', 'B', '', { mutable: true, creators: 2 }), USDC).isMutable, true);
  assert.equal(parseMetaplexMetadata(acc, 'So11111111111111111111111111111111111111112'), null, 'conta de outro mint');
  assert.equal(parseMetaplexMetadata(acc.subarray(0, 70), USDC), null);
});

function account(mint, updateAuthority, name, symbol, uri, { mutable = true, creators = 0 } = {}) {
  const s = (v, pad) => { const b = Buffer.alloc(4 + pad); b.writeUInt32LE(pad, 0); b.write(v, 4, 'utf8'); return b; };
  const cr = creators ? Buffer.concat([Buffer.from([1]), (() => { const n = Buffer.alloc(4); n.writeUInt32LE(creators); return n; })(), Buffer.alloc(creators * 34, 1)]) : Buffer.from([0]);
  return Buffer.concat([Buffer.from([4]), Buffer.from(base58Decode(updateAuthority)), Buffer.from(base58Decode(mint)), s(name, 32), s(symbol, 10), s(uri, 200), Buffer.from([0, 0]), cr, Buffer.from([1, mutable ? 1 : 0]), Buffer.alloc(20)]);
}

test('Leitor Solana: SPL clássico sem extensão lê nome, símbolo e autoridade de atualização da conta Metaplex', async () => {
  const auth = newSolWallet().address; const pda = metaplexMetadataAddress(USDC); const asked = [];
  const fetchFn = async (_url, init) => {
    const { method, params } = JSON.parse(init.body); asked.push(`${method}:${params[0]}`);
    const result = params[0] === USDC
      ? { context: { slot: 9 }, value: { owner: SOLANA_PROGRAMS.token, data: { parsed: { type: 'mint', info: { decimals: 6, supply: '42', mintAuthority: null, freezeAuthority: null } } } } }
      : { context: { slot: 9 }, value: { data: [account(USDC, auth, 'USD Coin', 'USDC', 'https://x.test/m.json').toString('base64'), 'base64'] } };
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const t = await new SolanaReader({ rpcUrls: { solana: ['https://rpc.test'] }, fetchFn }).readToken({ network: 'solana', address: USDC });
  assert.deepEqual(asked, [`getAccountInfo:${USDC}`, `getAccountInfo:${pda}`]);
  assert.equal(t.name, 'USD Coin'); assert.equal(t.symbol, 'USDC'); assert.equal(t.totalSupplyRaw, '42');
  assert.equal(t.authorities.updateAuthority, auth); assert.equal(t.metadata.source, 'metaplex_account');
});

test('Servidor: `node src/server.js` realmente sobe e atende (inclusive no Windows)', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], { env: { ...process.env, PORT: '0', HOST: '127.0.0.1', NODE_ENV: 'test', KIRYAT_DATA_FILE: '', KIRYAT_SIGNING_KEY_FILE: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const out = await new Promise((resolve, reject) => {
      let buf = ''; const timer = setTimeout(() => reject(new Error('servidor não anunciou a porta: ' + buf)), 15000);
      const on = (d) => { buf += d; if (/Kiryat Identity & Trust em http/.test(buf) && /SÓ EM MEMÓRIA/.test(buf)) { clearTimeout(timer); resolve(buf); } };
      child.stdout.on('data', on); child.stderr.on('data', on);
      child.on('exit', (c) => { clearTimeout(timer); reject(new Error(`processo saiu (${c}) sem escutar: ${buf}`)); });
    });
    assert.match(out, /SÓ EM MEMÓRIA/, 'avisa quando não há persistência');
  } finally { child.kill(); }
});

test('Página pública: HTML/JS/CSS próprios, CSP sem inline, sem dado embutido e fora do OpenAPI', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const get = (url) => app.handleRequest({ method: 'GET', url, headers: {}, ip: '2.2.2.2' });
  for (const url of ['/', '/t/solana/' + USDC]) {
    const r = await get(url);
    assert.equal(r.status, 200); assert.match(r.headers['content-type'], /text\/html/);
    assert.match(r.headers['content-security-policy'], /script-src 'self'/); assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline/);
    assert.doesNotMatch(r.body, /<script>|style=|onclick=|googleapis/);
  }
  const logo = await get('/assets/logo.svg');
  assert.equal(logo.status, 200); assert.match(logo.headers['content-type'], /image\/svg\+xml/); assert.match(logo.headers['content-security-policy'], /sandbox/);
  assert.match(logo.body, /^<svg [^>]*viewBox="0 0 64 64"/); assert.doesNotMatch(logo.body, /<script|onload=|href=/);
  assert.match((await get('/')).body, /<link rel="icon" href="\/assets\/logo\.svg"/); assert.match((await get('/admin')).body, /<link rel="icon" href="\/assets\/logo\.svg"/);
  const js = await get('/assets/app.js'); const css = await get('/assets/app.css');
  assert.match(js.headers['content-type'], /javascript/); assert.match(css.headers['content-type'], /text\/css/);
  assert.doesNotMatch(js.body, /innerHTML|eval\(|2Pr7QFemq7epxKvK1U3buAU4hhtgFXJBLdFnKcQXsy7h|var D=\{/, 'sem HTML injetado e sem os dados fictícios da demonstração');
  assert.match(css.body, /^\/\*[^]*?\*\/\s*:root\{--bg/, 'folha de estilo começa pelas variáveis');
  const spec = JSON.parse((await get('/api/v1/openapi.json')).body);
  assert.ok(!Object.keys(spec.paths).some((p) => p === '/' || p.startsWith('/t/') || p.startsWith('/assets/')));
  // o registro público expõe a prova de controle e a origem do supply
  const t = await makeVerifiedToken(ctx);
  const pub = JSON.parse((await get(`/api/v1/tokens/solana/${t.mint}`)).body);
  assert.equal(pub.contractVerification.control.proven, true); assert.equal(pub.supplySource.source, 'onchain');
});
