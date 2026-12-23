/**
 * Fase 05 — Kiryat Universal Token Registry: comunicação Kiryat Bit → Kiryat Ident.
 *
 * O Kiryat Ident usado aqui é o REAL (código de ../kiryat-identity-trust), servindo HTTP numa porta local,
 * com OAuth de verdade. Só a blockchain é substituída por um leitor de teste (a suíte roda sem rede).
 */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from './helpers.js';
import { createDatabase } from '../src/db/client.js';
import { integrationOutbox } from '../src/db/integration-schema.js';
import { loadEnv } from '../src/config/env.js';
import { IdentClient, IdentError, createIdentClientFromEnv, normalizePrivateKeyPem } from '../src/modules/registry/ident-client.js';
import { ASSET_SCHEMA, AssetRecordSchema, TOKEN_ISSUED_V2, TokenIssuedV2Schema, assetIdOf, buildTokenIssuedEvent, fieldProblems, networkFromCluster, tokenIssuedEventId, type TokenIssuedInput } from '../src/modules/registry/kutr.js';
import { RegistryOutbox } from '../src/modules/registry/outbox.service.js';
import { createLogger } from '../src/shared/logger.js';
import { solanaAddress } from './helpers.js';
import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';

const IDENT_SRC = '../../kiryat-identity-trust';
const V = JSON.parse(readFileSync(new URL('../../contratos/kutr/v1/vetores.json', import.meta.url), 'utf8'));
const logger = createLogger('silent');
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
const signature = () => bs58.encode(randomBytes(64));
const ISSUER = { externalRef: 'usr_mfrggzdfmztwq2lk', name: 'Criadora Exemplo', subjectType: 'natural_person' as const };

interface Chain {
  tokens: Record<string, any>;
  txs: Map<string, any>;
  down: boolean;
}

let ident: any; // container do Kiryat Ident real
let chain: Chain;
let server: Server | null = null;
let port: number;
let baseUrl: string;
let bitKey: { priv: string; pub: string };
let database: Awaited<ReturnType<typeof createDatabase>>;
let clock: number;
const now = () => new Date(clock);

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
function client(over: Partial<ConstructorParameters<typeof IdentClient>[0]> = {}) {
  return new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: bitKey.priv, timeoutMs: 3000, ...over });
}
function outbox(c: IdentClient | null = client(), opts = {}) {
  return new RegistryOutbox(database.db, c, logger, { now, baseDelayMs: 30_000, maxAttempts: 4, ...opts });
}
/** Publica um mint "na rede" e devolve os dados de criação que o Bit teria em mãos. */
function createdToken(over: Partial<TokenIssuedInput> = {}, { onchain = true, finalized = true } = {}): TokenIssuedInput {
  const mintAddress = solanaAddress();
  const creatorWallet = solanaAddress();
  const creationSignature = signature();
  const input: TokenIssuedInput = { network: 'solana', mintAddress, name: 'Moeda Teste', symbol: 'MTS', decimals: 9, supplyRaw: '1000000000000000', creatorWallet, creationSignature, finalizedSlot: 880, ...over };
  if (onchain) {
    chain.tokens[input.mintAddress] = { standard: 'SPL Token', decimals: input.decimals, name: input.name, symbol: input.symbol, totalSupplyRaw: input.supplyRaw, authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: 900 } };
  }
  if (finalized) chain.txs.set(input.creationSignature, { slot: input.finalizedSlot, blockTime: '2026-12-21T09:00:00.000Z', err: null, accountKeys: [{ pubkey: input.creatorWallet, signer: true }, { pubkey: input.mintAddress, signer: true }] });
  return input;
}
const rows = () => database.db.select().from(integrationOutbox);

beforeAll(async () => {
  const { createKiryat } = await import(/* @vite-ignore */ `${IDENT_SRC}/src/index.js`);
  const { Store } = await import(/* @vite-ignore */ `${IDENT_SRC}/src/core/store.js`);
  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  chain = { tokens: {}, txs: new Map(), down: false };
  const rpcDown = () => Object.assign(new Error('RPC fora do ar'), { code: 'RPC_UNAVAILABLE' });
  const reader = {
    family: 'solana',
    async readToken({ address }: { address: string }) {
      if (chain.down) throw rpcDown();
      const t = chain.tokens[address];
      if (!t) throw Object.assign(new Error('mint não encontrado'), { code: 'MINT_NOT_FOUND', status: 404 });
      return t;
    },
    async readAccountRaw() {
      if (chain.down) throw rpcDown();
      return null;
    },
    async readTransaction({ signature: s }: { signature: string }) {
      if (chain.down) throw rpcDown();
      return chain.txs.get(s) ?? null;
    },
  };
  ident = createKiryat({ store: new Store(), chainReaders: { solana: reader }, dataKey: 'ab'.repeat(32), serviceAuth: { signingKeyPem: pem().priv, issuer: baseUrl } });
  bitKey = pem();
  ident.serviceAuth.createClient({ clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: bitKey.pub }, 'operador');
  await startIdent();
  database = await createDatabase('memory://');
  await database.migrate();
  clock = Date.now();
});
afterAll(async () => {
  await stopIdent();
  await database.close();
});

describe('contrato (vetores compartilhados com o Ident e o Scan)', () => {
  const setPath = (obj: any, path: string, value: unknown, unset: boolean) => {
    const o = structuredClone(obj);
    const ks = path.split('.');
    let c = o;
    for (const k of ks.slice(0, -1)) c = c[k];
    if (unset) delete c[ks.at(-1)!];
    else c[ks.at(-1)!] = value;
    return o;
  };
  it('identificadores canônicos', () => {
    const i = V.identificadores;
    expect(assetIdOf(i.network, i.mintAddress)).toBe(i.assetId);
    expect(tokenIssuedEventId(i.network, i.mintAddress)).toBe(i.eventId);
    expect(networkFromCluster('mainnet')).toBe('solana');
    expect(networkFromCluster('mainnet-beta')).toBe('solana');
    expect(networkFromCluster('devnet')).toBe(i.devnet.network);
    expect(() => networkFromCluster('testnet')).toThrow(/rede canônica/);
    expect(TOKEN_ISSUED_V2).toBe(V.schemaEvento);
    expect(ASSET_SCHEMA).toBe(V.schemaAtivo);
  });
  it('evento válido passa', () => {
    expect(TokenIssuedV2Schema.safeParse(V.eventoValido).success).toBe(true);
  });
  it.each(V.eventosInvalidos as { nome: string; set?: string; unset?: string; valor?: unknown; campo: string }[])('evento inválido: $nome', (c) => {
    const r = TokenIssuedV2Schema.safeParse(setPath(V.eventoValido, (c.set ?? c.unset)!, c.valor, !!c.unset));
    expect(r.success).toBe(false);
    if (!r.success) expect(fieldProblems(r.error).map((f) => f.field)).toContain(c.campo);
  });
  it('remetente estrito: campo desconhecido não sai do Bit', () => {
    const r = TokenIssuedV2Schema.safeParse({ ...V.eventoValido, token: { ...V.eventoValido.token, cpf: '00000000000' } });
    expect(r.success).toBe(false);
  });
});

describe('Kiryat Bit → Kiryat Ident (Ident real, OAuth real)', () => {
  it('1. registro de token: grava, envia autenticado e recebe o registro canônico', async () => {
    const input = createdToken();
    const ob = outbox();
    const q = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    expect(q.created).toBe(true);
    expect(q.row.status).toBe('pending');
    expect(q.row.eventId).toBe(`kiryat.token.issued:solana:${input.mintAddress}`);
    expect(q.row.assetId).toBe(`solana:${input.mintAddress}`);
    // gravado ≠ enviado: até processar, o Ident não conhece o ativo
    expect(await client().getAsset('solana', input.mintAddress)).toBeNull();

    expect(await ob.processDue()).toMatchObject({ enabled: true, processed: 1, sent: 1, retried: 0, rejected: 0 });
    const row = await ob.get(q.row.eventId);
    expect(row.status).toBe('sent');
    expect(row.attempts).toBe(1);
    expect(row.sentAt).not.toBeNull();

    const asset = await client().getAsset('solana', input.mintAddress);
    expect(AssetRecordSchema.safeParse(asset).success).toBe(true);
    expect(asset).toMatchObject({ schema: ASSET_SCHEMA, assetId: `solana:${input.mintAddress}`, network: 'solana', cluster: 'mainnet-beta', mintAddress: input.mintAddress, name: 'Moeda Teste', symbol: 'MTS', decimals: 9, creationSignature: input.creationSignature });
    // as dimensões não se confundem: identidade registrada, transação conferida na rede, identidade NÃO verificada, indexação não informada
    expect(asset!.status.created).toMatchObject({ state: 'reported', reportedBy: 'kiryat-bit' });
    expect(asset!.status.confirmation).toMatchObject({ state: 'finalized', slot: 880 });
    expect(asset!.status.identityRegistration.state).toBe('registered');
    expect(asset!.status.identityVerification.state).toBe('pending_verification');
    expect(asset!.status.indexing.state).toBe('not_reported');
    // o Bit é plataforma, não emissor; o candidato a emissor nasce não verificado
    const token = ident.tokens.getByKey(`solana:${input.mintAddress}`);
    expect(ident.tokens.roles(token).platform).toMatchObject({ id: 'kiryat-bit', isIssuer: false });
    expect(ident.issuers.get(token.issuerId).verification.status).toBe('unverified');
  });

  it('1b. identidade registrada com transação ainda NÃO finalizada na rede fica marcada como tal', async () => {
    const input = createdToken({}, { finalized: false });
    const ob = outbox();
    await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    await ob.processDue();
    const asset = await client().getAsset('solana', input.mintAddress);
    expect(asset!.status.identityRegistration.state).toBe('registered');
    expect(asset!.status.confirmation.state).toBe('not_finalized');
  });

  it('2. reenvio do mesmo evento não duplica nada (na fila e no Ident)', async () => {
    const input = createdToken();
    const ob = outbox();
    const event = buildTokenIssuedEvent(input);
    const a = await ob.enqueueTokenIssued({ issuer: ISSUER, event });
    const b = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent({ ...input, occurredAt: new Date(clock + 5000) }) });
    expect(b.created).toBe(false);
    expect(b.row.id).toBe(a.row.id);
    await ob.processDue();
    expect((await rows()).filter((r) => r.assetId === `solana:${input.mintAddress}`)).toHaveLength(1);
    // resposta perdida → o Bit envia de novo direto: o Ident responde o mesmo registro, marcado como idempotente
    const issuer = await client().ensureIssuer(ISSUER, 'solana');
    expect(issuer.created).toBe(false);
    const again = await client().sendTokenIssued({ ...event, issuerId: issuer.issuerId });
    expect(again.idempotent).toBe(true);
    expect(again.asset.assetId).toBe(`solana:${input.mintAddress}`);
    expect(ident.tokens.list({}).items?.length ?? ident.tokens.all().length).toBe(ident.tokens.all().length);
    expect(ident.tokens.all().filter((t: any) => t.address === input.mintAddress)).toHaveLength(1);
    // reprocessar a fila não reenvia o que já foi entregue
    clock += 3_600_000;
    expect((await ob.processDue()).processed).toBe(0);
  });

  it('3. mint inválido: formato errado nem entra na fila; mint inexistente na rede é recusado pelo Ident', async () => {
    const ob = outbox();
    for (const mintAddress of ['nao-e-base58-0OIl', '0x52908400098527886E0F7030069857D2E4169EE7', bs58.encode(randomBytes(31)), '']) {
      expect(() => buildTokenIssuedEvent({ ...createdToken({}, { onchain: false }), mintAddress })).toThrowError(expect.objectContaining({ code: 'INVALID_EVENT', status: 400 }));
    }
    const before = (await rows()).length;
    await expect(ob.enqueueTokenIssued({ issuer: ISSUER, event: { ...buildTokenIssuedEvent(createdToken()), token: { network: 'solana', mintAddress: 'xyz', name: 'A', symbol: 'A', decimals: 9, supplyRaw: '1' } } })).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    expect((await rows()).length).toBe(before);

    // endereço bem formado, mas não existe mint nesse endereço
    const ghost = createdToken({}, { onchain: false });
    const q = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(ghost) });
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 0, rejected: 1 });
    const row = await ob.get(q.row.eventId);
    expect(row.status).toBe('rejected');
    expect(row.lastError).toMatch(/^MINT_NOT_FOUND_ONCHAIN/);
    expect(await client().getAsset('solana', ghost.mintAddress)).toBeNull();
    // recusa definitiva não é repetida às cegas
    clock += 3_600_000;
    expect((await ob.processDue()).processed).toBe(0);
    // id de ativo inválido na consulta
    await expect(client().getAsset('solana', 'xyz')).rejects.toMatchObject({ code: 'INVALID_ASSET_ID', status: 400, retryable: false });
  });

  it('4. evento incompleto: recusado no Bit com a lista de campos; e o Ident também recusa se chegar direto', async () => {
    const ob = outbox();
    const full = buildTokenIssuedEvent(createdToken());
    const { provenance: _p, confirmation: _c, ...semProvenienciaNemConfirmacao } = full;
    const err: any = await ob.enqueueTokenIssued({ issuer: ISSUER, event: semProvenienciaNemConfirmacao }).catch((e) => e);
    expect(err.code).toBe('INVALID_EVENT');
    expect(err.details.fields.map((f: any) => f.field).sort()).toEqual(['confirmation', 'provenance']);
    await expect(ob.enqueueTokenIssued({ issuer: { ...ISSUER, externalRef: '52998224725' }, event: full })).rejects.toMatchObject({ code: 'INVALID_ISSUER' });
    await expect(ob.enqueueTokenIssued({ issuer: { name: 'X Y', subjectType: 'natural_person' }, event: full })).rejects.toMatchObject({ code: 'INVALID_ISSUER' });

    // defesa em profundidade: o mesmo evento incompleto enviado direto ao Ident é recusado lá, com os campos
    const issuer = await client().ensureIssuer(ISSUER, 'solana');
    const direct: any = await client().sendTokenIssued({ ...semProvenienciaNemConfirmacao, issuerId: issuer.issuerId } as any).catch((e) => e);
    expect(direct).toBeInstanceOf(IdentError);
    expect(direct).toMatchObject({ code: 'INVALID_EVENT', status: 400, retryable: false });
    expect(direct.details.fields.map((f: any) => f.field)).toEqual(expect.arrayContaining(['provenance', 'confirmation']));
    expect(await client().getAsset('solana', full.token.mintAddress)).toBeNull();
  });

  it('5 e 6. falha de comunicação não perde o evento; recuperação entrega depois, uma vez só', async () => {
    const input = createdToken();
    const ob = outbox();
    const q = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });

    await stopIdent(); // Ident fora do ar (conexão recusada de verdade)
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 0, retried: 1, rejected: 0, dead: 0 });
    let row = await ob.get(q.row.eventId);
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(1);
    expect(row.lastError).toMatch(/^IDENT_UNREACHABLE/);
    expect(row.nextAttemptAt.getTime()).toBe(clock + 30_000);
    // antes do prazo não insiste
    clock += 10_000;
    expect((await ob.processDue()).processed).toBe(0);
    // segunda falha: espera dobra
    clock += 20_000;
    expect(await ob.processDue()).toMatchObject({ processed: 1, retried: 1 });
    row = await ob.get(q.row.eventId);
    expect(row.attempts).toBe(2);
    expect(row.nextAttemptAt.getTime()).toBe(clock + 60_000);

    await startIdent(); // Ident de volta
    expect((await ob.processDue()).processed).toBe(0); // ainda dentro da espera
    clock += 60_000;
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 1 });
    row = await ob.get(q.row.eventId);
    expect(row.status).toBe('sent');
    expect(row.attempts).toBe(3);
    expect(row.lastError).toBeNull();
    expect((row.result as any).asset.assetId).toBe(`solana:${input.mintAddress}`);
    expect(ident.tokens.all().filter((t: any) => t.address === input.mintAddress)).toHaveLength(1);
  });

  it('5b. rede Solana indisponível no Ident é falha temporária (503), não "mint inválido"; recupera sozinho', async () => {
    const input = createdToken();
    const ob = outbox();
    const q = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    chain.down = true;
    expect(await ob.processDue()).toMatchObject({ processed: 1, retried: 1, rejected: 0 });
    expect((await ob.get(q.row.eventId)).lastError).toMatch(/^CHAIN_UNAVAILABLE/);
    expect(ident.store.has('tokens', `solana:${input.mintAddress}`)).toBe(false);
    chain.down = false;
    clock += 30_000;
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 1 });
  });

  it('5c. credencial revogada: o evento espera; chave nova cadastrada, é entregue', async () => {
    const input = createdToken();
    const outra = pem();
    const ob = outbox(client({ privateKeyPem: outra.priv })); // chave que o Ident não conhece
    const q = await ob.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    expect(await ob.processDue()).toMatchObject({ processed: 1, retried: 1, rejected: 0 });
    expect((await ob.get(q.row.eventId)).lastError).toMatch(/^IDENT_AUTH_INVALID_CLIENT/);
    ident.serviceAuth.addKey('kiryat-bit', outra.pub, 'operador'); // rotação: operador cadastra a chave nova
    clock += 30_000;
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 1 });
  });

  it('6b. tentativas esgotadas viram "dead" e só voltam por decisão explícita', async () => {
    const input = createdToken();
    const semIdent = outbox(client({ baseUrl: `http://127.0.0.1:${await freePort()}` }), { maxAttempts: 2 });
    const q = await semIdent.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    expect(await semIdent.processDue()).toMatchObject({ retried: 1 });
    clock += 3_600_000;
    expect(await semIdent.processDue()).toMatchObject({ dead: 1 });
    expect((await semIdent.get(q.row.eventId)).status).toBe('dead');
    clock += 3_600_000;
    const ob = outbox();
    expect((await ob.processDue()).processed).toBe(0);
    await expect(ob.requeue('kiryat.token.issued:solana:inexistente')).rejects.toMatchObject({ code: 'OUTBOX_NOT_REQUEUABLE' });
    expect((await ob.requeue(q.row.eventId)).status).toBe('pending');
    expect(await ob.processDue()).toMatchObject({ processed: 1, sent: 1 });
  });

  it('integração desligada (padrão): o evento fica guardado e nada é enviado', async () => {
    const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'memory://', IDENT_ENABLED: undefined, IDENT_API_URL: undefined, IDENT_CLIENT_ID: undefined, IDENT_CLIENT_PRIVATE_KEY: undefined });
    expect(env.IDENT_ENABLED).toBe(false);
    expect(createIdentClientFromEnv(env)).toBeNull();
    const input = createdToken();
    const off = outbox(null);
    const q = await off.enqueueTokenIssued({ issuer: ISSUER, event: buildTokenIssuedEvent(input) });
    expect(await off.processDue()).toEqual({ enabled: false, processed: 0, sent: 0, retried: 0, rejected: 0, dead: 0, waiting: 0 });
    expect((await off.get(q.row.eventId)).status).toBe('pending');
    expect(await client().getAsset('solana', input.mintAddress)).toBeNull();
  });

  it('configuração: ligada exige URL, cliente e chave; https em produção', () => {
    const base = { NODE_ENV: 'test', DATABASE_URL: 'memory://', IDENT_ENABLED: 'true', IDENT_API_URL: undefined, IDENT_CLIENT_ID: undefined, IDENT_CLIENT_PRIVATE_KEY: undefined };
    expect(() => loadEnv(base)).toThrow(/IDENT_API_URL/);
    const ok = loadEnv({ ...base, IDENT_API_URL: baseUrl, IDENT_CLIENT_ID: 'kiryat-bit', IDENT_CLIENT_PRIVATE_KEY: bitKey.priv.replace(/\n/g, '\\n') });
    const c = createIdentClientFromEnv(ok)!;
    expect(c.keyId).toMatch(/^kkey_[0-9a-f]{24}$/);
    expect(() => new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string })).toThrow(/Ed25519/);
  });

  it('chave colada num campo de uma linha só continua válida; chave ilegível desliga a integração sem derrubar o site (ERR-023)', async () => {
    const kid = new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: bitKey.priv }).keyId;
    const body = bitKey.priv.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const variants = [
      bitKey.priv.replace(/\n/g, ' '), // quebras de linha viraram espaços
      bitKey.priv.replace(/\n/g, '\r\n'),
      '"' + bitKey.priv.replace(/\n/g, '\\n') + '"', // entre aspas, com \n literais
      body, // só o miolo em base64
      '  ' + bitKey.priv.trim() + '  ',
    ];
    for (const v of variants) expect(new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: v }).keyId).toBe(kid);
    expect(normalizePrivateKeyPem(bitKey.priv.replace(/\n/g, ' '))).toBe(bitKey.priv.trim() + '\n');
    // lixo continua sendo recusado, e chave de outro tipo também
    expect(() => new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: 'isto não é uma chave' })).toThrow();
    expect(() => new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: body.slice(0, 20) })).toThrow();

    // site com a variável estragada: sobe, responde, e a integração fica desligada
    const t = await buildTestApp({ IDENT_ENABLED: 'true', IDENT_API_URL: baseUrl, IDENT_CLIENT_ID: 'kiryat-bit', IDENT_CLIENT_PRIVATE_KEY: 'isto não é uma chave', FACTORY_CLUSTER: 'devnet' });
    expect((await request(t.app).get('/health')).status).toBe(200);
    expect(t.registryOutbox ?? null).toBeNull();
    await t.close();
  });

  it('o Bit não consegue ler a prova de controle nem agir fora do seu escopo', async () => {
    const r = await fetch(`${baseUrl}/api/v1/service/tokens/solana/${solanaAddress()}/control`, { headers: { authorization: `Bearer ${await (client() as any).accessToken()}` } });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe('INSUFFICIENT_SCOPE');
  });
});
