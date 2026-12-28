// Levantamento da Fase 6: o que as APIs PÚBLICAS de plataformas externas respondem hoje para cada mint.
//
//   node scripts/external-recognition.js SIMBOLO=mint [SIMBOLO=mint ...] [--out arquivo.json]
//
// Somente consulta. Nada é submetido a plataforma alguma, nenhuma conta é criada, nenhuma chave é usada.
// O USDC entra sempre como CONTROLE: se a consulta não reconhece nem o USDC, ela não prova nada sobre os outros mints
// e a plataforma fica como "não verificado". Plataformas sem consulta pública sem chave (CoinMarketCap, Birdeye,
// Solscan, OKX) não são consultadas: aparecem como "não verificável aqui".
// A resposta externa é DADO: só se leem campos conhecidos, nada dela é executado nem seguido.
import { writeFileSync } from 'node:fs';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX = 2 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(url, init = {}) {
  await sleep(1200); // educado com APIs públicas
  try {
    const r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { accept: 'application/json', 'user-agent': 'token-recognition-survey', ...(init.headers ?? {}) } });
    const text = (await r.text()).slice(0, MAX);
    let json = null; try { json = JSON.parse(text); } catch { /* página, não JSON */ }
    return { status: r.status, json };
  } catch (e) { return { error: String(e?.cause?.code ?? e?.name ?? 'erro') }; }
}

// Cada consulta devolve { known, price, verified, note } ou { unverifiable: motivo }.
const PROBES = {
  jupiter: async (mint) => {
    const t = await call(`https://api.jup.ag/tokens/v2/search?query=${mint}`);
    if (!Array.isArray(t.json)) return { unverifiable: `Token API: ${t.error ?? 'HTTP ' + t.status}` };
    const e = t.json.find((x) => x?.id === mint);
    const p = await call(`https://api.jup.ag/price/v3?ids=${mint}`);
    const price = p.json?.[mint]?.usdPrice;
    return { known: !!e, verified: e ? e.isVerified === true : null, tags: e?.tags ?? null, organicScore: e?.organicScore ?? null, holders: e?.holderCount ?? null, price: typeof price === 'number' ? String(price) : null };
  },
  dexscreener: async (mint) => {
    const r = await call(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`);
    if (!Array.isArray(r.json)) return { unverifiable: r.error ?? 'HTTP ' + r.status };
    return { known: r.json.length > 0, pairs: r.json.length, price: r.json[0]?.priceUsd ?? null };
  },
  geckoterminal: async (mint) => {
    const r = await call(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}`);
    if (r.status === 404) return { known: false, price: null };
    const a = r.json?.data?.attributes;
    if (!a) return { unverifiable: r.error ?? 'HTTP ' + r.status };
    return { known: true, price: a.price_usd ?? null, coingeckoCoinId: a.coingecko_coin_id ?? null };
  },
  coingecko: async (mint) => {
    const r = await call(`https://api.coingecko.com/api/v3/coins/solana/contract/${mint}`);
    if (r.status === 404) return { known: false, price: null };
    if (r.status !== 200 || !r.json?.id) return { unverifiable: r.error ?? 'HTTP ' + r.status };
    const usd = r.json.market_data?.current_price?.usd;
    return { known: true, coinId: r.json.id, price: typeof usd === 'number' ? String(usd) : null };
  },
  raydium: async (mint) => {
    const r = await call(`https://api-v3.raydium.io/mint/ids?mints=${mint}`);
    if (!Array.isArray(r.json?.data)) return { unverifiable: r.error ?? 'HTTP ' + r.status };
    const e = r.json.data.find((x) => x?.address === mint);
    const p = await call(`https://api-v3.raydium.io/mint/price?mints=${mint}`);
    const price = p.json?.data?.[mint];
    return { known: !!e, price: price != null ? String(price) : null };
  },
  solflareTokenList: async (mint) => {
    // consulta de leitura; esta API só aceita a lista de endereços no corpo
    const r = await call('https://token-list-api.solana.cloud/v1/mints?chainId=101', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses: [mint] }) });
    if (!Array.isArray(r.json?.content)) return { unverifiable: r.error ?? 'HTTP ' + r.status };
    const e = r.json.content.find((x) => x?.address === mint);
    return { known: !!e, verified: e ? e.verified === true : null };
  },
};
const NOT_QUERIED = {
  coinmarketcap: 'API exige chave; sem consulta pública por endereço',
  birdeye: 'API exige chave',
  solscan: 'API exige chave; a página pública bloqueia leitura automática',
  okxWeb3: 'sem consulta pública sem credencial',
  phantom: 'sem API pública; só o teste dentro da carteira comprova',
};

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const outFile = outAt >= 0 ? args[outAt + 1] : null;
const tokens = args.filter((a, i) => a.includes('=') && i !== outAt + 1).map((a) => { const [label, mint] = a.split('='); return { label, mint }; });
if (!tokens.length || tokens.some((t) => !MINT.test(t.mint))) { console.error('uso: node scripts/external-recognition.js SIMBOLO=mint [...] [--out arquivo.json]'); process.exit(2); }

const out = { schema: 'kiryat.connect.external-recognition/1', takenAt: new Date().toISOString(), network: 'solana-mainnet', readOnly: true, submissionsMade: 0, control: { label: 'USDC', mint: USDC }, platforms: {}, notQueried: NOT_QUERIED };
for (const [name, probe] of Object.entries(PROBES)) {
  const control = await probe(USDC);
  const works = control.known === true; // a consulta só vale se reconhece o controle
  const p = { control, queryWorks: works, tokens: {} };
  for (const t of tokens) {
    const r = works ? await probe(t.mint) : { unverifiable: 'a consulta de controle (USDC) não funcionou' };
    const state = r.unverifiable ? 'NOT_VERIFIED' : r.verified === true ? 'VERIFIED_BY_PROVIDER' : r.price != null ? 'PRICE_AVAILABLE' : r.known ? 'INDEXED' : 'NOT_STARTED';
    p.tokens[t.label] = { mint: t.mint, state, ...r };
  }
  out.platforms[name] = p;
}
const text = JSON.stringify(out, null, 2) + '\n';
if (outFile) { writeFileSync(outFile, text); console.error('evidência gravada em ' + outFile); }
for (const [name, p] of Object.entries(out.platforms)) console.log(name.padEnd(18), p.queryWorks ? 'controle ok ' : 'CONTROLE FALHOU', Object.entries(p.tokens).map(([l, t]) => `${l}=${t.state}`).join('  '));
