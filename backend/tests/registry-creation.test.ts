/**
 * Fase 06 — Kiryat Bit → Kiryat Ident: token criado e CONFIRMADO na Solana é encaminhado automaticamente.
 *
 * O Kiryat Ident é o REAL (código de ../kiryat-identity-trust) servindo HTTP local com OAuth de verdade, e a API do Bit é a real
 * (createApp + banco em memória). Só a blockchain é substituída: a suíte roda sem rede. A leitura on-chain de verdade
 * (SolanaCreationInspector) é testada à parte, com contas no layout real do SPL Token e do Metaplex.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import net from 'node:net';
import { MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { integrationOutbox } from '../src/db/integration-schema.js';
import { SolanaCreationInspector, parseMetaplexMetadata, type CreationInspection, type CreationInspector } from '../src/modules/registry/creation-inspector.js';
import { IdentClient } from '../src/modules/registry/ident-client.js';
import { issuerRefOf } from '../src/modules/registry/registration.routes.js';
import { buildTestApp, solanaAddress, validCpf, WEBHOOK_SECRET } from './helpers.js';

const IDENT_SRC = '../../kiryat-identity-trust';
const PROGRAM = '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG';
const PASSWORD = 'Senha#Forte2026';
const pem = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string };
};
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
const sig = () => bs58.encode(randomBytes(64));

/** A "rede" do teste: uma única verdade, lida tanto pelo Bit (inspetor) quanto pelo Ident (leitor). */
interface Minted { mint: string; signature: string; creator: string; name: string | null; symbol: string | null; decimals: number; supplyRaw: string; finalized: boolean; failed: boolean; program: boolean; slot: number }
const chain = { minted: new Map<string, Minted>(), down: false, inspections: 0 };
const pool = (mint: string) => PublicKey.findProgramAddressSync([Buffer.from('mf_pool'), new PublicKey(mint).toBuffer()], new PublicKey(PROGRAM))[0].toBase58();
function mintOnChain(over: Partial<Minted> = {}): Minted {
  const m: Minted = { mint: solanaAddress(), signature: sig(), creator: solanaAddress(), name: 'Moeda Fase Seis', symbol: 'MFS', decimals: 9, supplyRaw: '1000000000000000', finalized: true, failed: false, program: true, slot: 4242, ...over };
  chain.minted.set(m.mint, m);
  return m;
}
const inspector: CreationInspector = {
  async inspect({ network, mintAddress, signature }): Promise<CreationInspection> {
    chain.inspections++;
    if (chain.down) throw new Error('RPC fora do ar');
    if (network !== 'solana-devnet') return { state: 'invalid', reason: 'NETWORK_MISMATCH', checks: [] };
    const m = chain.minted.get(mintAddress);
    if (!m || m.signature !== signature) {
      const other = [...chain.minted.values()].find((x) => x.signature === signature && x.finalized);
      return other ? { state: 'invalid', reason: 'TX_DOES_NOT_CREATE_MINT', checks: [{ name: 'mint_signed_creation', ok: false }] } : { state: 'not_finalized' };
    }
    if (!m.finalized) return { state: 'not_finalized' };
    if (m.failed) return { state: 'invalid', reason: 'CREATION_TX_FAILED', checks: [{ name: 'transaction_succeeded', ok: false }] };
    if (!m.program) return { state: 'invalid', reason: 'TX_NOT_FROM_PLATFORM_PROGRAM', checks: [{ name: 'created_by_platform_program', ok: false }] };
    return { state: 'finalized', checks: [{ name: 'transaction_finalized', ok: true }, { name: 'token_program_recognized', ok: true }, { name: 'metadata_found', ok: !!m.name }], slot: m.slot, blockTime: new Date('2026-12-22T10:00:00.000Z'), feePayer: m.creator, tokenProgram: TOKEN_PROGRAM_ID.toBase58(), tokenStandard: 'SPL Token', decimals: m.decimals, supplyRaw: m.supplyRaw, mintAuthority: null, name: m.name, symbol: m.symbol, metadataUri: m.name ? 'https://exemplo.invalid/md.json' : null, programId: PROGRAM, poolAddress: pool(m.mint) };
  },
};

let ident: any;
let server: Server | null = null;
let port: number;
let baseUrl: string;
let bitKey: { priv: string; pub: string };
let ctx: Awaited<ReturnType<typeof buildTestApp>>;
let tokenUser: string;
let userEmail: string;

async function startIdent() {
  const { createApp } = await import(/* @vite-ignore */ `${IDENT_SRC}/src/api/app.js`);
  server = createApp(ident).createServer() as Server;
  await new Promise<void>((r) => server!.listen(port, '127.0.0.1', () => r()));
}
async function stopIdent() {
  if (!server) return;
  const s = server;
  server = null;
  (s as any).closeAllConnections?.();
  await new Promise<void>((r) => s.close(() => r()));
}
const registerBody = (over: Record<string, unknown> = {}) => ({ name: 'Pessoa Teste', email: `f6${randomBytes(6).toString('hex')}@exemplo.com`, phoneDdi: '55', phoneNumber: '11987654321', wallet: solanaAddress(), password: PASSWORD, cpfCnpj: validCpf(), ...over });
const report = (m: Minted, body: Record<string, unknown> = {}, token = tokenUser) => request(ctx.app).post('/api/factory/created').set('Authorization', `Bearer ${token}`).send({ mint: m.mint, signature: m.signature, name: m.name ?? undefined, symbol: m.symbol ?? undefined, decimals: m.decimals, ...body });
const follow = (mint: string) => request(ctx.app).get(`/api/factory/created/${mint}`).set('Authorization', `Bearer ${tokenUser}`);
const runQueue = () => request(ctx.app).post('/api/factory/registry/process').set('x-webhook-secret', WEBHOOK_SECRET);
const rows = () => ctx.database.db.select().from(integrationOutbox);
/** Vence as esperas da fila (em vez de dormir no teste). */
const makeDue = () => ctx.database.db.update(integrationOutbox).set({ nextAttemptAt: new Date(Date.now() - 1000) });
const identTokens = (mint: string) => ident.tokens.all().filter((t: any) => t.address === mint);

beforeAll(async () => {
  const { createKiryat } = await import(/* @vite-ignore */ `${IDENT_SRC}/src/index.js`);
  const { Store } = await import(/* @vite-ignore */ `${IDENT_SRC}/src/core/store.js`);
  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const rpcDown = () => Object.assign(new Error('RPC fora do ar'), { code: 'RPC_UNAVAILABLE' });
  const reader = {
    family: 'solana',
    async readToken({ address }: { address: string }) {
      if (chain.down) throw rpcDown();
      const m = chain.minted.get(address);
      if (!m || !m.finalized || m.failed) throw Object.assign(new Error('mint não encontrado'), { code: 'MINT_NOT_FOUND', status: 404 });
      return { standard: 'SPL Token', decimals: m.decimals, name: m.name, symbol: m.symbol, totalSupplyRaw: m.supplyRaw, authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: m.slot + 10 } };
    },
    async readAccountRaw() {
      if (chain.down) throw rpcDown();
      return null;
    },
    async readTransaction({ signature }: { signature: string }) {
      if (chain.down) throw rpcDown();
      const m = [...chain.minted.values()].find((x) => x.signature === signature && x.finalized);
      return m ? { slot: m.slot, blockTime: '2026-12-22T10:00:00.000Z', err: null, accountKeys: [{ pubkey: m.creator, signer: true }, { pubkey: m.mint, signer: true }, ...(m.program ? [{ pubkey: PROGRAM, signer: false }] : [])] } : null;
    },
  };
  ident = createKiryat({ store: new Store(), chainReaders: { 'solana-devnet': reader, solana: reader }, dataKey: 'ab'.repeat(32), serviceAuth: { signingKeyPem: pem().priv, issuer: baseUrl } });
  bitKey = pem();
  ident.serviceAuth.createClient({ clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: bitKey.pub }, 'operador');
  await startIdent();
  userEmail = `criador${randomBytes(4).toString('hex')}@exemplo.com`;
  ctx = await buildTestApp({ CONTRATO_EMAILS: userEmail, FACTORY_CLUSTER: 'devnet' }, { identClient: new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: bitKey.priv, timeoutMs: 3000 }), creationInspector: inspector });
  tokenUser = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: userEmail }))).body.data.token;
});
afterAll(async () => {
  await stopIdent();
  await ctx.close();
});

describe('Fase 06 — token criado no Bit é encaminhado ao Ident depois de confirmado na Solana', () => {
  it('criar token → confirmar transação → registrar identidade (dados vêm da rede, vínculo com o emissor, assinatura, horário e validação)', async () => {
    const m = mintOnChain();
    const r = await report(m);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ enabled: true, created: true, stage: 'registered', assetId: `solana-devnet:${m.mint}`, eventId: `kiryat.token.issued:solana-devnet:${m.mint}` });
    // status de validação registrado: cada conferência on-chain e o que foi lido da rede
    expect(r.body.data.validation.checks.every((c: any) => c.ok)).toBe(true);
    expect(r.body.data.validation.checks.map((c: any) => c.name)).toEqual(expect.arrayContaining(['transaction_finalized', 'token_program_recognized', 'metadata_found', 'name_matches_declared', 'symbol_matches_declared', 'decimals_match_declared']));
    expect(r.body.data.validation.onchain).toMatchObject({ tokenProgram: TOKEN_PROGRAM_ID.toBase58(), name: 'Moeda Fase Seis', symbol: 'MFS', decimals: 9, slot: 4242, blockTime: '2026-12-22T10:00:00.000Z', metadataUri: 'https://exemplo.invalid/md.json' });
    // registrada NÃO é verificada
    expect(r.body.data.identity).toEqual({ confirmation: 'finalized', registration: 'registered', verification: 'pending_verification' });

    // no Ident: um token, ligado ao emissor do usuário, com assinatura e horário da transação
    const [t, ...rest] = identTokens(m.mint);
    expect(rest).toHaveLength(0);
    const issuer = ident.issuers.get(t.issuerId);
    const me = (await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${tokenUser}`)).body.data;
    expect(issuer.externalRef ?? issuer.origin?.externalRef).toBe(issuerRefOf(me.id));
    expect(issuer.verification.status).toBe('unverified');
    expect(t.verification?.status ?? 'pending_verification').not.toBe('verified');
    const asset = (await new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: bitKey.priv }).getAsset('solana-devnet', m.mint))!;
    expect(asset).toMatchObject({ mintAddress: m.mint, name: 'Moeda Fase Seis', symbol: 'MFS', decimals: 9, creationSignature: m.signature });
    expect(asset.status.confirmation).toMatchObject({ state: 'finalized', slot: 4242 });
    // nenhum dado pessoal saiu do Bit
    const sent = JSON.stringify([issuer, t, asset]);
    for (const secret of [userEmail, me.name, me.id]) expect(sent).not.toContain(secret);
  });

  it('aguarda a confirmação: transação ainda não finalizada não é enviada; finalizada depois, é registrada sozinha', async () => {
    const m = mintOnChain({ finalized: false });
    const r = await report(m);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ stage: 'awaiting_confirmation', validation: null, identity: null });
    expect(identTokens(m.mint)).toHaveLength(0);
    // esperar a rede não gasta tentativa de envio
    await makeDue();
    expect((await runQueue()).body.data).toMatchObject({ waiting: 1, sent: 0 });
    expect((await rows()).find((x) => x.assetId.endsWith(m.mint))).toMatchObject({ status: 'pending', attempts: 0 });
    expect(identTokens(m.mint)).toHaveLength(0);

    m.finalized = true;
    await makeDue();
    const f = await follow(m.mint);
    expect(f.body.data).toMatchObject({ stage: 'registered', identity: { registration: 'registered', verification: 'pending_verification' } });
    expect(identTokens(m.mint)).toHaveLength(1);
  });

  it('reenviar o mesmo evento não duplica: uma linha na fila, um token e um emissor no Ident', async () => {
    const m = mintOnChain();
    expect((await report(m)).status).toBe(201);
    const issuersBefore = ident.issuers.list().length;
    for (let i = 0; i < 3; i++) {
      const again = await report(m);
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ created: false, stage: 'registered' });
    }
    // outro token do MESMO usuário reutiliza o mesmo emissor
    expect((await report(mintOnChain({ name: 'Outra Moeda', symbol: 'OTR' }))).status).toBe(201);
    await makeDue();
    expect((await runQueue()).body.data).toMatchObject({ processed: 0, sent: 0 });
    expect((await rows()).filter((x) => x.assetId.endsWith(m.mint))).toHaveLength(1);
    expect(identTokens(m.mint)).toHaveLength(1);
    expect(ident.issuers.list().length).toBe(issuersBefore);
  });

  it('falha de comunicação: Ident fora do ar guarda o evento; quando volta, é entregue uma vez só', async () => {
    const m = mintOnChain();
    await stopIdent();
    const r = await report(m);
    expect(r.status).toBe(201); // a criação do token nunca depende do Ident
    expect(r.body.data.stage).toBe('sending');
    expect(r.body.data.lastError).toMatch(/^IDENT_UNREACHABLE|^IDENT_TIMEOUT/);
    expect(r.body.data.validation.onchain.symbol).toBe('MFS'); // a conferência on-chain já ficou registrada
    await makeDue();
    expect((await runQueue()).body.data).toMatchObject({ retried: 1, sent: 0 });
    expect(identTokens(m.mint)).toHaveLength(0);

    await startIdent();
    await makeDue();
    expect((await runQueue()).body.data).toMatchObject({ sent: 1 });
    await makeDue();
    expect((await runQueue()).body.data).toMatchObject({ processed: 0 });
    expect((await follow(m.mint)).body.data.stage).toBe('registered');
    expect(identTokens(m.mint)).toHaveLength(1);
  });

  it('RPC da Solana fora do ar no Bit: nada é enviado e nada é recusado; recupera sozinho', async () => {
    const m = mintOnChain();
    chain.down = true;
    const r = await report(m);
    expect(r.body.data.stage).toBe('awaiting_confirmation');
    expect(identTokens(m.mint)).toHaveLength(0);
    chain.down = false;
    await makeDue();
    expect((await follow(m.mint)).body.data.stage).toBe('registered');
  });

  it('nada é marcado como registrado sem passar na conferência on-chain', async () => {
    const casos: Array<[string, Minted, Record<string, unknown>]> = [
      ['CREATION_TX_FAILED', mintOnChain({ failed: true }), {}],
      ['TX_NOT_FROM_PLATFORM_PROGRAM', mintOnChain({ program: false }), {}],
      ['TOKEN_WITHOUT_ONCHAIN_METADATA', mintOnChain({ name: null, symbol: null }), { name: 'Nome Só No Navegador', symbol: 'NAV' }],
      ['DECLARED_DATA_DIFFERS_FROM_CHAIN', mintOnChain(), { symbol: 'USDC' }],
      ['DECLARED_DATA_DIFFERS_FROM_CHAIN', mintOnChain(), { decimals: 6 }],
    ];
    for (const [code, m, body] of casos) {
      const r = await report(m, body);
      expect(r.body.data.stage, code).toBe('rejected');
      expect(r.body.data.lastError, code).toContain(code);
      expect(r.body.data.identity, code).toBeNull();
      expect(identTokens(m.mint), code).toHaveLength(0);
    }
    // assinatura de OUTRA transação (finalizada) não serve para este mint
    const outro = mintOnChain();
    const alvo = mintOnChain({ finalized: false });
    const r = await report({ ...alvo, signature: outro.signature });
    expect(r.body.data.lastError).toContain('TX_DOES_NOT_CREATE_MINT');
    expect(identTokens(alvo.mint)).toHaveLength(0);
  });

  it('nome longo: o contrato grava só os 32 primeiros caracteres; o declarado completo não é tratado como divergência', async () => {
    const full = 'Moeda Com Um Nome Bem Comprido Demais Para Caber';
    const m = mintOnChain({ name: full.slice(0, 32) });
    const r = await report(m, { name: full });
    expect(r.body.data.stage).toBe('registered');
    expect(identTokens(m.mint)[0].name).toBe(full.slice(0, 32)); // vale o que está na rede
    // mas um nome curto diferente continua sendo divergência
    const n = mintOnChain({ name: 'Moeda A' });
    expect((await report(n, { name: 'Moeda A Falsa' })).body.data.stage).toBe('rejected');
    // regressão: nome de 10+ caracteres que NÃO foi cortado pelo contrato não ganha tolerância de prefixo
    const p = mintOnChain({ name: 'Moeda Original' });
    expect((await report(p, { name: 'Moeda Original Falsificada' })).body.data.lastError).toContain('DECLARED_DATA_DIFFERS_FROM_CHAIN');
    const s = mintOnChain({ symbol: 'ABCDEFGHIJ' });
    expect((await report(s, { symbol: 'ABCDEFGHIJKL' })).body.data.stage).toBe('registered'); // símbolo no limite de 10: cortado pelo contrato
  });

  it('transação que nunca finaliza: depois do prazo a captura é encerrada (dead), sem nunca ter sido enviada', async () => {
    const m = mintOnChain({ finalized: false });
    await report(m);
    await ctx.registryOutbox!.get(`kiryat.token.issued:solana-devnet:${m.mint}`);
    const row = (await rows()).find((x) => x.assetId.endsWith(m.mint))!;
    const p = row.payload as any;
    await ctx.database.db.update(integrationOutbox).set({ payload: { ...p, capture: { ...p.capture, capturedAt: new Date(Date.now() - 31 * 60_000).toISOString() } }, nextAttemptAt: new Date(Date.now() - 1000) });
    await runQueue();
    expect((await follow(m.mint)).body.data.stage).toBe('dead');
    expect(identTokens(m.mint)).toHaveLength(0);
  });

  it('entrada inválida e acesso: mint/assinatura malformados 400; sem login 401; conta fora da lista 403; fila exige o segredo', async () => {
    const m = mintOnChain();
    const before = (await rows()).length;
    expect((await report(m, { mint: 'nao-e-um-mint' })).body.error.code).toBe('INVALID_CAPTURE');
    expect((await report(m, { signature: m.mint })).body.error.code).toBe('INVALID_CAPTURE');
    expect((await request(ctx.app).post('/api/factory/created').send({ mint: m.mint, signature: m.signature })).status).toBe(401);
    const estranho = (await request(ctx.app).post('/api/auth/register').send(registerBody())).body.data.token;
    const negado = await report(m, {}, estranho);
    expect(negado.status).toBe(403);
    expect(negado.body.error.code).toBe('CONTRATO_FORBIDDEN');
    expect((await request(ctx.app).post('/api/factory/registry/process')).status).toBe(401);
    expect((await follow(solanaAddress())).status).toBe(404);
    expect((await rows()).length).toBe(before);
  });

  it('integração desligada (padrão): as rotas respondem enabled:false, nada é gravado e as rotas existentes do contrato seguem iguais', async () => {
    const off = await buildTestApp({ CONTRATO_EMAILS: userEmail });
    try {
      expect(off.registryOutbox).toBeNull();
      const t = (await request(off.app).post('/api/auth/register').send(registerBody({ email: userEmail }))).body.data.token;
      const m = mintOnChain();
      const r = await request(off.app).post('/api/factory/created').set('Authorization', `Bearer ${t}`).send({ mint: m.mint, signature: m.signature });
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ enabled: false });
      expect(await off.database.db.select().from(integrationOutbox)).toHaveLength(0);
    } finally {
      await off.close();
    }
  });
});

describe('leitura on-chain real (SolanaCreationInspector) com contas no layout do SPL Token e do Metaplex', () => {
  const METAPLEX = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
  const programId = new PublicKey(PROGRAM);
  const str = (s: string, pad: number) => { const b = Buffer.alloc(4 + pad); b.writeUInt32LE(pad, 0); b.write(s, 4, 'utf8'); return b; };
  function world(over: { owner?: PublicKey; metadata?: boolean; vault?: boolean; txErr?: unknown; mintSigns?: boolean; program?: boolean; finalized?: boolean } = {}) {
    const mint = new PublicKey(solanaAddress());
    const creator = new PublicKey(solanaAddress());
    const signature = sig();
    const data = Buffer.alloc(MINT_SIZE);
    MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 21_000_000_000_000_000n, decimals: 9, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
    const md = PublicKey.findProgramAddressSync([Buffer.from('metadata'), METAPLEX.toBuffer(), mint.toBuffer()], METAPLEX)[0];
    const vault = PublicKey.findProgramAddressSync([Buffer.from('mf_pool'), mint.toBuffer()], programId)[0];
    const accounts = new Map<string, any>([[mint.toBase58(), { owner: over.owner ?? TOKEN_PROGRAM_ID, data, lamports: 1, executable: false }]]);
    if (over.metadata !== false) accounts.set(md.toBase58(), { owner: METAPLEX, lamports: 1, executable: false, data: Buffer.concat([Buffer.from([4]), creator.toBuffer(), mint.toBuffer(), str('Moeda Real', 32), str('MRL', 10), str('https://exemplo.invalid/m.json', 200), Buffer.alloc(40)]) });
    if (over.vault !== false) accounts.set(vault.toBase58(), { owner: programId, lamports: 1, executable: false, data: Buffer.alloc(200) });
    const keys = [creator, ...(over.mintSigns === false ? [] : [mint]), ...(over.program === false ? [] : [programId]), ...(over.mintSigns === false ? [mint] : [])];
    const commitments: string[] = [];
    const connection: any = {
      async getTransaction(s: string, o: any) {
        commitments.push(o.commitment);
        if (s !== signature || over.finalized === false) return null;
        return { slot: 777, blockTime: 1798000000, meta: { err: over.txErr ?? null }, transaction: { message: { header: { numRequiredSignatures: over.mintSigns === false ? 1 : 2 }, getAccountKeys: () => ({ length: keys.length, get: (i: number) => keys[i] }) } } };
      },
      async getAccountInfo(k: PublicKey, c: string) { commitments.push(c); return accounts.get(k.toBase58()) ?? null; },
    };
    return { insp: new SolanaCreationInspector({ network: 'solana-devnet', programId: PROGRAM, connection }), mint: mint.toBase58(), creator: creator.toBase58(), signature, vault: vault.toBase58(), commitments };
  }

  it('criação válida: lê tudo da rede, sempre em finalized', async () => {
    const w = world();
    const r = await w.insp.inspect({ network: 'solana-devnet', mintAddress: w.mint, signature: w.signature });
    expect(r).toMatchObject({ state: 'finalized', slot: 777, feePayer: w.creator, tokenProgram: TOKEN_PROGRAM_ID.toBase58(), tokenStandard: 'SPL Token', decimals: 9, supplyRaw: '21000000000000000', mintAuthority: null, name: 'Moeda Real', symbol: 'MRL', metadataUri: 'https://exemplo.invalid/m.json', programId: PROGRAM, poolAddress: w.vault });
    if (r.state === 'finalized') { expect(r.blockTime!.toISOString()).toBe(new Date(1798000000 * 1000).toISOString()); expect(r.checks.every((c) => c.ok)).toBe(true); }
    expect(new Set(w.commitments)).toEqual(new Set(['finalized']));
  });

  it('recusas e esperas', async () => {
    const run = async (over: Parameters<typeof world>[0], network: any = 'solana-devnet') => { const w = world(over); return w.insp.inspect({ network, mintAddress: w.mint, signature: w.signature }); };
    expect(await run({ finalized: false })).toEqual({ state: 'not_finalized' });
    expect(await run({ txErr: { InstructionError: [0, 'Custom'] } })).toMatchObject({ state: 'invalid', reason: 'CREATION_TX_FAILED' });
    expect(await run({ mintSigns: false })).toMatchObject({ state: 'invalid', reason: 'TX_DOES_NOT_CREATE_MINT' });
    expect(await run({ program: false })).toMatchObject({ state: 'invalid', reason: 'TX_NOT_FROM_PLATFORM_PROGRAM' });
    expect(await run({ owner: new PublicKey(solanaAddress()) })).toMatchObject({ state: 'invalid', reason: 'NOT_A_TOKEN_MINT' });
    expect(await run({}, 'solana')).toMatchObject({ state: 'invalid', reason: 'NETWORK_MISMATCH' });
    expect(await run({ metadata: false })).toMatchObject({ state: 'finalized', name: null, symbol: null, metadataUri: null });
    expect(await run({ vault: false })).toMatchObject({ state: 'finalized', poolAddress: null });
  });

  it('metadados corrompidos não derrubam a leitura', () => {
    expect(parseMetaplexMetadata(Buffer.alloc(10))).toBeNull();
    const b = Buffer.alloc(80); b.writeUInt32LE(999999, 65);
    expect(parseMetaplexMetadata(b)).toBeNull();
  });
});
