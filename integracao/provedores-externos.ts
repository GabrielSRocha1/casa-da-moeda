/**
 * ENSAIO AO VIVO da Fase 11 — adaptadores dos provedores externos, com os serviços de verdade (somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/provedores-externos.ts
 *
 * O que é real: chamadas a Raydium, Jupiter (Token e Price), DexScreener, e as respostas de Helius/Birdeye/Jupiter a uma
 * chave INVÁLIDA de propósito (texto fixo, não é credencial). Com KIRYAT_HELIUS_KEY_FILE / KIRYAT_BIRDEYE_KEY_FILE /
 * KIRYAT_JUPITER_KEY_FILE no ambiente, os mesmos provedores são exercitados com a chave do operador.
 * O que NÃO é feito ao vivo: estourar o limite de um provedor (isso fica na suíte, com respostas simuladas).
 * Nenhum plano é contratado; nada é gravado.
 */
import { readFileSync } from 'node:fs';
import { buildScan } from '../kiryat-scan/scripts/app.ts';
import { ExternalProviders, JupiterTokenSource } from '../kiryat-scan/src/external/index.ts';
import { DexScreenerPoolSource, RaydiumPoolSource } from '../kiryat-scan/src/pools/index.ts';
import { BirdeyePriceSource, DexScreenerPriceSource, JupiterPriceSource, RaydiumPriceSource } from '../kiryat-scan/src/price/index.ts';
import { MARKET_ENDPOINTS } from '../kiryat-scan/src/providers/modules/market-endpoints.ts';
import { FetchTransport } from '../kiryat-scan/src/transport/http.ts';

const SOL = 'So11111111111111111111111111111111111111112';
const BDC = 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9';  // token da plataforma com pool na Raydium
const TRC = 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK';  // token da plataforma SEM pool
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const FAKE = 'kiryat-chave-invalida-de-teste';
const PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8195);
let failed = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };
const skip = (label: string, why: string) => console.log(`--    ${label} — NÃO EXECUTADO: ${why}`);
const secret = (n: string): string => (process.env[`${n}_FILE`] ? readFileSync(process.env[`${n}_FILE`]!, 'utf8') : process.env[n] ?? '').trim();
const keys = { helius: secret('KIRYAT_HELIUS_KEY'), jupiter: secret('KIRYAT_JUPITER_KEY'), birdeye: secret('KIRYAT_BIRDEYE_KEY') };
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'sem erro'; } catch (e: any) { return `${e.code ?? 'erro'}: ${String(e.message).slice(0, 80)}`; } };
const now = Date.now();
const rpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] });
const post = (url: string) => ({ method: 'POST' as const, url, headers: { 'content-type': 'application/json' }, body: rpcBody, timeoutMs: 15_000, maxBytes: 1_000_000 });

const ext = new ExternalProviders({ transport: new FetchTransport(), keys: { ...(keys.helius ? { helius: keys.helius } : {}), ...(keys.jupiter ? { jupiter: keys.jupiter } : {}), ...(keys.birdeye ? { birdeye: keys.birdeye } : {}) } });
const bad = new ExternalProviders({ transport: new FetchTransport(), keys: { helius: FAKE, jupiter: FAKE, birdeye: FAKE } });

console.log('1) RAYDIUM API V3 (sem chave)');
const ray = await new RaydiumPriceSource({ transport: ext }).quote([SOL, BDC, TRC], now);
check('API disponível: cotação em dólar por mint', ray.has(SOL) && ray.has(BDC), `SOL US$ ${ray.get(SOL)?.usd} · BDC US$ ${ray.get(BDC)?.usd}`);
check('token sem mercado fica sem valor', !ray.has(TRC));
const rayPools = await new RaydiumPoolSource({ transport: ext }).find(BDC), rayNone = await new RaydiumPoolSource({ transport: ext }).find(TRC);
check('pools por mint', rayPools.length >= 1, `${rayPools.length} pista(s) para BDC`);
check('pool não encontrada: resposta vazia, sem erro', rayNone.length === 0);

console.log('\n2) DEXSCREENER API (sem chave)');
const dex = await new DexScreenerPriceSource({ transport: ext }).quote([SOL, BDC, TRC], now);
check('API disponível', dex.has(SOL), `SOL US$ ${dex.get(SOL)?.usd} · BDC ${dex.has(BDC) ? 'US$ ' + dex.get(BDC)!.usd : 'sem par aceito'}`);
check('pool não encontrada: resposta vazia, sem erro', (await new DexScreenerPoolSource({ transport: ext }).find(TRC)).length === 0 && !dex.has(TRC));

console.log('\n3) JUPITER PRICE API V3');
const jup = await new JupiterPriceSource({ transport: ext }).quote([SOL, BDC, TRC], now);
check(`API disponível (${keys.jupiter ? 'com chave do operador' : 'sem chave'})`, jup.has(SOL), `SOL US$ ${jup.get(SOL)?.usd}`);
check('token que a Jupiter não precifica é omitido: nenhum valor é posto no lugar', !jup.has(TRC), `BDC ${jup.has(BDC) ? 'US$ ' + jup.get(BDC)!.usd : 'omitido'} · TRC omitido`);
check('chave inválida: recusada (401) e reconhecida como tal', /refused the API key/.test(await code(new JupiterPriceSource({ transport: bad }).quote([SOL], now))) && bad.get('jupiter-price')!.status().health === 'auth_invalid');

console.log('\n4) JUPITER TOKEN API V2');
const tok = new JupiterTokenSource({ transport: ext });
const tb = await tok.get(BDC, now), tn = await tok.get('5iuZfwkiq32VpGa9mQEtJAK4zYA9nmNCiZhU6NAxeHWt', now);
check('API disponível: ficha do token', tb.known && tb.decimals === 9, `${tb.name} (${tb.symbol}) · verificado na Jupiter: ${tb.isVerified} · holders ${tb.holderCount} · primeiro pool ${tb.firstPool}`);
check('endereço que não é token conhecido: known=false, sem erro', tn.known === false);

console.log('\n5) BIRDEYE');
check('chave inválida: recusada (401) e reconhecida como tal', /refused the API key/.test(await code(new BirdeyePriceSource({ transport: bad, authByTransport: true }).quote([SOL], now))) && bad.get('birdeye')!.status().health === 'auth_invalid');
if (keys.birdeye) { const b = await new BirdeyePriceSource({ transport: ext, authByTransport: true }).quote([SOL], now); check('API disponível com a chave do operador', b.has(SOL), `SOL US$ ${b.get(SOL)?.usd}`); }
else skip('API disponível com chave válida', 'não há chave da Birdeye neste ambiente (KIRYAT_BIRDEYE_KEY_FILE)');

console.log('\n6) HELIUS RPC');
const hBad = await bad.send(post(MARKET_ENDPOINTS.heliusMainnet + '/'));
check('chave inválida: recusada e reconhecida como tal', (hBad.status === 401 || hBad.status === 403) && bad.get('helius')!.status().health === 'auth_invalid', `HTTP ${hBad.status}`);
if (keys.helius) { const h = await ext.send(post(MARKET_ENDPOINTS.heliusMainnet + '/')); check('API disponível com a chave do operador', h.status === 200 && /"result"/.test(h.body), `getSlot → ${h.body.slice(0, 60)}`); }
else skip('API disponível com chave válida', 'não há chave da Helius neste ambiente (KIRYAT_HELIUS_KEY_FILE)');

console.log('\n7) O SCAN INTEIRO pelos adaptadores (mesma montagem do servidor)');
const built = buildScan({
  ...process.env,
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 1.5 }] }]),
  KIRYAT_POOLS: 'raydium,dexscreener,jupiter', KIRYAT_POOL_TOKENS: BDC, KIRYAT_POOL_MAX_PER_TOKEN: '3',
  KIRYAT_PRICE: ['jupiter', 'raydium', 'dexscreener', ...(keys.birdeye ? ['birdeye'] : [])].join(','),
}, { host: '127.0.0.1', port: PORT });
await built.app.listen();
try {
  const get = async (p: string) => (await (await fetch(`http://127.0.0.1:${PORT}${p}`)).json() as any).data;
  const d = await get(`/api/v1/price/tokens/${BDC}`);
  check('preço de mercado calculado com os provedores passando pelos adaptadores', !!d.marketPrice?.usd, `${d.state} · US$ ${d.marketPrice?.usd} · pool ${d.marketPrice?.pool}`);
  check('origem de cada cotação registrada', d.usdQuotes.assets[0].quotes.length >= 2 && d.usdQuotes.assets[0].quotes.every((q: any) => !!q.source), d.usdQuotes.assets[0].quotes.map((q: any) => `${q.source} US$ ${Number(q.usd).toFixed(4)}`).join(' · '));
  check('estado de cada fonte no relatório', d.usdQuotes.sources.every((s: any) => s.state === 'ok'), d.usdQuotes.sources.map((s: any) => `${s.id}: ${s.state} (${s.quoted})`).join(' · '));
  check('ficha externa (Jupiter Token API) separada do preço', d.externalListing?.state === 'ok' && d.externalListing.known === true, `verificado na Jupiter: ${d.externalListing?.isVerified} · holders ${d.externalListing?.holderCount}`);
  const st = await get('/api/v1/providers/external');
  console.log('\n   provedor          saúde         ok  cache  repet.  429  401  indisp.  cota');
  for (const p of st.providers) console.log(`   ${p.id.padEnd(17)} ${p.health.padEnd(13)} ${String(p.counters.ok).padStart(2)}  ${String(p.counters.cached).padStart(5)}  ${String(p.counters.retries).padStart(6)}  ${String(p.counters.rateLimited).padStart(3)}  ${String(p.counters.authErrors).padStart(3)}  ${String(p.counters.unavailable).padStart(7)}  ${p.quota ? `${p.quota.used}/${p.quota.limit} ${p.quota.unit}` : '—'}`);
  for (const n of st.notConfigured) console.log(`   ${n.id.padEnd(17)} não ligado (sem chave)`);
  check('rota de estado dos provedores não expõe chave nem cabeçalho', !/api-key|x-api-key|authorization/i.test(JSON.stringify(st.providers.map((p: any) => ({ ...p, facts: null })))));
  check('nenhum provedor em uso ficou fora do ar', st.providers.filter((p: any) => p.health !== 'unused').every((p: any) => p.health === 'ok'), st.providers.map((p: any) => `${p.id}=${p.health}`).join(' '));
} finally {
  built.poolDiscovery?.stop();
  await built.app.close?.();
}
skip('limite excedido (429) ao vivo', 'provocar o bloqueio de um provedor não é feito; o cenário está na suíte com respostas simuladas');
console.log(`\n${failed === 0 ? 'TUDO CONFERIDO' : failed + ' FALHA(S)'}`);
process.exit(failed === 0 ? 0 : 1);
