/**
 * DEMONSTRAÇÃO AO VIVO da Fase 09 — descoberta de pools AMM, com a Solana de verdade (mainnet, somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/pools-amm.ts [MINT_COM_POOL] [--serve]
 *
 * O que é real: as fontes (Raydium, DexScreener, Jupiter), todas as leituras da mainnet, o Kiryat Scan inteiro (mesma
 * montagem do servidor) e o Kiryat Ident (HTTP + OAuth). O que é descartável: o Ident sobe em memória só para esta
 * execução e as identidades registradas nele são CANDIDATOS DE TESTE (não verificados) para tokens reais.
 * Nada é gravado em produção nem na blockchain: nenhum pool é criado, nenhum fundo é movido.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScan } from '../kiryat-scan/scripts/app.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WITH_POOL = process.argv.slice(2).find((a) => B58.test(a)) ?? 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9'; // BDC: tem pool na Raydium
const NO_POOL = 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK'; // token do cofre da plataforma, sem pool AMM
const SERVE = process.argv.includes('--serve');
const SCAN_PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8192);
const SCAN = `http://127.0.0.1:${SCAN_PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pem = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };
/** Leitura direta do nó, independente do Scan, para conferir o que ele diz. */
const rpc = async (method: string, params: unknown[]): Promise<any> => {
  for (let i = 0; ; i++) {
    await sleep(700);
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429 && i < 4) { await sleep(2000 * (i + 1)); continue; }
    const j = (await r.json()) as any;
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
};

const identMod = (p: string) => import(`${ROOT.replace(/\\/g, '/')}/kiryat-identity-trust/src/${p}`.replace(/^([A-Za-z]):/, 'file:///$1:'));
const { createKiryat } = await identMod('index.js'); const { Store } = await identMod('core/store.js'); const { createApp } = await identMod('api/app.js'); const { SolanaReader } = await identMod('chain/readers.js'); const { createScanPoolFeed } = await identMod('integrations/scan-pools.js');

// ---- 1) Kiryat Ident real, em memória, lendo a mainnet; ele BUSCA os pools na API pública do Scan ----
let identPort = 0;
{ const probe = createApp(createKiryat({ store: new Store(), dataKey: randomBytes(32).toString('hex') })).createServer(); await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r())); identPort = (probe.address() as AddressInfo).port; await new Promise<void>((r) => probe.close(() => r())); }
const identUrl = `http://127.0.0.1:${identPort}`;
const k = createKiryat({ store: new Store(), chainReaders: { solana: new SolanaReader({ rpcUrls: { solana: [RPC] } }) }, dataKey: randomBytes(32).toString('hex'), serviceAuth: { signingKeyPem: pem().priv, issuer: identUrl }, poolFeed: createScanPoolFeed({ baseUrl: SCAN }) });
const scanKey = pem();
k.serviceAuth.createClient({ clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], publicKeyPem: scanKey.pub }, 'demonstracao');
const identServer = createApp(k).createServer(); await new Promise<void>((r) => identServer.listen(identPort, '127.0.0.1', () => r()));
const issuer = k.issuers.create({ name: 'Candidato de teste (demonstração)', authorizedNetworks: ['solana'] }, 'demonstracao');
const names: Record<string, string> = {};
for (const mint of [WITH_POOL, NO_POOL]) {
  await sleep(1200);
  const obs = await k.chainReaders.solana.readToken({ network: 'solana', address: mint });
  names[mint] = `${obs.name} (${obs.symbol})`;
  k.tokens.register({ network: 'solana', address: mint, name: obs.name, symbol: obs.symbol, decimals: obs.decimals, totalSupplyRaw: obs.totalSupplyRaw, issuerId: issuer.id, provenance: { platform: 'kiryat-bit' } }, 'demonstracao');
  await sleep(1200);
  await k.tokens.verifyContract(`solana:${mint}`, 'demonstracao');
}
console.log(`tokens reais registrados no Ident como candidatos de teste:\n  com pool: ${names[WITH_POOL]} · ${WITH_POOL}\n  sem pool: ${names[NO_POOL]} · ${NO_POOL}\n`);

// ---- 2) Kiryat Scan real, com a descoberta de pools ligada ----
const built = buildScan({
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 1.5 }] }]),
  KIRYAT_IDENT_URL: identUrl, KIRYAT_IDENT_CLIENT_ID: 'kiryat-scan', KIRYAT_IDENT_CLIENT_KEY: scanKey.priv, KIRYAT_REGISTRY_SYNC_SECONDS: '600',
  KIRYAT_POOLS: 'raydium,dexscreener,jupiter',
}, { host: '127.0.0.1', port: SCAN_PORT });
await built.app.listen();
const get = async (p: string) => { const r = await fetch(SCAN + p); return { status: r.status, json: (await r.json().catch(() => null)) as any }; };

try {
  const run = await built.registrySync!.syncOnce();
  check('registro do Ident consumido; os mints oficiais passam a ser acompanhados', run.ok && built.poolDiscovery!.tracked().includes(WITH_POOL) && built.poolDiscovery!.tracked().includes(NO_POOL), `${built.poolDiscovery!.tracked().length} mint(s)`);
  await sleep(1500);

  // ---- 3) descoberta ----
  const res = await get(`/api/v1/pools/tokens/${WITH_POOL}`);
  const d = res.json?.data;
  check('fontes consultadas: Raydium, DexScreener e Jupiter', res.status === 200 && d?.sources?.length === 3, d?.sources?.map((s: any) => `${s.id}:${s.state}(${s.candidates})`).join(' '));
  check('token com pool: status POOLS_FOUND', d?.status === 'POOLS_FOUND' && d.pools.length >= 1, `${d?.pools?.length} pool(s), ${d?.rejected?.length} indicação(ões) recusada(s)`);
  const p = d?.pools?.[0];
  if (!p) throw new Error('nenhum pool para demonstrar');
  check('1 e 6. mints dos dois ativos, um de cada lado', p.reserves.token.mint === WITH_POOL && B58.test(p.reserves.counter.mint) && p.reserves.counter.mint !== WITH_POOL, `token ${p.reserves.token.mint} × ${p.reserves.counter.mint} [${p.reserves.counter.kind}]`);
  check('2 e 3. par localizado e Pool ID identificado', B58.test(p.poolId), `Pool ID ${p.poolId} (indicado por: ${p.sources.join(', ')})`);
  const acct = await rpc('getAccountInfo', [p.poolId, { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 0 } }]);
  check('4. protocolo AMM; o Pool ID pertence ao programa esperado (conferido direto no nó)', acct?.value?.owner === p.programId, `${p.protocol} · programa ${p.programId} · modelo ${p.model}`);
  const [bt, bc] = [await rpc('getTokenAccountBalance', [p.reserves.token.vault, { commitment: 'finalized' }]), await rpc('getTokenAccountBalance', [p.reserves.counter.vault, { commitment: 'finalized' }])];
  check('5. reservas = saldo on-chain dos cofres (conferido direto no nó), com os decimais de cada mint', bt.value.amount === p.reserves.token.raw && bc.value.amount === p.reserves.counter.raw && bt.value.decimals === p.reserves.token.decimals && bc.value.decimals === p.reserves.counter.decimals, `${p.reserves.token.amount} token (${p.reserves.token.decimals} casas) · ${p.reserves.counter.amount} do outro ativo (${p.reserves.counter.decimals} casas) · slot ${p.validation.slot}`);
  check('7. liquidez: reservas lidas da rede; valor em dólar só com a fonte ao lado', p.reserves.origin === 'onchain' && p.liquidityUsd.every((q: any) => q.source && q.value), p.liquidityUsd.map((q: any) => `US$ ${q.value} (${q.source})`).join(' · ') || 'nenhuma fonte informa valor em dólar');
  check('preço pelas reservas × preço da fonte externa', p.price.fromReserves !== null, `${p.price.fromReserves} pelas reservas · ${p.price.external.map((q: any) => `${q.value} (${q.source})`).join(' · ')} · divergência ${p.price.divergencePct}%`);
  const ops = p.operations as any[];
  check('8. operações de compra e venda identificadas', ops.length > 0 && ops.every((o) => ['buy', 'sell', 'add_liquidity', 'remove_liquidity'].includes(o.kind)), `${ops.length} recente(s): ${ops.slice(0, 4).map((o) => `${o.kind}@${o.price ?? '—'}`).join(' ')}`);
  check('9. histórico de liquidez registrado', p.liquidityHistory.reserveReadings.length >= 1, `${p.liquidityHistory.reserveReadings.length} leitura(s) de reservas, ${p.liquidityHistory.events.length} depósito(s)/retirada(s) recentes`);
  check('10. alterações de preço registradas', Array.isArray(p.priceChanges) && p.priceChanges.length === ops.filter((o) => o.kind === 'buy' || o.kind === 'sell').length, p.priceChanges.slice(0, 3).map((c: any) => `${c.price} (${c.changePct === null ? 'primeira' : c.changePct + '%'})`).join(' · '));
  const one = (await get(`/api/v1/pools/${p.poolId}`)).json?.data;
  check('11. Pool ID relacionado ao mint oficial (registrado no Ident)', one?.token?.mint === WITH_POOL && one.token.official === true && d.official === true, `status de identidade: ${d.identityStatus}`);
  const a = d.assets;
  const parts = [a.poolLiquidity, a.platformVaultReserves, a.walletBalances, a.otherPrograms, a.unknownOwners, a.notExamined].map((x: any) => BigInt(x.raw));
  check('liquidez do pool × cofre × carteiras × supply, sem somar nada duas vezes', parts.reduce((s, x) => s + x, 0n) === BigInt(a.totalSupply.raw) && new Set(a.accounts.map((x: any) => x.account)).size === a.accounts.length, `pools ${a.poolLiquidity.amount} · cofre ${a.platformVaultReserves.amount} · carteiras ${a.walletBalances.amount} · outros ${a.otherPrograms.amount} · sem classificação ${a.unknownOwners.amount} · não examinado ${a.notExamined.amount} · supply ${a.totalSupply.amount}`);

  // ---- 4) token sem pool ----
  await sleep(1500);
  const n = (await get(`/api/v1/pools/tokens/${NO_POOL}`)).json?.data;
  check('token sem pool: POOL_NOT_FOUND (todas as fontes responderam)', n?.status === 'POOL_NOT_FOUND' && n.pools.length === 0 && n.sources.every((s: any) => s.state !== 'error'), n?.statusMeaning);
  check('depósito no cofre da plataforma NÃO é contado como liquidez de negociação', n?.assets?.poolLiquidity?.raw === '0' && BigInt(n.assets.platformVaultReserves.raw) > 0n, `cofre ${n?.assets?.platformVaultReserves?.amount} · pools ${n?.assets?.poolLiquidity?.amount}`);
  check('Pool ID inexistente responde POOL_NOT_FOUND; mint não acompanhado não é consultado', (await get(`/api/v1/pools/${NO_POOL}`)).status === 404 && (await get('/api/v1/pools/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).status === 404);

  // ---- 5) item 12: o Ident busca no Scan e confere de novo na rede ----
  await sleep(2000);
  const sync = await k.liquidity.syncDiscovered(`solana:${WITH_POOL}`, 'demonstracao');
  const view = k.liquidity.view(`solana:${WITH_POOL}`);
  const ip = view.tradingLiquidity.pools.find((x: any) => x.address === p.poolId);
  check('12. Kiryat Ident atualizado: pool registrado depois de conferido pelo próprio Ident', sync.status === 'POOLS_FOUND' && !!ip && ip.reserves.verified === true && ip.reserves.source === 'onchain:kiryat-ident', `${sync.accepted.length} aceito(s), ${sync.rejected.length} recusado(s) · ${ip?.protocol} · ${ip?.reserves?.base?.amount} × ${ip?.reserves?.quote?.amount} ${ip?.reserves?.quote?.symbol}`);
  check('no Ident, pool descoberto não vira endereço provado pelo emissor nem recurso de resgate', ip?.addressVerified === false && view.limitations.some((l: any) => l.code === 'TRADING_LIQUIDITY_IS_NOT_REDEMPTION_FUNDS') && view.limitations.some((l: any) => l.code === 'POOL_ADDRESS_NOT_PROVEN_BY_ISSUER'));
  await sleep(2000);
  const sync2 = await k.liquidity.syncDiscovered(`solana:${NO_POOL}`, 'demonstracao');
  check('no Ident, token sem pool fica marcado POOL_NOT_FOUND', sync2.status === 'POOL_NOT_FOUND' && k.liquidity.view(`solana:${NO_POOL}`).limitations.some((l: any) => l.code === 'POOL_NOT_FOUND'));

  console.log(`\n${failed === 0 ? 'TUDO CONFERIDO' : failed + ' FALHA(S)'}`);
  if (SERVE && failed === 0) { console.log(`\nScan no ar: ${SCAN}/n/solana/token/${WITH_POOL}  (Ctrl+C para encerrar)`); await new Promise(() => {}); }
} finally {
  built.poolDiscovery?.stop();
  await built.app.close?.();
  identServer.closeAllConnections?.(); await new Promise<void>((r) => identServer.close(() => r()));
}
process.exit(failed === 0 ? 0 : 1);
