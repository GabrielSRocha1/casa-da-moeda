/**
 * VERIFICAÇÃO AO VIVO do Kiryat Universal Token Registry — os três sistemas reais, com a rede Solana de verdade.
 *
 *   cd backend && node --import tsx ../integracao/registro-ao-vivo.mts
 *
 * O que é real: o código do Ident (HTTP + OAuth), o cliente e a fila do Kiryat Bit, o Scan, e TODAS as leituras da
 * mainnet (somente leitura, RPC público). O que é descartável: o Ident e o banco sobem em memória só para esta
 * execução — nada é gravado em disco, em produção ou na blockchain. O emissor usado é um candidato de teste.
 */
import { generateKeyPairSync } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../backend/src/db/client.js';
import { IdentClient } from '../backend/src/modules/registry/ident-client.js';
import { buildTokenIssuedEvent } from '../backend/src/modules/registry/kutr.js';
import { RegistryOutbox } from '../backend/src/modules/registry/outbox.service.js';
import { createLogger } from '../backend/src/shared/logger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const MINT = process.argv[2] ?? 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK'; // cofre real do verum_protocol na mainnet
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => res(port)); }); });
const rpc = async (method: string, params: unknown[]) => { const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = (await r.json()) as any; if (j.error) throw new Error(`${method}: ${j.error.message}`); return j.result; };
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };

const ident = (p: string) => import(/* @vite-ignore */ `${ROOT.replace(/\\/g, '/')}/kiryat-identity-trust/src/${p}`.replace(/^([A-Za-z]):/, 'file:///$1:'));
const { createKiryat } = await ident('index.js'); const { Store } = await ident('core/store.js'); const { createApp } = await ident('api/app.js'); const { SolanaReader } = await ident('chain/readers.js');

// ---- 1) Kiryat Ident real, em memória, lendo a mainnet ----
const port = await freePort(); const baseUrl = `http://127.0.0.1:${port}`;
const reader = new SolanaReader({ rpcUrls: { solana: [RPC] } });
const k = createKiryat({ store: new Store(), chainReaders: { solana: reader }, dataKey: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('hex'), serviceAuth: { signingKeyPem: pem().priv, issuer: baseUrl } });
const bit = pem(); const scanKey = pem();
k.serviceAuth.createClient({ clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: bit.pub }, 'verificacao');
k.serviceAuth.createClient({ clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], publicKeyPem: scanKey.pub }, 'verificacao');
const server = createApp(k).createServer(); await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()));

try {
  // ---- 2) dados de criação lidos da rede (é o que o Bit terá em mãos ao criar um token) ----
  const obs = await reader.readToken({ network: 'solana', address: MINT }); await sleep(1500);
  const sigs: any[] = await rpc('getSignaturesForAddress', [MINT, { limit: 1000, commitment: 'finalized' }]); await sleep(1500);
  const first = sigs.at(-1); // mais antiga = criação do mint (até 1000 assinaturas)
  const tx = await reader.readTransaction({ network: 'solana', signature: first.signature }); await sleep(1500);
  const creator = tx.accountKeys[0].pubkey;
  console.log(`ativo real: ${obs.name} (${obs.symbol}) · mint ${MINT}\ncriação: ${first.signature.slice(0, 16)}… · slot ${first.slot} · pagador ${creator}\n`);
  check('transação de criação lida da rede está finalizada e sem erro', !!tx && tx.err === null && sigs.length < 1000, `${sigs.length} assinaturas no histórico do mint`);

  // ---- 3) Kiryat Bit: evento → fila → envio autenticado ao Ident ----
  const database = await createDatabase('memory://'); await database.migrate();
  const client = new IdentClient({ baseUrl, clientId: 'kiryat-bit', privateKeyPem: bit.priv, timeoutMs: 60_000 });
  const outbox = new RegistryOutbox(database.db, client, createLogger('silent'));
  const event = buildTokenIssuedEvent({ network: 'solana', mintAddress: MINT, name: obs.name, symbol: obs.symbol, decimals: obs.decimals, supplyRaw: obs.totalSupplyRaw, creatorWallet: creator, creationSignature: first.signature, finalizedSlot: first.slot });
  const issuer = { externalRef: 'usr_verificacaoaovivo', name: 'Candidato de teste (verificação ao vivo)', subjectType: 'legal_entity' as const };
  const q = await outbox.enqueueTokenIssued({ issuer, event });
  check('1. registro: evento gravado na fila com id canônico', q.created && q.row.eventId === `kiryat.token.issued:solana:${MINT}`, q.row.eventId);
  const sum = await outbox.processDue(); const row = await outbox.get(q.row.eventId);
  check('1. registro: enviado ao Ident com OAuth e aceito', sum.sent === 1 && row.status === 'sent', row.lastError ?? `tentativas: ${row.attempts}`);
  await sleep(2000);
  const a: any = await client.getAsset('solana', MINT);
  console.log(`\nregistro canônico (${a.schema}):\n  assetId ${a.assetId} · cluster ${a.cluster}\n  tokenProgram ${a.tokenProgram} (${a.tokenStandard})\n  supply ${a.supply.raw} (${a.supply.source}, slot ${a.supply.slot}) · decimais ${a.decimals}\n  metadataUri ${a.metadataUri}\n  autoridades: mint=${a.authorities.mint} freeze=${a.authorities.freeze} update=${a.authorities.update}\n  cofre(pool) ${a.poolAddress} · vault ${a.vaultAddress} · programa ${a.programId}\n  administrador do cofre ${a.authorities.poolAuthority} · upgrade do programa ${a.authorities.programUpgrade}\n  criador ${a.creator?.wallet ?? a.creator?.address} (${a.creator?.source})\n  status: criado=${a.status.created.state} · confirmação=${a.status.confirmation.state} (slot ${a.status.confirmation.slot}) · identidade registrada=${a.status.identityRegistration.state} · verificada=${a.status.identityVerification.state} · indexação=${a.status.indexing.state}\n`);
  check('rede e ativo: supply, autoridades e programa do token vieram da blockchain', a.supply.source === 'onchain' && a.authorities.source === 'onchain' && !!a.tokenProgram);
  check('confirmação on-chain conferida pelo Ident (finalizada, mesmo slot)', a.status.confirmation.state === 'finalized' && a.status.confirmation.slot === first.slot);
  check('identidade REGISTRADA não é identidade VERIFICADA', a.status.identityRegistration.state === 'registered' && a.status.identityVerification.state === 'pending_verification');
  check('cofre do verum_protocol reconhecido na rede (PDA derivado, vault e administrador)', !!a.poolAddress && !!a.vaultAddress && !!a.authorities.poolAuthority, `pool ${a.poolAddress}`);
  check('criador confirmado on-chain como signatário da criação', a.creator?.source === 'onchain');
  check('o Kiryat Bit é plataforma, não emissor', k.tokens.roles(k.tokens.getByKey(a.assetId)).platform.isIssuer === false && k.tokens.roles(k.tokens.getByKey(a.assetId)).officialIssuer === null);

  // ---- reenvio ----
  const again = await outbox.enqueueTokenIssued({ issuer, event });
  const direct = await client.sendTokenIssued({ ...event, issuerId: (row.result as any).issuerId });
  check('2. reenvio do mesmo evento não duplica', again.created === false && direct.idempotent === true && k.tokens.all().length === 1);

  // ---- mint inexistente na rede real ----
  await sleep(1500);
  const ghost = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const { default: bs58 } = await import('bs58');
  const ghostMint = bs58.encode(ghost);
  const gq = await outbox.enqueueTokenIssued({ issuer, event: buildTokenIssuedEvent({ network: 'solana', mintAddress: ghostMint, name: 'Fantasma', symbol: 'GHO', decimals: 9, supplyRaw: '1', creatorWallet: creator, creationSignature: first.signature, finalizedSlot: first.slot }) });
  await outbox.processDue(); const grow = await outbox.get(gq.row.eventId);
  check('3. mint que não existe na mainnet é recusado pelo Ident e nada é registrado', grow.status === 'rejected' && /^MINT_NOT_FOUND_ONCHAIN/.test(grow.lastError ?? '') && k.tokens.all().length === 1, grow.lastError ?? '');

  // ---- 4) Kiryat Scan real, lendo a mainnet e o Ident ----
  await sleep(2500);
  const scanApp = await import(/* @vite-ignore */ `${ROOT.replace(/\\/g, '/')}/kiryat-scan/scripts/app.ts`.replace(/^([A-Za-z]):/, 'file:///$1:'));
  const { app } = scanApp.buildScan({ KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 2 }] }]), KIRYAT_IDENT_URL: baseUrl, KIRYAT_IDENT_CLIENT_ID: 'kiryat-scan', KIRYAT_IDENT_CLIENT_KEY: scanKey.priv });
  const get = async (url: string) => { const r = await app.handle({ method: 'GET', url, headers: {}, ip: '127.0.0.1' }); return { status: r.status, json: JSON.parse(r.body) }; };
  const s1 = await get(`/api/v1/registry/assets/solana/${MINT}`);
  const d1 = s1.json.data;
  console.log(`\nScan → identidade: ${d1?.identity.state} · indexação: ${d1?.indexing.state} (${d1?.indexing.mode}) · token lido pelo Scan: ${JSON.stringify(d1?.indexing.token)}`);
  check('Scan: lê a identidade do Ident (autenticado) e preenche a indexação com a própria leitura da mainnet', s1.status === 200 && d1.identity.state === 'ok' && d1.indexing.state === 'live' && d1.asset.status.indexing.state === 'live' && d1.asset.status.indexing.source === 'kiryat-scan', d1?.indexing.reason ?? '');
  check('Scan e Ident concordam sobre o ativo lido da rede', d1.indexing.token?.symbol === a.symbol && d1.indexing.token?.decimals === a.decimals);
  await sleep(2500);
  const s2 = await get(`/api/v1/registry/assets/solana/${USDC}`);
  check('Scan: token real SEM identidade registrada (USDC) aparece indexado e sem registro', s2.json.data.indexing.state === 'live' && s2.json.data.asset === null && /^not_registered/.test(s2.json.data.identity.reason ?? ''), `${s2.json.data.indexing.token?.symbol ?? '?'} · ${s2.json.data.identity.reason}`);

  // ---- 5/6) falha de comunicação e recuperação, com o Ident realmente fora ----
  server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()));
  const s3 = await get(`/api/v1/registry/assets/solana/${USDC}?x=1`);
  check('5. Ident fora do ar: o Scan segue respondendo e marca a identidade como erro, sem inventar', s3.status === 200 && s3.json.data.identity.state === 'error' && s3.json.data.asset === null, s3.json.data.identity.reason);
  await database.close();
} finally {
  if (server.listening) { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
}
console.log(failed ? `\nRESULTADO: ${failed} verificação(ões) falharam` : '\nRESULTADO: todas as verificações ao vivo passaram');
process.exit(failed ? 1 : 0);
