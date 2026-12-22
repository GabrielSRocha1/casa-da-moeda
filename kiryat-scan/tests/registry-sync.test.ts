/**
 * Fase 07 — Kiryat Ident → Kiryat Scan: camada de sincronização de identidade.
 * O Kiryat Ident é o REAL (código de ../kiryat-identity-trust) servindo HTTP numa porta local, com OAuth de verdade.
 * A blockchain é substituída por um leitor de teste (a suíte roda sem rede); o que o Scan "lê" tem o mesmo formato
 * que o adaptador Solana devolve (conta do mint, programa dono, autoridades, metadados).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChainIntelError, FileRegistryStore, IdentReadClient, MemoryRegistryStore, RegistrySync, RegistryView, SCAN_STATUSES, ScanApp, ScanService, VERIFICATION_DISCLAIMER, imageType, isFeedItem, type AssetFileSource, type LocalIndex, type RegistrySyncStore } from '../src/index.ts';
import { base58Encode } from '../src/util/codecs.ts';
import { SOL, stub } from './scan-fixture.ts';
import { identSigner } from '../scripts/ident-signer.ts';
import { allowlistedFiles, parseHosts } from '../scripts/file-source.ts';

const IDENT_SRC = '../../kiryat-identity-trust';
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
const addr = (): string => base58Encode(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const freePort = () => new Promise<number>((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);

interface ChainMint { name: string | null; symbol: string | null; decimals: number; uri: string | null; mintAuthority: string | null; owner: string; kind: 'mint' | 'account' }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ident: any; let server: Server | null = null; let port = 0; let baseUrl = ''; let scanKey: { priv: string; pub: string }; let issuerId = '';
const identChain: Record<string, unknown> = {};        // o que o Ident "vê" na rede
const scanChain = new Map<string, ChainMint>();         // o que o Scan "vê" na rede
const chain = { down: false };
let clock = Date.parse('2026-12-22T12:00:00.000Z');
const now = () => clock;
const tick = (ms = 120_000) => { clock += ms; };

async function startIdent() {
  const { createApp } = await import(`${IDENT_SRC}/src/api/app.js`);
  server = createApp(ident).createServer() as Server;
  await new Promise<void>((r) => server!.listen(port, '127.0.0.1', () => r()));
}
async function stopIdent() { if (!server) return; const s = server; server = null; s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }

/** Registra identidade no Ident (como faria o Bit), com a conferência on-chain do próprio Ident, e publica o mint na rede do Scan. */
async function register(o: { network?: 'solana' | 'solana-devnet'; onScan?: boolean; name?: string; symbol?: string; uri?: string | null; logo?: { uri: string; sha256?: string } | null } = {}): Promise<string> {
  const network = o.network ?? 'solana'; const name = o.name ?? 'Moeda Teste'; const symbol = o.symbol ?? 'MTS';
  const mint = addr();
  identChain[mint] = { standard: 'SPL Token', decimals: 9, name, symbol, totalSupplyRaw: '1000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: 10 } };
  ident.tokens.register({ network, address: mint, name, symbol, decimals: 9, totalSupplyRaw: '1000', issuerId, provenance: { platform: 'kiryat-bit', creatorWallet: addr() }, ...(o.logo ? { logo: o.logo } : {}) }, 'svc:kiryat-bit');
  await ident.tokens.verifyContract(`${network}:${mint}`, 'svc:kiryat-bit');
  if (o.onScan !== false) scanChain.set(mint, { name, symbol, decimals: 9, uri: o.uri ?? null, mintAuthority: null, owner: SPL, kind: 'mint' });
  return mint;
}
/** Atalho de teste para a DECISÃO do operador do Ident (verificar emissor e token); no Ident real isso passa pelo painel. */
function operatorVerifies(mint: string) {
  const i = ident.store.get('issuers', issuerId); i.verification.status = 'technically_verified'; ident.store.put('issuers', issuerId, i);
  const t = ident.store.get('tokens', `solana:${mint}`); t.status = 'verified'; ident.store.put('tokens', `solana:${mint}`, t);
}
function operatorUnverifiesIssuer() { const i = ident.store.get('issuers', issuerId); i.verification.status = 'unverified'; ident.store.put('issuers', issuerId, i); }

function world(o: { store?: RegistrySyncStore; files?: AssetFileSource; identClient?: IdentReadClient } = {}) {
  const s = stub();
  const backend = {
    ...s.backend,
    async getToken(n: string, id: string) {
      if (chain.down) throw new ChainIntelError('upstream_unavailable', 'rpc down', { retriable: true });
      const t = n === SOL ? scanChain.get(id) : undefined;
      if (!t) throw new ChainIntelError('not_found', 'mint not found');
      if (t.kind !== 'mint') throw new ChainIntelError('invalid_input', `${id} is not an SPL token mint`);
      return { network: n, id, standard: 'spl-token', symbol: t.symbol, name: t.name, decimals: t.decimals, totalSupply: { raw: '1000', decimals: t.decimals, value: '0.000001' },
        native: { context: { slot: 4242 }, value: { owner: t.owner, data: { parsed: { type: 'mint', info: { mintAuthority: t.mintAuthority, freezeAuthority: null, decimals: t.decimals } } } }, ...(t.uri ? { metadata: { source: 'metaplex-token-metadata', uri: t.uri } } : {}) } };
    },
  };
  const service = new ScanService({ backend, localIndexes: {} as Record<string, LocalIndex>, cache: { fastMs: 0, slowMs: 0 } });
  const identClient = o.identClient ?? new IdentReadClient({ baseUrl, clientId: 'kiryat-scan', signer: identSigner(scanKey.priv), timeoutMs: 3000 });
  const sync = new RegistrySync({ ident: identClient, backend, now, ...(o.store ? { store: o.store } : {}), ...(o.files ? { files: o.files } : {}) });
  const registry = new RegistryView({ service, backend, ident: identClient, sync, syncMaxAgeMs: 60_000, now });
  const app = new ScanApp({ service, registry });
  const get = async (url: string) => { const r = await app.handle({ method: 'GET', url, headers: {}, ip: '1.1.1.1' }); return { status: r.status, body: r.body, json: r.body.startsWith('{') ? JSON.parse(r.body) : null }; };
  const raw = (url: string, headers: Record<string, string> = {}) => app.handle({ method: 'GET', url, headers, ip: '1.1.1.1' });
  return { sync, get, raw, registry };
}
/** Fonte de arquivos de teste: um "host" em memória. */
function memFiles(files: Record<string, Uint8Array | string>, calls: string[] = []): AssetFileSource {
  return { async fetch(uri, { maxBytes }) { calls.push(uri); const f = files[uri]; if (f === undefined) return null; const bytes = typeof f === 'string' ? new TextEncoder().encode(f) : f; return bytes.length > maxBytes ? null : { bytes }; } };
}

before(async () => {
  const { createKiryat } = await import(`${IDENT_SRC}/src/index.js`);
  const { Store } = await import(`${IDENT_SRC}/src/core/store.js`);
  port = await freePort(); baseUrl = `http://127.0.0.1:${port}`;
  const reader = { family: 'solana', async readToken({ address }: { address: string }) { const t = identChain[address]; if (!t) throw Object.assign(new Error('mint não encontrado'), { code: 'MINT_NOT_FOUND' }); return t; }, async readAccountRaw() { return null; }, async readTransaction() { return null; } };
  ident = createKiryat({ store: new Store(), chainReaders: { solana: reader }, dataKey: 'ab'.repeat(32), serviceAuth: { signingKeyPem: pem().priv, issuer: baseUrl } });
  scanKey = pem();
  ident.serviceAuth.createClient({ clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], publicKeyPem: scanKey.pub }, 'operador');
  issuerId = ident.issuers.create({ name: 'Emissora Exemplo', authorizedNetworks: ['solana', 'solana-devnet'] }, 'svc:kiryat-bit').id;
  await startIdent();
});
after(async () => { await stopIdent(); });

describe('Fase 07 — o Scan identifica os tokens registrados no Kiryat Ident', () => {
  it('token registrado aparece no Scan: conferido na rede, com emissor, status e origens separadas', async () => {
    const mint = await register({ name: 'Moeda Sete', symbol: 'MST', uri: 'https://arquivos.exemplo.test/mst.json' });
    const w = world();
    const run = await w.sync.syncOnce();
    assert.equal(run.ok, true); assert.equal(run.error, null); assert.deepEqual(run.rejected, []); assert.ok(run.synced >= 1);

    const list = await w.get('/api/v1/registry/identified?status=IDENTIFIED');
    assert.equal(list.status, 200, list.body);
    const item = list.json.data.items.find((x: { mintAddress: string }) => x.mintAddress === mint);
    assert.deepEqual({ status: item.status, name: item.name, symbol: item.symbol, validation: item.validation, issuer: item.issuer }, { status: 'IDENTIFIED', name: { value: 'Moeda Sete', origin: 'onchain' }, symbol: { value: 'MST', origin: 'onchain' }, validation: 'valid', issuer: { name: 'Emissora Exemplo', verification: 'unverified' } });
    assert.equal(list.json.data.disclaimer, VERIFICATION_DISCLAIMER);
    assert.deepEqual(Object.keys(list.json.data.statuses).sort(), [...SCAN_STATUSES].sort());

    const one = await w.get(`/api/v1/registry/assets/solana/${mint}`);
    assert.equal(one.status, 200, one.body);
    const d = one.json.data; const a = d.identified;
    assert.equal(d.status, 'IDENTIFIED'); assert.match(d.statusMeaning, /NOT been verified/); assert.deepEqual(a.reasons, ['identity_not_verified']);
    // a rede, lida pelo Scan
    assert.deepEqual({ source: a.onchain.source, tokenProgram: a.onchain.tokenProgram, standard: a.onchain.standard, name: a.onchain.name, symbol: a.onchain.symbol, decimals: a.onchain.decimals, metadataUri: a.onchain.metadataUri, slot: a.onchain.slot }, { source: 'onchain', tokenProgram: SPL, standard: 'spl-token', name: 'Moeda Sete', symbol: 'MST', decimals: 9, metadataUri: 'https://arquivos.exemplo.test/mst.json', slot: '4242' });
    // o registro de identidade, em campo próprio
    assert.equal(a.identity.source, 'kiryat-ident'); assert.equal(a.identity.verification, 'pending_verification'); assert.equal(a.identity.issuer.id, issuerId); assert.equal(a.identity.listed, true); assert.match(a.identity.revision, /^[0-9a-f]{64}$/);
    assert.equal(a.validation.state, 'valid'); assert.deepEqual(a.validation.problems, []);
    assert.deepEqual(a.comparison.map((c: { field: string; match: boolean }) => [c.field, c.match]), [['decimals', true], ['name', true], ['symbol', true], ['tokenProgram', true]]);
    // endereços associados, cada um com a origem
    assert.ok(a.related.some((r: { role: string; origin: string; address: string }) => r.role === 'tokenProgram' && r.origin === 'onchain' && r.address === SPL));
    assert.ok(a.related.some((r: { role: string; origin: string }) => r.role === 'creator' && r.origin === 'kiryat-ident'));
    // sem fonte de arquivos configurada, nenhum logo é inventado
    assert.deepEqual({ state: a.logo.state, reason: a.logo.reason }, { state: 'unavailable', reason: 'file_source_not_configured' });
    assert.deepEqual(a.history.map((h: { origin: string; field: string; to: string }) => [h.origin, h.field, h.to]), [['kiryat-scan', 'status', 'IDENTIFIED']]);
    // a interface existe e é servida pelo próprio Scan
    const js = await w.get('/registry.js'); assert.equal(js.status, 200); assert.match(js.body, /Verificado pela Kiryat/); assert.match(js.body, /Não é certificação/);
    assert.match((await w.get('/')).body, /<script src="\/registry\.js"><\/script>/);
  });

  it('token registrado depois da última sincronização aparece ao abrir a página dele (atualização sob demanda)', async () => {
    const w = world(); await w.sync.syncOnce();
    const mint = await register({ name: 'Moeda Nova', symbol: 'MNV' });
    assert.equal(w.sync.get(`solana:${mint}`), null);
    const d = (await w.get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.status, 'IDENTIFIED'); assert.equal(d.identified.onchain.name, 'Moeda Nova');
  });

  it('mint inválido é rejeitado: inexistente na rede, conta que não é token, item fora do contrato e endereço malformado', async () => {
    const fantasma = await register({ onScan: false, name: 'Fantasma', symbol: 'FNT' });
    const naoToken = await register({ name: 'Conta Comum', symbol: 'CNT' }); scanChain.get(naoToken)!.kind = 'account';
    const w = world(); await w.sync.syncOnce();
    const f = w.sync.get(`solana:${fantasma}`)!; const n = w.sync.get(`solana:${naoToken}`)!;
    assert.deepEqual([f.status, f.reasons, f.validation.state, f.onchain], ['UNVERIFIED', ['onchain_not_found'], 'not_found', null]);
    assert.deepEqual([n.status, n.reasons, n.validation.state, n.onchain], ['UNVERIFIED', ['onchain_not_a_token'], 'not_a_token', null]);
    const identified = (await w.get('/api/v1/registry/identified?status=IDENTIFIED&limit=50')).json.data.items.map((x: { mintAddress: string }) => x.mintAddress);
    assert.ok(!identified.includes(fantasma) && !identified.includes(naoToken));
    // sem leitura da rede, o nome exibido vem do Ident e é rotulado como tal — nunca como dado on-chain
    const s = (await w.get('/api/v1/registry/identified?status=UNVERIFIED&limit=50')).json.data.items.find((x: { mintAddress: string }) => x.mintAddress === fantasma);
    assert.deepEqual(s.name, { value: 'Fantasma', origin: 'kiryat-ident' });

    // itens fora do contrato: nada é guardado, cada um com o motivo
    const good = (await new IdentReadClient({ baseUrl, clientId: 'kiryat-scan', signer: identSigner(scanKey.priv) }).listAssets(null)).items[0] as Record<string, any>;
    const clone = (fn: (x: any) => void) => { const c = JSON.parse(JSON.stringify(good)); fn(c); return c; };
    const outro = addr();
    const bad = [
      { qualquer: 'coisa' }, null, 'texto',
      clone((c) => { c.revision = 'x'; }),
      clone((c) => { c.asset.schema = 'outro/1'; }),
      clone((c) => { delete c.asset.status.identityVerification; }),
      clone((c) => { c.asset.mintAddress = 'nao-e-base58!'; c.asset.assetId = c.assetId = 'solana:nao-e-base58!'; }),
      clone((c) => { c.asset.mintAddress = outro; }),                                   // assetId aponta para outro mint
      clone((c) => { c.asset.network = 'ethereum'; c.asset.assetId = c.assetId = `ethereum:${c.asset.mintAddress}`; }),
      clone((c) => { c.identity.logo = { uri: 42 }; }),
    ];
    assert.ok(isFeedItem(good)); for (const b of bad.slice(0, 6)) assert.equal(isFeedItem(b), false);
    const fake = { async listAssets() { return { items: [...bad, good], nextCursor: null, total: bad.length + 1 }; }, async getIdentity() { return null; } } as unknown as IdentReadClient;
    const w2 = world({ identClient: fake }); const run = await w2.sync.syncOnce();
    assert.equal(run.ok, true); assert.equal(run.listed, bad.length + 1); assert.equal(run.synced, 1); assert.equal(run.rejected.length, bad.length);
    assert.deepEqual([...new Set(run.rejected.map((r) => r.reason))].sort(), ['asset_id_does_not_match_mint', 'invalid_mint_address', 'outside_registry_contract', 'unknown_network']);
    assert.equal(w2.sync.list().length, 1);
    // endereço malformado na API
    assert.equal((await w.get('/api/v1/registry/assets/solana/nao-e-um-mint')).status, 400);
    assert.equal((await w.get('/api/v1/registry/identified?status=INVENTADO')).status, 400);
    assert.equal((await w.get(`/api/v1/registry/assets/solana/${addr()}/history`)).status, 404);
  });

  it('dados do Ident nunca substituem os da rede: divergência vira UNVERIFIED, com os dois valores lado a lado', async () => {
    const mint = await register({ name: 'Nome No Registro', symbol: 'REG' });
    Object.assign(scanChain.get(mint)!, { name: 'Nome Na Rede', symbol: 'RED' });
    const w = world(); await w.sync.syncOnce();
    const a = w.sync.get(`solana:${mint}`)!;
    assert.equal(a.status, 'UNVERIFIED'); assert.deepEqual(a.reasons, ['onchain_mismatch']); assert.equal(a.validation.state, 'mismatch');
    assert.equal(a.onchain!.name, 'Nome Na Rede'); assert.equal(a.identity.name, 'Nome No Registro');
    assert.deepEqual(a.comparison.find((c) => c.field === 'name'), { field: 'name', onchain: 'Nome Na Rede', ident: 'Nome No Registro', match: false });
    const s = (await w.get('/api/v1/registry/identified?status=UNVERIFIED&limit=50')).json.data.items.find((x: { mintAddress: string }) => x.mintAddress === mint);
    assert.deepEqual([s.name, s.symbol], [{ value: 'Nome Na Rede', origin: 'onchain' }, { value: 'RED', origin: 'onchain' }]);
    // decimais diferentes também não passam
    const m2 = await register({ name: 'Decimais', symbol: 'DEC' }); scanChain.get(m2)!.decimals = 6;
    await w.sync.syncOnce(); assert.equal(w.sync.get(`solana:${m2}`)!.status, 'UNVERIFIED');
  });

  it('alterações de metadata são detectadas e ficam no histórico, com a origem de cada mudança', async () => {
    const uri = 'https://arquivos.exemplo.test/alt.json';
    const mint = await register({ name: 'Moeda Alterável', symbol: 'ALT', uri });
    const files: Record<string, Uint8Array | string> = { [uri]: JSON.stringify({ name: 'Moeda Alterável', image: 'https://arquivos.exemplo.test/alt.png' }), 'https://arquivos.exemplo.test/alt.png': PNG };
    const w = world({ files: memFiles(files) }); await w.sync.syncOnce();
    const key = `solana:${mint}`;
    const a0 = w.sync.get(key)!;
    assert.equal(a0.status, 'IDENTIFIED'); assert.equal(a0.metadataContentSha256, sha(files[uri] as string));
    assert.deepEqual({ state: a0.logo.state, origin: (a0.logo as { origin: string }).origin, sha256: (a0.logo as { sha256: string }).sha256 }, { state: 'ok', origin: 'onchain-metadata', sha256: sha(PNG) });
    // a imagem é servida pelo próprio Scan (bytes já validados), nunca por endereço externo
    const lp = (a0.logo as { path: string }).path; assert.match(lp, new RegExp(`^/api/v1/registry/assets/solana/${mint}/logo\\?v=[0-9a-f]{16}$`));
    const img = await w.raw(lp);
    assert.equal(img.status, 200); assert.equal(img.headers['content-type'], 'image/png'); assert.equal(img.headers['x-content-type-options'], 'nosniff'); assert.deepEqual([...img.bytes!], [...PNG]);
    assert.equal((await w.raw(lp, { 'if-none-match': img.headers.etag! })).status, 304);
    assert.equal((await w.get('/api/v1/registry/identified?limit=50')).json.data.items.find((x: { mintAddress: string }) => x.mintAddress === mint).logo, lp);
    assert.ok(!JSON.stringify((await w.get(`/api/v1/registry/assets/solana/${mint}`)).json).includes('base64'));

    // 1) o CONTEÚDO do JSON muda sem o endereço mudar
    tick(); files[uri] = JSON.stringify({ name: 'Moeda Alterável', image: 'https://arquivos.exemplo.test/alt.png', description: 'texto novo' });
    await w.sync.syncOnce();
    // 2) o endereço dos metadados e a autoridade de emissão mudam na rede
    tick(); Object.assign(scanChain.get(mint)!, { uri: 'https://arquivos.exemplo.test/alt-v2.json', mintAuthority: 'So11111111111111111111111111111111111111112' });
    await w.sync.syncOnce();
    assert.equal(w.sync.get(key)!.status, 'IDENTIFIED'); // nome/símbolo/decimais seguem conferindo
    // 3) o NOME muda na rede: o registro de identidade passa a divergir
    tick(); scanChain.get(mint)!.name = 'Moeda Renomeada';
    await w.sync.syncOnce();
    const a = w.sync.get(key)!;
    assert.equal(a.status, 'UNVERIFIED'); assert.deepEqual(a.reasons, ['onchain_mismatch']);
    const h = (await w.get(`/api/v1/registry/assets/solana/${mint}/history`)).json.data.history.map((e: { origin: string; field: string; from: unknown; to: unknown }) => [e.origin, e.field, e.from, e.to]);
    assert.deepEqual(h, [
      ['kiryat-scan', 'status', 'IDENTIFIED', 'UNVERIFIED'],
      ['kiryat-scan', 'validation', 'valid', 'mismatch'],
      ['onchain', 'name', 'Moeda Alterável', 'Moeda Renomeada'],
      ['onchain', 'mintAuthority', null, 'So11111111111111111111111111111111111111112'],
      ['onchain', 'metadataUri', uri, 'https://arquivos.exemplo.test/alt-v2.json'],
      ['onchain', 'metadataContent', a0.metadataContentSha256, sha(files[uri] as string)],
      ['kiryat-scan', 'status', null, 'IDENTIFIED'],
    ]);
    // sincronizar de novo sem mudança não cria histórico
    const before = a.history.length; tick(); await w.sync.syncOnce(); assert.equal(w.sync.get(key)!.history.length, before);
  });

  it('logo só é exibido depois de validado: tipo real, tamanho, hash declarado e host permitido', async () => {
    const png2 = Uint8Array.from([...PNG, 9, 9]);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const files = { 'https://a.exemplo.test/ok.png': PNG, 'https://a.exemplo.test/x.svg': svg, 'https://a.exemplo.test/grande.png': new Uint8Array(600_000).fill(1).map((v, i) => (i < 4 ? [0x89, 0x50, 0x4e, 0x47][i]! : v)), 'https://a.exemplo.test/outro.png': png2 };
    const ok = await register({ symbol: 'LG1', logo: { uri: 'https://a.exemplo.test/ok.png', sha256: sha(PNG) } });
    const hashErrado = await register({ symbol: 'LG2', logo: { uri: 'https://a.exemplo.test/outro.png', sha256: sha(PNG) } });
    const naoImagem = await register({ symbol: 'LG3', logo: { uri: 'https://a.exemplo.test/x.svg' } });
    const grande = await register({ symbol: 'LG4', logo: { uri: 'https://a.exemplo.test/grande.png' } });
    const foraDaLista = await register({ symbol: 'LG5', logo: { uri: 'https://naopermitido.exemplo.test/l.png' } });
    const w = world({ files: memFiles(files) }); await w.sync.syncOnce();
    const logo = (m: string) => w.sync.get(`solana:${m}`)!.logo as { state: string; reason?: string; origin?: string };
    assert.deepEqual([logo(ok).state, logo(ok).origin], ['ok', 'kiryat-ident']);
    assert.deepEqual([logo(hashErrado).state, logo(hashErrado).reason], ['unavailable', 'logo_hash_mismatch']);
    assert.deepEqual([logo(naoImagem).state, logo(naoImagem).reason], ['unavailable', 'not_an_accepted_image']);
    assert.deepEqual([logo(grande).state, logo(grande).reason], ['unavailable', 'host_not_allowed_or_unreachable']);
    assert.deepEqual([logo(foraDaLista).state, logo(foraDaLista).reason], ['unavailable', 'host_not_allowed_or_unreachable']);
    assert.equal(w.sync.get(`solana:${naoImagem}`)!.status, 'IDENTIFIED'); // logo ruim não derruba a identidade
    assert.equal((await w.raw(`/api/v1/registry/assets/solana/${naoImagem}/logo`)).status, 404); // imagem recusada nunca é servida
    assert.equal((await w.raw('/api/v1/registry/assets/solana/nao-e-mint/logo')).status, 400);
    assert.equal(imageType(new TextEncoder().encode(svg)), null); assert.equal(imageType(PNG), 'image/png');

    // a borda de configuração: só https, só hosts listados, sem redirecionar, com limite de tamanho
    assert.deepEqual(parseHosts(' Arquivos.Exemplo.test , cdn.exemplo.test '), ['arquivos.exemplo.test', 'cdn.exemplo.test']);
    for (const bad of ['https://x.test', 'x.test/caminho', '10.0.0.1', 'localhost', 'x.test:8443']) assert.throws(() => parseHosts(bad));
    const calls: { url: string; redirect: unknown }[] = [];
    const src = allowlistedFiles(['arquivos.exemplo.test'], { fetchFn: (async (u: URL, init: RequestInit) => { calls.push({ url: String(u), redirect: init.redirect }); return new Response(new Uint8Array(100).fill(7)); }) as unknown as typeof fetch });
    for (const u of ['http://arquivos.exemplo.test/a.png', 'https://outro.exemplo.test/a.png', 'https://u:p@arquivos.exemplo.test/a.png', 'https://arquivos.exemplo.test:8443/a.png', 'https://127.0.0.1/a.png', 'file:///etc/passwd', 'nao-e-url']) assert.equal(await src.fetch(u, { maxBytes: 1000 }), null, u);
    assert.equal(calls.length, 0); // nenhuma requisição saiu para endereço não permitido
    assert.equal((await src.fetch('https://arquivos.exemplo.test/a.png', { maxBytes: 1000 }))!.bytes.length, 100);
    assert.equal(await src.fetch('https://arquivos.exemplo.test/a.png', { maxBytes: 50 }), null);
    assert.deepEqual(calls.map((c) => c.redirect), ['error', 'error']);
  });

  it('VERIFIED_BY_KIRYAT e SUSPENDED vêm do Ident; verificado nunca é apresentado como certificação de terceiros', async () => {
    const mint = await register({ name: 'Moeda Verificada', symbol: 'VRF' });
    const w = world(); await w.sync.syncOnce();
    const key = `solana:${mint}`;
    assert.equal(w.sync.get(key)!.status, 'IDENTIFIED');
    tick(); operatorVerifies(mint); await w.sync.syncOnce();
    assert.equal(w.sync.get(key)!.status, 'VERIFIED_BY_KIRYAT'); assert.deepEqual(w.sync.get(key)!.reasons, []);
    const d = (await w.get(`/api/v1/registry/assets/solana/${mint}`)).json.data;
    assert.equal(d.status, 'VERIFIED_BY_KIRYAT'); assert.match(d.disclaimer, /not a certification, audit, endorsement or guarantee by any third party/);
    assert.match(d.statusMeaning, /verified by Kiryat Ident/);
    // verificado no Ident, mas o mint deixa de conferir na rede → o Scan NÃO mostra como verificado
    tick(); scanChain.get(mint)!.decimals = 2; await w.sync.syncOnce();
    assert.equal(w.sync.get(key)!.status, 'UNVERIFIED');
    tick(); scanChain.get(mint)!.decimals = 9; await w.sync.syncOnce();
    assert.equal(w.sync.get(key)!.status, 'VERIFIED_BY_KIRYAT');
    // suspenso no Ident
    tick(); ident.tokens.suspend(key, 'Suspeita em análise', 'operador'); await w.sync.syncOnce();
    const s = w.sync.get(key)!;
    assert.equal(s.status, 'SUSPENDED'); assert.deepEqual(s.reasons, ['identity_suspended']); assert.equal(s.identity.statusReason, 'Suspeita em análise');
    assert.deepEqual(s.history.filter((h) => h.field === 'status').map((h) => h.to), ['IDENTIFIED', 'VERIFIED_BY_KIRYAT', 'UNVERIFIED', 'VERIFIED_BY_KIRYAT', 'SUSPENDED']);
    assert.ok(s.history.some((h) => h.origin === 'kiryat-ident' && h.field === 'verification' && h.to === 'suspended'));
    const counts = (await w.get('/api/v1/registry/sync')).json.data.counts; assert.equal(counts.SUSPENDED, 1);
    operatorUnverifiesIssuer();
  });

  it('INDEXED: ativo que o Scan lê na rede, sem identidade registrada; mint inexistente não recebe status', async () => {
    const semIdentidade = addr(); scanChain.set(semIdentidade, { name: 'Sem Registro', symbol: 'SRG', decimals: 6, uri: null, mintAuthority: null, owner: SPL, kind: 'mint' });
    const w = world(); await w.sync.syncOnce();
    const d = (await w.get(`/api/v1/registry/assets/solana/${semIdentidade}`)).json.data;
    assert.deepEqual([d.status, d.identified, d.asset], ['INDEXED', null, null]); assert.match(d.statusMeaning, /No identity is registered/);
    // visitas repetidas a um ativo sem identidade não viram uma consulta ao Ident por visita
    let asked = 0; const real = new IdentReadClient({ baseUrl, clientId: 'kiryat-scan', signer: identSigner(scanKey.priv), timeoutMs: 3000 });
    const counting = { listAssets: (c: string | null) => real.listAssets(c), getAsset: (n: 'solana', m: string) => real.getAsset(n, m), getIdentity: (n: 'solana', m: string) => { asked++; return real.getIdentity(n, m); } } as unknown as IdentReadClient;
    const wc = world({ identClient: counting });
    for (let i = 0; i < 4; i++) assert.equal((await wc.get(`/api/v1/registry/assets/solana/${semIdentidade}`)).json.data.status, 'INDEXED');
    assert.equal(asked, 1);
    const nada = (await w.get(`/api/v1/registry/assets/solana/${addr()}`)).json.data;
    assert.deepEqual([nada.status, nada.statusMeaning, nada.identified], [null, null, null]);
    // rede que este Scan não lê: identidade existe, mas não há como validar → UNVERIFIED, nunca IDENTIFIED
    const dev = await register({ network: 'solana-devnet', onScan: false, name: 'Só Devnet', symbol: 'DEV' });
    await w.sync.syncOnce();
    assert.deepEqual([w.sync.get(`solana-devnet:${dev}`)!.status, w.sync.get(`solana-devnet:${dev}`)!.reasons], ['UNVERIFIED', ['onchain_unsupported_network']]);
  });

  it('recupera os dados após falhas: Ident fora do ar, rede fora do ar e reinício do processo', async () => {
    const mint = await register({ name: 'Moeda Resiliente', symbol: 'RSL' });
    const dir = mkdtempSync(join(tmpdir(), 'kiryat-sync-')); const file = join(dir, 'registry', 'identified.json');
    try {
      const w = world({ store: new FileRegistryStore(file) }); await w.sync.syncOnce();
      const key = `solana:${mint}`; const total = w.sync.list().length;
      assert.equal(w.sync.get(key)!.status, 'IDENTIFIED'); assert.equal(w.sync.source.state, 'ok');

      // 1) Ident fora do ar: nada é apagado nem rebaixado; a fonte fica marcada como antiga
      tick(); await stopIdent();
      const fail = await w.sync.syncOnce();
      assert.equal(fail.ok, false); assert.equal(fail.error, 'ident_unreachable');
      assert.equal(w.sync.list().length, total); assert.equal(w.sync.get(key)!.status, 'IDENTIFIED');
      assert.deepEqual([w.sync.source.state, w.sync.source.lastError], ['stale', 'ident_unreachable']); assert.ok(w.sync.source.lastOkAt);
      const listed = await w.get('/api/v1/registry/identified?limit=50');
      assert.equal(listed.status, 200); assert.equal(listed.json.data.sync.source.state, 'stale'); assert.ok(listed.json.data.items.some((x: { mintAddress: string }) => x.mintAddress === mint));
      assert.equal((await w.get(`/api/v1/registry/assets/solana/${mint}`)).json.data.status, 'IDENTIFIED'); // página do token segue com o último estado
      await startIdent(); tick();
      assert.equal((await w.sync.syncOnce()).ok, true); assert.equal(w.sync.source.state, 'ok');

      // 2) rede fora do ar: o status conferido é mantido, marcado como leitura anterior; falha não vira "mudança"
      tick(); chain.down = true; const hist = w.sync.get(key)!.history.length;
      await w.sync.syncOnce();
      const stale = w.sync.get(key)!;
      assert.deepEqual([stale.status, stale.onchainStale, stale.validation.state, stale.onchain!.name], ['IDENTIFIED', true, 'unavailable', 'Moeda Resiliente']);
      assert.ok(stale.reasons.includes('onchain_validation_stale')); assert.equal(stale.history.length, hist);
      // token NOVO registrado enquanto a rede está fora: não vira IDENTIFIED sem conferência
      const novo = await register({ name: 'Chegou Na Falha', symbol: 'CNF' }); tick(); await w.sync.syncOnce();
      assert.deepEqual([w.sync.get(`solana:${novo}`)!.status, w.sync.get(`solana:${novo}`)!.reasons], ['UNVERIFIED', ['onchain_validation_pending']]);
      chain.down = false; tick(); await w.sync.syncOnce();
      assert.deepEqual([w.sync.get(key)!.onchainStale, w.sync.get(key)!.reasons, w.sync.get(`solana:${novo}`)!.status], [false, ['identity_not_verified'], 'IDENTIFIED']);

      // 3) reinício: outro processo com o mesmo arquivo começa do que já foi conferido
      const w2 = world({ store: new FileRegistryStore(file) });
      assert.equal(w2.sync.list().length, w.sync.list().length); assert.equal(w2.sync.get(key)!.status, 'IDENTIFIED'); assert.deepEqual(w2.sync.get(key)!.history, w.sync.get(key)!.history);
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 1);
      // arquivo corrompido é ignorado (recomeça do zero), nunca interpretado pela metade
      writeFileSync(file, '{"version":1,"assets":');
      const w3 = world({ store: new FileRegistryStore(file) }); assert.equal(w3.sync.list().length, 0);
      await w3.sync.syncOnce(); assert.equal(w3.sync.get(key)!.status, 'IDENTIFIED');
    } finally { chain.down = false; if (!server) await startIdent(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('credencial revogada no Ident: o Scan para de sincronizar, mantém o que tinha e não expõe a falha como "não verificado"', async () => {
    const w = world(); await w.sync.syncOnce(); const total = w.sync.list().length;
    const outra = pem();
    const bad = world({ store: new MemoryRegistryStore(), identClient: new IdentReadClient({ baseUrl, clientId: 'kiryat-scan', signer: identSigner(outra.priv), timeoutMs: 3000 }) });
    const run = await bad.sync.syncOnce();
    assert.equal(run.ok, false); assert.equal(run.error, 'ident_auth_failed'); assert.equal(bad.sync.list().length, 0); assert.equal(bad.sync.source.state, 'stale');
    assert.equal(w.sync.list().length, total);
  });

  it('a tela (registry.js) monta o cartão de identidade e a lista sem executar texto vindo de fora', async () => {
    const hostil = '<img src=x onerror=alert(1)>';
    const mint = await register({ name: hostil, symbol: 'XSS', uri: 'https://arquivos.exemplo.test/x.json' });
    const files = { 'https://arquivos.exemplo.test/x.json': JSON.stringify({ image: 'https://arquivos.exemplo.test/x.png' }), 'https://arquivos.exemplo.test/x.png': PNG };
    const w = world({ files: memFiles(files) }); await w.sync.syncOnce();
    const src = readFileSync(new URL('../src/scan/ui/registry.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    // DOM mínimo: o mesmo contrato do `h` da interface (atributos + filhos como TEXTO)
    interface N { tag: string; attrs: Record<string, unknown>; kids: unknown[]; append: (...k: unknown[]) => void; textContent: string }
    const text = (n: unknown): string => (n === null || n === undefined || n === false ? '' : typeof n === 'object' ? (Array.isArray(n) ? n.map(text).join('') : (n as N).kids.map(text).join('')) : String(n));
    const h = (tag: string, attrs: Record<string, unknown>, ...kids: unknown[]): N => { const n: N = { tag, attrs: attrs ?? {}, kids: kids.flat(Infinity as 1), append: (...k) => { n.kids.push(...k.flat(Infinity as 1)); }, get textContent() { return text(n); } }; return n; };
    const all = (n: unknown, out: N[] = []): N[] => { if (n && typeof n === 'object' && !Array.isArray(n)) { out.push(n as N); for (const k of (n as N).kids) all(k, out); } return out; };
    const ui = { h, enc: encodeURIComponent, NA: () => h('span', {}, '—'), when: (s: string) => h('span', {}, s), short: (s: string) => s.slice(0, 6), pill: (tx: string, c: string) => h('span', { class: 'pill ' + c }, tx), mono: (s: string, href: string) => h('a', { href }, s),
      kv: (rows: [string, unknown][]) => h('div', {}, rows.map(([k, v]) => [k, v])), table: (cols: { l: string; r: (x: unknown) => unknown }[], rows: unknown[], empty: string) => h('table', {}, rows.length ? rows.map((r) => cols.map((c) => c.r(r))) : empty),
      api: async (p: string, q: Record<string, string | number>) => { const r = await w.get('/api/v1' + p + (Object.keys(q).length ? '?' + new URLSearchParams(q as Record<string, string>) : '')); if (r.status !== 200) throw Object.assign(new Error('x'), { code: r.json?.error?.code }); return r.json.data; } };
    const win: { KIRYAT_PAGES?: Record<string, (...a: unknown[]) => Promise<N | null>> } = {};
    new (Function as unknown as new (...a: string[]) => (w: unknown) => void)('window', src)(win);
    const card = (await win.KIRYAT_PAGES!.identityCard!(ui, null, 'solana', mint))!;
    const tx = card.textContent;
    for (const s of ['Identidade Kiryat', 'Identificado', 'ainda NÃO foi verificada', 'Emissora Exemplo', 'Na rede', 'Kiryat Ident', 'Programa do token', 'Histórico de alterações', 'Não é certificação, auditoria, endosso ou garantia de terceiros']) assert.ok(tx.includes(s), s);
    assert.ok(tx.includes(hostil)); // o nome hostil aparece como TEXTO…
    const nodes = all(card);
    assert.ok(!nodes.some((n) => n.tag === 'script' || Object.keys(n.attrs).some((k) => /^on/i.test(k) && typeof n.attrs[k] === 'string'))); // …e nunca vira elemento/atributo
    const imgs = nodes.filter((n) => n.tag === 'img'); assert.equal(imgs.length, 1); assert.match(String(imgs[0]!.attrs.src), new RegExp(`^/api/v1/registry/assets/solana/${mint}/logo\\?v=[0-9a-f]{16}$`));
    // endereço externo nunca vira <img>: logo fora do formato do próprio Scan cai no marcador vazio
    const semLogo = await register({ name: 'Sem Logo', symbol: 'SLG' }); await w.sync.syncOnce();
    assert.equal(all((await win.KIRYAT_PAGES!.identityCard!(ui, null, 'solana', semLogo))!).filter((n) => n.tag === 'img').length, 0);
    // lista
    const page = (await win.KIRYAT_PAGES!.identified!(ui, null, new URLSearchParams()))!;
    for (const s of ['Tokens identificados', 'XSS', 'Verificado pela Kiryat (', 'Suspenso (', 'Última sincronização']) assert.ok(page.textContent.includes(s), s);
    // ativo sem identidade: cartão curto com INDEXED; mint inexistente: sem cartão (a página do token segue normal)
    const livre = addr(); scanChain.set(livre, { name: 'Livre', symbol: 'LVR', decimals: 6, uri: null, mintAuthority: null, owner: SPL, kind: 'mint' });
    assert.ok((await win.KIRYAT_PAGES!.identityCard!(ui, null, 'solana', livre))!.textContent.includes('Indexado'));
    assert.equal(await win.KIRYAT_PAGES!.identityCard!(ui, null, 'solana', addr()), null);
  });

  it('a sincronização é só leitura: no Ident, nada muda depois de sincronizar', async () => {
    const dump = () => JSON.stringify([ident.store.list('tokens'), ident.store.list('issuers')]);
    const before = dump(); const w = world(); await w.sync.syncOnce(); await w.sync.syncOnce();
    assert.equal(dump(), before);
  });
});
