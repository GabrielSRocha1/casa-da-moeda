// Etapa 3.3 — prova de controle por PDA (cofre reconhecido) e por multisig, sempre a partir do que o leitor devolve "da rede".
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, makeVerifiedIssuer, newSolWallet, tokenInput, ACTOR } from './helpers.js';
import { base58Decode } from '../src/core/crypto.js';
import { findProgramAddress } from '../src/chain/solana-pda.js';
import { DEFAULT_VAULT_PROGRAMS, UPGRADEABLE_LOADER, SPL_TOKEN_PROGRAMS, verifyVaultPda, readSplMultisig, multisigSatisfiedBy } from '../src/chain/control-proofs.js';

const PROGRAM = DEFAULT_VAULT_PROGRAMS.solana[0].programId;
const b = (addr) => Buffer.from(base58Decode(addr));
const DISC = crypto.createHash('sha256').update('account:Pool').digest().subarray(0, 8);
const ZERO = Buffer.alloc(32);
const poolOf = (mint) => findProgramAddress([Buffer.from('mf_pool'), b(mint)], PROGRAM).address;
const poolData = ({ authority, pending = null, mint, disc = DISC }) => Buffer.concat([disc, b(authority), pending ? b(pending) : ZERO, b(mint), b(newSolWallet().address), b(newSolWallet().address), b(newSolWallet().address), Buffer.from([9, 6]), Buffer.alloc(64)]);
const multisigData = (m, signers) => { const d = Buffer.alloc(355); d[0] = m; d[1] = signers.length; d[2] = 1; signers.forEach((s, i) => b(s).copy(d, 3 + i * 32)); return d; };

/** Acrescenta ao leitor de teste as leituras cruas (contas e transações) — o que existir em `raw`/`txs` é "o que está na rede". */
function withRaw(ctx, { upgradeAuthority = newSolWallet().address } = {}) {
  const raw = new Map(); const txs = new Map(); const programData = newSolWallet().address;
  raw.set(PROGRAM, { owner: UPGRADEABLE_LOADER, executable: true, data: Buffer.concat([Buffer.from([2, 0, 0, 0]), b(programData)]) });
  const pd = Buffer.alloc(45); pd.writeUInt32LE(3, 0); pd.writeBigUInt64LE(777n, 4); if (upgradeAuthority) { pd[12] = 1; b(upgradeAuthority).copy(pd, 13); }
  raw.set(programData, { owner: UPGRADEABLE_LOADER, executable: false, data: pd });
  ctx.reader.readAccountRaw = async ({ address }) => { const a = raw.get(address); if (a instanceof Error) throw a; return a ? { lamports: 1, slot: 4242, executable: false, ...a } : null; };
  ctx.reader.readTransaction = async ({ signature }) => txs.get(signature) ?? null;
  return { raw, txs, upgradeAuthority };
}
const onchain = (authorities, over = {}) => ({ standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null, ...authorities }, metadata: null, observedAt: { slot: 4242 }, ...over });
const SIG = '4'.repeat(88);

async function vaultToken(ctx, net, { authority, pool = {}, authorities = {}, provenance } = {}) {
  const { k, readerState } = ctx;
  const { issuer, wallet } = await makeVerifiedIssuer(k);
  const mint = newSolWallet().address; const pda = poolOf(mint);
  const ctl = authority === undefined ? wallet.address : authority;
  net.raw.set(pda, { owner: PROGRAM, data: poolData({ authority: ctl, mint, ...pool }), ...(pool.account ?? {}) });
  readerState.tokens[mint] = onchain({ updateAuthority: pda, ...authorities });
  const t = k.tokens.register(tokenInput(issuer.id, mint, provenance ? { provenance: typeof provenance === 'function' ? provenance({ mint, pda, wallet }) : provenance } : {}), ACTOR);
  return { k, key: t.key, mint, pda, issuer, wallet };
}

test('PDA: cofre reconhecido + administrador é carteira assinada do emissor → controle provado sem assinatura do PDA', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const { k, key, pda, wallet } = await vaultToken(ctx, net);
  const c = (await k.tokens.verifyContract(key, ACTOR)).control;
  assert.equal(c.proven, true); assert.equal(c.method, 'pda');
  assert.deepEqual(c.via, [{ role: 'poolAuthority', pool: pda, programId: PROGRAM, controller: { kind: 'wallet_signature', address: wallet.address } }]);
  assert.equal(c.pda.ok, true); assert.equal(c.pda.controller, wallet.address); assert.equal(c.pda.slot, 4242);
  assert.deepEqual(c.pda.checks.map((x) => [x.name, x.ok]), [['account_owned_by_program', true], ['account_layout_recognized', true], ['pool_state_points_to_mint', true], ['mint_authority_revoked', true], ['metadata_authority_is_pool_or_none', true], ['program_is_executable', true]]);
  // risco exposto, não escondido: programa atualizável e por quem
  assert.deepEqual(c.pda.programUpgrade, { upgradeable: true, upgradeAuthority: net.upgradeAuthority, lastDeploySlot: '777' });
  const t = k.tokens.getByKey(key);
  assert.ok(t.verification.contract.warnings.some((w) => w.code === 'VAULT_PROGRAM_UPGRADEABLE'));
  assert.equal(k.tokens.promote(key, ACTOR).promoted, true);
});

test('PDA: estrutura certa mas administrador NÃO é carteira do emissor → não provado, com o motivo', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const { k, key } = await vaultToken(ctx, net, { authority: newSolWallet().address });
  const c = (await k.tokens.verifyContract(key, ACTOR)).control;
  assert.equal(c.pda.ok, true); assert.equal(c.proven, false); assert.equal(c.method, null);
  assert.equal(c.reason, 'PDA_CONTROLLER_NOT_A_SIGNATURE_VERIFIED_ISSUER_WALLET');
  assert.ok(k.tokens.promote(key, ACTOR).blockers.includes('ISSUER_CONTROL_NOT_PROVEN'));
});

test('PDA: carteira só ATESTADA manualmente não serve de administrador provado', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const outra = newSolWallet();
  const { k, key, issuer } = await vaultToken(ctx, net, { authority: outra.address });
  k.issuers.addWallet(issuer.id, { network: 'solana', address: outra.address }, ACTOR);
  k.issuers.attestWalletManually(issuer.id, { network: 'solana', address: outra.address, evidence: { uri: 'https://empresa-teste.com.br/prova.pdf', description: 'declaração do emissor' } }, ACTOR);
  assert.equal((await k.tokens.verifyContract(key, ACTOR)).control.proven, false);
});

test('PDA: cada falha estrutural impede a prova (dono errado, layout, mint trocado, cunhagem ativa, metadados em carteira avulsa)', async () => {
  const casos = {
    'conta de outro programa': { pool: { account: { owner: newSolWallet().address } }, falha: 'account_owned_by_program' },
    'discriminador desconhecido': { pool: { disc: Buffer.alloc(8, 7) }, falha: 'account_layout_recognized' },
    'estado aponta para outro mint': { pool: { mint: newSolWallet().address }, falha: 'pool_state_points_to_mint' },
    'autoridade de cunhagem ainda ativa': { authorities: { mintAuthority: newSolWallet().address }, falha: 'mint_authority_revoked' },
    'metadados controlados por carteira avulsa': { authorities: { updateAuthority: newSolWallet().address }, falha: 'metadata_authority_is_pool_or_none' },
  };
  for (const [nome, { pool, authorities, falha }] of Object.entries(casos)) {
    const ctx = setup(); const net = withRaw(ctx);
    const { k, key, mint, pda } = await vaultToken(ctx, net, { pool: pool?.mint || pool?.disc ? {} : pool, authorities });
    if (pool?.mint || pool?.disc) net.raw.set(pda, { owner: PROGRAM, data: poolData({ authority: newSolWallet().address, mint, ...pool }) });
    const c = (await k.tokens.verifyContract(key, ACTOR)).control;
    assert.equal(c.pda.ok, false, nome); assert.equal(c.proven, false, nome);
    assert.equal(c.pda.checks.find((x) => x.name === falha).ok, false, nome);
    assert.equal(c.reason, 'PDA_STRUCTURE_NOT_VERIFIED', nome);
  }
});

test('PDA: mint sem cofre → não se aplica e nada muda na regra de carteira', async () => {
  const ctx = setup(); withRaw(ctx); const { k, readerState } = ctx;
  const { issuer, wallet } = await makeVerifiedIssuer(k); const mint = newSolWallet().address;
  readerState.tokens[mint] = onchain({ updateAuthority: wallet.address });
  const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
  const c = (await k.tokens.verifyContract(t.key, ACTOR)).control;
  assert.equal(c.proven, true); assert.equal(c.method, 'wallet_signature'); assert.equal(c.pda, undefined);
});

test('PDA: rede sem programa de cofre reconhecido não vira prova', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const mint = newSolWallet().address;
  const r = await verifyVaultPda(ctx.reader, { network: 'solana-devnet', mint, authorities: {}, programs: { solana: DEFAULT_VAULT_PROGRAMS.solana } });
  assert.deepEqual(r, { applicable: false, reason: 'NO_VAULT_PROGRAM_FOR_NETWORK' });
  assert.ok(net);
});

test('Multisig: autoridade é multisig 2-de-3 e o emissor assina com 2 → provado; com 1 → não', async () => {
  for (const [qtd, esperado] of [[2, true], [1, false]]) {
    const ctx = setup(); const net = withRaw(ctx); const { k, readerState } = ctx;
    const { issuer, wallet } = await makeVerifiedIssuer(k);
    const w2 = newSolWallet(); const w3 = newSolWallet();
    if (qtd === 2) { k.issuers.addWallet(issuer.id, { network: 'solana', address: w2.address }, ACTOR); const ch = k.issuers.createWalletChallenge(issuer.id, { network: 'solana', address: w2.address }); k.issuers.verifyWalletSignature(issuer.id, { network: 'solana', address: w2.address, signature: w2.sign(ch.message) }, ACTOR); }
    const ms = newSolWallet().address; const mint = newSolWallet().address;
    net.raw.set(ms, { owner: SPL_TOKEN_PROGRAMS[0], data: multisigData(2, [wallet.address, w2.address, w3.address]) });
    readerState.tokens[mint] = onchain({ mintAuthority: ms });
    const t = k.tokens.register(tokenInput(issuer.id, mint), ACTOR);
    const c = (await k.tokens.verifyContract(t.key, ACTOR)).control;
    assert.equal(c.proven, esperado, `${qtd} assinantes`);
    assert.equal(c.multisig[0].threshold, 2); assert.equal(c.multisig[0].matched.length, qtd); assert.equal(c.multisig[0].missing, 2 - qtd);
    if (esperado) { assert.equal(c.method, 'multisig'); assert.deepEqual(c.via[0].matched.sort(), [wallet.address, w2.address].sort()); }
    else assert.equal(c.reason, 'NO_AUTHORITY_IS_A_SIGNATURE_VERIFIED_ISSUER_WALLET');
  }
});

test('Multisig: conta que parece multisig mas não é (dono, tamanho, não inicializada, m>n) é ignorada', async () => {
  const ctx = setup(); const net = withRaw(ctx); const a = newSolWallet().address; const s = [newSolWallet().address, newSolWallet().address];
  const ler = () => readSplMultisig(ctx.reader, { network: 'solana', address: a });
  net.raw.set(a, { owner: newSolWallet().address, data: multisigData(1, s) }); assert.equal(await ler(), null, 'dono não é o programa de tokens');
  net.raw.set(a, { owner: SPL_TOKEN_PROGRAMS[0], data: multisigData(1, s).subarray(0, 300) }); assert.equal(await ler(), null, 'tamanho');
  const ni = multisigData(1, s); ni[2] = 0; net.raw.set(a, { owner: SPL_TOKEN_PROGRAMS[0], data: ni }); assert.equal(await ler(), null, 'não inicializada');
  net.raw.set(a, { owner: SPL_TOKEN_PROGRAMS[0], data: multisigData(3, s) }); assert.equal(await ler(), null, 'm > n');
  net.raw.set(a, { owner: SPL_TOKEN_PROGRAMS[1], data: multisigData(2, s) });
  const ok = await ler(); assert.equal(ok.threshold, 2); assert.deepEqual(ok.signers, s);
  assert.deepEqual(multisigSatisfiedBy(ok, new Set([s[0]])), { satisfied: false, matched: [s[0]], missing: 1 });
});

test('PDA + multisig: administrador do cofre é um multisig que o emissor satisfaz → provado', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const ms = newSolWallet().address;
  const { k, key, wallet } = await vaultToken(ctx, net, { authority: ms });
  net.raw.set(ms, { owner: SPL_TOKEN_PROGRAMS[0], data: multisigData(1, [wallet.address, newSolWallet().address]) });
  const c = (await k.tokens.verifyContract(key, ACTOR)).control;
  assert.equal(c.proven, true); assert.equal(c.method, 'pda');
  assert.equal(c.via[0].controller.kind, 'multisig'); assert.deepEqual(c.via[0].controller.matched, [wallet.address]);
});

test('Falha de leitura na rede nunca vira prova: fica registrada e o controle segue não provado', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const { k, key, pda } = await vaultToken(ctx, net);
  net.raw.set(pda, Object.assign(new Error('RPC fora'), { code: 'RPC_UNAVAILABLE' }));
  const v = await k.tokens.verifyContract(key, ACTOR);
  assert.equal(v.control.proven, false); assert.equal(v.control.structuralProofError.code, 'RPC_UNAVAILABLE');
  assert.ok(v.warnings.some((w) => w.code === 'STRUCTURAL_PROOF_UNAVAILABLE'));
});

test('Proveniência: transação de criação finalizada confirma criador, deployer, programa e cofre', async () => {
  const ctx = setup(); const net = withRaw(ctx); const deployer = newSolWallet().address;
  const { k, key, mint, pda, wallet } = await vaultToken(ctx, net, { provenance: ({ pda, wallet }) => ({ platform: 'kiryat-bit', programId: PROGRAM, poolAddress: pda, creatorWallet: wallet.address, deployer, creationSignature: SIG }) });
  net.txs.set(SIG, { slot: 4000, blockTime: '2026-12-20T10:00:00.000Z', err: null, accountKeys: [{ pubkey: deployer, signer: true }, { pubkey: wallet.address, signer: true }, { pubkey: mint, signer: true }, { pubkey: PROGRAM, signer: false }] });
  await k.tokens.verifyContract(key, ACTOR);
  const t = k.tokens.getByKey(key);
  assert.deepEqual(t.provenance.verification.fields, { programId: true, poolAddress: true, creationSignature: true, deployer: true, creatorWallet: true });
  assert.equal(t.provenance.verification.creationTx.blockTime, '2026-12-20T10:00:00.000Z');
  const r = k.tokens.roles(t);
  assert.equal(r.creator.source, 'onchain'); assert.equal(r.technicalDeployer.source, 'onchain');
  assert.equal(t.verification.contract.warnings.some((w) => w.code === 'PROVENANCE_MISMATCH'), false);
  assert.ok(pda);
});

test('Proveniência: o que diverge da rede vira aviso e continua marcado como declarado', async () => {
  const ctx = setup(); const net = withRaw(ctx); const deployer = newSolWallet().address; const falsoCriador = newSolWallet().address;
  const { k, key, mint } = await vaultToken(ctx, net, { provenance: () => ({ platform: 'kiryat-bit', programId: PROGRAM, poolAddress: newSolWallet().address, creatorWallet: falsoCriador, deployer: newSolWallet().address, creationSignature: SIG }) });
  net.txs.set(SIG, { slot: 4000, blockTime: null, err: null, accountKeys: [{ pubkey: deployer, signer: true }, { pubkey: mint, signer: true }, { pubkey: PROGRAM, signer: false }] });
  await k.tokens.verifyContract(key, ACTOR);
  const t = k.tokens.getByKey(key);
  assert.deepEqual(t.provenance.verification.fields, { programId: true, poolAddress: false, creationSignature: true, deployer: false, creatorWallet: false });
  assert.deepEqual(t.verification.contract.warnings.filter((w) => w.code === 'PROVENANCE_MISMATCH').map((w) => w.field).sort(), ['creatorWallet', 'deployer', 'poolAddress']);
  assert.equal(k.tokens.roles(t).creator.source, 'declared');
});

test('Proveniência: transação não finalizada, com erro ou que não envolve o mint não confirma nada', async () => {
  const mk = async (tx) => {
    const ctx = setup(); const net = withRaw(ctx);
    const v = await vaultToken(ctx, net, { provenance: ({ wallet }) => ({ programId: PROGRAM, creatorWallet: wallet.address, creationSignature: SIG }) });
    if (tx) net.txs.set(SIG, typeof tx === 'function' ? tx(v) : tx);
    await v.k.tokens.verifyContract(v.key, ACTOR);
    return v.k.tokens.getByKey(v.key).provenance.verification;
  };
  assert.equal((await mk(null)).creationTx.reason, 'CREATION_TX_NOT_FINALIZED_OR_NOT_FOUND');
  assert.equal((await mk({ slot: 1, err: { InstructionError: [0, 'Custom'] }, accountKeys: [] })).creationTx.reason, 'CREATION_TX_FAILED');
  assert.equal((await mk({ slot: 1, err: null, accountKeys: [{ pubkey: PROGRAM, signer: false }] })).creationTx.reason, 'CREATION_TX_DOES_NOT_INVOLVE_MINT');
  const semPrograma = await mk(({ mint }) => ({ slot: 1, err: null, accountKeys: [{ pubkey: mint, signer: true }] }));
  assert.equal(semPrograma.creationTx.reason, 'CREATION_TX_DOES_NOT_INVOLVE_PROGRAM'); assert.equal(semPrograma.fields.creationSignature, false);
});

test('Histórico acompanha o administrador do cofre e a autoridade de atualização do programa', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const { k, key, pda, mint, wallet } = await vaultToken(ctx, net);
  await k.tokens.verifyContract(key, ACTOR);
  const novo = newSolWallet().address;
  net.raw.set(pda, { owner: PROGRAM, data: poolData({ authority: novo, mint }) });
  const c = (await k.tokens.verifyContract(key, ACTOR)).control;
  assert.equal(c.proven, false, 'administrador trocado para carteira desconhecida derruba a prova');
  const h = k.tokens.getByKey(key).authorityHistory;
  assert.deepEqual(h.filter((e) => e.role === 'poolAuthority').map((e) => [e.kind, e.from, e.to]), [['baseline', null, wallet.address], ['changed', wallet.address, novo]]);
  assert.equal(h.find((e) => e.role === 'programUpgradeAuthority').to, net.upgradeAuthority);
});

test('Supply circulante: saldo guardado no cofre PDA provado é descontado; sem prova de PDA nada é descontado', async () => {
  const ctx = setup(); const net = withRaw(ctx);
  const { k, key, mint, pda } = await vaultToken(ctx, net);
  ctx.readerState.balances[`${pda}|${mint}`] = { amountRaw: '999999000000', slot: 4300 };
  // Antes da conferência do contrato não há prova: o saldo do cofre não é descontado.
  assert.equal((await k.tokens.computeCirculatingSupply(key, ACTOR)).raw, '1000000000000');
  await k.tokens.verifyContract(key, ACTOR);
  const c = await k.tokens.computeCirculatingSupply(key, ACTOR);
  assert.equal(c.raw, '1000000'); assert.equal(c.verified, true); assert.equal(c.totalSupplyRaw, '1000000000000');
  assert.deepEqual(c.excludedBalances, [{ address: pda, role: 'vault', amountRaw: '999999000000', ref: 4300, basis: 'onchain_pda_proof', programId: PROGRAM }]);
  // O mesmo cofre cadastrado e verificado como endereço não é contado duas vezes.
  k.tokens.addAddress(key, 'vault', { network: 'solana', address: pda }, ACTOR);
  k.tokens.verifyAddressByAdapter(key, 'vault', { network: 'solana', address: pda, adapter: 'test', evidence: 'x' }, ACTOR);
  const d = await k.tokens.computeCirculatingSupply(key, ACTOR);
  assert.equal(d.raw, '1000000'); assert.equal(d.excludedBalances.length, 1); assert.equal(d.excludedBalances[0].basis, 'verified_address');
});
