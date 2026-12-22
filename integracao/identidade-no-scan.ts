/**
 * DEMONSTRAÇÃO AO VIVO da Fase 07 — Kiryat Ident → Kiryat Scan, com a Solana de verdade (mainnet, somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/identidade-no-scan.ts            (verifica e sai)
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/identidade-no-scan.ts --serve    (deixa o Scan no ar para ver a tela)
 *
 * O que é real: o Kiryat Ident (HTTP + OAuth), o Kiryat Scan inteiro (mesma montagem do servidor: scripts/app.ts), a
 * camada de sincronização e TODAS as leituras da mainnet. O que é descartável: o Ident sobe em memória só para esta
 * execução e a identidade registrada nele é um CANDIDATO DE TESTE (não verificado) para um token real do contrato.
 * Nada é gravado em disco, em produção ou na blockchain.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScan } from '../kiryat-scan/scripts/app.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const MINT = process.argv.find((a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) ?? 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK'; // token real com cofre do verum_protocol
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SERVE = process.argv.includes('--serve');
const SCAN_PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8190);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };

const identMod = (p: string) => import(`${ROOT.replace(/\\/g, '/')}/kiryat-identity-trust/src/${p}`.replace(/^([A-Za-z]):/, 'file:///$1:'));
const { createKiryat } = await identMod('index.js'); const { Store } = await identMod('core/store.js'); const { createApp } = await identMod('api/app.js'); const { SolanaReader } = await identMod('chain/readers.js');

// ---- 1) Kiryat Ident real, em memória, lendo a mainnet ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let identServer: any = null; let identPort = 0;
{ const probe = createApp(createKiryat({ store: new Store(), dataKey: randomBytes(32).toString('hex') })).createServer(); await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r())); identPort = (probe.address() as AddressInfo).port; await new Promise<void>((r) => probe.close(() => r())); }
const identUrl = `http://127.0.0.1:${identPort}`;
const k = createKiryat({ store: new Store(), chainReaders: { solana: new SolanaReader({ rpcUrls: { solana: [RPC] } }) }, dataKey: randomBytes(32).toString('hex'), serviceAuth: { signingKeyPem: pem().priv, issuer: identUrl } });
const scanKey = pem();
k.serviceAuth.createClient({ clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], publicKeyPem: scanKey.pub }, 'demonstracao');
const startIdent = async () => { identServer = createApp(k).createServer(); await new Promise<void>((r) => identServer.listen(identPort, '127.0.0.1', () => r())); };
const stopIdent = async () => { if (!identServer) return; const s = identServer; identServer = null; s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())); };
await startIdent();

// identidade de TESTE para um token REAL: os dados do token vêm da rede, lidos pelo próprio Ident
const obs = await k.chainReaders.solana.readToken({ network: 'solana', address: MINT }); await sleep(1200);
const issuer = k.issuers.create({ name: 'Candidato de teste (demonstração)', authorizedNetworks: ['solana'] }, 'demonstracao');
k.tokens.register({ network: 'solana', address: MINT, name: obs.name, symbol: obs.symbol, decimals: obs.decimals, totalSupplyRaw: obs.totalSupplyRaw, issuerId: issuer.id, provenance: { platform: 'kiryat-bit' } }, 'demonstracao');
await k.tokens.verifyContract(`solana:${MINT}`, 'demonstracao'); await sleep(1200);
// e um registro com mint que NÃO existe na rede (endereço válido, sem conta)
const FANTASMA = 'FantasmaDemo1111111111111111111111111111111'.replace(/[0OIl]/g, '2').slice(0, 43);
const fantasmaOk = (() => { try { k.tokens.register({ network: 'solana', address: FANTASMA, name: 'Registro Sem Mint', symbol: 'NADA', decimals: 9, totalSupplyRaw: '1', issuerId: issuer.id }, 'demonstracao'); return true; } catch { return false; } })();
console.log(`token real: ${obs.name} (${obs.symbol}) · mint ${MINT}\nidentidade de teste registrada no Ident (emissor candidato, não verificado)\n`);

// ---- 2) Kiryat Scan real (mesma montagem do servidor) ----
const built = buildScan({
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 2 }] }]),
  KIRYAT_IDENT_URL: identUrl, KIRYAT_IDENT_CLIENT_ID: 'kiryat-scan', KIRYAT_IDENT_CLIENT_KEY: scanKey.priv,
  KIRYAT_REGISTRY_SYNC_SECONDS: '60', ...(process.env.KIRYAT_LOGO_HOSTS ? { KIRYAT_LOGO_HOSTS: process.env.KIRYAT_LOGO_HOSTS } : {}),
}, { host: '127.0.0.1', port: SCAN_PORT });
const { host, port } = await built.app.listen();
const SCAN = `http://${host}:${port}`;
const get = async (p: string) => { const r = await fetch(SCAN + p); return { status: r.status, json: (await r.json().catch(() => null)) as any }; };

try {
  // ---- 3) sincronização: o Scan consome o registro e confere cada mint na Solana ----
  const run = await built.registrySync!.syncOnce();
  check('1. registro oficial consumido do Kiryat Ident (autenticado)', run.ok && run.synced >= 1, `${run.synced} ativo(s), ${run.rejected.length} recusado(s)`);
  const one = (await get(`/api/v1/registry/assets/solana/${MINT}`)).json?.data; const a = one?.identified;
  check('2–4. mint consultado na Solana: existe e pertence a um programa de token', !!a?.onchain && a.validation.state === 'valid', `${a?.onchain?.standard} · programa ${a?.onchain?.tokenProgram} · slot ${a?.onchain?.slot}`);
  check('5. metadata lida da rede', !!a?.onchain?.name && !!a?.onchain?.symbol, `${a?.onchain?.name} (${a?.onchain?.symbol}) · ${a?.onchain?.decimals} casas · uri ${a?.onchain?.metadataUri ?? '(vazia)'} · fonte ${a?.onchain?.metadataSource}`);
  check('6. mint relacionado à identidade, com as origens separadas', a?.identity?.source === 'kiryat-ident' && a?.onchain?.source === 'onchain' && a.comparison.every((c: any) => c.match !== false), a?.comparison?.map((c: any) => `${c.field}:${c.match}`).join(' '));
  check('7. nome e símbolo exibidos vêm da rede', one?.status === 'IDENTIFIED' && a.onchain.name === obs.name, `logo: ${a?.logo?.state}${a?.logo?.reason ? ' (' + a.logo.reason + ')' : ''}`);
  check('8. informações do emissor', a?.identity?.issuer?.name === issuer.name && a.identity.issuer.verification === 'unverified', `${a?.identity?.issuer?.name} · ${a?.identity?.issuer?.verification}`);
  check('9. status de identidade: IDENTIFIED (registrado e conferido; NÃO verificado)', one?.status === 'IDENTIFIED' && a.identity.verification === 'pending_verification', one?.statusMeaning);
  check('10. contratos e endereços associados', a?.related?.length >= 3, a?.related?.map((r: any) => `${r.role}[${r.origin}]`).join(' '));
  check('11. histórico de alterações iniciado', a?.history?.length >= 1, a?.history?.map((h: any) => `${h.origin}:${h.field}→${h.to}`).join(' '));
  const list = (await get('/api/v1/registry/identified?status=IDENTIFIED')).json?.data;
  check('token aparece na listagem de identificados do Scan', !!list?.items?.some((x: any) => x.mintAddress === MINT && x.name.origin === 'onchain'), `${list?.total} na lista`);
  if (fantasmaOk) { const f = built.registrySync!.get(`solana:${FANTASMA}`); check('mint inválido é rejeitado: registro com mint inexistente na rede fica UNVERIFIED', f?.status === 'UNVERIFIED' && f.reasons[0] === 'onchain_not_found' && !list.items.some((x: any) => x.mintAddress === FANTASMA), `${f?.status} · ${f?.reasons?.join(',')}`); }
  check('endereço malformado é recusado pela API', (await get('/api/v1/registry/assets/solana/isto-nao-e-um-mint')).status === 400);
  await sleep(1500);
  const usdc = (await get(`/api/v1/registry/assets/solana/${USDC}`)).json?.data;
  check('ativo real SEM identidade registrada (USDC): INDEXED, sem dados de identidade', usdc?.status === 'INDEXED' && usdc.identified === null, usdc?.status);

  // ---- 12) atualização e recuperação ----
  k.tokens.suspend(`solana:${MINT}`, 'Suspensão de demonstração', 'demonstracao'); await sleep(1500);
  await built.registrySync!.syncOnce();
  const sus = built.registrySync!.get(`solana:${MINT}`);
  check('12. mudança no Ident é refletida: suspenso lá → SUSPENDED aqui, com histórico', sus?.status === 'SUSPENDED' && sus.history.some((h: any) => h.field === 'status' && h.to === 'SUSPENDED'), sus?.history?.slice(-2).map((h: any) => `${h.origin}:${h.field} ${h.from}→${h.to}`).join(' | '));
  const tk = k.store.get('tokens', `solana:${MINT}`); tk.status = 'pending_verification'; tk.statusReason = null; k.store.put('tokens', `solana:${MINT}`, tk); await sleep(1500);
  await built.registrySync!.syncOnce();
  check('suspensão retirada no Ident → volta a IDENTIFIED', built.registrySync!.get(`solana:${MINT}`)?.status === 'IDENTIFIED');
  await stopIdent();
  const down = await built.registrySync!.syncOnce();
  const kept = built.registrySync!.get(`solana:${MINT}`);
  check('falha: Ident fora do ar → nada é apagado, fonte marcada como antiga', !down.ok && kept?.status === 'IDENTIFIED' && built.registrySync!.source.state === 'stale', `${down.error} · fonte ${built.registrySync!.source.state}`);
  await startIdent(); await sleep(1500);
  const back = await built.registrySync!.syncOnce();
  check('recuperação: Ident de volta → sincroniza de novo', back.ok && built.registrySync!.source.state === 'ok');
  console.log(failed ? `\n${failed} verificação(ões) FALHARAM` : '\ntodas as verificações passaram');
  if (SERVE && !failed) {
    built.registrySync!.start(60_000);
    console.log(`\nKiryat Scan no ar em ${SCAN}\n  token:          ${SCAN}/n/solana/token/${MINT}\n  identificados:  ${SCAN}/identified\nCtrl+C para encerrar.`);
    await new Promise(() => undefined);
  }
} finally {
  if (!SERVE || failed) { built.registrySync?.stop(); await stopIdent(); await built.app.close(); }
}
process.exit(failed ? 1 : 0);
