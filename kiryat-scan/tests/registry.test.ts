/**
 * Fase 05 — Kiryat Universal Token Registry no Scan: leitura autenticada do Kiryat Ident + status de indexação.
 * O Kiryat Ident usado aqui é o REAL (código de ../kiryat-identity-trust) servindo HTTP numa porta local, com OAuth
 * de verdade. A blockchain é substituída pelos leitores de teste de cada pacote (a suíte roda sem rede).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import { ASSET_SCHEMA, ChainIntelError, IdentReadClient, RegistryView, ScanApp, ScanService, assetIdOf, isAssetRecord, isKutrNetwork, KUTR_CLUSTER, type LocalIndex } from '../src/index.ts';
import { base58Encode } from '../src/util/codecs.ts';
import { SOL, stub } from './scan-fixture.ts';
import { identSigner } from '../scripts/ident-signer.ts';

const IDENT_SRC = '../../kiryat-identity-trust';
const V = JSON.parse(readFileSync(new URL('../../contratos/kutr/v1/vetores.json', import.meta.url), 'utf8'));
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
const addr = (): string => base58Encode(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const freePort = () => new Promise<number>((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ident: any; let server: Server | null = null; let port = 0; let baseUrl = ''; let scanKey: { priv: string; pub: string }; let issuerId = '';
const identChain: Record<string, unknown> = {};   // o que o Ident "vê" na rede
const scanChain = new Map<string, { name: string; symbol: string; decimals: number }>(); // o que o Scan "vê" na rede
const seenByIndex = new Set<string>();

async function startIdent() {
  const { createApp } = await import(`${IDENT_SRC}/src/api/app.js`);
  server = createApp(ident).createServer() as Server;
  await new Promise<void>((r) => server!.listen(port, '127.0.0.1', () => r()));
}
async function stopIdent() { if (!server) return; const s = server; server = null; s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }

/** Registra identidade para um mint no Ident (como faria o Bit) e, se pedido, publica o mint na rede que o Scan lê. */
function register(network: 'solana' | 'solana-devnet', { onScan = true, name = 'Moeda Teste', symbol = 'MTS' } = {}): string {
  const mint = addr();
  identChain[mint] = { standard: 'SPL Token', decimals: 9, name, symbol, totalSupplyRaw: '1000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: 10 } };
  ident.tokens.register({ network, address: mint, name, symbol, decimals: 9, totalSupplyRaw: '1000', issuerId, provenance: { platform: 'kiryat-bit', creatorWallet: addr() } }, 'svc:kiryat-bit');
  if (onScan) scanChain.set(mint, { name, symbol, decimals: 9 });
  return mint;
}
function scan({ withIdent = true, withRegistry = true, clientOver = {} as Partial<ConstructorParameters<typeof IdentReadClient>[0]> } = {}) {
  const s = stub();
  const backend = { ...s.backend, async getToken(n: string, id: string) { const t = n === SOL ? scanChain.get(id) : undefined; if (!t) throw new ChainIntelError('not_found', 'token not found'); return { network: n, id, standard: 'spl-token', symbol: t.symbol, name: t.name, decimals: t.decimals, totalSupply: null, native: null }; } };
  const localIndexes = { [SOL]: { query: { getToken: (id: string) => (seenByIndex.has(id) ? { firstSeenHeight: '5', lastSeenHeight: '9', blocksSeen: 3 } : null) } } } as unknown as Record<string, LocalIndex>;
  const service = new ScanService({ backend, localIndexes, cache: { fastMs: 0, slowMs: 0 } });
  const identClient = withIdent ? new IdentReadClient({ baseUrl, clientId: 'kiryat-scan', signer: identSigner(scanKey.priv), timeoutMs: 3000, ...clientOver }) : undefined;
  const registry = new RegistryView({ service, backend, ...(identClient ? { ident: identClient } : {}) });
  const app = new ScanApp({ service, ...(withRegistry ? { registry } : {}) });
  const get = async (url: string, method = 'GET') => { const r = await app.handle({ method, url, headers: {}, ip: '1.1.1.1' }); return { status: r.status, json: r.body.startsWith('{') ? JSON.parse(r.body) : null }; };
  return { get, identClient };
}

before(async () => {
  const { createKiryat } = await import(`${IDENT_SRC}/src/index.js`);
  const { Store } = await import(`${IDENT_SRC}/src/core/store.js`);
  port = await freePort(); baseUrl = `http://127.0.0.1:${port}`;
  const reader = { family: 'solana', async readToken({ address }: { address: string }) { const t = identChain[address]; if (!t) throw Object.assign(new Error('mint não encontrado'), { code: 'MINT_NOT_FOUND' }); return t; }, async readAccountRaw() { return null; }, async readTransaction() { return null; } };
  ident = createKiryat({ store: new Store(), chainReaders: { solana: reader }, dataKey: 'ab'.repeat(32), serviceAuth: { signingKeyPem: pem().priv, issuer: baseUrl } });
  scanKey = pem();
  ident.serviceAuth.createClient({ clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], publicKeyPem: scanKey.pub }, 'operador');
  issuerId = ident.issuers.create({ name: 'Criadora Exemplo', authorizedNetworks: ['solana', 'solana-devnet'] }, 'svc:kiryat-bit').id;
  await startIdent();
});
after(async () => { await stopIdent(); });

describe('Kiryat Scan — registro universal de tokens', () => {
  it('vetores compartilhados: identificador canônico e redes', () => {
    const i = V.identificadores;
    assert.equal(assetIdOf(i.network, i.mintAddress), i.assetId);
    assert.equal(assetIdOf(i.devnet.network, i.mintAddress), i.devnet.assetId);
    assert.equal(KUTR_CLUSTER.solana, i.cluster); assert.equal(KUTR_CLUSTER['solana-devnet'], i.devnet.cluster);
    assert.equal(ASSET_SCHEMA, V.schemaAtivo);
    assert.equal(isKutrNetwork('solana'), true); assert.equal(isKutrNetwork('ethereum'), false);
  });

  it('ativo com identidade registrada: o Scan mostra o registro do Ident e preenche SÓ a indexação', async () => {
    const mint = register('solana'); const { get } = scan();
    const r = await get(`/api/v1/registry/assets/solana/${mint}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const d = r.json.data;
    assert.equal(d.schema, ASSET_SCHEMA); assert.equal(d.assetId, `solana:${mint}`); assert.equal(d.cluster, 'mainnet-beta'); assert.equal(d.mintAddress, mint);
    assert.equal(d.identity.state, 'ok'); assert.equal(d.identity.source, 'kiryat-ident');
    // o que veio do Ident chega intacto, com a indexação dele ainda "não informada"
    assert.equal(d.identity.data.status.indexing.state, 'not_reported');
    assert.equal(isAssetRecord(d.asset, `solana:${mint}`), true);
    // dimensões independentes: registrada ≠ verificada ≠ confirmada ≠ indexada
    assert.equal(d.asset.status.identityRegistration.state, 'registered');
    assert.equal(d.asset.status.identityVerification.state, 'pending_verification');
    assert.equal(d.asset.status.confirmation.state, 'not_reported');
    assert.deepEqual([d.asset.status.indexing.state, d.asset.status.indexing.source, d.asset.status.indexing.mode], ['live', 'kiryat-scan', 'live_rpc']);
    assert.deepEqual(d.indexing.token, { name: 'Moeda Teste', symbol: 'MTS', decimals: 9, standard: 'spl-token' });
    assert.equal(r.json.meta.availability.identity, 'ok');
  });

  it('ativo visto pelo índice local do Scan aparece como "indexed"', async () => {
    const mint = register('solana'); seenByIndex.add(mint); const { get } = scan();
    const d = (await get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.indexing.state, 'indexed'); assert.equal(d.indexing.mode, 'local_index'); assert.deepEqual(d.indexing.localIndex, { firstSeenHeight: '5', lastSeenHeight: '9', blocksSeen: 3 });
    assert.equal(d.asset.status.indexing.state, 'indexed');
  });

  it('token que existe na rede mas NÃO tem identidade registrada: indexado, sem registro', async () => {
    const mint = addr(); scanChain.set(mint, { name: 'Sem Identidade', symbol: 'SEM', decimals: 6 }); const { get } = scan();
    const d = (await get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.indexing.state, 'live'); assert.equal(d.asset, null);
    assert.equal(d.identity.state, 'unavailable'); assert.match(d.identity.reason, /^not_registered/);
  });

  it('identidade registrada para um mint que o Scan não encontra na rede: registro sim, indexação não', async () => {
    const mint = register('solana', { onScan: false }); const { get } = scan();
    const d = (await get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.identity.state, 'ok'); assert.equal(d.indexing.state, 'not_found'); assert.equal(d.asset.status.indexing.state, 'not_found');
    assert.equal(d.asset.status.identityRegistration.state, 'registered');
  });

  it('rede que este Scan não lê (devnet): a identidade aparece, a indexação diz "unsupported_network"', async () => {
    const mint = register('solana-devnet', { onScan: false }); const { get } = scan();
    const d = (await get(`/api/v1/registry/assets/solana-devnet/${mint}`)).json.data;
    assert.equal(d.assetId, `solana-devnet:${mint}`); assert.equal(d.cluster, 'devnet');
    assert.equal(d.identity.state, 'ok'); assert.equal(d.indexing.state, 'unsupported_network'); assert.equal(d.indexing.token, null);
    // o mesmo mint na mainnet é OUTRO ativo, sem identidade
    assert.equal((await get(`/api/v1/registry/assets/solana/${mint}`)).json.data.asset, null);
  });

  it('mint inválido e rede inválida são recusados (400) sem consultar ninguém', async () => {
    const { get } = scan();
    for (const m of ['nao-e-base58-0OIl', '0x52908400098527886E0F7030069857D2E4169EE7', base58Encode(randomBytes(31))]) {
      const r = await get(`/api/v1/registry/assets/solana/${encodeURIComponent(m)}`);
      assert.equal(r.status, 400, m); assert.equal(r.json.error.code, 'invalid_address', m);
    }
    for (const n of ['ethereum', 'solana-mainnet', 'SOLANA']) { const r = await get(`/api/v1/registry/assets/${n}/${addr()}`); assert.equal(r.status, 400, n); assert.equal(r.json.error.code, 'invalid_input', n); }
  });

  it('falha de comunicação com o Ident: o Scan continua respondendo e NÃO inventa status; recupera quando o Ident volta', async () => {
    const mint = register('solana'); const { get } = scan();
    await stopIdent();
    const off = await get(`/api/v1/registry/assets/solana/${mint}`);
    assert.equal(off.status, 200);
    assert.equal(off.json.data.identity.state, 'error'); assert.match(off.json.data.identity.reason, /^ident_unreachable/);
    assert.equal(off.json.data.asset, null, 'sem resposta do Ident não existe registro para mostrar');
    assert.equal(off.json.data.indexing.state, 'live', 'a parte do Scan segue funcionando');
    assert.equal(off.json.meta.availability.identity, 'error');
    await startIdent();
    const on = await get(`/api/v1/registry/assets/solana/${mint}`);
    assert.equal(on.json.data.identity.state, 'ok'); assert.equal(on.json.data.asset.assetId, `solana:${mint}`);
  });

  it('credencial recusada ou resposta fora do contrato viram "error", nunca registro', async () => {
    const mint = register('solana');
    const semCadastro = scan({ clientOver: { signer: identSigner(pem().priv) } });
    const a = (await semCadastro.get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(a.identity.state, 'error'); assert.match(a.identity.reason, /^ident_auth_failed/); assert.equal(a.asset, null);
    const adulterado = scan({ clientOver: { fetchFn: (async (u: string | URL | Request, init?: RequestInit) => { const r = await fetch(u, init); if (!String(u).includes('/registry/')) return r; const j = await r.json() as Record<string, unknown>; return new Response(JSON.stringify({ ...j, assetId: 'solana:outro' }), { status: 200 }); }) as typeof fetch } });
    const b = (await adulterado.get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(b.identity.state, 'error'); assert.match(b.identity.reason, /^ident_contract_violation/); assert.equal(b.asset, null);
  });

  it('sem Ident configurado: identidade "indisponível" (não "não verificada"); sem o módulo: 404', async () => {
    const mint = register('solana');
    const d = (await scan({ withIdent: false }).get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.identity.state, 'unavailable'); assert.match(d.identity.reason, /not configured/); assert.equal(d.asset, null); assert.equal(d.indexing.state, 'live');
    const r = await scan({ withRegistry: false }).get(`/api/v1/registry/assets/solana/${mint}`);
    assert.equal(r.status, 404); assert.equal(r.json.error.code, 'not_configured');
  });

  it('o Scan é somente leitura: a API dele recusa escrita e a credencial dele não registra nada no Ident', async () => {
    const mint = register('solana'); const { get } = scan();
    assert.equal((await get(`/api/v1/registry/assets/solana/${mint}`, 'POST')).status, 405);
    // token de verdade do cliente kiryat-scan, usado contra as rotas de escrita do Ident
    const assertion = await import(`${IDENT_SRC}/src/service-auth.js`).then(({ signJwt }) => { const now = Math.floor(Date.now() / 1000); return import(`${IDENT_SRC}/src/core/crypto.js`).then(({ keyIdOf }) => signJwt({ header: { kid: keyIdOf(scanKey.pub) }, payload: { iss: 'kiryat-scan', sub: 'kiryat-scan', aud: `${baseUrl}/oauth/token`, iat: now, exp: now + 60, jti: randomBytes(12).toString('hex') }, privateKey: scanKey.priv })); });
    const tok = await (await fetch(`${baseUrl}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion }).toString() })).json() as { access_token: string };
    for (const [path, body] of [['/api/v1/service/issuers', { externalRef: 'usr_aaaaaaaaaaaa', name: 'X Y', subjectType: 'natural_person' }], ['/api/v1/service/tokens/issued', V.eventoValido], [`/api/v1/service/tokens/solana/${mint}/verify-contract`, {}]] as const) {
      const r = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(r.status, 403, path); assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'INSUFFICIENT_SCOPE', path);
    }
  });

  it('assinador: só Ed25519; o identificador da chave é o mesmo que o Ident calcula', async () => {
    const { keyIdOf } = await import(`${IDENT_SRC}/src/core/crypto.js`);
    assert.equal(identSigner(scanKey.priv).keyId, keyIdOf(scanKey.pub));
    assert.equal(identSigner(scanKey.priv.replace(/\n/g, '\\n')).keyId, keyIdOf(scanKey.pub), 'aceita \\n literais (variável de ambiente)');
    assert.throws(() => identSigner(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string), /Ed25519/);
  });

  it('configuração: três variáveis juntas ou nenhuma; fora da máquina local só https; sem credencial na URL', async () => {
    const { buildScan } = await import('../scripts/app.ts');
    const base = { KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: 'https' + '://rpc.exemplo.test' }] }]) };
    const full = { ...base, KIRYAT_IDENT_CLIENT_ID: 'kiryat-scan', KIRYAT_IDENT_CLIENT_KEY: scanKey.priv };
    assert.throws(() => buildScan({ ...base, KIRYAT_IDENT_URL: baseUrl }), /juntos, ou nenhum/);
    assert.throws(() => buildScan({ ...full, KIRYAT_IDENT_URL: 'http' + '://ident.exemplo.test' }), /deve usar https/);
    assert.throws(() => buildScan({ ...full, KIRYAT_IDENT_URL: 'https' + '://usuario:senha@ident.exemplo.test' }), /credenciais/);
    assert.throws(() => buildScan({ ...full, KIRYAT_IDENT_URL: 'não é url' }), /URL válida/);
    assert.ok(buildScan({ ...full, KIRYAT_IDENT_URL: 'https' + '://ident.exemplo.test' }).app);
    assert.ok(buildScan({ ...full, KIRYAT_IDENT_URL: baseUrl }).app, 'http local é aceito para desenvolvimento');
    assert.ok(buildScan(base).app, 'sem as variáveis o Scan sobe normalmente');
  });

  it('a rota aparece no OpenAPI', async () => {
    const r = await scan().get('/api/v1/openapi.json');
    assert.ok(r.json.paths['/registry/assets/{network}/{mint}']);
  });
});
