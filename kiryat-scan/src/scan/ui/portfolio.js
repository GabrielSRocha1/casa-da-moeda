/* Kiryat — página /portfolio (carteiras e portfólio multichain).
   Registro de endereços, favoritos, regras e histórico ficam SOMENTE neste navegador (localStorage). O servidor só lê dados públicos.
   Todo texto externo entra via textContent (nunca HTML montado a partir de texto). */
(function () {
  'use strict';
  var PF = window.KiryatPF;
  var KEY = 'kiryat-pf-v1';
  var PALETTE = ['#dcb668', '#3fd0b6', '#6aa8ff', '#e8b34a', '#c78bff', '#f06a6a', '#8fd16a', '#8a97a8'];
  var ORIGIN = { onchain: ['Confirmado on-chain', 'ok'], 'third-party': ['Terceiros', 'tp'], estimated: ['Estimado', 'est'], unavailable: ['Indisponível', 'na'] };
  var CONF = { high: ['Alta', 'ok'], medium: ['Média', 'warn'], low: ['Baixa', 'bad'], none: ['Sem dados', 'na'] };
  var CUR = { USD: 'US$', BRL: 'R$', EUR: '€', GBP: '£', PYG: '₲', ARS: 'AR$' };
  var FIATS = ['USD', 'BRL', 'EUR', 'PYG', 'ARS', 'GBP'];
  var INTERVALS = [[0, 'Manual'], [30, 'a cada 30 s'], [60, 'a cada 1 min'], [300, 'a cada 5 min']];
  var DEFAULT_RULES = function () { return [{ id: 'r-mov', name: 'Qualquer movimentação', kind: 'movement', direction: 'any' }, { id: 'r-new', name: 'Novo ativo no endereço', kind: 'new-asset' }]; };
  var BLANK = function () { return { v: 1, items: [], scope: 'all', fiat: 'USD', interval: 0, rules: DEFAULT_RULES(), events: [], seen: [], snaps: [], unread: 0, notify: false }; };

  function load(ui) {
    var s = ui.LS.get(KEY, null);
    if (!s || s.v !== 1 || !Array.isArray(s.items)) return BLANK();
    return Object.assign(BLANK(), s);
  }

  window.KIRYAT_PAGES = window.KIRYAT_PAGES || {};
  window.KIRYAT_PAGES.portfolio = async function (ui, sig, q) {
    var h = ui.h, NA = ui.NA, short = ui.short, group = ui.group, pill = ui.pill;
    var nets = await ui.networks(sig);
    var st = load(ui);
    var save = function () { ui.LS.set(KEY, st); };
    var view = { snap: null, mv: null, tx: null, watch: undefined, err: null, loading: false, tab: q.get('tab') || 'carteiras', msg: null, cand: null, busy: false };
    var root = h('div', {});
    var results = h('div', {});
    var netName = function (id) { var n = ui.nets().find(function (x) { return x.networkId === id; }); return n ? n.name : id; };
    var enabled = function () { return ui.nets().filter(function (n) { return n.configured; }); };
    var keyOf = function (i) { return i.network + '|' + i.address; };
    var itemsFor = function (scope) { return st.items.filter(function (i) { return scope === 'fav' ? i.favorite : true; }); };
    var param = function (list) { return list.map(function (i) { return i.network + ':' + i.address + (i.tokens && i.tokens.length ? ':' + i.tokens.join('+') : ''); }).join(','); };
    var setKey = function (list) { return list.map(keyOf).sort().join(','); };
    var label = function (n, a) { var it = st.items.find(function (i) { return i.network === n && i.address === a; }); return it && it.label ? it.label : null; };
    var labelsMap = function () { var m = {}; st.items.forEach(function (i) { if (i.label) m[keyOf(i)] = i.label; }); return m; };

    // ───────── formatação ─────────
    function money(usd, fiat) {
      if (fiat) return (CUR[fiat.currency] || fiat.currency) + ' ' + group(fiat.value);
      return 'US$ ' + group(usd);
    }
    function dec(v) { return group(String(v)); }
    function fmtTime(iso) { return iso ? ui.when(iso) : NA('Horário não informado'); }
    function originPill(f) { var o = ORIGIN[f.origin] || [f.origin, 'na']; return pill(o[0], o[1], f.basis || f.reason || ''); }
    function confPill(c) { var x = CONF[c.level] || [c.level, 'na']; return pill('Confiabilidade: ' + x[0], x[1], (c.reasons || []).join(' · ')); }
    function provenance(f) {
      return h('div', { class: 'frow' }, originPill(f), f.confidence ? confPill(f.confidence) : null, f.source ? h('span', { class: 'src', title: 'Fonte do dado' }, f.source) : null, f.asOf ? h('span', { class: 'muted' }, 'lido ', fmtTime(f.asOf)) : null);
    }
    function why(f) {
      var rs = (f.confidence && f.confidence.reasons) || [];
      if (!rs.length && !f.basis) return null;
      return h('details', {}, h('summary', {}, 'Como este dado foi obtido e por que a confiabilidade é esta'), f.basis ? h('p', { class: 'muted' }, f.basis) : null, h('ul', { class: 'warns' }, rs.map(function (r) { return h('li', {}, r); })));
    }
    function notice(text, cls) { return h('div', { class: 'notice ' + (cls || '') }, text); }

    // ───────── processamento: registros, variação e alertas (tudo local) ─────────
    function prune() {
      var by = {};
      st.snaps.forEach(function (s) { (by[s.set] = by[s.set] || []).push(s); });
      var keep = [];
      Object.keys(by).forEach(function (k) { var l = by[k]; keep.push(l[0]); keep.push.apply(keep, l.slice(Math.max(1, l.length - 59))); });
      keep.sort(function (a, b) { return a.t - b.t; });
      st.snaps = keep.slice(-300);
    }
    function process(snap, mv, key) {
      var lite = PF.toLite(snap); lite.set = key;
      var list = st.snaps.filter(function (s) { return s.set === key; });
      var prev = list.length ? list[list.length - 1] : null;
      var evs = [];
      try { evs = PF.evaluate({ rules: st.rules, prev: prev, curr: lite, movements: mv ? mv.items : [], labels: labelsMap() }); } catch (e) { evs = []; }
      var seen = new Set(st.seen);
      var fresh = evs.filter(function (e) { return !seen.has(e.id); });
      evs.forEach(function (e) { seen.add(e.id); });
      if (prev) { // a primeira leitura de um conjunto é só a linha de base: não gera alertas do passado
        st.events = fresh.concat(st.events).slice(0, 200);
        st.unread = Math.min(200, (st.unread || 0) + fresh.length);
        if (fresh.length && st.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification('Kiryat — ' + fresh.length + ' alerta(s)', { body: fresh[0].message.slice(0, 120) }); } catch (e) { /* sem notificações */ }
        }
      }
      st.seen = Array.from(seen).slice(-3000);
      if (!prev || lite.t - prev.t >= 60000) { st.snaps.push(lite); prune(); }
      save();
      return fresh.length;
    }
    function snapsOf(key) { return st.snaps.filter(function (s) { return s.set === key; }); }

    // ───────── carregamento ─────────
    async function fetchSet(list, refresh) {
      var p = param(list);
      var snap = await ui.api('/portfolio', { items: p, fiat: st.fiat, refresh: refresh ? 'true' : '' });
      var mv = null;
      try { mv = await ui.api('/portfolio/movements', { items: p, limit: 25 }); } catch (e) { mv = null; }
      return { snap: snap, mv: mv };
    }
    async function loadAll(refresh, silent) {
      var list = itemsFor(st.scope);
      if (!list.length) { view.snap = null; view.mv = null; view.tx = null; draw(); return; }
      if (!silent) { view.loading = true; draw(); }
      try {
        var r = await fetchSet(list, refresh);
        view.snap = r.snap; view.mv = r.mv; view.err = null; view.tx = null;
        process(r.snap, r.mv, setKey(list));
        if (st.scope !== 'fav') { // monitoramento de favoritos em segundo plano (somente leitura)
          var fav = itemsFor('fav');
          if (fav.length && fav.length < list.length) { try { var f = await fetchSet(fav, refresh); process(f.snap, f.mv, setKey(fav)); } catch (e) { /* tenta no próximo ciclo */ } }
        }
      } catch (e) { view.err = e; }
      view.loading = false;
      draw();
    }
    async function loadTx() {
      var list = itemsFor(st.scope);
      try { view.tx = await ui.api('/portfolio/transactions', { items: param(list), limit: 25 }); } catch (e) { view.tx = { error: e.message }; }
      draw();
    }
    async function loadWatch() {
      try { view.watch = await ui.api('/portfolio/watch', {}); } catch (e) { view.watch = e.code === 'not_configured' || e.status === 404 ? null : { error: e.message }; }
      draw();
    }
    function schedule() {
      ui.setRefresh(function () { if (!document.hidden && !view.loading && st.items.length) loadAll(true, true); }, st.interval * 1000);
    }

    // ───────── cadastro de endereços ─────────
    function blockSecret(clear) {
      view.msg = { cls: 'bad', text: 'O valor informado parece ser uma seed phrase ou uma chave privada. O Kiryat só aceita ENDEREÇOS PÚBLICOS e nunca pede segredos. O valor foi descartado e não foi enviado nem armazenado. Se isso era um segredo real, considere-o comprometido e mova seus fundos para uma carteira nova.' };
      if (clear) clear();
      draw();
    }
    function parseTokens(text) { return String(text || '').split(/[\s,;+]+/).filter(Boolean).slice(0, 25); }
    async function addItem(network, address, lab, tokens) {
      var all = [address, lab || ''].concat(tokens);
      for (var k = 0; k < all.length; k++) if (PF.looksLikeSecret(all[k])) return false;
      if (!/^[a-z0-9-]{2,40}$/.test(network)) { view.msg = { cls: 'bad', text: 'Selecione a rede.' }; draw(); return true; }
      view.busy = true; draw();
      try {
        var one = await ui.api('/portfolio', { items: network + ':' + address + (tokens.length ? ':' + tokens.join('+') : ''), fiat: 'USD' });
        var e = one.entries[0];
        if (!e || e.wallet.origin === 'unavailable' && /não habilitada|desconhecida/.test(e.wallet.reason || '')) { view.msg = { cls: 'bad', text: 'Rede não habilitada neste servidor.' }; }
        else {
          if (st.items.some(function (i) { return i.network === e.network && i.address === e.address; })) view.msg = { cls: 'warn', text: 'Este endereço já está na sua lista.' };
          else {
            st.items.push({ network: e.network, address: e.address, label: (lab || '').slice(0, 80), favorite: false, tokens: tokens, addedAt: Date.now() });
            save(); view.msg = { cls: 'ok', text: 'Endereço adicionado. Lembre: consultar um endereço público não dá controle sobre ele.' }; view.cand = null;
            view.busy = false; await loadAll(false); return true;
          }
        }
      } catch (err) { view.msg = { cls: 'bad', text: (err.code === 'invalid_address' ? 'Endereço inválido para esta rede: ' : 'Não foi possível adicionar: ') + err.message }; }
      view.busy = false; draw(); return true;
    }
    async function detect(address) {
      if (PF.looksLikeSecret(address)) return blockSecret();
      view.busy = true; view.msg = null; draw();
      try {
        var r = await ui.api('/search', { q: address });
        var c = r.interpretations.filter(function (i) { return (i.kind === 'address' || i.kind === 'contract') && enabled().some(function (n) { return n.networkId === i.network; }); });
        view.cand = c.map(function (i) { return { network: i.network, name: i.networkName, exact: i.confidence === 'exact' }; });
        if (!c.length) view.msg = { cls: 'warn', text: 'Formato não reconhecido em nenhuma rede habilitada.' };
        else view.msg = { cls: '', text: c.length === 1 ? 'Rede identificada: ' + c[0].networkName + '.' : 'Este formato é compartilhado por várias redes: escolha em quais deseja acompanhar.' };
      } catch (err) { view.msg = { cls: 'bad', text: err.message }; }
      view.busy = false; draw();
    }

    // ───────── seções ─────────
    function addForm() {
      var net = h('select', { 'aria-label': 'Rede', name: 'network' }, h('option', { value: '' }, 'Detectar rede'), enabled().map(function (n) { return h('option', { value: n.networkId }, n.name); }));
      var addr = h('input', { type: 'text', name: 'address', placeholder: 'Endereço público (nunca seed phrase ou chave privada)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Endereço público', maxlength: 200 });
      var lab = h('input', { type: 'text', name: 'label', placeholder: 'Nome (opcional)', maxlength: 80, 'aria-label': 'Nome do endereço' });
      var tok = h('input', { type: 'text', name: 'tokens', placeholder: 'Contratos de token a acompanhar (opcional, separados por vírgula)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Tokens a acompanhar' });
      var clear = function () { addr.value = ''; lab.value = ''; tok.value = ''; };
      var submitForm = function (ev) {
        ev.preventDefault();
        var a = addr.value.trim(); if (!a) return;
        var toks = parseTokens(tok.value);
        if ([a, lab.value].concat(toks).some(function (x) { return PF.looksLikeSecret(x); })) return blockSecret(clear);
        if (!net.value) return detect(a);
        addItem(net.value, a, lab.value.trim(), toks).then(function (ok) { if (ok === false) blockSecret(clear); else if (!view.msg || view.msg.cls === 'ok') clear(); });
      };
      var form = h('form', { class: 'pf-add', onsubmit: submitForm }, net, addr, lab, tok, h('button', { class: 'pri', type: 'submit', disabled: view.busy }, view.busy ? 'Consultando…' : 'Adicionar'));
      var chips = view.cand && view.cand.length > 1 ? h('div', { class: 'chips' }, view.cand.map(function (c) { return h('button', { class: 'chip', type: 'button', onclick: function () { addItem(c.network, addr.value.trim(), lab.value.trim(), parseTokens(tok.value)); } }, '+ ' + c.name); })) : null;
      if (view.cand && view.cand.length === 1 && addr.value) { /* uma só rede: adiciona sem pedir de novo */ }
      return h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Adicionar endereço público')),
        h('p', { class: 'muted' }, 'Consultar um endereço público não significa controlar a carteira. O Kiryat nunca pede seed phrase ou chave privada e não guarda credenciais: a lista fica só neste navegador.'),
        form, chips, view.msg ? notice(view.msg.text, view.msg.cls) : null);
    }
    function controls() {
      var scope = h('div', { class: 'seg', role: 'group', 'aria-label': 'Escopo' }, [['all', 'Todos (' + st.items.length + ')'], ['fav', 'Favoritos (' + st.items.filter(function (i) { return i.favorite; }).length + ')']].map(function (x) { return h('button', { class: st.scope === x[0] ? 'on' : '', type: 'button', 'aria-pressed': st.scope === x[0] ? 'true' : 'false', onclick: function () { st.scope = x[0]; save(); loadAll(false); } }, x[1]); }));
      var fiat = h('select', { 'aria-label': 'Moeda', onchange: function (e) { st.fiat = e.target.value; save(); loadAll(false); } }, FIATS.map(function (c) { return h('option', { value: c, selected: c === st.fiat }, c); }));
      var iv = h('select', { 'aria-label': 'Atualização automática', onchange: function (e) { st.interval = Number(e.target.value); save(); schedule(); } }, INTERVALS.map(function (x) { return h('option', { value: x[0], selected: x[0] === st.interval }, x[1]); }));
      return h('div', { class: 'filters pf-controls' }, scope, h('label', {}, 'Moeda', fiat), h('label', {}, 'Atualizar', iv), h('button', { type: 'button', onclick: function () { loadAll(true); }, disabled: view.loading }, view.loading ? 'Atualizando…' : 'Atualizar agora'));
    }
    function tabsBar() {
      var unread = st.unread || 0;
      var list = [['carteiras', 'Carteiras'], ['movimentos', 'Movimentações'], ['transacoes', 'Transações'], ['alertas', 'Alertas' + (unread ? ' (' + unread + ')' : '')], ['servidor', 'Favoritos do servidor']];
      return h('nav', { class: 'tabs', 'aria-label': 'Seções do portfólio' }, list.map(function (t) {
        return h('a', { class: t[0] === view.tab ? 'on' : '', href: '/portfolio?tab=' + t[0], onclick: function (e) { e.preventDefault(); e.stopPropagation(); view.tab = t[0]; history.replaceState(null, '', '/portfolio' + (t[0] === 'carteiras' ? '' : '?tab=' + t[0])); if (t[0] === 'transacoes' && !view.tx) loadTx(); if (t[0] === 'servidor' && view.watch === undefined) loadWatch(); if (t[0] === 'alertas') { st.unread = 0; save(); } draw(); } }, t[1]);
      }));
    }
    function summary(snap) {
      var t = snap.totals, cov = snap.coverage;
      var main = t.value ? money(t.value.usd, t.value.fiat) : null;
      var ages = snap.entries.map(function (e) { return e.readAt; }).filter(Boolean).sort();
      var total = h('div', { class: 'card' }, h('div', { class: 'stat' }, h('span', { class: 'l' }, 'Patrimônio estimado'),
        main ? h('span', { class: 'v' }, main) : h('span', { class: 'v muted' }, '—'),
        t.value && t.value.fiat ? h('span', { class: 'muted' }, '≈ US$ ' + group(t.value.usd)) : null),
        provenance(t), t.value ? null : notice((t.reason || 'Sem avaliação') + (t.requires ? ' · Requer: ' + t.requires : ''), 'na'), why(t));
      var covC = h('div', { class: 'card' }, h('div', { class: 'stat' }, h('span', { class: 'l' }, 'Cobertura'), h('span', { class: 'v' }, cov.priced + ' / ' + cov.holdings), h('span', { class: 'muted' }, 'posições com preço')),
        h('div', { class: 'muted' }, cov.entriesOk + ' de ' + (cov.entriesOk + cov.entriesFailed) + ' endereço(s) lidos'),
        cov.unpriced.length ? h('details', {}, h('summary', {}, cov.unpriced.length + ' sem preço (fora dos totais)'), h('ul', { class: 'warns' }, cov.unpriced.map(function (u) { return h('li', {}, (u.symbol || 'token sem símbolo') + ' · ' + netName(u.network) + (u.id ? ' · ' + short(u.id, 8, 6) : '')); }))) : null);
      var readC = h('div', { class: 'card' }, h('div', { class: 'stat' }, h('span', { class: 'l' }, 'Última leitura'), h('span', { class: 'v sm' }, ages.length ? fmtTime(ages[ages.length - 1]) : '—')),
        h('div', { class: 'muted' }, snap.freshness.cached ? 'Servida do cache curto do servidor (idade ' + Math.round(snap.freshness.ageMs / 1000) + ' s).' : 'Leitura nova.'),
        h('div', { class: 'muted' }, 'Leitura pontual via RPC — ', h('strong', {}, 'não é tempo real'), '.'));
      return h('div', { class: 'grid g4' }, total, covC, readC, variationCard());
    }
    function variationCard() {
      var list = itemsFor(st.scope); var snaps = snapsOf(setKey(list));
      var ok = snaps.filter(function (s) { return s.complete && s.totalUsd !== null; });
      var c = h('div', { class: 'card' }, h('div', { class: 'stat' }, h('span', { class: 'l' }, 'Variação do patrimônio')));
      if (ok.length < 2) { c.append(h('div', { class: 'muted' }, 'Ainda sem histórico suficiente. Cada leitura completa fica registrada neste navegador; a variação aparece a partir da segunda.'), pill('Estimado', 'est', 'Calculado a partir de leituras gravadas, não reconstruído do passado')); return c; }
      var v = PF.variation(ok[0], ok[ok.length - 1]);
      var sign = function (x) { return (x && x.charAt(0) !== '-' && x !== '0.00' ? '+' : '') + group(x); };
      c.firstChild.append(h('span', { class: 'v' }, sign(v.absoluteUsd) + ' US$'), h('span', { class: v.pct !== null && v.pct < 0 ? 'bad-t' : 'ok-t' }, v.pct === null ? '' : (v.pct > 0 ? '+' : '') + String(v.pct).replace('.', ',') + '%'));
      c.append(h('div', { class: 'muted' }, 'desde ', ui.when(new Date(v.from).toISOString()), ' (primeiro registro completo neste navegador)'), h('div', { class: 'muted' }, 'efeito de preço ' + sign(v.priceEffectUsd) + ' · efeito de saldo ' + sign(v.balanceEffectUsd) + (v.unattributedUsd !== '0.00' ? ' · não atribuído ' + sign(v.unattributedUsd) : '') + ' (US$)'),
        spark(PF.series(ok)), h('div', { class: 'frow' }, pill('Estimado', 'est', 'Derivado de leituras gravadas por você'), v.comparable ? pill('Comparável', 'ok') : pill('Comparação limitada', 'warn')));
      if (v.notes.length) c.append(h('ul', { class: 'warns' }, v.notes.map(function (n) { return h('li', {}, n); })));
      return c;
    }
    function spark(points) {
      var ns = 'http' + '://www.w3.org/2000/svg';
      var W = 240, H = 48, vals = points.map(function (p) { return Number(p.totalUsd); }); // só para desenhar; os valores exibidos são exatos
      var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals), span = max - min || 1;
      var t0 = points[0].t, tn = points[points.length - 1].t, ts = tn - t0 || 1;
      var pts = points.map(function (p, i) { return (((p.t - t0) / ts) * (W - 4) + 2).toFixed(1) + ',' + (H - 3 - ((vals[i] - min) / span) * (H - 6)).toFixed(1); }).join(' ');
      var svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'spark'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Evolução do patrimônio estimado nas leituras gravadas');
      var pl = document.createElementNS(ns, 'polyline'); pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'currentColor'); pl.setAttribute('stroke-width', '2'); svg.append(pl);
      return svg;
    }
    function dist(title, f) {
      var c = h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, title), originPill(f)));
      if (!f.value) { c.append(notice((f.reason || 'Indisponível') + (f.requires ? ' · Requer: ' + f.requires : ''), 'na')); return c; }
      var bar = h('div', { class: 'bar', role: 'img', 'aria-label': title }), lg = h('div', { class: 'legend' });
      var items = f.value.slice(0, 7); var rest = f.value.slice(7);
      items.forEach(function (i, k) {
        var seg = h('i', { title: i.label + ' ' + i.sharePct + '%' }); seg.style.width = Math.max(i.sharePct || 0, 0.5) + '%'; seg.style.background = PALETTE[k % PALETTE.length]; bar.append(seg);
        var sw = h('i'); sw.style.background = PALETTE[k % PALETTE.length];
        lg.append(h('span', { class: 'lg' }, sw, i.label + ' ' + String(i.sharePct).replace('.', ',') + '% · US$ ' + group(i.valueUsd) + (i.valueFiat && f.value.length ? '' : '')));
      });
      if (rest.length) { var o = rest.reduce(function (a, i) { return a + (i.sharePct || 0); }, 0); var seg = h('i', { title: 'Outros' }); seg.style.width = o + '%'; seg.style.background = PALETTE[7]; bar.append(seg); var sw2 = h('i'); sw2.style.background = PALETTE[7]; lg.append(h('span', { class: 'lg' }, sw2, 'Outros (' + rest.length + ') ' + String(Math.round(o * 100) / 100).replace('.', ',') + '%')); }
      c.append(bar, lg, h('div', { class: 'muted basis' }, f.basis || ''));
      return c;
    }
    function holdingsTable(e) {
      if (!e.holdings.length) return h('div', { class: 'empty' }, 'Nenhum saldo listado.');
      return ui.table([
        { l: 'Ativo', r: function (x) { return h('span', {}, h('strong', {}, x.symbol || 'token sem símbolo'), x.kind === 'token' && x.id ? h('span', { class: 'muted' }, ' ' + short(x.id, 6, 4)) : h('span', { class: 'muted' }, ' nativo')); } },
        { l: 'Quantidade', r: function (x) { return h('span', { title: x.amount.raw ? 'bruto: ' + x.amount.raw : '' }, dec(x.amount.value)); } },
        { l: 'Preço (US$)', r: function (x) { return x.priceUsd ? h('span', { title: (x.priceKind === 'reference' ? 'Preço de referência do cofre (política do contrato, lida na rede). Não é preço de mercado. ' : '') + 'Fonte: ' + x.priceSource + ' · ' + (x.priceAsOf || 'sem horário') }, dec(x.priceUsd), x.priceKind === 'reference' ? h('span', { class: 'muted' }, ' ref. cofre') : null) : NA('Sem preço informado pela fonte'); } },
        { l: 'Valor (US$)', r: function (x) { return x.valueUsd ? dec(PF.fmt(PF.parse(x.valueUsd), 2)) : NA('Sem preço: fora do total'); } },
      ], e.holdings, 'Nenhum saldo.');
    }
    function entryCard(e) {
      var it = st.items.find(function (i) { return keyOf(i) === e.key; });
      var title = (it && it.label) || short(e.address, 10, 8);
      var star = h('button', { class: 'ghost sm star' + (it && it.favorite ? ' on' : ''), type: 'button', 'aria-pressed': it && it.favorite ? 'true' : 'false', 'aria-label': 'Favorito', title: 'Favorito: monitorado em segundo plano enquanto esta página estiver aberta', onclick: function () { if (it) { it.favorite = !it.favorite; save(); loadAll(false); } } }, it && it.favorite ? '★' : '☆');
      var hd = h('div', { class: 'hd' }, star, h('h2', {}, title), pill(e.networkName, 'info'), h('span', { class: 'sp' }),
        h('button', { class: 'ghost sm', type: 'button', onclick: function () { var v = prompt('Nome para este endereço (apenas neste navegador):', (it && it.label) || ''); if (v !== null && it) { if (PF.looksLikeSecret(v)) return blockSecret(); it.label = v.trim().slice(0, 80); save(); draw(); } } }, 'Renomear'),
        h('button', { class: 'ghost sm', type: 'button', onclick: function () { if (confirm('Remover este endereço da sua lista? (nada é alterado na blockchain)')) { st.items = st.items.filter(function (i) { return keyOf(i) !== e.key; }); save(); loadAll(false); } } }, 'Remover'));
      var c = h('section', { class: 'card pf-entry' }, hd, h('div', {}, ui.mono(e.address, '/n/' + ui.enc(e.network) + '/address/' + ui.enc(e.address))));
      if (e.wallet.origin === 'unavailable') { c.append(notice((e.wallet.reason || 'Endereço não lido') + (e.wallet.retriable ? ' · tente novamente em instantes' : ''), 'bad'), h('button', { class: 'sm', type: 'button', onclick: function () { loadAll(true); } }, 'Tentar novamente')); return c; }
      c.append(h('div', { class: 'frow' }, h('span', { class: 'muted' }, 'Saldo nativo:'), provenance(e.wallet)), why(e.wallet));
      if (e.wallet.value && e.wallet.value.isContract) c.append(notice('Este endereço é um contrato, não uma carteira de usuário.', 'warn'));
      c.append(h('div', { class: 'frow' }, h('span', { class: 'muted' }, 'Lista de tokens:'), provenance(e.tokens)));
      if (e.tokens.origin === 'unavailable') c.append(notice((e.tokens.reason || 'Indisponível') + (e.tokens.requires ? ' · Requer: ' + e.tokens.requires : ''), 'na'));
      else if (e.tokens.value && e.tokens.value.listing === 'explicit-only') c.append(notice('Nesta rede só é possível listar os tokens que você informou' + (e.tokens.value.trackedTokens.length ? ' (' + e.tokens.value.trackedTokens.length + ')' : ' — nenhum informado') + '. Outros tokens do endereço podem existir e não aparecem aqui.' + (e.tokens.requires ? ' Requer: ' + e.tokens.requires : ''), 'warn'));
      c.append(holdingsTable(e));
      return c;
    }
    function carteiras() {
      var out = h('div', {});
      if (!st.items.length) return h('div', { class: 'card empty' }, h('h2', {}, 'Nenhum endereço ainda'), h('p', {}, 'Adicione um endereço público para acompanhar saldos, tokens e movimentações em várias redes.'));
      if (view.err) out.append(h('div', { class: 'notice bad' }, view.err.message, h('div', {}, h('button', { class: 'sm', onclick: function () { loadAll(true); } }, 'Tentar novamente'))));
      var s = view.snap;
      if (!s) { if (!view.loading && !view.err) out.append(notice(st.scope === 'fav' ? 'Nenhum favorito. Marque endereços com ☆.' : 'Carregando…', 'na')); return out; }
      out.append(summary(s));
      s.notices.filter(function (n) { return n.indexOf('Consultar um endereço público') !== 0; }).forEach(function (n) { out.append(notice(n)); });
      if (s.fiat.note) out.append(notice(s.fiat.note, 'warn'));
      else if (s.fiat.source) out.append(h('div', { class: 'muted' }, 'Câmbio ' + s.fiat.requested + ': ' + s.fiat.rate + ' por US$ (fonte: ' + s.fiat.source + ').'));
      out.append(h('div', { class: 'grid g2' }, dist('Distribuição por rede', s.byNetwork), dist('Distribuição por ativo', s.byAsset)));
      s.entries.forEach(function (e) { out.append(entryCard(e)); });
      return out;
    }
    function perAddr(list) {
      var bad = (list.perAddress || []).filter(function (p) { return p.state !== 'ok'; });
      if (!bad.length) return null;
      return h('ul', { class: 'warns' }, bad.map(function (p) { var it = p.key.split('|'); return h('li', {}, (label(it[0], it[1]) || short(it[1], 8, 6)) + ' · ' + netName(it[0]) + ' — ' + (p.state === 'partial' ? 'lista parcial' : 'indisponível') + (p.reason ? ': ' + p.reason : '')); }));
    }
    function movimentos() {
      var m = view.mv;
      if (!m) return h('div', { class: 'card empty' }, 'Sem dados de movimentações.');
      return h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Movimentações recentes'), pill('Confirmado on-chain', 'ok', 'Transferências lidas da rede; a cobertura depende de cada rede'), pill('Confiabilidade: Baixa', 'bad', 'Adaptadores validados apenas com respostas simuladas até a validação em nós reais')),
        h('p', { class: 'muted' }, 'Até ' + m.shownPerAddress + ' movimentos por endereço, mais recentes primeiro. Redes sem indexador de transferências mostram só uma janela recente ou nada — veja os avisos.'),
        perAddr(m),
        ui.table([
          { l: 'Quando', r: function (x) { return fmtTime(x.time); } },
          { l: 'Endereço', r: function (x) { return label(x.network, x.address) || short(x.address, 8, 6); } },
          { l: 'Direção', r: function (x) { return x.direction === 'in' ? pill('Entrada', 'ok') : x.direction === 'out' ? pill('Saída', 'warn') : pill('Interno', 'na'); } },
          { l: 'Ativo', r: function (x) { return (x.symbol || 'token sem símbolo') + ' · ' + netName(x.network); } },
          { l: 'Quantidade', r: function (x) { return dec(x.amount); } },
          { l: 'Contraparte', r: function (x) { return x.counterparty ? ui.mono(short(x.counterparty, 8, 6), '/n/' + ui.enc(x.network) + '/address/' + ui.enc(x.counterparty)) : NA(); } },
          { l: 'Transação', r: function (x) { return h('a', { class: 'mono', href: '/n/' + ui.enc(x.network) + '/tx/' + ui.enc(x.txHash) }, short(x.txHash, 8, 6)); } },
        ], m.items, 'Nenhuma movimentação encontrada.'));
    }
    function transacoes() {
      if (!view.tx) return h('div', { class: 'card empty' }, 'Carregando transações…');
      if (view.tx.error) return notice(view.tx.error, 'bad');
      var t = view.tx;
      return h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Histórico de transações')), perAddr(t),
        ui.table([
          { l: 'Quando', r: function (x) { return fmtTime(x.time); } },
          { l: 'Endereço', r: function (x) { return label(x.network, x.address) || short(x.address, 8, 6); } },
          { l: 'Rede', r: function (x) { return netName(x.network); } },
          { l: 'Status', r: function (x) { return x.status === 'success' ? pill('Sucesso', 'ok') : x.status === 'failed' ? pill('Falhou', 'bad') : pill(x.status, 'na'); } },
          { l: 'Bloco', r: function (x) { return x.block || NA(); } },
          { l: 'Hash', r: function (x) { return h('a', { class: 'mono', href: '/n/' + ui.enc(x.network) + '/tx/' + ui.enc(x.hash) }, short(x.hash, 8, 6)); } },
        ], t.items, 'Nenhuma transação listada.'));
    }
    function ruleForm() {
      var kind = h('select', { 'aria-label': 'Tipo' }, [['movement', 'Movimentação'], ['balance', 'Saldo cruza um limite'], ['new-asset', 'Novo ativo'], ['value-change', 'Variação de patrimônio (%)']].map(function (x) { return h('option', { value: x[0] }, x[1]); }));
      var dir = h('select', { 'aria-label': 'Direção' }, [['any', 'entrada ou saída'], ['in', 'só entradas'], ['out', 'só saídas']].map(function (x) { return h('option', { value: x[0] }, x[1]); }));
      var scope = h('select', { 'aria-label': 'Endereço' }, h('option', { value: '' }, 'Todos os endereços'), st.items.map(function (i) { return h('option', { value: keyOf(i) }, (i.label || short(i.address, 8, 6)) + ' · ' + netName(i.network)); }));
      var assets = {}; if (view.snap) view.snap.entries.forEach(function (e) { e.holdings.forEach(function (x) { assets[x.assetKey] = (x.symbol || 'token') + ' · ' + netName(x.network); }); });
      var asset = h('select', { 'aria-label': 'Ativo' }, h('option', { value: '' }, 'Qualquer ativo'), Object.keys(assets).map(function (k) { return h('option', { value: k }, assets[k]); }));
      var th = h('input', { type: 'text', placeholder: 'Quantidade / limite (opcional)', inputmode: 'decimal', 'aria-label': 'Quantidade ou limite' });
      var op = h('select', { 'aria-label': 'Condição' }, h('option', { value: 'below' }, 'fica abaixo de'), h('option', { value: 'above' }, 'fica acima de'));
      var pc = h('input', { type: 'text', placeholder: '% (ex.: 5)', inputmode: 'decimal', 'aria-label': 'Percentual' });
      var msg = h('div', {});
      var f = h('form', { class: 'filters', onsubmit: function (ev) {
        ev.preventDefault();
        var r = { id: 'r-' + Date.now().toString(36), kind: kind.value, enabled: true };
        if (scope.value) { var p = scope.value.split('|'); r.network = p[0]; r.address = p.slice(1).join('|'); }
        if (kind.value === 'movement') { r.direction = dir.value; if (asset.value) r.asset = asset.value; if (th.value.trim()) r.threshold = th.value.trim().replace(',', '.'); }
        if (kind.value === 'balance') { r.op = op.value; r.asset = asset.value; r.threshold = th.value.trim().replace(',', '.'); }
        if (kind.value === 'value-change') r.pct = Number(pc.value.replace(',', '.'));
        r.name = ({ movement: 'Movimentação', balance: 'Saldo', 'new-asset': 'Novo ativo', 'value-change': 'Variação' })[kind.value];
        try { PF.validateRule(r); } catch (e) { msg.replaceChildren(notice('Regra incompleta: para saldo informe ativo e limite; para variação informe o percentual.', 'bad')); return; }
        st.rules.push(r); save(); draw();
      } }, h('label', {}, 'Tipo', kind), h('label', {}, 'Endereço', scope), h('label', {}, 'Direção (movimentação)', dir), h('label', {}, 'Ativo', asset), h('label', {}, 'Condição (saldo)', op), h('label', {}, 'Valor', th), h('label', {}, '% (variação)', pc), h('button', { class: 'pri', type: 'submit' }, 'Criar regra'));
      return h('div', {}, f, msg);
    }
    function describe(r) {
      var sc = r.address ? ' em ' + (label(r.network, r.address) || short(r.address, 8, 6)) : '';
      if (r.kind === 'movement') return 'Movimentação (' + ({ any: 'entrada ou saída', in: 'entradas', out: 'saídas' })[r.direction || 'any'] + ')' + (r.threshold ? ' ≥ ' + r.threshold : '') + (r.asset ? ' de ' + r.asset : '') + sc;
      if (r.kind === 'balance') return 'Saldo de ' + r.asset + ' ' + (r.op === 'below' ? 'abaixo' : 'acima') + ' de ' + r.threshold + sc;
      if (r.kind === 'new-asset') return 'Novo ativo no endereço' + sc;
      return 'Patrimônio varia ≥ ' + r.pct + '%' + sc;
    }
    function alertas() {
      var out = h('div', {});
      var perm = typeof Notification === 'undefined' ? null : Notification.permission;
      out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Regras de alerta'), h('span', { class: 'sp' }),
        perm === null ? null : h('button', { class: 'sm', type: 'button', onclick: async function () { try { var p = perm === 'granted' ? 'granted' : await Notification.requestPermission(); st.notify = p === 'granted' ? !st.notify || perm !== 'granted' : false; save(); toast2(p === 'granted' ? (st.notify ? 'Notificações ativadas' : 'Notificações desativadas') : 'Permissão negada'); draw(); } catch (e) { toast2('Notificações indisponíveis'); } } }, st.notify && perm === 'granted' ? 'Desativar notificações do navegador' : 'Ativar notificações do navegador')),
        h('p', { class: 'muted' }, 'As regras são avaliadas neste navegador a cada leitura, enquanto a página está aberta (favoritos são lidos em segundo plano). A primeira leitura de um conjunto só cria a linha de base. Não é monitoramento em tempo real nem funciona com a página fechada — para isso, o operador pode configurar a lista de favoritos do servidor.'),
        st.rules.length ? ui.table([{ l: 'Regra', r: function (r) { return describe(r); } }, { l: 'Ativa', r: function (r) { return h('input', { type: 'checkbox', checked: r.enabled !== false, 'aria-label': 'Ativar regra', onchange: function (e) { r.enabled = e.target.checked; save(); } }); } }, { l: '', r: function (r) { return h('button', { class: 'ghost sm', type: 'button', onclick: function () { st.rules = st.rules.filter(function (x) { return x !== r; }); save(); draw(); } }, 'Remover'); } }], st.rules) : h('div', { class: 'empty' }, 'Sem regras.'),
        h('h3', {}, 'Nova regra'), ruleForm()));
      out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Alertas recebidos'), h('span', { class: 'sp' }), st.events.length ? h('button', { class: 'ghost sm', type: 'button', onclick: function () { st.events = []; st.unread = 0; save(); draw(); } }, 'Limpar') : null),
        st.events.length ? h('ul', { class: 'risk' }, st.events.map(function (e) { return h('li', {}, h('div', { class: 'frow' }, pill(e.severity === 'attention' ? 'Atenção' : 'Info', e.severity === 'attention' ? 'warn' : 'info'), h('strong', {}, e.label || (e.address === '*' ? 'Portfólio' : short(e.address, 8, 6))), h('span', { class: 'muted' }, netName(e.network)), fmtTime(e.at)), h('div', {}, e.message), h('details', {}, h('summary', {}, 'Evidência e observações'), h('pre', {}, JSON.stringify(e.evidence, null, 2)), h('p', { class: 'muted' }, e.note))); })) : h('div', { class: 'empty' }, 'Nenhum alerta ainda.')));
      return out;
    }
    function toast2(m) { ui.toast(m); }
    function servidor() {
      var w = view.watch;
      if (w === undefined) return h('div', { class: 'card empty' }, 'Carregando…');
      if (w === null) return h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Favoritos monitorados pelo servidor')), h('p', { class: 'muted' }, 'Nenhuma lista de favoritos foi configurada pelo operador deste servidor. Seus favoritos pessoais (★) ficam só neste navegador e são lidos enquanto esta página está aberta.'));
      if (w.error) return notice(w.error, 'bad');
      return h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Favoritos monitorados pelo servidor'), pill('Confirmado on-chain', 'ok')),
        h('p', { class: 'muted' }, w.notice),
        ui.kv([['Intervalo', Math.round(w.intervalMs / 1000) + ' s'], ['Execuções', String(w.run.runs)], ['Última leitura', w.lastReadAt ? fmtTime(w.lastReadAt) : null], ['Último erro', w.run.lastError || 'nenhum'], ['Total estimado (US$)', w.lastTotalUsd ? group(w.lastTotalUsd) : null], ['Leitura completa', w.lastComplete === null ? null : (w.lastComplete ? 'sim' : 'não — algum endereço/ativo ficou de fora')]]),
        h('h3', {}, 'Endereços (' + w.entries.length + ')'), ui.table([{ l: 'Nome', r: function (x) { return x.label || NA(); } }, { l: 'Rede', r: function (x) { return netName(x.network); } }, { l: 'Endereço', r: function (x) { return ui.mono(short(x.address, 10, 8), '/n/' + ui.enc(x.network) + '/address/' + ui.enc(x.address)); } }], w.entries),
        h('h3', {}, 'Alertas recentes'), w.events.length ? h('ul', { class: 'risk' }, w.events.slice(0, 30).map(function (e) { return h('li', {}, h('div', { class: 'frow' }, pill(e.severity === 'attention' ? 'Atenção' : 'Info', e.severity === 'attention' ? 'warn' : 'info'), h('strong', {}, e.label || short(e.address, 8, 6)), fmtTime(e.at)), h('div', {}, e.message)); })) : h('div', { class: 'empty' }, 'Nenhum alerta.'));
    }

    // ───────── exportar / importar (somente endereços públicos, nomes e regras) ─────────
    function exportJson() {
      var data = { kiryat: 'portfolio-v1', note: 'Somente endereços públicos, nomes e regras. Sem chaves, seeds ou credenciais.', items: st.items.map(function (i) { return { network: i.network, address: i.address, label: i.label || '', favorite: !!i.favorite, tokens: i.tokens || [] }; }), rules: st.rules, fiat: st.fiat };
      var url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      var a = h('a', { href: url, download: 'kiryat-portfolio.json' }); document.body.append(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    }
    function importJson(file) {
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var d = JSON.parse(String(rd.result));
          if (!d || d.kiryat !== 'portfolio-v1' || !Array.isArray(d.items) || d.items.length > 200) throw new Error('arquivo não reconhecido');
          var strings = []; d.items.forEach(function (i) { strings.push(String(i.address), String(i.label || '')); (i.tokens || []).forEach(function (t) { strings.push(String(t)); }); });
          if (strings.some(function (x) { return PF.looksLikeSecret(x); })) return blockSecret();
          var add = 0;
          d.items.forEach(function (i) {
            if (typeof i.network !== 'string' || !/^[a-z0-9-]{2,40}$/.test(i.network) || typeof i.address !== 'string' || i.address.length > 200) return;
            if (st.items.some(function (x) { return x.network === i.network && x.address === i.address; })) return;
            st.items.push({ network: i.network, address: i.address, label: String(i.label || '').slice(0, 80), favorite: !!i.favorite, tokens: (i.tokens || []).slice(0, 25).map(String), addedAt: Date.now() }); add++;
          });
          (d.rules || []).forEach(function (r) { try { PF.validateRule(r); if (!st.rules.some(function (x) { return x.id === r.id; })) st.rules.push(r); } catch (e) { /* regra inválida ignorada */ } });
          save(); view.msg = { cls: 'ok', text: add + ' endereço(s) importado(s).' }; loadAll(false);
        } catch (e) { view.msg = { cls: 'bad', text: 'Importação falhou: ' + e.message }; draw(); }
      };
      rd.readAsText(file);
    }
    function footer() {
      var inp = h('input', { type: 'file', accept: 'application/json,.json', 'aria-label': 'Importar lista', onchange: function (e) { if (e.target.files[0]) importJson(e.target.files[0]); } }); inp.style.display = 'none';
      return h('div', { class: 'row pf-foot' }, h('button', { class: 'sm', type: 'button', onclick: exportJson, disabled: !st.items.length }, 'Exportar lista (JSON)'), ' ', h('button', { class: 'sm', type: 'button', onclick: function () { inp.click(); } }, 'Importar lista'), inp, ' ',
        h('button', { class: 'ghost sm', type: 'button', onclick: function () { if (confirm('Apagar neste navegador a lista de endereços, regras, alertas e histórico de leituras?')) { st = BLANK(); save(); view.snap = null; view.mv = null; view.tx = null; draw(); } } }, 'Apagar dados locais'),
        h('p', { class: 'muted' }, 'Dados deste módulo ficam apenas neste navegador. O servidor lê saldos públicos e não guarda sua lista.'));
    }

    // ───────── desenho ─────────
    function draw() {
      var body = view.tab === 'movimentos' ? movimentos() : view.tab === 'transacoes' ? transacoes() : view.tab === 'alertas' ? alertas() : view.tab === 'servidor' ? servidor() : carteiras();
      results.replaceChildren(view.loading && !view.snap ? h('div', {}, h('div', { class: 'sk' }), h('div', { class: 'sk' }), h('div', { class: 'sk' })) : body);
      var keep = root.querySelector('.pf-top');
      var top = h('div', { class: 'pf-top' }, addForm(), st.items.length ? controls() : null, st.items.length ? tabsBar() : null);
      if (keep) keep.replaceWith(top); else root.prepend(top);
      var f = root.querySelector('.pf-foot'); if (f) f.remove(); root.append(footer());
    }
    root.append(h('div', { class: 'title' }, h('h1', {}, 'Carteiras e portfólio'), h('span', { class: 'crumbs' }, 'consulta de endereços públicos · multichain')),
      h('div', { class: 'notice' }, h('strong', {}, 'Somente leitura. '), 'Consultar um endereço público não significa controlar a carteira. Nunca informe seed phrase ou chave privada. Cada dado mostra origem, horário da leitura e nível de confiabilidade; saldos são leituras pontuais, não tempo real.'), results);
    draw();
    schedule();
    loadAll(false);
    if (view.tab === 'transacoes') loadTx();
    if (view.tab === 'servidor') loadWatch();
    return root;
  };
})();
