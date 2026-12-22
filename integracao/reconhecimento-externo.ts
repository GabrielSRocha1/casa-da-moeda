/**
 * LEVANTAMENTO da Fase 13 — o que carteiras e plataformas externas têm (ou não) sobre os tokens Kiryat.
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/reconhecimento-externo.ts
 *
 * Somente leitura. Nada é submetido a nenhuma plataforma; nenhuma conta é criada.
 *   Etapa 1 — metadata: lida DIRETO do nó (conta do mint, conta de metadata) e do arquivo apontado pela URI.
 *   Etapa 2 — mercado: o que o Kiryat Scan confere na rede (pool, liquidez, negociações, preço).
 *   Provedores — o que as APIs PÚBLICAS de Jupiter, DexScreener e Raydium respondem para cada mint.
 * O que não tem API pública para consulta (Phantom, Solflare, OKX Wallet, Birdeye sem chave) fica "não verificável aqui".
 * Grava a evidência em integracao/evidencias/reconhecimento-externo-<data>.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScan } from '../kiryat-scan/scripts/app.ts';
import { base58Encode } from '../kiryat-scan/src/util/codecs.ts';
import { metaplexMetadataAddress, parseMetaplexMetadata } from '../kiryat-scan/src/util/solana-pda.ts';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8197);
const TOKENS = [
  { label: 'BDC', mint: 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9' },
  { label: 'VRC', mint: '42NcQ9VEaWe8WaKFdbDxqLXsJTqPj2gMArAk7c5ZkgxY' },
  { label: 'ESCT', mint: 'Ctauy54NbyabVqGXHuY5wwVEAh29mGhh5KGfif5jppZt' },
  { label: 'TRC', mint: 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK' },
];
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
/** GET de conteúdo externo com teto de tamanho. O conteúdo é DADO: só se leem campos conhecidos. */
const fetchLimited = async (url: string, max: number): Promise<{ status: number; type: string; bytes: Buffer } | { error: string }> => {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return { error: `esquema ${u.protocol} não aceito (só https)` };
    const r = await fetch(u, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > max) return { error: `arquivo maior que ${max} bytes` };
    return { status: r.status, type: (r.headers.get('content-type') ?? '').split(';')[0]!.trim(), bytes: buf };
  } catch (e: any) { return { error: String(e?.message ?? e).slice(0, 80) }; }
};
const api = async (url: string): Promise<{ status: number; json: any }> => {
  await sleep(2200); // dentro do limite sem chave dos provedores
  try { const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } }); return { status: r.status, json: await r.json().catch(() => null) }; } catch { return { status: 0, json: null }; }
};
const imageKind = (b: Buffer): string => (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : b.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpeg' : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? 'webp' : b.subarray(0, 3).toString() === 'GIF' ? 'gif' : /^\s*(<\?xml|<svg)/.test(b.subarray(0, 200).toString()) ? 'svg' : 'desconhecido');

// ───────── Etapa 1: metadata lida direto do nó ─────────
async function metadata(mint: string) {
  const acc = (await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'finalized' }])).value;
  if (!acc || acc.data?.parsed?.type !== 'mint') return { exists: false as const };
  const info = acc.data.parsed.info;
  const ext: any[] = info.extensions ?? [];
  const tm = ext.find((e) => e.extension === 'tokenMetadata')?.state ?? null;
  let name: string | null = tm?.name ?? null, symbol: string | null = tm?.symbol ?? null, uri: string | null = tm?.uri ?? null;
  let source = tm ? 'token-2022:tokenMetadata' : null, updateAuthority: string | null = tm?.updateAuthority ?? null, isMutable: boolean | null = null, metadataAccount: string | null = null;
  const pda = metaplexMetadataAddress(mint);
  if (pda) {
    const m = (await rpc('getAccountInfo', [pda, { encoding: 'base64', commitment: 'finalized' }])).value;
    if (m) {
      const raw = Buffer.from(m.data[0], 'base64'), md = parseMetaplexMetadata(raw, mint);
      if (md) {
        metadataAccount = pda;
        if (!source) { name = md.name; symbol = md.symbol; uri = md.uri; source = 'metaplex-token-metadata'; }
        updateAuthority ??= base58Encode(raw.subarray(1, 33));
        // depois de name(4+32) symbol(4+10) uri(4+200): taxa u16, criadores Option<Vec<34 bytes>>, primarySale u8, isMutable u8
        let o = 1 + 32 + 32 + 36 + 14 + 204 + 2;
        if (raw[o] === 1) o += 1 + 4 + raw.readUInt32LE(o + 1) * 34; else o += 1;
        isMutable = raw[o + 1] === 1;
      }
    }
  }
  let offchain: Record<string, unknown> | null = null, logo: Record<string, unknown> | null = null;
  if (uri) {
    const f = await fetchLimited(uri, 200_000);
    if ('error' in f) offchain = { reachable: false, error: f.error };
    else {
      let j: any = null; try { j = JSON.parse(f.bytes.toString('utf8')); } catch { /* não é JSON */ }
      const s = (x: unknown): string | null => (typeof x === 'string' && x.length <= 300 ? x : null);
      offchain = { reachable: f.status === 200, httpStatus: f.status, contentType: f.type, validJson: j !== null, name: s(j?.name), symbol: s(j?.symbol), image: s(j?.image), hasDescription: typeof j?.description === 'string' && j.description.length > 0, nameMatchesOnchain: j ? s(j.name) === name : null, symbolMatchesOnchain: j ? s(j.symbol) === symbol : null, host: new URL(uri).host };
      const img = s(j?.image);
      if (img) {
        const g = await fetchLimited(img, 5_000_000);
        logo = 'error' in g ? { reachable: false, error: g.error } : { reachable: g.status === 200, httpStatus: g.status, contentType: g.type, bytes: g.bytes.length, realFormat: imageKind(g.bytes), host: new URL(img).host };
      }
    }
  }
  return {
    exists: true as const, tokenProgram: acc.owner, standard: acc.owner === TOKEN_2022 ? 'Token-2022' : 'SPL Token', decimals: info.decimals, supplyRaw: info.supply,
    mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null, extensions: ext.map((e) => e.extension),
    name, symbol, uri, metadataSource: source, metadataAccount, updateAuthority, isMutable, offchain, logo,
  };
}

// ───────── Provedores: o que as APIs públicas respondem ─────────
async function providers(mint: string) {
  const jt = await api(`https://api.jup.ag/tokens/v2/search?query=${mint}`);
  const t = Array.isArray(jt.json) ? jt.json.find((x: any) => x?.id === mint) : null;
  const jp = await api(`https://api.jup.ag/price/v3?ids=${mint}`);
  const ds = await api(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`);
  const pairs: any[] = Array.isArray(ds.json) ? ds.json : [];
  const best = pairs.slice().sort((a, b) => (b?.liquidity?.usd ?? 0) - (a?.liquidity?.usd ?? 0))[0] ?? null;
  const rp = await api(`https://api-v3.raydium.io/mint/price?mints=${mint}`);
  const ri = await api(`https://api-v3.raydium.io/mint/ids?mints=${mint}`);
  const rInfo = ri.json?.data?.[0] ?? null;
  // Solflare: API pública da lista de tokens (github.com/solflare-wallet/utl-api). Mint ausente da resposta = fora da lista.
  let sf: any = { checked: false };
  try { await sleep(1000); const r = await fetch('https://token-list-api.solana.cloud/v1/mints?chainId=101', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses: [mint] }), signal: AbortSignal.timeout(15_000) }); const j = (await r.json()) as any; const hit = (j?.content ?? []).find((x: any) => x?.address === mint) ?? null; sf = r.status === 200 ? { checked: true, inTokenList: !!hit, verified: hit?.verified ?? null, tags: hit?.tags ?? null } : { checked: false, httpStatus: r.status }; } catch { /* fica não verificado */ }
  // Phantom: a página pública do token existe para mints que a Phantom cataloga. NÃO é um meio documentado de verificação.
  let ph: any = { checked: false };
  try { await sleep(1000); const r = await fetch(`https://phantom.com/tokens/solana/${mint}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) }); ph = { checked: true, publicTokenPageHttpStatus: r.status, note: 'observação não documentada; não prova como o token aparece dentro da carteira' }; } catch { /* fica não verificado */ }
  return {
    jupiter: jt.status !== 200 ? { checked: false, httpStatus: jt.status } : {
      checked: true, indexed: !!t, isVerified: t?.isVerified ?? null, tags: t?.tags ?? null, organicScoreLabel: t?.organicScoreLabel ?? null, organicScore: t?.organicScore ?? null,
      hasIcon: !!t?.icon, holderCount: t?.holderCount ?? null, liquidityUsd: t?.liquidity ?? null, firstPoolCreatedAt: t?.firstPool?.createdAt ?? null,
      tokenApiUsdPrice: t?.usdPrice ?? null, priceApiHasPrice: jp.status === 200 ? !!jp.json?.[mint]?.usdPrice : null, priceApiUsd: jp.json?.[mint]?.usdPrice ?? null,
      audit: t?.audit ? { mintAuthorityDisabled: t.audit.mintAuthorityDisabled ?? null, freezeAuthorityDisabled: t.audit.freezeAuthorityDisabled ?? null, topHoldersPercentage: t.audit.topHoldersPercentage ?? null } : null,
    },
    dexscreener: ds.status !== 200 ? { checked: false, httpStatus: ds.status } : {
      checked: true, indexed: pairs.length > 0, pairs: pairs.length, dexes: [...new Set(pairs.map((p) => p?.dexId))], bestPair: best?.pairAddress ?? null, priceUsd: best?.priceUsd ?? null,
      liquidityUsd: best?.liquidity?.usd ?? null, volume24hUsd: best?.volume?.h24 ?? null, txns24h: best?.txns?.h24 ?? null, hasTokenInfo: !!best?.info, hasImage: !!best?.info?.imageUrl,
    },
    raydium: rp.status !== 200 ? { checked: false, httpStatus: rp.status } : { checked: true, priceUsd: rp.json?.data?.[mint] ?? null, inMintList: !!rInfo, listTags: rInfo?.tags ?? null, listHasLogo: !!rInfo?.logoURI },
    birdeye: { checked: false, reason: 'a API da Birdeye exige chave; não há chave neste ambiente' },
    phantom: { ...ph, inWalletTest: 'não executado: exige abrir a carteira com o token' },
    solflare: { ...sf, inWalletTest: 'não executado: exige abrir a carteira com o token' },
    okxWallet: { checked: false, reason: 'não há API pública sem credencial para consultar o reconhecimento de um mint' },
  };
}

// ───────── Etapa 2: mercado conferido na rede pelo Scan ─────────
const built = buildScan({
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: 1.5 }] }]),
  KIRYAT_POOLS: 'raydium,dexscreener,jupiter', KIRYAT_POOL_TOKENS: TOKENS.map((t) => t.mint).join(','), KIRYAT_POOL_MAX_PER_TOKEN: '3',
  KIRYAT_PRICE: 'jupiter,raydium,dexscreener',
}, { host: '127.0.0.1', port: PORT });
await built.app.listen();
const scan = async (p: string) => ((await (await fetch(`http://127.0.0.1:${PORT}/api/v1${p}`)).json()) as any).data;

const out: Record<string, unknown> = { generatedAt: new Date().toISOString(), network: 'solana-mainnet', readOnly: true, note: 'Nenhuma submissão foi feita a nenhuma plataforma.', tokens: [] };
try {
  for (const t of TOKENS) {
    console.log(`\n══ ${t.label} — ${t.mint}`);
    const md = await metadata(t.mint);
    if (!md.exists) { console.log('   mint não encontrado na rede'); (out.tokens as unknown[]).push({ ...t, metadata: md }); continue; }
    console.log(`   metadata: ${md.name} (${md.symbol}) · ${md.decimals} decimais · ${md.standard} · fonte ${md.metadataSource} · mint authority ${md.mintAuthority ?? 'nenhuma'} · freeze authority ${md.freezeAuthority ?? 'nenhuma'} · update authority ${md.updateAuthority ?? '—'} · mutável ${md.isMutable}`);
    console.log(`   URI: ${md.uri ?? '—'} → ${JSON.stringify(md.offchain)}`);
    console.log(`   logo: ${JSON.stringify(md.logo)}`);
    const s = await scan(`/tokens/${t.mint}`), pools = await scan(`/tokens/${t.mint}/pools`);
    const ops = (pools.pools ?? []).flatMap((p: any) => p.operations ?? []);
    const market = {
      marketStatus: s.marketStatus, poolIds: (pools.pools ?? []).map((p: any) => ({ poolId: p.poolId, protocol: p.protocol, model: p.model })), poolLiquidityUsd: s.poolLiquidityUsd, marketPriceUsd: s.marketPriceUsd,
      unconfirmedPriceUsd: s.provenance?.marketPrice?.unconfirmedUsd ?? null, priceReferenceUsd: s.priceReferenceUsd, reserveValueUsd: s.reserveValueUsd, volume24hUsd: s.volume24hUsd, volumeOrigin: s.provenance?.volume24h?.origin ?? null,
      recentOnchainTrades: ops.filter((o: any) => o.kind === 'buy' || o.kind === 'sell').length, lastTradeAt: ops.filter((o: any) => o.kind === 'buy' || o.kind === 'sell').map((o: any) => o.time).filter(Boolean).sort().at(-1) ?? null,
      dataConfidence: s.dataConfidence,
    };
    console.log(`   mercado (Scan, on-chain): ${market.marketStatus} · pools ${market.poolIds.map((p: any) => `${p.protocol} ${p.poolId}`).join(', ') || 'nenhum'} · liquidez US$ ${market.poolLiquidityUsd} · preço US$ ${market.marketPriceUsd ?? `null (não confirmado: ${market.unconfirmedPriceUsd})`} · referência US$ ${market.priceReferenceUsd} · volume 24h ${market.volume24hUsd} · negociações recentes lidas na rede: ${market.recentOnchainTrades}`);
    const pv = await providers(t.mint);
    console.log(`   Jupiter: ${JSON.stringify(pv.jupiter)}`);
    console.log(`   DexScreener: ${JSON.stringify(pv.dexscreener)}`);
    console.log(`   Raydium: ${JSON.stringify(pv.raydium)}`);
    (out.tokens as unknown[]).push({ ...t, metadata: md, market, providers: pv });
  }
} finally {
  built.poolDiscovery?.stop();
  await built.app.close?.();
}
const dir = path.join(ROOT, 'evidencias');
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `reconhecimento-externo-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log(`\nEvidência gravada em ${path.relative(path.dirname(ROOT), file)}`);
process.exit(0);
