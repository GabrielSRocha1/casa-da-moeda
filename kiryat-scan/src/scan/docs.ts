import type { ParamDoc } from './server.ts';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
interface R { pattern: string; summary: string; description?: string; params: ParamDoc[]; ttl: number }

/** Página /docs gerada a partir da MESMA tabela de rotas que atende a API (documentação e código não divergem). */
export function docsHtml(_spec: Record<string, unknown>, routes: R[]): string {
  const rows = routes.map((r) => {
    const ex = r.pattern.replace(/\{(\w+)\}/g, (_m, k: string) => r.params.find((p) => p.name === k)?.example ?? `<${k}>`);
    const q = r.params.filter((p) => p.in === 'query' && p.required).map((p) => `${p.name}=${p.example ?? '…'}`).join('&');
    return `<section class="card" id="${esc(r.pattern.replace(/[^a-z0-9]+/gi, '-'))}"><div class="hd"><h2><span class="pill ok">GET</span> <span class="mono">/api/v1${esc(r.pattern)}</span></h2></div><p><strong>${esc(r.summary)}.</strong> ${esc(r.description ?? '')}</p>${r.params.length ? `<table><thead><tr><th>Parâmetro</th><th>Em</th><th>Descrição</th></tr></thead><tbody>${r.params.map((p) => `<tr><td class="mono">${esc(p.name)}${p.required || p.in === 'path' ? ' *' : ''}</td><td>${esc(p.in)}</td><td>${esc(p.description)}</td></tr>`).join('')}</tbody></table>` : ''}<pre>curl "$SCAN_URL/api/v1${esc(ex)}${q ? '?' + esc(q) : ''}'</pre><p class="muted">Cache sugerido: ${r.ttl}s.</p></section>`;
  }).join('');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API pública — Kiryat Scan</title><link rel="icon" href="/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="/app.css"></head><body>
<header class="top"><div class="in"><a class="brand" href="/"><img src="/logo.svg" alt="" width="32" height="32"><span>Kiryat <b>Scan</b></span></a><nav class="nav"><a href="/">Explorador</a><a class="on" href="/docs">API</a><a href="/api/v1/openapi.json">OpenAPI</a></nav></div></header>
<main><div class="title"><h1>API pública do Kiryat Scan</h1><span class="crumbs">v1 · somente leitura · JSON</span></div>
<section class="card"><div class="hd"><h2>Princípios</h2></div>
<p>A API é <strong>somente leitura</strong> (GET), sem autenticação, com CORS aberto e limite de requisições por IP. O servidor não registra nem associa consultas a usuários.</p>
<p><strong>Nada é inventado.</strong> Cada resposta é um envelope <code>{ "data": …, "meta": … }</code>. Dentro de <code>data</code>, cada seção traz <code>state</code>, <code>source</code>, e quando aplicável <code>reason</code>, <code>requires</code> e <code>warnings</code>. <code>meta.availability</code> resume o estado de todas as seções.</p>
<table><thead><tr><th>state</th><th>Significado</th></tr></thead><tbody>
<tr><td class="mono">ok</td><td>Dado obtido de uma fonte indicada em <code>source</code>.</td></tr>
<tr><td class="mono">partial</td><td>Dado obtido, mas incompleto ou aproximado; veja <code>warnings</code>.</td></tr>
<tr><td class="mono">unverified</td><td>Há resposta, mas não foi verificada (ex.: código-fonte de contrato sem fonte de verificação configurada).</td></tr>
<tr><td class="mono">unsupported</td><td>A rede ou o adaptador não oferece o dado; <code>reason</code>/<code>requires</code> explicam.</td></tr>
<tr><td class="mono">unavailable</td><td>Não encontrado, ou nenhuma fonte configurada o fornece.</td></tr>
<tr><td class="mono">error</td><td>Falha ao consultar; <code>retriable</code> indica se vale tentar de novo.</td></tr></tbody></table>
<p>Valores monetários são <strong>textos decimais exatos</strong> (<code>{ raw, decimals, value }</code>); nunca números de ponto flutuante. Quando as casas decimais são desconhecidas, <code>decimals</code> é <code>null</code> e o valor está na unidade mínima.</p>
<p><strong>Paginação:</strong> use <code>limit</code> (1–100) e o <code>nextCursor</code> devolvido como <code>cursor</code>. <strong>Cache:</strong> respostas trazem <code>ETag</code> e <code>Cache-Control</code>; envie <code>If-None-Match</code> para receber 304. <strong>Limites:</strong> cabeçalhos <code>RateLimit-*</code>; 429 com <code>Retry-After</code>.</p>
<p><strong>Erros:</strong> <code>{ "error": { "code", "message", "retriable" } }</code> — 400 entrada inválida, 404 não encontrado/rede não habilitada, 429 limite, 501 não suportado, 502/503/504 problema na fonte de dados.</p>
<p>Especificação formal: <a href="/api/v1/openapi.json">/api/v1/openapi.json</a> (OpenAPI 3.1). URLs compartilháveis do explorador: <code>/n/{rede}/tx/{hash}</code>, <code>/n/{rede}/address/{endereço}</code>, <code>/n/{rede}/block/{número|hash}</code>, <code>/n/{rede}/contract/{endereço}</code>, <code>/n/{rede}/token/{id}</code>, <code>/search?q=…&amp;network=…</code>.</p></section>
${rows}</main><footer class="foot">Kiryat Scan · API v1</footer></body></html>`;
}
