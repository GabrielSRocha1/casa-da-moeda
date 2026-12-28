// Página da área administrativa. Três arquivos estáticos, sem dependência e sem recurso externo.
// A página não contém dado algum: ela pede a chave e consulta /admin/v1/*. A chave fica só na memória da aba
// (não vai para localStorage, cookie nem URL) e some ao fechar ou recarregar.
// Cores e tipografia seguem a identidade do Kiryat Scan (mesmas variáveis).

export const ADMIN_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Kiryat Global Connect — Administração</title>
<link rel="stylesheet" href="/admin/app.css">
</head>
<body>
<header class="top"><div class="brand">Kiryat <b>Global Connect</b><span class="tag">administração · só leitura</span></div><div id="stamp" class="mut"></div></header>
<main>
<form id="login" class="card" autocomplete="off">
<h1>Acesso</h1>
<p class="mut">Informe a chave administrativa. Ela fica só na memória desta aba.</p>
<label for="key">Chave</label>
<input id="key" type="password" autocomplete="off" spellcheck="false" required>
<button type="submit">Entrar</button>
<p id="err" class="bad" role="alert"></p>
</form>
<div id="app" hidden></div>
</main>
<noscript><p class="card">Esta página precisa de JavaScript. Os dados também estão em /admin/v1/overview, com o cabeçalho x-admin-key.</p></noscript>
<script src="/admin/app.js"></script>
</body>
</html>
`;

export const ADMIN_CSS = `:root{color-scheme:dark;--bg:#0a0e1a;--panel:#111728;--raise:#182036;--line:#222c45;--fg:#e8ecf4;--mut:#8c96ab;--ac:#6ea8ff;--gold:#d9a94b;--ok:#34d399;--warn:#f5a85a;--bad:#f87171;--r:14px;
--sans:"Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f5f7fb;--panel:#fff;--raise:#f3f5fa;--line:#dfe4ee;--fg:#111728;--mut:#5a657b;--ac:#2563eb;--gold:#8f6a1c;--ok:#0b8f6a;--warn:#b45309;--bad:#c53030}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 var(--sans)}
.top{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;padding:16px 24px;border-bottom:1px solid var(--line)}
.brand{font-size:18px}.brand b{color:var(--gold)}
.tag{margin-left:12px;font-size:12px;color:var(--mut);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
main{max-width:1180px;margin:0 auto;padding:24px}
h1{font-size:18px;margin:0 0 8px}h2{font-size:13px;margin:0 0 12px;color:var(--mut);text-transform:uppercase;letter-spacing:.06em;font-weight:600}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:18px;margin-bottom:16px}
#login{max-width:420px;margin:48px auto}
label{display:block;font-size:13px;color:var(--mut);margin:12px 0 4px}
input{width:100%;padding:10px 12px;background:var(--raise);color:var(--fg);border:1px solid var(--line);border-radius:10px;font:14px var(--mono)}
button{margin-top:14px;padding:10px 18px;background:var(--ac);color:#06122b;border:0;border-radius:10px;font:600 14px var(--sans);cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid var(--ac);outline-offset:2px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:14px}
.stat .n{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums}.stat .l{font-size:12px;color:var(--mut)}
.wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--mut);font-weight:600;white-space:nowrap}td.num{font-variant-numeric:tabular-nums}
.mono{font-family:var(--mono);font-size:12px;word-break:break-all}
.mut{color:var(--mut)}.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
.pill{display:inline-block;border:1px solid currentColor;border-radius:999px;padding:1px 9px;font-size:12px;white-space:nowrap}
.empty{color:var(--mut);padding:6px 0}
`;

// Tudo é escrito com textContent: nenhum texto vindo do serviço é interpretado como HTML.
export const ADMIN_JS = `'use strict';
(function () {
  var key = null, timer = null;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; }
  function when(iso) { if (!iso) return 'nunca'; var d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleString('pt-BR'); }
  function get(path) {
    return fetch(path, { headers: { 'x-admin-key': key }, cache: 'no-store' }).then(function (r) {
      if (r.status === 401) throw new Error('Chave administrativa inválida.');
      if (r.status === 429) throw new Error('Tentativas demais. Aguarde um minuto.');
      if (!r.ok) throw new Error('Falha ao consultar (' + r.status + ').');
      return r.json();
    });
  }
  function stat(n, label, cls) { var s = el('div', 'stat'); s.appendChild(el('div', 'n' + (cls ? ' ' + cls : ''), n)); s.appendChild(el('div', 'l', label)); return s; }
  function card(title) { var c = el('section', 'card'); c.appendChild(el('h2', null, title)); return c; }
  function table(head, rows) {
    var w = el('div', 'wrap'), t = el('table'), tr = el('tr');
    head.forEach(function (h) { tr.appendChild(el('th', null, h)); });
    var th = el('thead'); th.appendChild(tr); t.appendChild(th);
    var tb = el('tbody');
    rows.forEach(function (r) { var x = el('tr'); r.forEach(function (c) { var td = el('td', c && c.cls ? c.cls : null); if (c && c.node) td.appendChild(c.node); else td.textContent = c && c.text !== undefined ? c.text : (c === null || c === undefined ? '—' : String(c)); x.appendChild(td); }); tb.appendChild(x); });
    t.appendChild(tb); w.appendChild(t); return w;
  }
  function pill(text, cls) { return { node: el('span', 'pill ' + cls, text) }; }
  function details(d) { return Object.keys(d || {}).map(function (k) { return k + ': ' + (d[k] === null ? '—' : d[k]); }).join(' · '); }

  function render(o, alerts, tokens) {
    var app = $('app'); app.textContent = '';
    $('stamp').textContent = 'Rede ' + o.cluster + ' · atualizado ' + when(o.generatedAt);
    var g = el('div', 'grid');
    g.appendChild(stat(o.tokens.registered, 'tokens registrados'));
    g.appendChild(stat(o.tokens.verified, 'tokens verificados'));
    g.appendChild(stat(o.sources.filter(function (s) { return s.working; }).length + ' / ' + o.sources.length, 'fontes funcionando', o.sources.every(function (s) { return s.working; }) ? 'ok' : 'warn'));
    g.appendChild(stat(o.queries.requests, 'consultas desde ' + when(o.queries.since)));
    g.appendChild(stat(o.integrations.integratedPlatforms, 'plataformas integradas'));
    g.appendChild(stat(o.alerts.open, 'alertas abertos', o.alerts.critical ? 'bad' : o.alerts.open ? 'warn' : 'ok'));
    app.appendChild(g);

    var a = card('Alertas abertos');
    if (!alerts.open.length) a.appendChild(el('div', 'empty', 'Nenhum alerta aberto. Última avaliação: ' + when(o.alerts.lastEvaluation) + '.'));
    else a.appendChild(table(['Gravidade', 'Alerta', 'Onde', 'Aberto desde', 'Detalhe'], alerts.open.map(function (x) {
      return [pill(x.severity === 'critical' ? 'crítico' : 'atenção', x.severity === 'critical' ? 'bad' : 'warn'), x.title, { text: x.subject, cls: 'mono' }, when(x.openedAt), details(x.details)];
    })));
    app.appendChild(a);

    var r = card('Integridade das reservas');
    r.appendChild(el('p', 'mut', 'Lidos: ' + o.reserves.tokensRead + ' · sem leitura: ' + o.reserves.tokensNotRead + ' · abaixo de 100%: ' + o.reserves.belowFullCoverage + ' · alterações inesperadas de saldo: ' + o.reserves.unexpectedBalanceChanges + ' · supply inconsistente: ' + o.reserves.supplyInconsistencies));
    if (!tokens.tokens.length) r.appendChild(el('div', 'empty', 'Nenhum token lido ainda.'));
    else r.appendChild(table(['Mint', 'Caminho', 'Leitura', 'Cobertura', 'Reserva', 'Necessário', 'Circulante', 'Lido em'], tokens.tokens.map(function (t) {
      var cov = t.coveragePercent;
      return [{ text: t.mint, cls: 'mono' }, t.emissionPath, pill(t.read, t.read === 'ok' ? 'ok' : 'warn'), { text: cov == null ? '—' : cov + '%', cls: 'num ' + (cov != null && parseFloat(cov) < 100 ? 'bad' : '') }, { text: t.reserve, cls: 'num' }, { text: t.requiredReserve, cls: 'num' }, { text: t.circulating, cls: 'num' }, when(t.readAt)];
    })));
    app.appendChild(r);

    var s = card('Fontes e indexação');
    s.appendChild(table(['Fonte', 'Situação', 'Última resposta boa', 'Último erro'], o.sources.map(function (x) {
      var e = x.endpoints ? (x.endpoints.filter(function (p) { return p.lastError; }).map(function (p) { return p.name + ': ' + (p.lastError.code || 'erro'); }).join(', ') || '—') : (x.lastError ? x.lastError.code + ' em ' + when(x.lastError.at) : '—');
      return [x.id, pill(x.working ? 'funcionando' : 'com falha', x.working ? 'ok' : 'bad'), x.endpoints ? when(o.indexing.lastScan && o.indexing.lastScan.at) : when(x.lastOkAt), e];
    })));
    var i = o.indexing;
    s.appendChild(el('p', 'mut', 'Indexação: ' + i.state + ' · ciclos: ' + i.cycles + ' · última varredura: ' + when(i.lastScan && i.lastScan.at) + (i.lastScan ? ' (bloco ' + i.lastScan.slot + ', ' + i.lastScan.found + ' encontrados, ' + i.lastScan.rejected + ' recusados)' : '') + ' · última leitura de token: ' + when(o.lastDataUpdate)));
    app.appendChild(s);

    var q = card('Consultas à API pública');
    q.appendChild(el('p', 'mut', 'Desde ' + when(o.queries.since) + ' (zera a cada reinício). Com sucesso: ' + o.queries.ok + ' · erro do cliente: ' + o.queries.clientErrors + ' · limite excedido: ' + o.queries.rateLimited + ' · erro do servidor: ' + o.queries.serverErrors + ' · anônimas: ' + o.queries.anonymous));
    if (o.queries.byRoute.length) q.appendChild(table(['Rota', 'Consultas', 'Com erro'], o.queries.byRoute.slice(0, 15).map(function (x) { return [{ text: x.route, cls: 'mono' }, { text: x.requests, cls: 'num' }, { text: x.errors, cls: 'num' }]; })));
    if (o.queries.byPartner.length) q.appendChild(table(['Parceiro', 'Consultas'], o.queries.byPartner.map(function (x) { return [x.id, { text: x.requests, cls: 'num' }]; })));
    app.appendChild(q);

    var p = card('Submissões a plataformas externas');
    p.appendChild(el('p', 'mut', o.integrations.configured ? 'Conforme o arquivo mantido pelo responsável. O serviço não consulta as plataformas.' : 'Nenhum arquivo de submissões configurado: nenhuma submissão registrada.'));
    p.appendChild(table(['Plataforma', 'Integrada', 'Enviadas', 'Recusadas', 'Tokens'], o.integrations.platforms.map(function (x) {
      return [x.platform, { text: x.integrated, cls: 'num' }, { text: x.submitted, cls: 'num' }, { text: x.rejected, cls: 'num' }, x.tokens.length ? x.tokens.map(function (t) { return t.mint.slice(0, 6) + '… ' + t.state; }).join(' · ') : 'NOT_STARTED'];
    })));
    app.appendChild(p);

    if (alerts.resolved && alerts.resolved.length) {
      var h = card('Alertas resolvidos (últimos)');
      h.appendChild(table(['Alerta', 'Onde', 'Aberto', 'Resolvido'], alerts.resolved.slice(0, 20).map(function (x) { return [x.title, { text: x.subject, cls: 'mono' }, when(x.openedAt), when(x.resolvedAt)]; })));
      app.appendChild(h);
    }
  }

  function load() {
    return Promise.all([get('/admin/v1/overview'), get('/admin/v1/alerts?state=all'), get('/admin/v1/tokens')]).then(function (v) { render(v[0], v[1], v[2]); });
  }
  $('login').addEventListener('submit', function (ev) {
    ev.preventDefault();
    key = $('key').value; $('err').textContent = '';
    load().then(function () {
      $('key').value = ''; $('login').hidden = true; $('app').hidden = false;
      clearInterval(timer); timer = setInterval(function () { load().catch(function (e) { $('stamp').textContent = e.message; }); }, 30000);
    }).catch(function (e) { key = null; $('err').textContent = e.message; });
  });
})();
`;
