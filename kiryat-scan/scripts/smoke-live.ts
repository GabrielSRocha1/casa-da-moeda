/**
 * Verificação AO VIVO do Kiryat Scan: sobe o mesmo app da produção e consulta as redes REAIS configuradas
 * (KIRYAT_NETWORKS / KIRYAT_NETWORKS_FILE) pelas rotas públicas. Nada é simulado: se um nó não responde, a linha falha.
 *
 *   node scripts/smoke-live.ts [rede ...]        (sem argumentos: todas as redes configuradas)
 *   --json   imprime o relatório completo em JSON
 * Sai com código 1 se alguma rede falhar numa verificação essencial (identidade, bloco, transação, endereço).
 */
import { readFileSync } from 'node:fs';
import { buildScan } from './app.ts';

interface Row { step: string; essential: boolean; ok: boolean; status: number; ms: number; note: string }
type Target = { address?: string; token?: string };

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const only = args.filter((a) => !a.startsWith('--'));
const targets = JSON.parse(readFileSync(new URL('../config/smoke-targets.json', import.meta.url), 'utf8')) as Record<string, Target>;
const { app, networks } = buildScan(process.env, { rateLimit: { limit: 1_000_000, windowMs: 60_000 } });

const get = async (url: string): Promise<{ status: number; ms: number; json: any }> => {
  const t = Date.now();
  const r = await app.handle({ method: 'GET', url, headers: {}, ip: 'smoke-live' });
  let json: any = null; try { json = JSON.parse(r.body); } catch { /* corpo não-JSON */ }
  return { status: r.status, ms: Date.now() - t, json };
};
const enc = encodeURIComponent;
const avail = (j: any): string => Object.entries(j?.meta?.availability ?? {}).map(([k, v]) => `${k}=${v}`).join(' ');
const errOf = (j: any): string => (j?.error ? `${j.error.code}: ${j.error.message}` : '');

const report: Record<string, { status: string; verification: string | null; rows: Row[] }> = {};
let failed = false;
const ids = networks.map((n) => n.networkId).filter((id) => only.length === 0 || only.includes(id));

for (const id of ids) {
  const rows: Row[] = [];
  const add = (step: string, essential: boolean, r: { status: number; ms: number; json: any }, ok: boolean, note: string): void => { rows.push({ step, essential, ok, status: r.status, ms: r.ms, note: (note || errOf(r.json) || avail(r.json)).slice(0, 220) }); };
  const tg = targets[id] ?? {};

  const blk = await get(`/api/v1/networks/${enc(id)}/blocks/latest`);
  const b = blk.json?.data?.block?.data;
  const number: string | undefined = b?.number != null ? String(b.number) : undefined;
  add('bloco latest', true, blk, blk.status === 200 && !!(number || b?.hash), number ? `nº ${number} · ${b?.timestamp?.iso ?? ''} · ${b?.transactionCount ?? '?'} txs` : '');

  // identidade só é conferida na primeira chamada à rede: lê o estado DEPOIS dela
  const nets = await get('/api/v1/networks');
  const info = (nets.json?.data?.networks ?? []).find((x: any) => x.networkId === id);
  rows.unshift({ step: 'identidade', essential: true, ok: info?.status === 'ready' || info?.status === 'identity-unchecked', status: nets.status, ms: nets.ms, note: `${info?.status ?? '?'}` });

  if (number) {
    const byNum = await get(`/api/v1/networks/${enc(id)}/blocks/${enc(number)}`);
    const bb = byNum.json?.data?.block?.data;
    add('bloco por número', true, byNum, byNum.status === 200 && String(bb?.number) === number, bb?.hash ? `hash ${String(bb.hash).slice(0, 18)}…` : '');
  }
  const txs = blk.json?.data?.transactions;
  const hash: string | undefined = txs?.data?.hashes?.[0];
  if (hash) {
    const tx = await get(`/api/v1/networks/${enc(id)}/transactions/${enc(hash)}`);
    const t = tx.json?.data?.tx?.data;
    add('transação', true, tx, tx.status === 200 && !!t?.hash, t?.hash ? `status ${t.status} · ${avail(tx.json)}` : '');
  } else rows.push({ step: 'transação', essential: false, ok: false, status: 0, ms: 0, note: `bloco não listou transações (${txs?.state ?? 'sem seção'}: ${txs?.reason ?? ''})`.slice(0, 220) });

  if (tg.address) {
    const a = await get(`/api/v1/networks/${enc(id)}/addresses/${enc(tg.address)}`);
    const bal = a.json?.data?.wallet?.data?.nativeBalance;
    add('endereço', true, a, a.status === 200, a.status === 200 ? `saldo ${bal?.value ?? '?'} · ${avail(a.json)}` : '');
    const h = await get(`/api/v1/networks/${enc(id)}/addresses/${enc(tg.address)}/history?limit=5`);
    add('histórico', false, h, h.status === 200 && h.json?.data?.state !== 'error', h.status === 200 ? `${h.json?.data?.state ?? avail(h.json)} · ${(h.json?.data?.data?.items ?? h.json?.data?.items ?? []).length} itens ${h.json?.data?.reason ?? ''}` : '');
    const tr = await get(`/api/v1/networks/${enc(id)}/addresses/${enc(tg.address)}/transfers?limit=5`);
    add('transferências', false, tr, tr.status === 200 && tr.json?.data?.state !== 'error', tr.status === 200 ? `${tr.json?.data?.state ?? avail(tr.json)} · ${(tr.json?.data?.data?.items ?? tr.json?.data?.items ?? []).length} itens ${tr.json?.data?.reason ?? ''}` : '');
  }
  if (tg.token) {
    const tk = await get(`/api/v1/networks/${enc(id)}/tokens/${enc(tg.token)}`);
    const t = tk.json?.data?.token?.data;
    add('token', false, tk, tk.status === 200 && !!t, tk.status === 200 ? `${t?.symbol ?? '?'} · decimais ${t?.decimals ?? '?'} · ${avail(tk.json)}` : '');
    const ti = await get(`/api/v1/networks/${enc(id)}/tokens/${enc(tg.token)}/intelligence`);
    add('token intelligence', false, ti, ti.status === 200, ti.status === 200 ? avail(ti.json) : '');
  }
  const home = await get(`/api/v1/home?network=${enc(id)}`);
  add('início (home)', false, home, home.status === 200, home.status === 200 ? avail(home.json) : '');

  const bad = rows.some((r) => r.essential && !r.ok);
  if (bad) failed = true;
  report[id] = { status: bad ? 'FALHOU' : 'ok', verification: info?.verification ?? null, rows };
  if (!asJson) {
    process.stdout.write(`\n== ${id} — ${bad ? 'FALHOU' : 'ok'} (identidade: ${info?.status ?? '?'})\n`);
    for (const r of rows) process.stdout.write(`  ${r.ok ? 'ok  ' : r.essential ? 'ERRO' : 'aviso'} ${r.step.padEnd(19)} ${String(r.status).padStart(3)} ${String(r.ms).padStart(6)}ms  ${r.note}\n`);
  }
}
if (asJson) process.stdout.write(JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 2) + '\n');
else process.stdout.write(`\nResumo: ${ids.map((id) => `${id}=${report[id]!.status}`).join(' · ')}\n`);
process.exit(failed ? 1 : 0);
