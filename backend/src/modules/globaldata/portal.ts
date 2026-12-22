/** Portal do desenvolvedor (GET /v1/docs): uma página estática, sem script e sem recurso externo. */
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function portalHtml(o: { publicUrl: string; cluster: string }): string {
  const base = `${(o.publicUrl || 'https://{KIRYAT_API_URL}').replace(/\/+$/, '')}/v1`;
  const code = (s: string): string => `<pre><code>${esc(s.trim())}</code></pre>`;
  const rows = (r: [string, string][]): string => r.map(([a, b]) => `<tr><td><code>${esc(a)}</code></td><td>${b}</td></tr>`).join('');
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kiryat Global Data API</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#16181d;--mut:#5b6472;--line:#e3e6eb;--code:#f4f6f8;--acc:#0b63ce}
@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e8eaee;--mut:#9aa3b2;--line:#262b33;--code:#171a20;--acc:#6aa9ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 80px}
h1{font-size:1.9rem;margin:0 0 4px}h2{font-size:1.25rem;margin:40px 0 8px;padding-top:16px;border-top:1px solid var(--line)}
p,li{color:var(--fg)}.mut{color:var(--mut)}a{color:var(--acc)}
code{font:0.88em ui-monospace,Consolas,monospace;background:var(--code);padding:1px 5px;border-radius:4px}
pre{background:var(--code);padding:14px;border-radius:8px;overflow-x:auto}pre code{background:none;padding:0}
.t{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.94rem}td,th{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
.note{border-left:3px solid var(--acc);padding:6px 14px;background:var(--code);border-radius:0 8px 8px 0}
</style></head><body><main>
<h1>Kiryat Global Data API</h1>
<p class="mut">Rede: solana-${esc(o.cluster)} · Base: <code>${esc(base)}</code> · <a href="openapi.json">OpenAPI 3.1</a> · <a href="status">Situação</a></p>
<p>Supply, travado, circulante, reserva e cobertura dos tokens Kiryat, lidos direto das contas do cofre na Solana. A fonte é a própria rede: nenhum agregador ou oráculo de terceiros é consultado. A API só lê; não assina, não cunha e não movimenta ativos.</p>
<p class="note">Todo número vem como string. <code>null</code> quer dizer "sem dado confiável" e nunca deve ser tratado como zero. Confira sempre o campo <code>status</code> antes de usar um valor.</p>

<h2>Começar</h2>
<p>As leituras são públicas e não pedem chave.</p>
${code(`curl ${base}/tokens\ncurl ${base}/tokens/{mint}\ncurl ${base}/supply/{mint}/circulating     # texto puro`)}
${code(`const r = await fetch("${base}/tokens/" + mint);\nconst t = await r.json();\nif (t.status === "COVERED") console.log("vale", t.redemptionValueUsd, "dólar");\nelse console.log("sem valor de resgate:", t.status, t.statusReason);`)}

<h2>Endpoints</h2>
<div class="t"><table><tr><th>Caminho</th><th>O que devolve</th></tr>${rows([
    ['GET /tokens', 'Todos os tokens acompanhados.'],
    ['GET /tokens/{mint}', 'O objeto completo de um token.'],
    ['GET /tokens/{mint}/price', 'Valor de resgate (regra de 1 dólar) e o preço que o contrato do cofre aplica.'],
    ['GET /tokens/{mint}/supply', 'Total, travado, disponível e circulante, também em unidades mínimas.'],
    ['GET /tokens/{mint}/reserves', 'Reserva on-chain em dólar e cobertura.'],
    ['GET /tokens/{mint}/identity', 'Nome, símbolo, programa e autoridades lidos da rede.'],
    ['GET /tokens/{mint}/history', 'Mudanças observadas. Parâmetros <code>limit</code> e <code>before</code>.'],
    ['GET /supply/{mint}/total', 'Só o número, em <code>text/plain</code>.'],
    ['GET /supply/{mint}/circulating', 'Só o número, em <code>text/plain</code>.'],
    ['GET /tokenlist.json', 'Lista no formato de token list.'],
    ['GET /health · /status', 'Serviço no ar · idade do dado de cada token.'],
    ['POST /webhooks · DELETE /webhooks/{id}', 'Com chave de escopo <code>webhooks</code>.'],
  ])}</table></div>

<h2>Status</h2>
<div class="t"><table><tr><th>Status</th><th>Significado</th></tr>${rows([
    ['COVERED', 'Cobertura de 100% ou mais e resgate de 1 token por 1 dólar. Só aqui <code>redemptionValueUsd</code> é "1.00".'],
    ['UNDERCOVERED', 'A reserva on-chain é menor que o circulante.'],
    ['NO_CIRCULATION', 'Nenhum token fora do cofre.'],
    ['UNVERIFIED', 'Alguma condição não pôde ser comprovada. O motivo vem em <code>statusReason</code> (ex.: <code>REDEMPTION_NOT_ONE_TO_ONE</code>, quando a venda no cofre desconta taxa).'],
    ['STALE', 'A última leitura passou da idade máxima. Os números aparecem com o horário em que foram lidos, mas não valem como atuais.'],
    ['UNAVAILABLE', 'Ainda não houve leitura válida da rede.'],
  ])}</table></div>
<p>Os endpoints de texto puro respondem <code>503</code> em <code>STALE</code> e <code>UNAVAILABLE</code>, em vez de um número vencido.</p>

<h2>Conferir na Solana</h2>
<p>Cada resposta traz <code>proofAccounts</code>: o mint, a conta do cofre, a conta de tokens travados e a conta de reserva. São endereços derivados do mint e do programa, então qualquer um pode refazer a conta sem confiar nesta API. O SDK TypeScript faz isso em uma chamada:</p>
${code(`import { KiryatGlobalData } from "@kiryat/global-data";\nconst api = new KiryatGlobalData({ baseUrl: "${base}" });\nconst check = await api.verifyOnChain(mint, { rpcUrl: SEU_RPC, programId, cluster: "${o.cluster}" });\nconsole.log(check.matches, check.differences);`)}

<h2>Chaves e limites</h2>
<p>A chave é opcional nas leituras (aumenta o limite) e obrigatória nos webhooks. Envie em <code>Authorization: Bearer kgd_…</code>, sempre por HTTPS, e só a partir do seu servidor. Chaves são emitidas e revogadas pela Kiryat; cada parceiro tem a sua, com escopos (<code>read</code>, <code>webhooks</code>) e limite próprios.</p>
<p>Toda resposta traz <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code> e <code>X-RateLimit-Reset</code>. Ao passar do limite a resposta é <code>429</code> com <code>Retry-After</code>. Use <code>ETag</code> com <code>If-None-Match</code> para receber <code>304</code> quando nada mudou.</p>
<p>Erros têm sempre o formato <code>{"code","message","requestId"}</code>.</p>

<h2>Webhooks</h2>
${code(`curl -X POST ${base}/webhooks \\\n  -H "Authorization: Bearer $KIRYAT_API_KEY" -H "Content-Type: application/json" \\\n  -d '{"url":"https://seu-servidor.example/kiryat","events":["token.status_changed","token.reserve_changed"]}'`)}
<p>Eventos: <code>token.status_changed</code>, <code>token.issuance_released</code> (o circulante subiu), <code>token.redeemed</code> (o circulante caiu), <code>token.reserve_changed</code>.</p>
<p>Cada entrega leva <code>X-Kiryat-Event-Id</code>, <code>X-Kiryat-Timestamp</code> e <code>X-Kiryat-Signature</code>. Confira a assinatura sobre o corpo bruto, recuse horários com mais de 5 minutos e guarde o id do evento para ignorar repetições:</p>
${code(`import { createHmac, timingSafeEqual } from "node:crypto";\nfunction valido(secret, timestamp, corpoBruto, assinatura) {\n  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;\n  const esperado = "v1=" + createHmac("sha256", secret).update(timestamp + "." + corpoBruto).digest("hex");\n  return esperado.length === assinatura.length && timingSafeEqual(Buffer.from(esperado), Buffer.from(assinatura));\n}`)}
<p>Responda <code>2xx</code> em até 10 segundos. Outra resposta gera nova tentativa com espera crescente.</p>

<h2>Limites conhecidos</h2>
<ul>
<li>A reserva publicada é só a on-chain. Saldo bancário não entra na cobertura.</li>
<li>O histórico registra mudanças vistas quando a API é consultada; não é um índice de todas as transações.</li>
<li>Evento de recebimento e saldo em dólar para comerciantes ainda não existem nesta versão.</li>
</ul>
</main></body></html>`;
}
