/**
 * DEMONSTRAÇÃO AO VIVO da Fase 06 — Kiryat Bit → Kiryat Ident, em DESENVOLVIMENTO (Solana devnet).
 *
 *   cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/fluxo-criacao-devnet.mts
 *
 * O que é real: a API do Kiryat Bit (createApp, rotas /api/factory/*), o Kiryat Ident (HTTP + OAuth), o contrato
 * verum_protocol na DEVNET e uma criação de token DE VERDADE (transação assinada e enviada à devnet).
 * O que é descartável: o banco do Bit e o Ident sobem em memória só para esta execução; a carteira é uma chave de
 * TESTE da devnet, gerada aqui e guardada em integracao/.local/ (fora do Git). Nada toca produção nem mainnet.
 * O arquivo backend/.env NÃO é lido (DOTENV_CONFIG_PATH aponta para um arquivo inexistente).
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from '@solana/web3.js';
import { createApp } from '../backend/src/app.js';
import { loadEnv } from '../backend/src/config/env.js';
import { createDatabase } from '../backend/src/db/client.js';
import { createLogger } from '../backend/src/shared/logger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_DEVNET_RPC ?? 'https://api.devnet.solana.com';
if (/mainnet/i.test(RPC)) { console.error('Esta demonstração só roda na devnet.'); process.exit(2); }
if (existsSync(process.env.DOTENV_CONFIG_PATH ?? path.join(ROOT, 'backend', '.env')) ) { console.error('Rode com DOTENV_CONFIG_PATH apontando para um arquivo inexistente (não ler backend/.env).'); process.exit(2); }
const QUOTE = process.env.KIRYAT_DEVNET_QUOTE_MINT ?? '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'; // USDC de teste da devnet
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };

// ---- carteira de TESTE da devnet (fora do Git) ----
const localDir = path.join(ROOT, 'integracao', '.local'); mkdirSync(localDir, { recursive: true });
const keyFile = path.join(localDir, 'devnet-demo-keypair.json');
if (!existsSync(keyFile)) writeFileSync(keyFile, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyFile, 'utf8'))));
const conn = new Connection(RPC, 'confirmed');
let balance = await conn.getBalance(wallet.publicKey);
if (balance < 0.05 * LAMPORTS_PER_SOL) {
  console.log(`carteira de teste ${wallet.publicKey.toBase58()} com ${balance / LAMPORTS_PER_SOL} SOL — pedindo airdrop na devnet…`);
  try { const s = await conn.requestAirdrop(wallet.publicKey, LAMPORTS_PER_SOL); await conn.confirmTransaction(s, 'confirmed'); } catch (e) { console.log('airdrop recusado: ' + String((e as Error).message).slice(0, 160)); }
  balance = await conn.getBalance(wallet.publicKey);
}
// Sem saldo de teste não dá para CRIAR um token novo. Nesse caso a demonstração usa um token REAL já criado na devnet
// pelo mesmo contrato (ou o mint passado como argumento) e deixa isso explícito na saída.
const funded = balance >= 0.05 * LAMPORTS_PER_SOL && !process.argv[2];
console.log(`carteira de teste (devnet): ${wallet.publicKey.toBase58()} · ${(balance / LAMPORTS_PER_SOL).toFixed(3)} SOL`);
console.log(funded ? 'MODO: criação de token NOVO na devnet\n' : `MODO: token JÁ EXISTENTE na devnet (criação nova não executada${process.argv[2] ? '' : ' — carteira de teste sem saldo; envie SOL de teste para ela em https://faucet.solana.com'})\n`);

// ---- Kiryat Ident real, em memória, lendo a devnet ----
const ident = (p: string) => import(/* @vite-ignore */ `${ROOT.replace(/\\/g, '/')}/kiryat-identity-trust/src/${p}`.replace(/^([A-Za-z]):/, 'file:///$1:'));
const { createKiryat } = await ident('index.js'); const { Store } = await ident('core/store.js'); const { createApp: identApp } = await ident('api/app.js'); const { SolanaReader } = await ident('chain/readers.js');
const bitKey = pem();
let identServer: any = null; let identPort = 0;
const k = await (async () => {
  const probe = identApp(createKiryat({ store: new Store(), dataKey: randomBytes(32).toString('hex') })).createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r())); identPort = (probe.address() as AddressInfo).port; await new Promise<void>((r) => probe.close(() => r()));
  return createKiryat({ store: new Store(), chainReaders: { solana: new SolanaReader({ rpcUrls: { 'solana-devnet': [RPC] } }) }, dataKey: randomBytes(32).toString('hex'), serviceAuth: { signingKeyPem: pem().priv, issuer: `http://127.0.0.1:${identPort}` } });
})();
k.serviceAuth.createClient({ clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: bitKey.pub }, 'demonstracao');
const startIdent = async () => { identServer = identApp(k).createServer(); await new Promise<void>((r) => identServer.listen(identPort, '127.0.0.1', () => r())); };
const stopIdent = async () => { if (!identServer) return; const s = identServer; identServer = null; s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())); };
const identTokens = (mint: string) => k.tokens.all().filter((t: any) => t.address === mint);

// ---- Kiryat Bit real (API completa), banco em memória ----
const email = `demo-${randomBytes(4).toString('hex')}@exemplo.com`;
const env = loadEnv({ NODE_ENV: 'development', DATABASE_URL: 'memory://', LOG_LEVEL: 'silent', RATE_LIMIT_ENABLED: 'false', WEBHOOK_SECRET: randomBytes(24).toString('hex'), DISPATCHER_MODE: 'simulated', REGISTER_EMAIL_CODE_REQUIRED: 'false', MFA_REQUIRED_FOR_ADMIN: 'false', CORS_ORIGINS: '*',
  CONTRATO_EMAILS: email, FACTORY_CLUSTER: 'devnet', FACTORY_RPC_URL: RPC, FACTORY_QUOTE_MINT: QUOTE, FACTORY_BUYER_SECRET_KEY: JSON.stringify(Array.from(wallet.secretKey)),
  IDENT_ENABLED: 'true', IDENT_API_URL: `http://127.0.0.1:${identPort}`, IDENT_CLIENT_ID: 'kiryat-bit', IDENT_CLIENT_PRIVATE_KEY: bitKey.priv });
const database = await createDatabase(env.DATABASE_URL); await database.migrate();
const { app } = createApp({ env, database, logger: createLogger('silent') });
const bitServer = app.listen(0, '127.0.0.1'); await new Promise((r) => bitServer.once('listening', r));
const BIT = `http://127.0.0.1:${(bitServer.address() as AddressInfo).port}`;
const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => { const r = await fetch(BIT + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: (await r.json().catch(() => ({}))) as any }; };

try {
  const reg = await api('POST', '/api/auth/register', { name: 'Criador Demonstração', email, phoneDdi: '55', phoneNumber: '11987654321', wallet: wallet.publicKey.toBase58(), password: 'Demo#' + randomBytes(9).toString('base64url'), cpfCnpj: '52998224725' });
  const auth = { Authorization: `Bearer ${reg.json?.data?.token}` };
  check('usuário de teste cadastrado no Bit (banco em memória)', reg.status === 201 || reg.status === 200, `HTTP ${reg.status}${reg.json?.error ? ' ' + reg.json.error.code : ''}`);

  // ---- 1) CRIAR TOKEN DE TESTE: o mesmo caminho da página (pool-tx → carteira assina → rede) ----
  let mint: string; let signature: string; let name: string | undefined; let symbol: string | undefined; let creator = wallet.publicKey.toBase58();
  if (funded) {
  const mintKp = Keypair.generate(); symbol = 'F6' + randomBytes(2).toString('hex').toUpperCase(); name = 'Teste Fase Seis ' + symbol;
  const built = await api('POST', '/api/factory/pool-tx', { mint: mintKp.publicKey.toBase58(), authority: wallet.publicKey.toBase58(), tokenDecimals: 9, maxSupply: (1_000_000n * 10n ** 9n).toString(), initialPrice: '1000000000000000', feeBps1: 100, feeBps2: 0, name, symbol, uri: '' });
  check('Bit montou a transação de criação (rota existente, sem alteração)', built.status === 200 && !!built.json.txBase64, `HTTP ${built.status} ${JSON.stringify(built.json).slice(0, 160)}`);
  const tx = Transaction.from(Buffer.from(built.json.txBase64, 'base64')); tx.sign(wallet, mintKp);
  signature = await conn.sendRawTransaction(tx.serialize());
  mint = mintKp.publicKey.toBase58();
  } else {
    if (process.argv[2]) mint = process.argv[2];
    else {
      // cofres reais do contrato na devnet (mesma descoberta do smoke do Ident: contas `Pool` do programa; o mint fica no offset 72)
      const { createHash } = await import('node:crypto'); const bs58 = (await import('bs58')).default;
      const disc = bs58.encode(createHash('sha256').update('account:Pool').digest().subarray(0, 8));
      const accs = await conn.getProgramAccounts(new PublicKey('2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG'), { dataSlice: { offset: 72, length: 32 }, filters: [{ memcmp: { offset: 0, bytes: disc } }] });
      check('cofres reais do contrato lidos da devnet', accs.length > 0, `${accs.length} cofre(s)`);
      mint = new PublicKey(accs[accs.length - 1]!.account.data).toBase58();
    }
    await sleep(1500);
    const sigs = await conn.getSignaturesForAddress(new PublicKey(mint), { limit: 1000 }, 'finalized');
    signature = sigs.at(-1)!.signature; // a mais antiga = a criação (histórico com menos de 1000 assinaturas)
    check('transação de criação localizada no histórico do mint', sigs.length > 0 && sigs.length < 1000, `${sigs.length} assinatura(s)`);
    const ctx = await conn.getTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }); creator = ctx!.transaction.message.getAccountKeys().get(0)!.toBase58();
  }
  console.log(`\ntoken ${funded ? 'de teste criado' : 'existente'} na devnet\n  mint       ${mint}\n  assinatura ${signature}\n  https://explorer.solana.com/tx/${signature}?cluster=devnet\n`);

  // ---- 5) FALHA DE COMUNICAÇÃO: o Ident está FORA DO AR quando o token é criado ----
  const first = await api('POST', '/api/factory/created', (funded ? { mint, signature, name, symbol, decimals: 9 } : { mint, signature }), auth);
  check('captura aceita logo após o envio (Ident fora do ar): nada registrado ainda', first.status === 201 && ['awaiting_confirmation', 'sending'].includes(first.json.data?.stage) && identTokens(mint).length === 0, `etapa: ${first.json.data?.stage}`);

  // ---- 2) AGUARDAR A CONFIRMAÇÃO (finalized) ----
  let d = first.json.data; const t0 = Date.now(); const seen = new Set<string>([d?.stage]);
  while (d?.stage === 'awaiting_confirmation' && Date.now() - t0 < 120_000) { await sleep(5000); await database.db.execute(`update integration_outbox set next_attempt_at = now() - interval '1 second'` as any); d = (await api('GET', `/api/factory/created/${mint}`, undefined, auth)).json.data; seen.add(d?.stage); }
  check(funded ? 'enquanto a rede não finalizou, o Bit esperou (awaiting_confirmation) sem enviar nada' : 'transação já finalizada: o Bit conferiu na rede de imediato', seen.has('awaiting_confirmation') || d?.stage === 'sending', `etapas vistas: ${[...seen].join(' → ')} em ${Math.round((Date.now() - t0) / 1000)} s`);
  check('transação finalizada e conferida na rede; Ident fora do ar → evento guardado para reprocessamento', d?.stage === 'sending' && /^IDENT_/.test(d?.lastError ?? '') && identTokens(mint).length === 0, `${d?.stage} · ${String(d?.lastError).slice(0, 70)}`);
  const v = d?.validation;
  console.log('\nconferência on-chain feita pelo Bit:'); for (const c of v?.checks ?? []) console.log(`  ${c.ok ? 'ok   ' : 'FALHA'} ${c.name}${c.detail ? ' (' + c.detail + ')' : ''}`);
  console.log(`  lido da rede: ${v?.onchain?.name} (${v?.onchain?.symbol}) · ${v?.onchain?.decimals} casas · ${v?.onchain?.tokenStandard} ${v?.onchain?.tokenProgram}\n               supply ${v?.onchain?.supplyRaw} · cofre ${v?.onchain?.poolAddress} · slot ${v?.onchain?.slot} · ${v?.onchain?.blockTime}\n`);
  check('3–6. mint, programa do token, nome, símbolo, decimais e metadados conferidos na rede', !!v && v.checks.every((c: any) => c.ok) && !!v.onchain.name && !!v.onchain.symbol && (!funded || (v.onchain.name === name && v.onchain.symbol === symbol && v.onchain.decimals === 9)));

  // ---- 6) RECUPERAÇÃO: o Ident volta; o evento guardado é entregue ----
  await startIdent();
  const tR = Date.now();
  while (d?.stage === 'sending' && Date.now() - tR < 90_000) { await database.db.execute(`update integration_outbox set next_attempt_at = now() - interval '1 second'` as any); d = (await api('GET', `/api/factory/created/${mint}`, undefined, auth)).json.data; if (d?.stage === 'sending') await sleep(4000); }
  check('7. Ident de volta: token registrado automaticamente', d?.stage === 'registered', `${d?.stage}${d?.lastError ? ' · ' + d.lastError : ''}`);
  check('11. status: confirmação finalized, identidade registrada e NÃO verificada', d?.identity?.confirmation === 'finalized' && d?.identity?.registration === 'registered' && d?.identity?.verification === 'pending_verification', JSON.stringify(d?.identity));
  const [t] = identTokens(mint); const issuer = t ? k.issuers.get(t.issuerId) : null;
  check('8. token ligado ao emissor do usuário (candidato não verificado; sem dado pessoal)', !!issuer && issuer.verification.status === 'unverified' && !JSON.stringify([issuer, t]).includes(email), issuer ? `${issuer.name} · ${issuer.verification.status}` : '');
  check('9–10. assinatura e horário da transação registrados', t?.provenance?.creationSignature === signature && !!t?.provenance?.verification?.creationTx?.ok, `slot ${t?.provenance?.verification?.creationTx?.slot} · ${t?.provenance?.verification?.creationTx?.blockTime}`);
  check('criador registrado = carteira que pagou a criação na rede', t?.provenance?.creatorWallet === creator, creator);

  // ---- 4) REENVIO DO MESMO EVENTO ----
  for (let i = 0; i < 2; i++) { const again = await api('POST', '/api/factory/created', (funded ? { mint, signature, name, symbol, decimals: 9 } : { mint, signature }), auth); check(`reenvio ${i + 1}: aceito sem criar nada`, again.status === 200 && again.json.data?.created === false && again.json.data?.stage === 'registered'); }
  const q: any = await database.db.execute(`select status, attempts from integration_outbox` as any);
  const qrows = q.rows ?? q;
  check('sem duplicados: 1 linha na fila, 1 token e 1 emissor no Ident', qrows.length === 1 && identTokens(mint).length === 1 && k.issuers.list().length === 1, `fila ${qrows.length} · tokens ${identTokens(mint).length} · emissores ${k.issuers.list().length}`);

  // ---- assinatura de outra transação não serve para outro mint ----
  const fake = Keypair.generate().publicKey.toBase58();
  const bad = await api('POST', '/api/factory/created', { mint: fake, signature }, auth);
  check('mint que a transação não criou é recusado na conferência on-chain', bad.json.data?.stage === 'rejected' && identTokens(fake).length === 0, String(bad.json.data?.lastError).slice(0, 60));
} finally {
  await stopIdent(); await new Promise((r) => bitServer.close(r)); await database.close();
}
console.log(failed ? `\n${failed} verificação(ões) FALHARAM` : '\ntodas as verificações passaram');
process.exit(failed ? 1 : 0);
