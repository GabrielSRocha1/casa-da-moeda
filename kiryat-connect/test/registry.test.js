import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addressToBytes, createProgramAddress, decodeBase58, encodeBase58, findProgramAddress, isAddress, isOnCurve } from '../src/solana/keys.js';
import { units } from '../src/solana/layouts.js';
import { discover } from '../src/registry/discovery.js';
import { createStore } from '../src/registry/store.js';
import { createIdentClient, mergeIdentity, verificationOf } from '../src/registry/identity.js';
import { createRegistryService } from '../src/registry/service.js';
import { createRpc } from '../src/solana/rpc.js';
import { loadConfig } from '../src/config.js';
import { PROGRAM, USDC, addr, fakeRpc, issuerPoolToken, mintAccount, tokenAccount, vaultToken } from './fixtures.js';

const scan = (accounts, cluster = 'mainnet-beta') => discover({ rpc: fakeRpc(accounts), program: PROGRAM, cluster });

test('endereços: base58, curva e endereços derivados batem com valores reais da mainnet', () => {
  const program = 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn', mint = 'tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC';
  // cofre do USDV e suas duas contas, como publicados pelo Kiryat Scan em produção
  const pool = findProgramAddress(['mf_pool', addressToBytes(mint)], program);
  assert.equal(pool.address, 'AiqUTtzpU7625b3jSeDMMRuF1iFcXMPDHR4EvHgJZhFy');
  assert.equal(findProgramAddress(['token_vault', addressToBytes(pool.address)], program).address, 'BXRH4no1PVHEefKcGwzdjRH5oDzi2u8GbXU9CTUiJ8Wm');
  assert.equal(findProgramAddress(['quote_vault', addressToBytes(pool.address)], program).address, 'kwWAXCSDyMKK5M8mVzPS3pG5NT7HYDHfLtZfTSSBwhz');
  assert.equal(createProgramAddress(['mf_pool', addressToBytes(mint), Uint8Array.of(pool.bump)], program), pool.address);
  assert.equal(isOnCurve(addressToBytes(pool.address)), false, 'endereço derivado fica fora da curva');
  assert.equal(isOnCurve(addressToBytes('HkLBLiYWcPA22fKxRMUqKDDn1ULzYqcqWPuq2tU6hqgK')), true, 'carteira comum fica na curva');
  assert.equal(encodeBase58(decodeBase58(mint)), mint);
  assert.equal(encodeBase58(new Uint8Array(32)), '11111111111111111111111111111111');
  for (const bad of ['', 'abc', '0OIl' + 'a'.repeat(40), mint + 'x'.repeat(10), null, 42]) assert.equal(isAddress(bad), false);
});

test('valores: texto decimal sem float', () => {
  assert.equal(units(1_960_000n, 6), '1.96');
  assert.equal(units(18_000_000_000_000_000_000n, 6), '18000000000000');
  assert.equal(units(1n, 9), '0.000000001');
  assert.equal(units(5n, 0), '5');
});

test('descoberta: token do cofre entra com os dados lidos das contas', async () => {
  const v = vaultToken('a', { metadata: { name: 'Alfa', symbol: 'ALF' } });
  const r = await scan(v.accounts);
  assert.equal(r.tokens.length, 1); assert.equal(r.rejected.length, 0);
  const t = r.tokens[0];
  assert.equal(t.mint, v.mint); assert.equal(t.emissionPath, 'vault'); assert.equal(t.standard, 'spl-token'); assert.equal(t.decimals, 6);
  assert.deepEqual([t.contracts.pool, t.contracts.lockedTokenVault, t.contracts.reserveVault, t.contracts.reserveMint], [v.pool, v.lockedTokenVault, v.reserveVault, USDC]);
  assert.equal(t.reserveAsset, 'USDC'); assert.equal(t.issuancePrice, '1');
  assert.deepEqual(t.terms, { model: 'fixed_price_vault', buyFeeBps: 200, sellFeeBps: 200, phase: 1, buyPaused: false });
  assert.deepEqual([t.authorities.mint, t.authorities.freeze], [null, null], 'autoridades vêm do mint lido, não de suposição');
  assert.equal(t.onchainMetadata.symbol, 'ALF');
});

test('descoberta: reserva e preço saem de CADA cofre (não se presume USDC nem 1,00)', async () => {
  const other = addr('outra-moeda');
  const v = vaultToken('b', { reserveMint: other, initialPrice: 1_000n * 1_000_000_000n, paused: true, completed: true });
  const t = (await scan(v.accounts)).tokens[0];
  assert.equal(t.contracts.reserveMint, other); assert.equal(t.reserveAsset, null); assert.equal(t.issuancePrice, '0.001');
  assert.equal(t.terms.phase, 2); assert.equal(t.terms.buyPaused, true);
  // dólar oficial só vale na rede certa
  const dev = (await scan(vaultToken('c').accounts, 'devnet')).tokens[0];
  assert.equal(dev.reserveAsset, null);
});

test('descoberta: mint com autoridades ativas aparece como está na rede', async () => {
  const v = vaultToken('d');
  v.accounts[v.mint] = mintAccount({ mintAuthority: addr('m'), freezeAuthority: addr('f') });
  const t = (await scan(v.accounts)).tokens[0];
  assert.deepEqual([t.authorities.mint, t.authorities.freeze], [addr('m'), addr('f')]);
});

test('descoberta: caminho emissor + pool (Token-2022) é reconhecido; taxa de venda fica sem valor', async () => {
  const p = issuerPoolToken('e', { feeBps: 250 });
  const t = (await scan(p.accounts)).tokens[0];
  assert.equal(t.emissionPath, 'issuer_pool'); assert.equal(t.standard, 'token-2022');
  assert.equal(t.contracts.feeVault, p.feeVault); assert.equal(t.issuancePrice, '1');
  assert.deepEqual([t.terms.buyFeeBps, t.terms.sellFeeBps], [250, null]);
});

test('descoberta: conta falsa ou incoerente é rejeitada, nunca listada', async () => {
  const cases = {
    'cofre em endereço que não é o derivado': (v) => { const a = v.accounts[v.pool]; delete v.accounts[v.pool]; v.accounts[addr('falso')] = a; },
    'bump adulterado': (v) => { v.accounts[v.pool].data[384] ^= 1; },
    'conta de tokens controlada por outro': (v) => { v.accounts[v.lockedTokenVault] = tokenAccount({ mint: v.mint, authority: addr('x') }); },
    'conta de tokens de outro mint': (v) => { v.accounts[v.lockedTokenVault] = tokenAccount({ mint: addr('y'), authority: v.pool }); },
    'conta de tokens não inicializada': (v) => { v.accounts[v.lockedTokenVault].data[108] = 0; },
    'reserva de outra moeda': (v) => { v.accounts[v.reserveVault] = tokenAccount({ mint: addr('z'), authority: v.pool }); },
    'reserva inexistente': (v) => { delete v.accounts[v.reserveVault]; },
    'mint não inicializado': (v) => { v.accounts[v.mint] = mintAccount({ initialized: false }); },
    'mint de programa que não é de token': (v) => { v.accounts[v.mint] = mintAccount({ owner: addr('p') }); },
    'casas decimais diferentes das do cofre': (v) => { v.accounts[v.mint] = mintAccount({ decimals: 9 }); },
    'layout curto': (v) => { v.accounts[v.pool].data = v.accounts[v.pool].data.subarray(0, 200); },
  };
  for (const [name, edit] of Object.entries(cases)) {
    const v = vaultToken('f:' + name); edit(v);
    const r = await scan(v.accounts);
    assert.equal(r.tokens.length, 0, name); assert.equal(r.rejected.length, 1, name);
  }
  // conta com dados de cofre, mas de outro programa: nem é enumerada
  const v = vaultToken('g'); v.accounts[v.pool].owner = addr('outro-programa');
  assert.equal((await scan(v.accounts)).tokens.length, 0);
});

test('descoberta: dois cofres para o mesmo mint viram um token com os demais listados', async () => {
  const a = issuerPoolToken('h'), b = issuerPoolToken('h', { reserveMint: addr('usdt') });
  const r = await scan({ ...a.accounts, ...b.accounts });
  assert.equal(r.tokens.length, 1); assert.equal(r.tokens[0].otherPools.length, 1);
});

test('registro: idempotente, nunca apaga, lembra a primeira vez e persiste em arquivo', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kc-')), file = path.join(dir, 'registry.json');
  try {
    let t = Date.parse('2026-01-01T00:00:00Z');
    const store = createStore({ file, clock: () => new Date(t) });
    const a = vaultToken('i'), b = vaultToken('j');
    const first = await scan({ ...a.accounts, ...b.accounts });
    assert.deepEqual(store.apply(first).added.sort(), [a.mint, b.mint].sort());
    t += 60_000;
    assert.deepEqual(store.apply(first), { added: [], returned: [], missing: [] }, 'mesma leitura, nenhuma mudança');
    assert.equal(store.get(a.mint).firstSeenAt, '2026-01-01T00:00:00.000Z'); assert.equal(store.get(a.mint).lastSeenAt, '2026-01-01T00:01:00.000Z');
    // b some da rede: continua no registro, marcado
    assert.deepEqual(store.apply(await scan(a.accounts)).missing, [b.mint]);
    assert.equal(store.list().length, 2); assert.equal(store.get(b.mint).presence, 'missing');
    assert.deepEqual(store.apply(first).returned, [b.mint]);
    store.setIdentity(a.mint, { state: 'registered', status: 'verified', checkedAt: 'x' });
    // reabrir do arquivo: mesmo conteúdo, identidade preservada, nada de segredo gravado
    const again = createStore({ file });
    assert.equal(again.list().length, 2); assert.equal(again.get(a.mint).identity.status, 'verified');
    store.apply(first);
    assert.equal(store.get(a.mint).identity.status, 'verified', 'nova varredura não apaga o que o Ident disse');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /secret|private|api[-_]?key/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Ident: registrado, não registrado e indisponível são estados diferentes', async () => {
  const mint = addr('k');
  const client = (handler) => createIdentClient({ baseUrl: 'https://ident.exemplo.test', fetch: async (url) => handler(String(url)) });
  const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  const ok = await client(() => json(200, { address: mint, status: 'verified', tokenId: 'ktk_1', name: 'N', symbol: 'S', logo: 'https://x.test/l.svg', website: 'javascript:alert(1)' })).lookup(mint);
  assert.equal(ok.state, 'registered'); assert.equal(ok.status, 'verified'); assert.equal(ok.logo, 'https://x.test/l.svg'); assert.equal(ok.website, null, 'link que não é https é descartado');
  assert.equal((await client(() => json(404, {})).lookup(mint)).state, 'not_registered');
  assert.equal((await client(() => json(503, {})).lookup(mint)).state, 'unavailable');
  assert.equal((await client(() => { throw new Error('rede'); }).lookup(mint)).state, 'unavailable');
  assert.equal((await client(() => json(200, { address: addr('outro'), status: 'verified' })).lookup(mint)).state, 'unavailable', 'resposta sobre outro token não vale');
  // Ident fora do ar não rebaixa o token: fica o último dado, marcado como antigo
  const kept = mergeIdentity(ok, { state: 'unavailable', checkedAt: 't2', reason: 'IDENT_UNREACHABLE' });
  assert.equal(kept.status, 'verified'); assert.equal(kept.stale, true);
  assert.equal(verificationOf({ identity: kept }), 'verified');
  assert.equal(verificationOf({ identity: { state: 'not_registered' } }), 'unverified');
  assert.equal(verificationOf({ identity: { state: 'registered', status: 'pending' } }), 'unverified');
  assert.equal(verificationOf({ identity: null }), 'unavailable');
  assert.throws(() => createIdentClient({ baseUrl: 'http://ident.exemplo.test' }), /https/);
  assert.throws(() => createIdentClient({ baseUrl: 'https://u:p@ident.exemplo.test' }), /credenciais/);
});

test('ciclo: falha de RPC mantém o registro anterior e fica registrada', async () => {
  const v = vaultToken('l'), rpc = fakeRpc(v.accounts), store = createStore();
  const svc = createRegistryService({ rpc, store, program: PROGRAM, cluster: 'mainnet-beta', ident: { lookup: async () => ({ state: 'not_registered', checkedAt: 't' }) } });
  assert.equal((await svc.cycle()).found, 1);
  assert.equal(store.get(v.mint).identity.state, 'not_registered');
  rpc.state.fail = true;
  assert.equal((await svc.cycle()).error, 'RPC_UNAVAILABLE');
  assert.equal(store.list().length, 1); assert.equal(store.get(v.mint).presence, 'present', 'falha de leitura não marca token como ausente');
  assert.equal(svc.status().lastError.code, 'RPC_UNAVAILABLE');
});

test('RPC: só métodos de leitura, usa o próximo endpoint na falha e não vaza URL nem chave', async () => {
  const seen = [];
  const rpc = createRpc({
    endpoints: [{ name: 'a', url: 'https://a.exemplo.test/', headers: { 'X-Api-Key': 'SEGREDO' } }, { name: 'b', url: 'https://b.exemplo.test/' }],
    fetch: async (url, init) => {
      seen.push({ url: String(url), key: init.headers['X-Api-Key'], method: JSON.parse(init.body).method });
      if (String(url).includes('a.exemplo')) return { ok: false, status: 429, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ result: 77 }) };
    },
  });
  assert.equal(await rpc.slot(), 77);
  assert.deepEqual(seen.map((s) => s.url), ['https://a.exemplo.test/', 'https://b.exemplo.test/']);
  assert.equal(seen[0].key, 'SEGREDO'); assert.equal(seen[1].key, undefined, 'a chave só vai para o endpoint dela');
  assert.ok(seen.every((s) => !s.url.includes('SEGREDO')));
  const health = JSON.stringify(rpc.health());
  assert.doesNotMatch(health, /exemplo\.test|SEGREDO/); assert.match(health, /RPC_RATE_LIMITED/);
  const down = createRpc({ endpoints: [{ name: 'a', url: 'https://a.exemplo.test/?api-key=SEGREDO' }], fetch: async () => { throw new Error('falha em https://a.exemplo.test/?api-key=SEGREDO'); } });
  await assert.rejects(down.slot(), (e) => e.code === 'RPC_UNAVAILABLE' && !/SEGREDO|exemplo/.test(e.message + JSON.stringify(e)));
  assert.throws(() => createRpc({ endpoints: [] }));
});

test('configuração: exige RPC, recusa chave na URL, http externo e rede desconhecida', () => {
  const base = { KIRYAT_CONNECT_RPC_URLS: 'https://rpc.exemplo.test' };
  const c = loadConfig(base);
  assert.equal(c.cluster, 'mainnet-beta'); assert.equal(c.program, 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn'); assert.equal(c.host, '127.0.0.1'); assert.equal(c.port, 8792);
  assert.equal(loadConfig({ ...base, KIRYAT_CONNECT_CLUSTER: 'devnet' }).program, PROGRAM);
  assert.throws(() => loadConfig({}), /RPC/);
  assert.throws(() => loadConfig({ KIRYAT_CONNECT_RPC_URLS: 'https://rpc.exemplo.test/?api-key=abc' }), /chave na URL/);
  assert.throws(() => loadConfig({ KIRYAT_CONNECT_RPC_URLS: 'http://rpc.exemplo.test' }), /https/);
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_CLUSTER: 'testnet' }));
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_IDENT_URL: 'http://ident.exemplo.test' }), /https/);
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_SCAN_SECONDS: '5' }));
  assert.throws(() => loadConfig({ ...base, KIRYAT_CONNECT_PROGRAM: 'nao-e-endereco' }));
});
