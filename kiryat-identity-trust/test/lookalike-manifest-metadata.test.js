import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, makeVerifiedIssuer, makeVerifiedToken, tokenInput, newSolWallet, ACTOR } from './helpers.js';
import { skeleton, findLookalikes, levenshtein } from '../src/lookalike.js';
import { ManifestService } from '../src/manifest.js';
import { Ed25519Signer, generateEd25519KeyPair, canonicalize } from '../src/core/crypto.js';
import { MemoryStorage, publishRedundant } from '../src/storage.js';
import { generateStandardLogoSvg, buildMetaplexJson } from '../src/metadata.js';

// ---------- anti-falsificação ----------
test('Lookalike: homóglifos e dígitos confundíveis colapsam no mesmo esqueleto', () => {
  assert.equal(skeleton('KIRYAT'), skeleton('K1RYAT'));
  assert.equal(skeleton('USDV'), skeleton('USDѴ'.replace('Ѵ', 'V')));
  assert.equal(skeleton('Kіryat'), skeleton('Kiryat'), 'i cirílico');
  assert.equal(skeleton('ΚΙRYAT'), skeleton('KIRYAT'), 'gregas');
  assert.equal(levenshtein('kitten', 'sitting'), 3);
});

test('Falsificação: token com mesmo símbolo de outro emissor é sinalizado e NÃO pode ser promovido', async () => {
  const ctx = setup(); const { k, readerState } = ctx;
  await makeVerifiedToken(ctx, { symbol: 'KUSD', name: 'Kiryat Dollar' });
  const { issuer: evil } = await makeVerifiedIssuer(k, { name: 'Golpista', domain: 'golpe.com.br' });
  const mint = newSolWallet().address;
  readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: {}, metadata: null };
  const fake = k.tokens.register(tokenInput(evil.id, mint), ACTOR);
  assert.equal(fake.reviewFlags.length, 1);
  assert.ok(fake.reviewFlags[0].matches[0].reasons.some((r) => r.code === 'SYMBOL_IDENTICAL'));
  await k.tokens.verifyContract(fake.key, ACTOR);
  const p = k.tokens.promote(fake.key, ACTOR);
  assert.equal(p.promoted, false);
  assert.ok(p.blockers.includes('OPEN_REVIEW_FLAG'));
  // revisão confirma falsificação → revogado
  k.tokens.resolveReviewFlag(fake.key, fake.reviewFlags[0].id, { resolution: 'confirmed_impersonation', note: 'Imita KUSD oficial' }, ACTOR);
  assert.equal(k.tokens.getByKey(fake.key).status, 'revoked');
});

test('Falsificação: símbolo confundível (K1RYAT/KUSD-like) e logo idêntico são detectados', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx, { symbol: 'KIRYAT', name: 'Kiryat Coin' });
  const official = k.tokens.getByKey(key);
  const m1 = findLookalikes({ network: 'solana', address: 'X', name: 'Outra Coisa', symbol: 'K1RYAT' }, [official]);
  assert.equal(m1[0].reasons[0].code, 'SYMBOL_CONFUSABLE');
  const m2 = findLookalikes({ network: 'solana', address: 'X', name: 'Zzzzzz', symbol: 'ABC', logoSha256: 'f'.repeat(64) }, [{ ...official, logo: { sha256: 'f'.repeat(64) } }]);
  assert.equal(m2[0].reasons[0].code, 'LOGO_IDENTICAL');
  const m3 = findLookalikes({ network: 'solana', address: 'X', name: 'Totalmente Diferente', symbol: 'PLUTO' }, [official]);
  assert.equal(m3.length, 0);
});

test('checkCandidate: oficial, suspeito e desconhecido (desconhecido ≠ seguro)', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx, { symbol: 'KUSD' });
  const t = k.tokens.getByKey(key);
  assert.equal(k.tokens.checkCandidate({ network: 'solana', address: t.address, name: t.name, symbol: t.symbol }).verdict, 'official_verified');
  const fake = k.tokens.checkCandidate({ network: 'solana', address: newSolWallet().address, name: 'Kiryat Dollar', symbol: 'KUSD' });
  assert.equal(fake.verdict, 'suspected_impersonation');
  assert.match(fake.note, /NÃO é um token oficial/);
  const unk = k.tokens.checkCandidate({ network: 'solana', address: newSolWallet().address, name: 'Banana', symbol: 'BNN' });
  assert.equal(unk.verdict, 'unknown_no_match');
  assert.match(unk.note, /não atesta segurança/);
  k.tokens.suspend(key, 'investigação', ACTOR);
  assert.equal(k.tokens.checkCandidate({ network: 'solana', address: t.address, name: t.name, symbol: t.symbol }).verdict, 'suspended');
});

test('Suspeitos reportados entram no veredito', () => {
  const { k } = setup();
  const a = newSolWallet().address;
  k.tokens.reportSuspect({ network: 'solana', address: a, name: 'Golpe', symbol: 'GOLPE', evidence: 'denúncia' }, ACTOR);
  assert.equal(k.tokens.checkCandidate({ network: 'solana', address: a, name: 'Golpe', symbol: 'GOLPE' }).verdict, 'suspected_impersonation');
});

// ---------- manifestos ----------
test('Manifesto: só para token verificado; assinatura válida; hash encadeado e versões', async () => {
  const ctx = setup(); const { k } = ctx;
  const { issuer } = await makeVerifiedIssuer(k, { name: 'Xis Ltda', domain: 'x-empresa.com.br' });
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  assert.throws(() => k.manifests.publishToken(t.key, ACTOR), { code: 'MANIFEST_BLOCKED' });
  const ctx2 = setup(); const { key } = await makeVerifiedToken(ctx2);
  const m1 = ctx2.k.manifests.publishToken(key, ACTOR);
  const m2 = ctx2.k.manifests.publishToken(key, ACTOR);
  assert.equal(m1.version, 1); assert.equal(m2.version, 2);
  assert.equal(m2.previousHash, m1.hash);
  assert.ok(ctx2.k.manifests.verify(m2).valid);
  assert.equal(ctx2.k.manifests.verify(m1).latest, false);
  assert.ok(ManifestService.verifyStandalone(m2, ctx2.signer.publicKeyPem), 'verificação offline com a chave pública');
  assert.equal(ctx2.k.manifests.history('token', key).length, 2);
});

test('Manifesto: adulteração e chave desconhecida são detectadas', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const m = k.manifests.publishToken(key, ACTOR);
  const tampered = structuredClone(m); tampered.token.totalSupplyRaw = '9';
  const v = k.manifests.verify(tampered);
  assert.equal(v.valid, false); assert.ok(v.reasons.includes('HASH_MISMATCH'));
  // reassina com outra chave (não registrada) → chave desconhecida
  const evil = new Ed25519Signer(generateEd25519KeyPair());
  const { hash, signature, ...body } = tampered; const canon = canonicalize(body);
  const forged = { ...body, hash: (await import('../src/core/crypto.js')).sha256Hex(canon), signature: evil.sign(canon) };
  const v2 = k.manifests.verify(forged);
  assert.ok(v2.reasons.includes('UNKNOWN_SIGNING_KEY'));
  assert.equal(ManifestService.verifyStandalone(forged, ctx.signer.publicKeyPem), false);
});

test('Manifesto: assinatura inválida com keyId legítimo é detectada', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const m = k.manifests.publishToken(key, ACTOR);
  const bad = structuredClone(m); bad.signature.value = Buffer.alloc(64, 1).toString('base64');
  assert.ok(k.manifests.verify(bad).reasons.includes('INVALID_SIGNATURE'));
});

test('Manifesto: só endereços VERIFICADOS recebem status verified', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const wa = newSolWallet(); const a = wa.address; const b = newSolWallet().address;
  k.tokens.addAddress(key, 'reserve', { network: 'solana', address: a }, ACTOR);
  k.tokens.addAddress(key, 'reserve', { network: 'solana', address: b }, ACTOR);
  k.tokens.verifyAddressBySignature(key, 'reserve', { network: 'solana', address: a, signature: wa.sign(k.tokens.createAddressChallenge(key, 'reserve', { network: 'solana', address: a }).message) }, ACTOR);
  const m = k.manifests.publishToken(key, ACTOR);
  assert.equal(m.addresses.find((x) => x.address === a).status, 'verified');
  assert.equal(m.addresses.find((x) => x.address === b).status, 'unverified');
});

test('Revogação: manifestos do token ficam inválidos; versões antigas também', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const m1 = k.manifests.publishToken(key, ACTOR);
  assert.throws(() => k.manifests.revokeSubject('token', key, '', ACTOR), { code: 'REASON_REQUIRED' });
  const rev = k.manifests.revokeSubject('token', key, 'chave do emissor comprometida', ACTOR);
  assert.equal(rev.schema, 'kiryat.revocation/1'); assert.ok(rev.signature.value);
  const v = k.manifests.verify(m1);
  assert.equal(v.valid, false); assert.ok(v.reasons.includes('MANIFEST_REVOKED'));
});

test('Revogação de chave da plataforma: comprometida invalida tudo; rotação preserva histórico', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const m1 = k.manifests.publishToken(key, ACTOR);
  const newSigner = new Ed25519Signer(generateEd25519KeyPair());
  k.manifests.rotateSigner(newSigner, ACTOR);
  assert.ok(k.manifests.verify(m1).valid, 'chave aposentada continua verificando o passado');
  const m2 = k.manifests.publishToken(key, ACTOR);
  assert.equal(m2.signature.keyId, newSigner.keyId);
  k.manifests.revokeKey(ctx.signer.keyId, { reason: 'vazamento', compromised: true }, ACTOR);
  assert.ok(k.manifests.verify(m1).reasons.includes('SIGNING_KEY_REVOKED'));
  assert.ok(k.manifests.verify(m2).valid);
});

test('Sem signer configurado: publicação falha de forma explícita (sem manifesto fictício)', async () => {
  const ctx = setup({ withSigner: false }); const { key } = await makeVerifiedToken(ctx);
  assert.throws(() => ctx.k.manifests.publishToken(key, ACTOR), { code: 'SIGNER_NOT_CONFIGURED' });
});

// ---------- metadados ----------
test('Metadados Solana: publica logo+JSON Metaplex em 2 destinos e confere hash', async () => {
  const ctx = setup(); const { k } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const md = await k.metadata.publish(key, ACTOR);
  assert.equal(md.redundancy, 2); assert.equal(md.uris.length, 2);
  assert.equal(md.standard, 'metaplex-token-metadata');
  assert.equal(md.json.symbol, 'KUSD'); assert.ok(md.json.image.endsWith('.svg'));
  assert.equal(md.logo.generated, true);
  const ver = await k.metadata.verifyPublished(key, ACTOR);
  assert.equal(ver.status, 'ok');
});

test('Metadados: corrupção em um destino → degraded; em todos → failed', async () => {
  const ctx = setup(); const { k, storages } = ctx;
  const { key } = await makeVerifiedToken(ctx);
  const md = await k.metadata.publish(key, ACTOR);
  storages[0].blobs.set(md.uris[0], Buffer.from('adulterado'));
  assert.equal((await k.metadata.verifyPublished(key, ACTOR)).status, 'degraded');
  storages[1].blobs.set(md.uris[1], Buffer.from('adulterado'));
  assert.equal((await k.metadata.verifyPublished(key, ACTOR)).status, 'failed');
});

test('Metadados: sem armazenamento configurado não inventa URI; redundância insuficiente falha', async () => {
  const ctx = setup({ storages: [] }); const { key } = await makeVerifiedToken(ctx);
  await assert.rejects(() => ctx.k.metadata.publish(key, ACTOR), { code: 'STORAGE_NOT_CONFIGURED' });
  const broken = { name: 'quebrado', put: async () => { throw new Error('indisponível'); }, owns: () => false };
  await assert.rejects(() => publishRedundant([new MemoryStorage('ok'), broken], Buffer.from('x'), {}, 2), { code: 'INSUFFICIENT_REDUNDANCY' });
  const one = await publishRedundant([new MemoryStorage('ok'), broken], Buffer.from('x'), {}, 1);
  assert.equal(one.redundancy, 1); assert.equal(one.failed.length, 1);
});

test('Metadados Metaplex: limites de nome/símbolo; logo SVG determinístico e escapado', async () => {
  const ctx = setup(); const { k } = ctx;
  const { issuer } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address;
  const t = k.tokens.register(tokenInput(issuer.id, mint, { name: 'N'.repeat(40), symbol: 'KUSD' }), ACTOR);
  await assert.rejects(() => k.metadata.publish(t.key, ACTOR), { code: 'METAPLEX_NAME_TOO_LONG' });
  assert.equal(generateStandardLogoSvg({ symbol: 'A', name: 'B' }), generateStandardLogoSvg({ symbol: 'A', name: 'B' }));
  assert.ok(!generateStandardLogoSvg({ symbol: '<x>', name: '"&' }).includes('<x>'));
  const js = buildMetaplexJson({ name: 'N', symbol: 'S', tokenId: 'ktk_1', address: 'M', network: 'solana', website: 'https://a.io' }, { id: 'i', name: 'Emissor' }, { logoUri: 'https://a/l.png' });
  assert.equal(js.properties.files[0].type, 'image/png');
  assert.match(js.extensions.kiryat.notice, /status de verificação deve ser consultado/);
});
