// Leitura sem SDK, só com fetch. node leitura.mjs <base> <mint>
const [base = 'http://127.0.0.1:8395/v1', mint] = process.argv.slice(2);

const lista = await (await fetch(`${base}/tokens`)).json();
for (const t of lista.tokens) console.log(t.mint, t.symbol ?? '—', t.status, 'circulante', t.circulating ?? '—', 'cobertura', t.coveragePercent ?? '—');

if (mint) {
  const r = await fetch(`${base}/tokens/${mint}`);
  if (!r.ok) { const e = await r.json(); throw new Error(`${e.code}: ${e.message} (pedido ${e.requestId})`); }
  const t = await r.json();
  // regra de 1 dólar: só há valor de resgate com status COVERED
  console.log(t.status === 'COVERED' ? `1 ${t.symbol} = US$ ${t.redemptionValueUsd}` : `sem valor de resgate (${t.status}: ${t.statusReason})`);

  const circ = await fetch(`${base}/supply/${mint}/circulating`);
  console.log(circ.ok ? `circulante: ${await circ.text()}` : `sem dado atual (HTTP ${circ.status})`);   // 503 = vencido ou indisponível
}
