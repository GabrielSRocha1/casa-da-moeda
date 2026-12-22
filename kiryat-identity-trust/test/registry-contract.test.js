// Fase 05 — Kiryat Universal Token Registry: conformidade com os vetores compartilhados (contratos/kutr/v1) e
// separação das dimensões de status. Os mesmos vetores rodam nas suítes do Kiryat Bit e do Kiryat Scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setup, makeVerifiedIssuer, newSolWallet, ACTOR } from './helpers.js';
import { validateTokenIssuedV2, assetRecord, assetIdOf, tokenIssuedEventId, ASSET_SCHEMA, TOKEN_ISSUED_V2 } from '../src/registry.js';

const V = JSON.parse(fs.readFileSync(new URL('../../contratos/kutr/v1/vetores.json', import.meta.url), 'utf8'));
const setPath = (obj, path, value, unset) => { const o = structuredClone(obj); const ks = path.split('.'); let c = o; for (const k of ks.slice(0, -1)) c = c[k]; if (unset) delete c[ks.at(-1)]; else c[ks.at(-1)] = value; return o; };

test('vetores: identificador canônico do ativo e do evento', () => {
  const i = V.identificadores;
  assert.equal(assetIdOf(i.network, i.mintAddress), i.assetId);
  assert.equal(tokenIssuedEventId(i.network, i.mintAddress), i.eventId);
  assert.equal(assetIdOf(i.devnet.network, i.mintAddress), i.devnet.assetId);
  assert.equal(TOKEN_ISSUED_V2, V.schemaEvento); assert.equal(ASSET_SCHEMA, V.schemaAtivo);
  const { k } = setup();
  assert.equal(k.networks.get(i.network).networkId, i.cluster); assert.equal(k.networks.get(i.devnet.network).networkId, i.devnet.cluster);
});

test('vetores: o evento válido passa e vira a forma interna do registro', () => {
  const { k } = setup(); const ev = validateTokenIssuedV2(V.eventoValido, k.networks);
  assert.equal(ev.assetId, V.identificadores.assetId); assert.equal(ev.token.address, V.eventoValido.token.mintAddress);
  assert.equal(ev.token.totalSupplyRaw, V.eventoValido.token.supplyRaw); assert.deepEqual(ev.reportedConfirmation, V.eventoValido.confirmation);
});

test('vetores: cada evento inválido é recusado apontando o campo', () => {
  const { k } = setup();
  for (const c of V.eventosInvalidos) {
    const ev = setPath(V.eventoValido, c.set ?? c.unset, c.valor, !!c.unset);
    assert.throws(() => validateTokenIssuedV2(ev, k.networks), (e) => { assert.equal(e.code, 'INVALID_EVENT', c.nome); assert.equal(e.status, 400); assert.ok(e.details.fields.some((f) => f.field === c.campo), `${c.nome}: esperava ${c.campo}, veio ${JSON.stringify(e.details.fields)}`); return true; });
  }
});

test('evento incompleto: todos os campos faltantes são listados de uma vez', () => {
  const { k } = setup();
  assert.throws(() => validateTokenIssuedV2({ schema: TOKEN_ISSUED_V2 }, k.networks), (e) => {
    assert.deepEqual(e.details.fields.filter((f) => f.problem === 'required').map((f) => f.field).sort(), ['confirmation', 'eventId', 'issuerId', 'occurredAt', 'provenance', 'provenance.creationSignature', 'provenance.creatorWallet', 'token', 'token.mintAddress', 'token.decimals', 'token.name', 'token.network', 'token.supplyRaw', 'token.symbol'].sort());
    return true;
  });
  assert.throws(() => validateTokenIssuedV2(null, k.networks), (e) => e.code === 'INVALID_EVENT');
});

test('registro canônico: as cinco dimensões de status são independentes', async () => {
  const { k, readerState, reader } = setup();
  const { issuer, wallet } = await makeVerifiedIssuer(k); const mint = newSolWallet().address; const SIG = '4'.repeat(88);
  const txs = new Map(); reader.readAccountRaw = async () => null; reader.readTransaction = async ({ signature }) => txs.get(signature) ?? null;
  readerState.tokens[mint] = { standard: 'Token-2022', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '500', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: wallet.address }, metadata: { uri: 'https://exemplo.test/kusd.json' }, observedAt: { slot: 77 } };
  const ev = validateTokenIssuedV2({ schema: TOKEN_ISSUED_V2, eventId: tokenIssuedEventId('solana', mint), occurredAt: '2026-12-21T09:00:05.000Z', issuerId: issuer.id,
    token: { network: 'solana', mintAddress: mint, name: 'Kiryat Dollar', symbol: 'KUSD', decimals: 6, supplyRaw: '1' }, provenance: { creatorWallet: wallet.address, creationSignature: SIG }, confirmation: { commitment: 'finalized', slot: 70 } }, k.networks);
  const t = k.tokens.register({ ...ev.token, issuerId: issuer.id, provenance: { ...ev.provenance, platform: 'kiryat-bit' } }, ACTOR);

  // 1) identidade REGISTRADA, nada conferido na rede ainda
  let a = assetRecord(k, k.tokens.getByKey(t.key));
  assert.equal(a.schema, ASSET_SCHEMA); assert.equal(a.assetId, `solana:${mint}`); assert.equal(a.cluster, 'mainnet-beta'); assert.equal(a.chain, 'solana');
  assert.equal(a.status.created.state, 'reported'); assert.equal(a.status.created.reportedBy, 'kiryat-bit');
  assert.equal(a.status.identityRegistration.state, 'registered');
  assert.equal(a.status.confirmation.state, 'not_checked', 'registrar identidade não confirma a transação');
  assert.equal(a.status.onchain.state, 'not_checked'); assert.equal(a.status.identityVerification.state, 'pending_verification');
  assert.deepEqual(a.status.indexing, { state: 'not_reported', source: 'kiryat-scan' });
  assert.equal(a.authorities.source, 'not_checked'); assert.equal(a.authorities.mint, null); assert.equal(a.tokenProgram, null); assert.equal(a.tokenStandardSource, 'declared'); assert.equal(a.supply.source, 'declared'); assert.equal(a.metadataUri, null);

  // 2) conferido na rede, mas a transação informada NÃO está finalizada
  await k.tokens.verifyContract(t.key, ACTOR);
  a = assetRecord(k, k.tokens.getByKey(t.key));
  assert.equal(a.status.confirmation.state, 'not_finalized'); assert.equal(a.status.onchain.state, 'observed'); assert.equal(a.status.identityRegistration.state, 'registered');
  assert.equal(a.tokenProgram, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'); assert.equal(a.metadataUri, 'https://exemplo.test/kusd.json');
  assert.deepEqual(a.supply, { raw: '500', source: 'onchain', slot: 77 }); assert.equal(a.authorities.update, wallet.address);

  // 3) transação finalizada → confirmada; identidade continua NÃO verificada até um operador decidir
  txs.set(SIG, { slot: 70, blockTime: '2026-12-21T09:00:00.000Z', err: null, accountKeys: [{ pubkey: wallet.address, signer: true }, { pubkey: mint, signer: true }] });
  await k.tokens.verifyContract(t.key, ACTOR);
  a = assetRecord(k, k.tokens.getByKey(t.key));
  assert.equal(a.status.confirmation.state, 'finalized'); assert.equal(a.status.confirmation.slot, 70); assert.equal(a.creator.source, 'onchain');
  assert.equal(a.status.identityVerification.state, 'pending_verification'); assert.equal(a.status.identityVerification.controlProven, true);

  // 4) operador promove → verificada; indexação segue sendo assunto do Scan
  assert.equal(k.tokens.promote(t.key, ACTOR).promoted, true);
  a = assetRecord(k, k.tokens.getByKey(t.key));
  assert.equal(a.status.identityVerification.state, 'verified'); assert.equal(a.status.indexing.state, 'not_reported');

  // 5) transação que falhou na rede → rejeitada, sem derrubar o registro de identidade
  txs.set(SIG, { slot: 70, err: { InstructionError: [0, 'Custom'] }, accountKeys: [] });
  await k.tokens.verifyContract(t.key, ACTOR);
  a = assetRecord(k, k.tokens.getByKey(t.key));
  assert.deepEqual([a.status.confirmation.state, a.status.confirmation.reason], ['rejected', 'CREATION_TX_FAILED']); assert.equal(a.status.identityRegistration.state, 'registered');
});
