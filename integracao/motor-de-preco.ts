/**
 * DEMONSTRAÇÃO AO VIVO da Fase 10 — motor de preço, com a Solana de verdade (mainnet, somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/motor-de-preco.ts [--serve]
 *
 * O que é real: pools, cofre e saldos lidos da mainnet; cotações de Jupiter, Raydium e DexScreener; o Kiryat Scan inteiro
 * (mesma montagem do servidor) e o Kiryat Ident (em memória, só para esta execução, com identidades de TESTE não verificadas).
 * Cada número do motor é conferido aqui contra uma leitura DIRETA do nó, feita por este roteiro sem passar pelo Scan.
 * Nada é gravado em produção nem na blockchain.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScan } from '../kiryat-scan/scripts/app.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const WITH_POOL = 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9';   // BDC: negociado em pool da Raydium, sem cofre
const WITH_VAULT = 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK';  // TRC: vendido pelo cofre da plataforma, sem pool
const LIQUID = '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R';      // RAY: token de mercado amplo, cotado por vários provedores
const SERVE = process.argv.includes('--serve');
const SCAN_PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8194);
const SCAN = `http://127.0.0.1:${SCAN_PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };
const rpc = async (method: string, params: unknown[]): Promise<any> => {
  for (let i = 0; ; i++) {
    await sleep(800);
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429 && i < 4) { await sleep(2500 * (i + 1)); continue; }
    const j = (await r.json()) as any;
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
};
const near = (a: number, b: number, tolPct: number): boolean => Math.abs(a - b) <= Math.abs(b) * tolPct / 100;
const FIELDS = ['usd', 'source', 'mint', 'pool', 'timestamp', 'method', 'reliability'];
const hasAll = (x: any): boolean => !!x && FIELDS.every((f) => x[f] !== undefined && x[f] !== null);

const identMod = (p: string) => import(`${ROOT.replace(/\\/g, '/')}/kiryat-identity-trust/src/${p}`.replace(/^([A-Za-z]):/, 'file:///$1:'));
const { createKiryat } = await identMod('index.js'); const { Store } = await identMod('core/store.js'); const { SolanaReader } = await identMod('chain/readers.js'); const { kiryatScanSource } = await identMod('integrations/scan-price.js');

// ---- Kiryat Scan real: pools + motor de preço ----
const built = buildScan({
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 1.5 }] }]),
  KIRYAT_POOLS: 'raydium,dexscreener,jupiter', KIRYAT_POOL_TOKENS: [WITH_POOL, WITH_VAULT, LIQUID].join(','), KIRYAT_POOL_MAX_PER_TOKEN: '3',
  KIRYAT_PRICE: 'jupiter,raydium,dexscreener',
}, { host: '127.0.0.1', port: SCAN_PORT });
await built.app.listen();
const get = async (p: string) => { const r = await fetch(SCAN + p); return { status: r.status, json: (await r.json().catch(() => null)) as any }; };

try {
  // ===== A) token negociado em pool: PREÇO DE MERCADO =====
  const a = (await get(`/api/v1/price/tokens/${WITH_POOL}`)).json?.data;
  const m = a?.marketPrice;
  console.log(`\nA) token com pool AMM — ${WITH_POOL}`);
  check('estado do preço informado', ['PRICE_AVAILABLE', 'LOW_LIQUIDITY', 'PRICE_DISPUTED'].includes(a?.state), `${a?.state} · ${a?.stateReasons?.join(', ')}`);
  check('preço de mercado com valor USD, fonte, mint, pool, horário, método e confiabilidade', hasAll(m), `US$ ${m?.usd} · ${m?.source} · pool ${m?.pool} · ${m?.timestamp} · confiabilidade ${m?.reliability}`);
  console.log(`     método: ${m?.method}`);
  const pool = a.poolLiquidity.pools.find((x: any) => x.poolId === m.pool);
  const [bt, bc] = [await rpc('getTokenAccountBalance', [pool.token.vault, { commitment: 'finalized' }]), await rpc('getTokenAccountBalance', [pool.counter.vault, { commitment: 'finalized' }])];
  const direct = Number(bc.value.uiAmountString) / Number(bt.value.uiAmountString);
  check('preço calculado = razão dos saldos reais dos cofres (lidos direto no nó), com os decimais', near(Number(m.inCounterAsset.value), direct, 0.5), `motor ${m.inCounterAsset.value} · direto ${direct.toPrecision(10)} (do outro ativo por token)`);
  const sol = a.usdQuotes.assets.find((x: any) => x.mint === m.inCounterAsset.mint);
  check('conversão para dólar: mediana de provedores, nenhum valor presumido', sol?.quotes?.length >= 2 && near(Number(m.spotUsd), Number(m.inCounterAsset.value) * Number(sol.usd), 0.001), `${sol?.quotes?.map((q: any) => `${q.source} US$ ${Number(q.usd).toFixed(4)}`).join(' · ')} → US$ ${sol?.usd} (dispersão ${sol?.spreadPct}%)`);
  check('comparação com provedor externo', m.externalComparison.length >= 1, m.externalComparison.map((e: any) => `${e.source}: US$ ${Number(e.usd).toPrecision(8)} (${e.divergencePct}%${e.sameVenueAsPool ? ', mesmo DEX do pool' : ''})`).join(' · '));
  check('taxa, slippage e profundidade', pool.depth.length === 3 && pool.depth[0].buyImpactPct < pool.depth[2].buyImpactPct, `taxa ${pool.fee.bps} bps (${pool.fee.source}) · impacto de compra: ${pool.depth.map((d: any) => `US$ ${d.sizeUsd} → ${d.buyImpactPct}%`).join(', ')}`);
  check('relação entre as reservas (x·y=k) conferida nas trocas recentes', pool.reserveRelation.violations === 0, `${pool.reserveRelation.swapsChecked} troca(s), ${pool.reserveRelation.violations} violação(ões)`);
  check('TWAP só quando há histórico', m.twap.sufficient === (m.twapUsd !== null), m.twap.sufficient ? `TWAP US$ ${m.twapUsd}` : `sem TWAP: ${m.twap.coveredSeconds}s de leituras numa janela de ${m.twap.windowSeconds}s`);
  check('sem cofre, NÃO há preço de referência (nada é presumido)', a.referencePrice === null && a.reserveValue === null, a.referenceUnavailableReason);
  check('liquidez de pool', hasAll(a.poolLiquidity), `US$ ${a.poolLiquidity.usd} (outro ativo US$ ${a.poolLiquidity.counterSideUsd} + token US$ ${a.poolLiquidity.tokenSideUsd}) · negociável com até 1% de impacto: US$ ${a.poolLiquidity.tradableWithin1PctUsd}`);
  check('supply em circulação com método declarado', !!a.circulatingSupply?.method, `${a.circulatingSupply?.amount} · ${a.circulatingSupply?.method}${a.circulatingSupply?.complete ? '' : ' · incompleto (nem todas as contas examinadas)'}`);

  // ===== B) token do cofre: PREÇO DE REFERÊNCIA =====
  await sleep(1500);
  const b = (await get(`/api/v1/price/tokens/${WITH_VAULT}`)).json?.data;
  const ref = b?.referencePrice;
  console.log(`\nB) token do cofre da plataforma — ${WITH_VAULT}`);
  check('preço de referência com valor USD, fonte, mint, pool, horário, método e confiabilidade', hasAll(ref), `US$ ${ref?.usd} · ${ref?.source} · cofre ${ref?.pool} · fase ${ref?.phase} · confiabilidade ${ref?.reliability}`);
  console.log(`     método: ${ref?.method}`);
  const acct = await rpc('getAccountInfo', [ref.pool, { encoding: 'base64', commitment: 'finalized' }]);
  const data = Buffer.from(acct.value.data[0], 'base64');
  const directRef = Number(data.readBigUInt64LE(218)) / 1e9 / 10 ** data[201]!;
  check('referência = preço gravado no contrato do cofre (lido direto no nó)', acct.value.owner === ref.programId && near(Number(ref.inQuoteAsset.value), directRef, 0.0001), `motor ${ref.inQuoteAsset.value} · contrato ${directRef} (do ativo de cotação por token)`);
  const usdc = b.usdQuotes.assets.find((x: any) => x.mint === ref.inQuoteAsset.mint);
  check('ativo de cotação convertido por cotação real, não presumido US$ 1', usdc?.quotes?.length >= 2 && near(Number(ref.usd), Number(ref.inQuoteAsset.value) * Number(usdc.usd), 0.001), usdc?.quotes?.map((q: any) => `${q.source} US$ ${q.usd}`).join(' · '));
  check('sem pool, NÃO há preço de mercado', b.state === 'PRICE_UNAVAILABLE' && b.marketPrice === null, `${b.state} · ${b.stateReasons.join(', ')}`);
  const rv = b.reserveValue;
  const directRv = await rpc('getTokenAccountBalance', [rv.vault, { commitment: 'finalized' }]);
  check('valor das reservas = saldo do cofre conferido direto no nó', hasAll(rv) && directRv.value.amount === rv.raw, `${rv.amount} do ativo de cotação = US$ ${rv.usd} · por token em circulação: ${rv.perCirculatingToken?.value}`);
  check('lastro não é liquidez: liquidez de pool = 0 apesar da reserva', b.poolLiquidity.usd === '0' && Number(rv.raw) > 0, `reserva US$ ${rv.usd} · liquidez de pool US$ ${b.poolLiquidity.usd}`);
  check('supply em circulação exclui o estoque do cofre', b.circulatingSupply?.complete === true && BigInt(b.circulatingSupply.components.platformVaultRaw) > 0n, `${b.circulatingSupply?.amount} em circulação de ${b.circulatingSupply?.components.totalSupplyRaw} (unidades mínimas) no total`);

  // ===== C) token de mercado amplo: cálculo on-chain × provedores =====
  await sleep(1500);
  const c = (await get(`/api/v1/price/tokens/${LIQUID}`)).json?.data;
  console.log(`\nC) token de mercado amplo — ${LIQUID}`);
  const cm = c?.marketPrice;
  check('preço on-chain calculado', !!cm, `${c?.state} · US$ ${cm?.usd} · ${cm?.source} · pools usados: ${cm?.poolsUsed?.length} de ${c?.pools?.count} · confiabilidade ${cm?.reliability}`);
  if (cm) {
    const indep = cm.externalComparison.filter((e: any) => !e.sameVenueAsPool);
    check('cálculo on-chain × provedores independentes', indep.length >= 1 && indep.every((e: any) => Math.abs(e.divergencePct) < 5), cm.externalComparison.map((e: any) => `${e.source}: US$ ${Number(e.usd).toFixed(5)} (${e.divergencePct}%)`).join(' · '));
    console.log(`     pools: ${c.poolLiquidity.pools.map((p: any) => `${p.protocol} ${p.usedForMarketPrice ? 'usado' : 'fora: ' + p.excludedReason} liq US$ ${p.liquidityUsd ?? '—'}`).join(' | ')}`);
  }

  // ===== D) separação e Ident =====
  console.log('\nD) separação dos indicadores e Kiryat Ident');
  check('preço de mercado e preço de referência são campos distintos, com fontes distintas', m.source.startsWith('onchain:Raydium') && ref.source === 'onchain:vault-policy' && a.referencePrice === null && b.marketPrice === null, `mercado (BDC): US$ ${m.usd} de pool · referência (TRC): US$ ${ref.usd} do contrato`);
  const info = (await get('/api/v1/price/info')).json?.data;
  check('cinco estados e critérios publicados', Object.keys(info?.states ?? {}).length === 5 && info.circulatingCriteria.length >= 5, Object.keys(info?.states ?? {}).join(', '));
  check('mint não acompanhado não recebe preço', (await get('/api/v1/price/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).status === 404);

  const k = createKiryat({ store: new Store(), chainReaders: { solana: new SolanaReader({ rpcUrls: { solana: [RPC] } }) }, dataKey: randomBytes(32).toString('hex'), priceSources: [kiryatScanSource({ baseUrl: SCAN })] });
  const issuer = k.issuers.create({ name: 'Candidato de teste (demonstração)', authorizedNetworks: ['solana'] }, 'demonstracao');
  for (const mint of [WITH_POOL, WITH_VAULT]) {
    await sleep(1500);
    const obs = await k.chainReaders.solana.readToken({ network: 'solana', address: mint });
    k.tokens.register({ network: 'solana', address: mint, name: obs.name, symbol: obs.symbol, decimals: obs.decimals, totalSupplyRaw: obs.totalSupplyRaw, issuerId: issuer.id, provenance: { platform: 'kiryat-bit' } }, 'demonstracao');
  }
  const ia = await k.price.get(`solana:${WITH_POOL}`), ib = await k.price.get(`solana:${WITH_VAULT}`);
  if (a.state === 'PRICE_AVAILABLE') check('Kiryat Ident recebe do Scan o preço de mercado (só quando PRICE_AVAILABLE)', ia.marketPrice?.sources?.[0]?.source === 'kiryat-scan' && near(Number(ia.marketPrice.value), Number(m.usd), 0.5), `Ident: US$ ${ia.marketPrice?.value} · pool ${ia.marketPrice?.sources?.[0]?.poolAddress}`);
  else check('Kiryat Ident NÃO adota preço que o Scan não declara confiável', ia.marketPrice === null, `Scan: ${a.state}`);
  check('no Ident, token sem mercado continua sem preço de mercado', ib.marketPrice === null, JSON.stringify(ib.snapshot?.excluded ?? []).slice(0, 120));

  console.log(`\n${failed === 0 ? 'TUDO CONFERIDO' : failed + ' FALHA(S)'}`);
  if (SERVE && failed === 0) { console.log(`\nScan no ar: ${SCAN}/n/solana/token/${WITH_POOL}  (Ctrl+C para encerrar)`); await new Promise(() => {}); }
} finally {
  built.poolDiscovery?.stop();
  await built.app.close?.();
}
process.exit(failed === 0 ? 0 : 1);
