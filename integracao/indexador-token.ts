/**
 * DEMONSTRAÇÃO AO VIVO da Fase 08 — índice por token do Kiryat Scan, com a Solana de verdade (somente leitura).
 *
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/indexador-token.ts [MINT]            (verifica e sai)
 *   cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/indexador-token.ts [MINT] --serve    (deixa o Scan no ar)
 *
 * O que é real: o Kiryat Scan inteiro (mesma montagem do servidor: scripts/app.ts), o índice por token e TODAS as leituras
 * da rede. O token padrão é um token real criado pelo contrato da plataforma na mainnet; as "movimentações" são as que
 * existem de fato na rede (nenhuma transação é enviada: este script só lê).
 *
 * RPC: usa KIRYAT_RPC_SOLANA se definido (ex.: endpoint contratado); senão o RPC público da Solana, a 2 chamadas por segundo.
 * O índice é gravado numa pasta temporária, apagada no fim (com --serve, ao encerrar).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildScan } from '../kiryat-scan/scripts/app.ts';

const RPC = process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com';
const RPS = Number(process.env.KIRYAT_RPC_RPS ?? 2);
const MINT = process.argv.find((a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) ?? 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK';
const NAO_EXISTE = 'So11111111111111111111111111111111111111113'; // endereço válido (32 bytes) sem conta na rede
const TORTO = 'Kiryat11111111111111111111111111111111111111'; // parece endereço, mas a rede recusa
const CARTEIRA = '11111111111111111111111111111111'; // System Program: a conta existe, mas não é um mint
const SERVE = process.argv.includes('--serve');
const PORT = Number(process.env.KIRYAT_SCAN_PORT ?? 8191);
let failed = 0;
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); if (!ok) failed++; };
const short = (s: string | null | undefined): string => (s ? `${s.slice(0, 6)}…${s.slice(-4)}` : '—');
const units = (raw: string, dec: number | null): string => { if (dec === null) return raw; const s = raw.padStart(dec + 1, '0'); const f = s.slice(s.length - dec).replace(/0+$/, ''); return s.slice(0, s.length - dec).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (f ? ',' + f : ''); };

const dir = mkdtempSync(path.join(tmpdir(), 'kiryat-indice-'));
const env = {
  KIRYAT_NETWORKS: JSON.stringify([{ networkId: 'solana', endpoints: [{ url: RPC, maxRequestsPerSecond: RPS }] }]),
  KIRYAT_DATA_DIR: dir,
  KIRYAT_INDEX_TOKENS: [MINT, NAO_EXISTE, CARTEIRA, TORTO].join(','),
  KIRYAT_INDEX_RECONCILE_MINUTES: '0',
};
const build = () => buildScan(env, { host: '127.0.0.1', port: PORT });
type Built = ReturnType<typeof build>;
const api = async (b: Built, url: string): Promise<{ status: number; data: any; error: any }> => { const r = await b.app.handle({ method: 'GET', url: `/api/v1${url}`, headers: {}, ip: '127.0.0.1' }); const j = JSON.parse(r.body); return { status: r.status, data: j.data, error: j.error }; };

console.log(`Token: ${MINT}\nRPC:   ${new URL(RPC).host} (${RPS}/s) — somente leitura, só transações finalizadas\n`);

// ---- 1) primeira execução, interrompida de propósito depois de um ciclo curto ----
let scan = build();
let f = scan.tokenFollower!;
check('o índice por token foi montado pela mesma configuração do servidor', !!f);
const c1 = await f.cycle();
console.log(`     ciclo 1: ${c1.pages} página(s) de assinaturas, ${c1.discovered} transação(ões) descoberta(s), ${c1.processedTxs} processada(s), ${c1.newAccounts} conta(s) de token nova(s), ${c1.pending} pendente(s)`);
const st1 = f.status();
const m1 = st1.mints.find((m) => m.mint === MINT)!;
check('o mint foi conferido na rede antes de indexar', m1.state === 'ok', `programa ${short(m1.program)}, ${m1.decimals} casas`);
check('endereço sem conta na rede é rejeitado', st1.mints.find((m) => m.mint === NAO_EXISTE)?.state === 'not_found');
check('endereço que existe mas não é mint é rejeitado', st1.mints.find((m) => m.mint === CARTEIRA)?.state === 'not_a_mint');
check('endereço que a rede não aceita é rejeitado', st1.mints.find((m) => m.mint === TORTO)?.state === 'invalid_address');
const txsMid = (await api(scan, `/index/tokens/${MINT}`)).data.counts.transactions as number;
await f.stop();
await f.store.close();
console.log(`     processo "encerrado" com ${txsMid} transação(ões) indexada(s) e ${c1.pending} pendente(s)\n`);

// ---- 2) processo novo, mesma pasta: continua de onde parou ----
scan = build();
f = scan.tokenFollower!;
const pendBoot = f.store.count('pend'), txBoot = f.store.count('txs');
check('ao reabrir, o que já estava indexado e o que faltava continuam lá', txBoot === txsMid && pendBoot === c1.pending, `${txBoot} indexada(s), ${pendBoot} pendente(s)`);
const settled = await f.settle(40);
check('o histórico foi percorrido até o início', settled.settled, `${settled.cycles} ciclo(s)`);

const sum = (await api(scan, `/index/tokens/${MINT}`)).data;
const dec = sum.decimals as number | null;
console.log(`\nResumo do índice`);
console.log(`     slots ${sum.coverage.firstIndexedSlot} … ${sum.coverage.lastIndexedSlot} (finalizado até ${sum.coverage.finalizedSlot}); ${sum.coverage.followedAccounts} conta(s) de token seguida(s)`);
console.log(`     ${JSON.stringify(sum.counts)}`);
check('transações indexadas', sum.counts.transactions > 0, `${sum.counts.transactions} (${sum.counts.failedTransactions} que falharam, registradas como falha)`);
check('histórico completo e sem pendências', sum.coverage.backfillComplete === true && sum.coverage.pendingTransactions === 0);
check('criação do token indexada', sum.creation?.kind === 'created', sum.creation ? `tx ${short(sum.creation.signature)} no slot ${sum.creation.height}, por ${short(sum.creation.by)}, autoridade de emissão inicial ${short(sum.creation.mintAuthority)}` : '');
for (const a of sum.authorityChanges ?? []) console.log(`     autoridade ${a.authorityType}: ${short(a.previousAuthority)} → ${a.newAuthority ? short(a.newAuthority) : 'renunciada'} (slot ${a.height})`);

const sup = (await api(scan, `/index/tokens/${MINT}/supply`)).data;
check('supply derivado do índice (emissões − queimas)', sup.origin === 'index' && sup.historyComplete === true, `${units(sup.value, dec)} · emitido ${units(sup.totalMinted, dec)} · queimado ${units(sup.totalBurned, dec)}`);
for (const c of sup.changes.items.slice(0, 5)) console.log(`     ${c.kind === 'mint' ? 'emissão' : 'queima '} ${units(c.amount, dec)} → supply ${units(c.supplyAfter, dec)} (slot ${c.height}, tx ${short(c.signature)})`);

const tr = (await api(scan, `/index/tokens/${MINT}/transfers?limit=100`)).data;
check('movimentações indexadas (transferências, emissões, queimas)', tr.items.length > 0, `${tr.items.length}`);
for (const t of tr.items.slice(0, 8)) console.log(`     ${String(t.kind).padEnd(12)} ${units(t.amount, t.decimals ?? dec).padStart(26)}  ${short(t.fromOwner ?? t.from)} → ${short(t.toOwner ?? t.to)}  slot ${t.height}`);

const acc = (await api(scan, `/index/tokens/${MINT}/accounts?closed=1`)).data;
const hol = (await api(scan, `/index/tokens/${MINT}/holders`)).data;
check('contas de token e holders', acc.total > 0 && hol.total > 0, `${acc.total} conta(s), ${hol.total} holder(s) com saldo`);
for (const h of hol.items.slice(0, 8)) console.log(`     ${short(h.owner)}  ${units(h.balance, dec).padStart(26)}  ${h.sharePct ?? '—'} %`);

const progs = (await api(scan, `/index/tokens/${MINT}/programs`)).data.items;
check('programas (smart contracts) identificados', progs.length > 0, progs.map((p: any) => `${p.name ?? short(p.program)}×${p.transactions}`).join(', '));
const pools = (await api(scan, `/index/tokens/${MINT}/pools`)).data.items;
const trades = (await api(scan, `/index/tokens/${MINT}/trades`)).data.items;
const liq = (await api(scan, `/index/tokens/${MINT}/liquidity`)).data.items;
console.log(`     pools: ${pools.length} · negociações: ${trades.length} · depósitos/retiradas de liquidez: ${liq.length}${pools.length + trades.length + liq.length === 0 ? '  (este token não tem pool nem negociação na rede — nada é inventado)' : ''}`);
for (const p of pools.slice(0, 3)) console.log(`     pool ${p.venue ?? 'programa ' + short(p.program)}: ${p.reserves.map((r: any) => `${units(r.amount, r.decimals)} de ${short(r.mint)}`).join(' + ')} · ${p.swaps} troca(s)`);
for (const t of trades.slice(0, 5)) console.log(`     ${t.side === 'buy' ? 'compra' : 'venda '} por ${short(t.trader)} a ${t.price} (em ${short(t.priceIn)}) no slot ${t.height}`);

// ---- 3) reconciliação com a rede ----
const rec = await f.reconcile(MINT);
console.log(`\nReconciliação (slot ${rec.slot}, fonte ${rec.accountsSource})`);
check('saldos do índice = saldos lidos da rede', rec.state === 'consistent' && rec.mismatches.length === 0 && rec.missingInIndex.length === 0, `${rec.accountsChecked} conta(s) conferida(s)`);
check('supply do índice = supply da rede', rec.supply.match === true, `rede ${units(rec.supply.chain, dec)}`);
check('histórico de cada conta sem buracos', rec.gaps.length === 0);
if (rec.accountsSumMatchesSupply !== null) check('soma das contas = supply', rec.accountsSumMatchesSupply);
for (const m of rec.mismatches.slice(0, 5)) console.log(`     divergência em ${short(m.account)}: índice ${m.index} × rede ${m.chain}`);

// ---- 4) repetir não duplica ----
const before = JSON.stringify(['txs', 'transfers', 'bal', 'byMint', 'mintEvents', 'swaps', 'liquidity'].map((c) => f.store.scan(c)));
await f.cycle(); await f.cycle();
check('rodar de novo não duplica nem altera nada', before === JSON.stringify(['txs', 'transfers', 'bal', 'byMint', 'mintEvents', 'swaps', 'liquidity'].map((c) => f.store.scan(c))));

// ---- 5) API ----
check('API recusa mint que não existe na rede', (await api(scan, `/index/tokens/${NAO_EXISTE}`)).status === 404);
check('API recusa endereço malformado', (await api(scan, '/index/tokens/nao-e-endereco')).status === 400);
const status = (await api(scan, '/index/tokens')).data;
check('situação do índice não expõe o endereço do provedor de RPC', !JSON.stringify(status).includes(new URL(RPC).host), `endpoint ${status.endpoints[0]?.state}`);

if (SERVE) {
  const srv = await scan.app.listen();
  f.start(scan.indexPollSeconds * 1000);
  console.log(`\nScan no ar em http://${srv.host}:${srv.port}  (Ctrl+C encerra)`);
  for (const p of ['', '/holders', '/transfers', '/supply', '/programs', '/reconciliation']) console.log(`  http://127.0.0.1:${PORT}/api/v1/index/tokens/${MINT}${p}`);
  process.on('SIGINT', () => { void (async () => { await f.stop(); await scan.app.close(); await f.store.close(); rmSync(dir, { recursive: true, force: true }); process.exit(failed ? 1 : 0); })(); });
} else {
  await f.stop();
  await f.store.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} verificação(ões) FALHARAM` : '\nTodas as verificações passaram.');
  process.exit(failed ? 1 : 0);
}
