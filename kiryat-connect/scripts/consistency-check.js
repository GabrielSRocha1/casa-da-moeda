// Fase 8: conferência de consistência entre o Global Connect, o Kiryat Scan e o Kiryat Ident, token a token.
//
//   node scripts/consistency-check.js [--connect http://127.0.0.1:8792] [--scan https://scan.kiryatbit.com]
//                                     [--ident https://ident.kiryatbit.com] [--out arquivo.json]
//
// Só consulta (GET). Os três serviços leem a rede em instantes diferentes: quando um número diverge, a conferência
// é repetida uma vez antes de contar como divergência. Sai com código 1 se sobrar divergência.
import { writeFileSync } from 'node:fs';

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : def; };
const CONNECT = new URL(arg('connect', 'http://127.0.0.1:8792')).origin, SCAN = new URL(arg('scan', 'https://scan.kiryatbit.com')).origin, IDENT = new URL(arg('ident', 'https://ident.kiryatbit.com')).origin;
const out = arg('out', null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  await sleep(400);
  try {
    const r = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25_000) });
    if (r.status !== 200) return { error: 'HTTP ' + r.status };
    return { body: JSON.parse((await r.text()).slice(0, 2_000_000)) };
  } catch (e) { return { error: String(e?.cause?.code ?? e?.name ?? 'erro') }; }
}
/** Texto decimal → [inteiro sem ponto, casas], para comparar "4.9" com "4.900000" sem float. */
const norm = (v) => { if (v == null) return null; const s = String(v); if (!/^\d+(\.\d+)?$/.test(s)) return 'inválido:' + s.slice(0, 20); const [i, f = ''] = s.split('.'); return (i.replace(/^0+(?=\d)/, '') + '.' + f.replace(/0+$/, '')).replace(/\.$/, ''); };

/** Preços em lote do Global Connect, todas as páginas. */
async function batch() {
  const items = []; let cursor = null;
  for (let page = 0; page < 100; page++) {
    const r = await get(`${CONNECT}/v1/market/prices?limit=100${cursor ? '&cursor=' + cursor : ''}`);
    if (r.error) return { error: r.error };
    items.push(...(r.body?.data?.items ?? [])); cursor = r.body?.data?.nextCursor ?? null;
    if (!cursor) break;
  }
  return { body: { data: { items } } };
}

async function compare(mint) {
  const [prices, supply, price, sSupply, sGlobal, iToken, iPrice] = await Promise.all([
    batch(), get(`${CONNECT}/v1/tokens/${mint}/supply`), get(`${CONNECT}/v1/tokens/${mint}/price`),
    get(`${SCAN}/api/v1/tokens/${mint}/supply`), get(`${SCAN}/api/v1/tokens/${mint}/global-price`),
    get(`${IDENT}/api/v1/tokens/solana/${mint}`), get(`${IDENT}/api/v1/tokens/solana/${mint}/price`),
  ]);
  const c = prices.body?.data?.items?.find((x) => x.mint === mint) ?? null, cs = supply.body?.data ?? null;
  const ss = sSupply.body?.data?.supply ?? null, sg = sGlobal.body?.data ?? null, it = iToken.body ?? null, ip = iPrice.body ?? null;
  const row = (field, connect, scan, ident) => {
    const v = { connect: norm(connect), scan: scan === undefined ? undefined : norm(scan), ident: ident === undefined ? undefined : norm(ident) };
    const present = Object.entries(v).filter(([, x]) => x !== undefined);
    const missing = present.filter(([, x]) => x === null).map(([k]) => k);
    const values = new Set(present.filter(([, x]) => x !== null).map(([, x]) => x));
    return { field, ...v, result: v.connect === null ? 'CONNECT_UNAVAILABLE' : values.size > 1 ? 'DIVERGENT' : missing.length ? 'PARTIAL' : 'MATCH', ...(missing.length ? { unavailableIn: missing } : {}) };
  };
  const checks = [
    row('totalSupplyRaw', cs?.totalSupply?.raw, ss?.components?.totalSupplyRaw, it?.totalSupplyRaw),
    row('circulatingRaw', cs?.circulating?.raw, ss?.raw, it?.circulatingSupply?.raw),
    row('reserveAmount', c?.reserve, sg?.reserveAmount, undefined),
    row('coveragePercent', c?.coveragePercent, sg?.coveragePercent, undefined),
    row('netRedemptionValue', c?.netRedemptionValue, undefined, ip?.redemptionValue?.value),
  ];
  const cv = price.body?.meta?.verification ?? null, iv = it ? (it.status === 'verified' ? 'verified' : 'unverified') : null;
  checks.push({ field: 'verification', connect: cv, ident: iv, result: cv === null ? 'CONNECT_UNAVAILABLE' : iv === null ? 'PARTIAL' : cv === iv ? 'MATCH' : 'DIVERGENT' });
  return { mint, errors: Object.fromEntries(Object.entries({ connectPrices: prices, connectSupply: supply, connectPrice: price, scanSupply: sSupply, scanGlobalPrice: sGlobal, identToken: iToken, identPrice: iPrice }).filter(([, r]) => r.error).map(([k, r]) => [k, r.error])), checks };
}

const mintsRes = await fetch(`${CONNECT}/v1/registry/mints.txt`, { signal: AbortSignal.timeout(20_000) }).then((r) => (r.status === 200 ? r.text() : null)).catch(() => null);
if (mintsRes === null) { console.error('O Global Connect não respondeu em ' + CONNECT); process.exit(2); }
const mints = mintsRes.split('\n').map((s) => s.trim()).filter((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s));
const report = { schema: 'kiryat.connect.consistency/1', takenAt: new Date().toISOString(), connect: CONNECT, scan: SCAN, ident: IDENT, readOnly: true, tokens: [] };
for (const mint of mints) {
  let r = await compare(mint);
  if (r.checks.some((c) => c.result === 'DIVERGENT')) { await sleep(20_000); r = { ...(await compare(mint)), retried: true }; } // leituras em instantes diferentes
  report.tokens.push(r);
}
const count = (res) => report.tokens.reduce((n, t) => n + t.checks.filter((c) => c.result === res).length, 0);
report.summary = { tokens: mints.length, match: count('MATCH'), partial: count('PARTIAL'), divergent: count('DIVERGENT'), connectUnavailable: count('CONNECT_UNAVAILABLE') };
if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
for (const t of report.tokens) for (const c of t.checks) console.log(t.mint.slice(0, 6), c.field.padEnd(20), c.result.padEnd(20), `connect=${c.connect} scan=${c.scan ?? '-'} ident=${c.ident ?? '-'}`);
console.log(JSON.stringify(report.summary));
process.exit(report.summary.divergent || report.summary.connectUnavailable ? 1 : 0);
