/* Kiryat — página /market (inteligência de mercado).
   Domínios SEPARADOS e sempre rotulados: Exchanges · On-chain · Agregadores · Referência independente. Contas privadas NÃO existem nesta interface.
   Pares vigiados, regras e eventos ficam SOMENTE neste navegador. Todo texto externo entra por textContent. */
(function () {
  'use strict';
  var MK = window.KiryatMK;
  var KEY = 'kiryat-mk-v1';
  var DOM = { exchange: ['Exchange', 'info'], onchain: ['On-chain', 'ok'], aggregator: ['Agregador', 'tp'], independent: ['Independente', 'est'], account: ['Conta', 'na'] };
  var STATE = { ok: ['Disponível', 'ok'], error: ['Erro', 'bad'], unsupported: ['Não suportado', 'na'], unavailable: ['Indisponível', 'na'] };
  var VSTAT = { consistent: ['Consistente', 'ok'], divergent: ['Divergente', 'warn'], suspect: ['Suspeito', 'bad'], insufficient: ['Fontes insuficientes', 'na'] };
  var BASIS = { 'rolling-24h': 'janela móvel de 24 h', 'vs-open24h': 'contra o preço de 24 h atrás', 'since-utc-day-open': 'desde a abertura do dia UTC' };
  var SEV = { info: 'info', warning: 'warn', critical: 'bad' };
  var INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
  var BLANK = function () { return { v: 1, base: 'BTC', quote: 'USDT', interval: '1h', rules: [{ id: 'r-chg', name: 'Variação de 2% em 1 h', kind: 'change', pair: 'BTC/USDT', pct: 2, windowSec: 3600, direction: 'any' }, { id: 'r-div', name: 'Fontes divergentes', kind: 'divergence', pair: 'BTC/USDT', pct: 1 }], events: [], seen: [], samples: [], notify: false }; };

  window.KIRYAT_PAGES = window.KIRYAT_PAGES || {};
  window.KIRYAT_PAGES.market = async function (ui, sig, q) {
    var h = ui.h, NA = ui.NA, group = ui.group, pill = ui.pill;
    var st = Object.assign(BLANK(), ui.LS.get(KEY, {}));
    if (st.v !== 1) st = BLANK();
    var save = function () { ui.LS.set(KEY, st); };
    var view = { tab: q.get('tab') || 'exchanges', cmp: null, err: null, book: null, candles: null, venue: 'binance', loading: false, sw: null, swErr: null, info: null };
    var root = h('div', {});
    var pairKey = function () { return st.base + '/' + st.quote; };
    var money = function (v) { return v === null || v === undefined ? NA('A fonte não informou') : group(String(v)); };
    var pct = function (v) { return v === null || v === undefined ? NA('A fonte não informou') : (v > 0 ? '+' : '') + Number(v).toFixed(2).replace('.', ',') + '%'; };
    var notice = function (t, c) { return h('div', { class: 'notice ' + (c || '') }, t); };
    var domPill = function (d) { var x = DOM[d] || [d, 'na']; return pill(x[0], x[1], 'Domínio do dado: ' + x[0]); };
    var statePill = function (s) { var x = STATE[s] || [s, 'na']; return pill(x[0], x[1]); };
    var fresh = function (r) { return r.asOf ? h('span', { class: 'muted', title: r.asOfBasis === 'source' ? 'Horário informado pela fonte' : 'Horário da leitura (a fonte não informa horário)' }, ui.when(r.asOf), ' · ', r.asOfBasis === 'source' ? 'horário da fonte' : 'horário da leitura') : NA('Sem horário'); };

    function prov(r) {
      return h('div', { class: 'frow' }, domPill(r.domain), statePill(r.state), h('span', { class: 'src', title: 'Fonte do dado' }, r.source), r.data ? fresh(r) : null);
    }
    function warns(r) {
      var w = (r.warnings || []).slice();
      if (r.reason) w.unshift(r.reason);
      return w.length ? h('details', {}, h('summary', {}, 'Avisos da fonte (' + w.length + ')'), h('ul', { class: 'warns' }, w.map(function (x) { return h('li', {}, x); }))) : null;
    }

    // ───────── alertas locais ─────────
    function rememberSample(c) {
      var t = Date.now(), key = pairKey();
      Object.keys(c.exchanges).forEach(function (v) { var r = c.exchanges[v]; if (r.data) st.samples.push({ t: t, pair: key, source: v, price: r.data.last }); });
      var vd = c.validation;
      if (vd.reference && (vd.status === 'consistent' || vd.status === 'divergent')) st.samples.push({ t: t, pair: key, source: '*', price: vd.reference });
      st.samples = st.samples.slice(-3000);
    }
    function runAlerts(c) {
      var key = pairKey();
      var ev = MK.evaluate({ rules: st.rules.filter(function (r) { return r.pair === key; }), samples: st.samples, validations: [{ pair: key, spreadAcrossPct: c.validation.spreadAcrossPct, status: c.validation.status, checks: c.validation.checks }], now: Date.now() });
      var fresh = ev.filter(function (e) { return st.seen.indexOf(e.id) < 0; });
      fresh.forEach(function (e) { st.seen.push(e.id); });
      st.seen = st.seen.slice(-500);
      st.events = fresh.concat(st.events).slice(0, 100);
      if (fresh.length) ui.toast(fresh.length + ' alerta(s) de mercado');
      if (fresh.length && st.notify && window.Notification && Notification.permission === 'granted') { try { new Notification('Kiryat — mercado', { body: fresh[0].message }); } catch (e) { /* sem notificação */ } }
    }

    // ───────── dados ─────────
    async function loadCompare(silent) {
      if (!silent) { view.loading = true; draw(); }
      try {
        view.cmp = await ui.api('/market/compare', { base: st.base, quote: st.quote }, sig);
        view.err = null;
        rememberSample(view.cmp); runAlerts(view.cmp); save();
      } catch (e) { if (e.name === 'AbortError') return; view.err = e; }
      view.loading = false; draw();
    }
    async function loadDetail() {
      view.book = null; view.candles = null; draw();
      try { view.book = await ui.api('/market/book', { venue: view.venue, base: st.base, quote: st.quote }, sig); } catch (e) { view.book = { error: e.message }; }
      try { view.candles = await ui.api('/market/candles', { venue: view.venue, base: st.base, quote: st.quote, interval: st.interval, limit: 120 }, sig); } catch (e) { view.candles = { error: e.message }; }
      draw();
    }

    // ───────── visuais ─────────
    function spark(cs) {
      var NS = 'http' + '://www.w3.org/2000/svg';
      var W = 600, H = 120, xs = cs.map(function (c) { return Number(c.c); });
      var lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs), rg = hi - lo || 1;
      var pts = xs.map(function (v, i) { return (i / Math.max(1, xs.length - 1) * W).toFixed(1) + ',' + (H - 8 - (v - lo) / rg * (H - 16)).toFixed(1); }).join(' ');
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Preço de fechamento por vela'); svg.setAttribute('class', 'mkspark');
      var pl = document.createElementNS(NS, 'polyline');
      pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke-width', '2'); pl.setAttribute('class', 'mkline');
      svg.appendChild(pl);
      return svg;
    }
    function depthBars(m) {
      var max = 0;
      m.bands.forEach(function (b) { max = Math.max(max, Number(b.bidQuote), Number(b.askQuote)); });
      return h('div', { class: 'mkdepth' }, m.bands.map(function (b) {
        var side = function (cls, v, n) { var bar = h('span', { class: 'bar ' + cls }); bar.style.width = max ? Math.max(1, Number(v) / max * 100).toFixed(1) + '%' : '0%'; return h('div', { class: 'side' }, bar, h('span', { class: 'v' }, group(v) + ' (' + n + ' níveis)')); };
        return h('div', { class: 'band' }, h('strong', {}, '±' + String(b.pct).replace('.', ',') + '%'), side('bid', b.bidQuote, b.bidLevels), side('ask', b.askQuote, b.askLevels));
      }));
    }

    // ───────── seções ─────────
    function exchangesView() {
      var c = view.cmp;
      if (view.loading && !c) return h('div', { class: 'card empty' }, 'Consultando exchanges…');
      if (view.err) return notice(view.err.message || 'Erro', 'bad');
      if (!c) return h('div', { class: 'card empty' }, 'Informe um par e consulte.');
      var vd = c.validation, vs = VSTAT[vd.status] || [vd.status, 'na'];
      var card = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Validação cruzada de preços'), pill(vs[0], vs[1]), h('span', { class: 'sp' })),
        ui.kv([['Referência (mediana)', vd.reference ? group(vd.reference) + ' ' + c.pair.quote : NA('Fontes insuficientes')], ['Dispersão entre fontes', vd.spreadAcrossPct === null ? NA() : vd.spreadAcrossPct.toFixed(3).replace('.', ',') + '%'], ['Fontes usadas', vd.used.join(', ') || NA()], ['Excluídas', vd.excluded.length ? vd.excluded.map(function (e) { return e.source + ' (' + e.reason + ')'; }).join(', ') : 'nenhuma']]),
        h('p', { class: 'muted' }, vd.basis),
        vd.checks.length ? h('ul', { class: 'warns' }, vd.checks.map(function (k) { return h('li', {}, pill(k.flag, SEV[k.severity] || 'info'), ' ', h('strong', {}, k.source), ': ', k.detail); })) : h('p', { class: 'muted' }, 'Nenhuma anomalia detectada nas fontes consultadas.'));
      var rows = Object.keys(c.exchanges).map(function (v) { return [v, c.exchanges[v]]; });
      var tbl = ui.table([
        { l: 'Exchange', r: function (x) { return h('div', {}, h('strong', {}, x[0]), h('div', {}, prov(x[1]))); } },
        { l: 'Último preço', r: function (x) { return x[1].data ? money(x[1].data.last) + ' ' + x[1].data.quote : (x[1].reason ? h('span', { class: 'na' }, x[1].reason) : NA()); } },
        { l: 'Compra / venda', r: function (x) { return x[1].data ? money(x[1].data.bid) + ' / ' + money(x[1].data.ask) : NA(); } },
        { l: 'Variação 24 h', r: function (x) { return x[1].data ? h('span', {}, pct(x[1].data.changePct24h), h('div', { class: 'muted basis' }, BASIS[x[1].data.changeBasis] || 'base não informada')) : NA(); } },
        { l: 'Volume 24 h', r: function (x) { return x[1].data ? money(x[1].data.volumeBase24h) + ' ' + x[1].data.base : NA(); } },
        { l: 'Alertas', r: function (x) { var cs = (x[1].data && x[1].data.checks) || []; return cs.length ? h('span', {}, cs.map(function (k) { return pill(k.flag, SEV[k.severity] || 'info', k.detail); })) : h('span', { class: 'muted' }, '—'); } },
        { l: '', r: function (x) { return x[1].data ? h('button', { onclick: function () { view.venue = x[0]; view.tab = 'profundidade'; loadDetail(); } }, 'Livro e histórico') : null; } }
      ], rows, 'Nenhuma exchange habilitada.');
      var ex = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Exchanges — ' + c.pair.base + '/' + c.pair.quote), domPill('exchange'), h('span', { class: 'sp' })), tbl, rows.map(function (x) { return warns(x[1]); }));
      var ind = c.independent ? h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Referência independente'), domPill('independent'), h('span', { class: 'sp' })), prov(c.independent), c.independent.data ? ui.kv([['Preço (' + String(c.independent.data.vs).toUpperCase() + ')', money(c.independent.data.price)], ['Variação 24 h', pct(c.independent.data.changePct24h)]]) : null, warns(c.independent), h('p', { class: 'muted' }, 'Usada somente para checagem cruzada; não é preço negociável.')) : null;
      return h('div', {}, card, ex, ind, c.notes.map(function (n) { return notice(n); }));
    }
    function depthView() {
      var b = view.book, c = view.candles;
      var sel = h('select', { 'aria-label': 'Exchange', onchange: function (e) { view.venue = e.target.value; loadDetail(); } }, ['binance', 'kraken', 'okx'].map(function (v) { return h('option', Object.assign({ value: v }, v === view.venue ? { selected: true } : {}), v); }));
      var top = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Livro de ofertas e histórico'), domPill('exchange'), h('span', { class: 'sp' }), sel, h('button', { onclick: loadDetail }, 'Atualizar')));
      var out = [top];
      if (!b) out.push(h('div', { class: 'card empty' }, 'Escolha uma exchange na aba "Exchanges" ou clique em Atualizar.'));
      else if (b.error) out.push(notice(b.error, 'bad'));
      else if (b.data) {
        var m = b.data.metrics;
        out.push(h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Profundidade'), prov(b)), ui.kv([['Melhor compra / venda', money(m.bestBid) + ' / ' + money(m.bestAsk)], ['Spread', m.spreadBps === null ? NA() : m.spreadBps + ' bps'], ['Livro cruzado', m.crossed ? pill('sim — dado suspeito', 'bad') : 'não'], ['Níveis', m.levels.bids + ' compras · ' + m.levels.asks + ' vendas']]), depthBars(m),
          ui.table([{ l: 'Operação simulada', r: function (i) { return (i.side === 'buy' ? 'Compra ' : 'Venda ') + group(i.notionalQuote) + ' ' + st.quote; } }, { l: 'Preço médio', r: function (i) { return i.avgPrice ? group(i.avgPrice) : NA(); } }, { l: 'Slippage estimado', r: function (i) { return i.slippagePct === null ? NA() : i.slippagePct.toFixed(3).replace('.', ',') + '%'; } }, { l: 'Preenchida', r: function (i) { return i.filled ? 'sim' : pill('livro insuficiente', 'warn'); } }], m.impact, 'Sem dados de impacto.'),
          notice(m.caveat), warns(b)));
      } else out.push(h('div', { class: 'card' }, prov(b), warns(b)));
      if (c && c.error) out.push(notice(c.error, 'bad'));
      else if (c && c.data) {
        var cs = c.data.candles, first = Number(cs[0].c), last = Number(cs[cs.length - 1].c);
        var isel = h('select', { 'aria-label': 'Intervalo', onchange: function (e) { st.interval = e.target.value; save(); loadDetail(); } }, INTERVALS.map(function (v) { return h('option', Object.assign({ value: v }, v === st.interval ? { selected: true } : {}), v); }));
        out.push(h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Histórico de preço'), prov(c), h('span', { class: 'sp' }), isel), spark(cs), ui.kv([['Velas', String(cs.length)], ['Variação no período', first ? pct((last - first) / first * 100) : NA()], ['Mín. / Máx. (fechamento)', group(String(Math.min.apply(null, cs.map(function (x) { return Number(x.c); })))) + ' / ' + group(String(Math.max.apply(null, cs.map(function (x) { return Number(x.c); }))))]]), warns(c)));
      }
      return h('div', {}, out);
    }
    function onchainView() {
      var net = h('input', { type: 'text', value: 'solana', 'aria-label': 'Rede', size: '12' }), tok = h('input', { type: 'text', placeholder: 'Endereço do token (mint/contrato)', 'aria-label': 'Token', size: '48' });
      var out = h('div', {});
      var go = async function () {
        out.replaceChildren(h('div', { class: 'muted' }, 'Consultando…'));
        try {
          var r = await ui.api('/market/onchain', { network: net.value.trim(), token: tok.value.trim() }, sig);
          out.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Pools identificados'), prov(r)), r.data ? h('div', {}, ui.kv([['Liquidez total reportada (USD)', r.data.totalLiquidityUsd ? group(r.data.totalLiquidityUsd) : NA()]]), ui.table([{ l: 'DEX', r: function (p) { return p.dex || NA(); } }, { l: 'Par', r: function (p) { return p.pair || NA(); } }, { l: 'Pool', r: function (p) { return ui.mono(p.address); } }, { l: 'Liquidez (USD)', r: function (p) { return p.liquidityUsd ? group(p.liquidityUsd) : NA(); } }, { l: 'Volume 24 h (USD)', r: function (p) { return p.volume24hUsd ? group(p.volume24hUsd) : NA(); } }], r.data.pools, 'Nenhum pool encontrado.'), notice(r.data.note)) : null, warns(r)));
        } catch (e) { out.replaceChildren(notice(e.code === 'not_configured' ? 'Fonte on-chain não configurada nesta instância.' : e.message, e.code === 'not_configured' ? 'na' : 'bad')); }
      };
      return h('div', {}, h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Mercado on-chain'), domPill('onchain')), h('p', { class: 'muted' }, 'Liquidez de pools lida de fonte on-chain/indexador. Pode ser manipulada ou retirada e não é comparável à profundidade de uma exchange.'), h('div', { class: 'row' }, net, ' ', tok, ' ', h('button', { onclick: go }, 'Consultar'))), out);
    }
    function aggView() {
      var inM = h('input', { type: 'text', value: 'So11111111111111111111111111111111111111112', 'aria-label': 'Mint de entrada', size: '48' });
      var outM = h('input', { type: 'text', value: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'aria-label': 'Mint de saída', size: '48' });
      var amt = h('input', { type: 'text', value: '1000000000', inputmode: 'numeric', 'aria-label': 'Quantidade (menor unidade)', size: '16' });
      var inD = h('input', { type: 'text', value: '9', inputmode: 'numeric', 'aria-label': 'Casas decimais da entrada', size: '4' });
      var outD = h('input', { type: 'text', value: '6', inputmode: 'numeric', 'aria-label': 'Casas decimais da saída', size: '4' });
      var slip = h('input', { type: 'text', value: '50', inputmode: 'numeric', 'aria-label': 'Slippage (bps)', size: '6' });
      var res = h('div', {});
      var go = async function () {
        res.replaceChildren(h('div', { class: 'muted' }, 'Consultando agregador…'));
        try {
          var r = await ui.api('/market/swap/quote', { inputMint: inM.value.trim(), outputMint: outM.value.trim(), amount: amt.value.trim(), slippageBps: slip.value.trim(), inDecimals: inD.value.trim(), outDecimals: outD.value.trim() }, sig);
          var a = r.aggregator, d = a.data;
          var kids = [h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Cotação do agregador'), prov(a)), warns(a))];
          if (d) {
            kids.push(h('div', { class: 'grid' },
              h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, '1 · Cotação'), pill('indicativa', 'warn')), ui.kv([['Entrada', d.display.in ? group(d.display.in) : d.quote.inAmount + ' (bruto)'], ['Saída estimada', d.display.out ? group(d.display.out) : d.quote.outAmount + ' (bruto)'], ['Mínimo aceito', d.display.minOut ? group(d.display.minOut) : (d.quote.minOutAmount || NA())], ['Preço', d.quote.price ? group(d.quote.price) : NA('Casas decimais desconhecidas')], ['Impacto informado', d.quote.priceImpactReported === null ? NA() : d.quote.priceImpactReported + ' (conforme o agregador)'], ['Slippage tolerado', d.quote.slippageBps + ' bps']])),
              h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, '2 · Rota'), pill('proposta', 'tp')), ui.kv([['Saltos', String(d.route.hops)], ['Venues', d.route.venues.join(', ') || NA()]]), ui.table([{ l: 'Venue', r: function (l) { return l.venue || NA(); } }, { l: '%', r: function (l) { return String(l.percent); } }, { l: 'Entrada → saída (bruto)', r: function (l) { return l.inAmount + ' → ' + l.outAmount; } }], d.route.legs, 'Rota detalhada não informada.')),
              h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, '3 · Execução efetiva'), pill('não executada', 'na')), h('p', {}, d.execution.note), h('p', { class: 'muted' }, 'Para medir o resultado real de um swap já feito, use /market/swap/execution com o hash da transação.'))));
          }
          if (r.crossCheck && r.crossCheck.data) { var x = r.crossCheck.data; kids.push(notice('Cruzamento com exchanges (' + x.pair + '): agregador ' + group(x.aggregatorPrice) + ' vs referência ' + group(x.exchangeReference) + (x.deviationPct === null ? '' : ' — desvio ' + x.deviationPct.toFixed(2).replace('.', ',') + '%') + '. Compara só o preço; liquidez e execução são coisas diferentes.')); }
          res.replaceChildren.apply(res, kids);
        } catch (e) { res.replaceChildren(notice(e.code === 'not_configured' ? 'Agregador não configurado nesta instância.' : e.message, 'bad')); }
      };
      return h('div', {}, h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Cotação de swap (Jupiter)'), domPill('aggregator')), h('p', { class: 'muted' }, 'O Kiryat só consulta: não monta, não assina e não envia swaps e nunca pede chaves. Cotação, rota e execução são mostradas separadamente.'),
        h('div', { class: 'row' }, h('label', {}, 'Entrada ', inM), ' ', h('label', {}, 'Saída ', outM)), h('div', { class: 'row' }, h('label', {}, 'Quantidade (menor unidade) ', amt), ' ', h('label', {}, 'Slippage (bps) ', slip), ' ', h('label', {}, 'Casas (entrada/saída) ', inD, ' ', outD), ' ', h('button', { onclick: go }, 'Cotar'))), res);
    }
    function alertsView() {
      var key = pairKey();
      var evs = h('div', {}, st.events.length ? st.events.map(function (e) { return h('div', { class: 'notice ' + (e.severity === 'attention' ? '' : 'na') }, h('strong', {}, e.pair), ' · ', e.message, h('small', {}, ui.when(e.at), ' · ', e.note)); }) : h('div', { class: 'empty' }, 'Nenhum alerta ainda.'));
      var rules = ui.table([{ l: 'Regra', r: function (r) { return r.name || r.id; } }, { l: 'Par', r: function (r) { return r.pair; } }, { l: 'Tipo', r: function (r) { return r.kind; } }, { l: '', r: function (r) { return h('button', { onclick: function () { st.rules = st.rules.filter(function (x) { return x.id !== r.id; }); save(); draw(); } }, 'Remover'); } }], st.rules, 'Sem regras.');
      var kind = h('select', { 'aria-label': 'Tipo' }, [['change', 'Variação %'], ['threshold', 'Preço cruza limite'], ['divergence', 'Divergência entre fontes'], ['anomaly', 'Anomalia de dado']].map(function (k) { return h('option', { value: k[0] }, k[1]); }));
      var val = h('input', { type: 'text', placeholder: '% ou preço', 'aria-label': 'Valor', size: '10' });
      var add = function () {
        try {
          var k = kind.value, v = val.value.trim().replace(',', '.');
          var r = { id: 'r-' + Date.now().toString(36), kind: k, pair: key, name: k + ' ' + key };
          if (k === 'change') { r.pct = Number(v); r.windowSec = 3600; r.direction = 'any'; }
          if (k === 'divergence') r.pct = Number(v);
          if (k === 'threshold') { r.price = v; r.op = 'above'; }
          st.rules.push(MK.validateRule(r)); save(); draw();
        } catch (e) { ui.toast('Regra inválida: confira o valor'); }
      };
      return h('div', {}, h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Alertas de variação'), h('span', { class: 'sp' }), h('button', { onclick: function () { st.events = []; save(); draw(); } }, 'Limpar')), notice(MK.NOTE), evs),
        h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Regras (salvas só neste navegador)')), rules, h('div', { class: 'row' }, kind, ' ', val, ' ', h('button', { onclick: add }, 'Adicionar para ' + key)), h('p', { class: 'muted' }, 'As regras são avaliadas a cada leitura da aba Exchanges (atualização automática ou manual).')));
    }
    function accountsView() {
      return h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Contas autorizadas'), domPill('account')),
        h('p', {}, 'Dados de contas privadas em exchanges ficam FORA desta interface pública. Existem apenas como biblioteca do operador, com chave somente-leitura, autorização expressa do titular e permissões mínimas.'),
        h('ul', { class: 'warns' }, h('li', {}, 'O Kiryat nunca pede permissão de saque ou de transferência: chaves com essas permissões são recusadas automaticamente.'), h('li', {}, 'Nunca digite chaves de API, segredos ou seed phrase nesta página: ela não tem campos para isso.'), h('li', {}, 'Preço de exchange não é prova de reservas, e saldo de conta não é liquidez disponível em um contrato.')));
    }

    // ───────── casca ─────────
    var tabs = [['exchanges', 'Exchanges'], ['profundidade', 'Livro e histórico'], ['onchain', 'On-chain'], ['swap', 'Agregadores (swap)'], ['alertas', 'Alertas'], ['contas', 'Contas']];
    function draw() {
      var base = h('input', { type: 'text', value: st.base, 'aria-label': 'Ativo base', size: '8', maxlength: '12' });
      var quote = h('input', { type: 'text', value: st.quote, 'aria-label': 'Ativo de cotação', size: '8', maxlength: '12' });
      var go = function () { st.base = base.value.trim().toUpperCase(); st.quote = quote.value.trim().toUpperCase(); save(); loadCompare(false); };
      var auto = h('select', { 'aria-label': 'Atualização', onchange: function (e) { ui.setRefresh(function () { loadCompare(true); }, Number(e.target.value) * 1000); } }, [[0, 'Manual'], [15, 'a cada 15 s'], [60, 'a cada 1 min']].map(function (x) { return h('option', { value: x[0] }, x[1]); }));
      var head = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Mercado'), h('span', { class: 'sp' })),
        h('p', { class: 'muted' }, 'Cinco tipos de dado, nunca misturados: exchanges, on-chain, agregadores, referência independente e contas autorizadas (só operador). Cada valor mostra a fonte e o horário.'),
        h('form', { class: 'row', onsubmit: function (e) { e.preventDefault(); go(); } }, h('label', {}, 'Par ', base, ' / ', quote), ' ', h('button', { type: 'submit' }, 'Comparar'), ' ', h('label', {}, 'Atualização ', auto)));
      var nav = h('div', { class: 'tabs', role: 'tablist' }, tabs.map(function (t) { return h('a', { href: '#', role: 'tab', class: t[0] === view.tab ? 'on' : '', 'aria-selected': t[0] === view.tab ? 'true' : 'false', onclick: function (e) { e.preventDefault(); view.tab = t[0]; if (t[0] === 'profundidade' && !view.book) loadDetail(); else draw(); } }, t[1]); }));
      var body = { exchanges: exchangesView, profundidade: depthView, onchain: onchainView, swap: aggView, alertas: alertsView, contas: accountsView }[view.tab]();
      root.replaceChildren(head, nav, body);
    }
    draw();
    try { view.info = await ui.api('/market/info', {}, sig); } catch (e) { if (e.code === 'not_configured') { root.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'Mercado não habilitado'), notice('O módulo de inteligência de mercado não está habilitado nesta instância do Kiryat Scan.', 'na'))); return root; } }
    loadCompare(false);
    return root;
  };
})();
