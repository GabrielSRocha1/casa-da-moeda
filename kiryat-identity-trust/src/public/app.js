// Página pública do Kiryat Identity & Trust. Tudo o que aparece vem da API pública deste servidor (/api/v1) no momento
// da abertura; não há dado embutido. Campo sem dado aparece como "—"/"sem dados", nunca com valor padrão.
(function () {
  'use strict';
  var app = document.getElementById('app');
  function h(t, a) {
    var e = document.createElement(t); a = a || {};
    for (var k in a) { if (k === 'c') e.className = a[k]; else if (k === 't') e.textContent = a[k] == null ? '' : String(a[k]); else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), a[k]); else if (a[k] != null) e.setAttribute(k, a[k]); }
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; if (Array.isArray(c)) { c.forEach(function (x) { if (x) e.appendChild(x); }); continue; } e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    return e;
  }
  var NA = '—';
  function tag(txt, cls) { return h('span', { c: 'st ' + (cls || 'nu'), t: txt }); }
  var ST = { verified: 'ok', technically_verified: 'ok', current: 'ok', ok: 'ok', official_verified: 'ok', pending_verification: 'wa', partial: 'wa', stale: 'wa', registered_unverified: 'wa', unverified: 'wa', suspended: 'er', revoked: 'er', failed: 'er', suspected_impersonation: 'er' };
  function st(s) { return tag(s == null ? NA : String(s), ST[s] || 'nu'); }
  function kv(o) { var g = h('div', { c: 'kv' }); Object.keys(o).forEach(function (k) { g.appendChild(h('div', { t: k })); var v = o[k]; g.appendChild(h('div', {}, v instanceof Node ? v : (v == null || v === '' ? NA : String(v)))); }); return g; }
  function stat(k, v, extra) { return h('div', { c: 'card' }, h('div', { c: 'k', t: k }), h('div', { c: 'v', t: v == null ? NA : v }), extra || null); }
  function money(s) { if (s == null) return NA; var n = Number(s); return isFinite(n) ? 'US$ ' + n.toLocaleString('pt-BR', { maximumFractionDigits: n < 1 ? 8 : 2 }) : NA; }
  function pct(b) { return b == null ? NA : (b / 100).toFixed(2).replace('.', ',') + '%'; }
  function json(o) { return h('details', {}, h('summary', { t: 'Ver JSON bruto da API' }), h('pre', { t: JSON.stringify(o, null, 2) })); }
  function units(raw, dec) { if (raw == null) return NA; var s = String(raw); if (!/^\d+$/.test(s)) return s; if (dec > 0) { s = s.padStart(dec + 1, '0'); var i = s.slice(0, -dec).replace(/\B(?=(\d{3})+(?!\d))/g, '.'), f = s.slice(-dec).replace(/0+$/, ''); return f ? i + ',' + f : i; } return s.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function table(heads, rows) { return h('table', {}, h('thead', {}, h('tr', {}, heads.map(function (x) { return h('th', { t: x }); }))), h('tbody', {}, rows)); }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function api(method, path, body) {
    return fetch('/api/v1' + path, { method: method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, json: j }; }, function () { return { ok: false, status: r.status, json: null }; }); });
  }
  function shell(right) { return h('header', {}, h('a', { c: 'brand', href: '/', t: 'Kiryat · Identity & Trust' }), right || null); }
  function fail(msg) { clear(app); app.appendChild(shell()); app.appendChild(h('main', {}, h('div', { c: 'card empty', t: msg }), h('p', { c: 'note' }, h('a', { href: '/', t: '← Lista de tokens registrados' })))); }

  // ───────── lista ─────────
  function list() {
    api('GET', '/tokens?limit=100').then(function (r) {
      if (!r.ok) return fail('Não foi possível carregar a lista (' + r.status + ').');
      clear(app); app.appendChild(shell());
      var rows = r.json.data.map(function (t) { return h('tr', {}, h('td', {}, h('a', { href: '/t/' + encodeURIComponent(t.network) + '/' + encodeURIComponent(t.address), t: t.name + ' (' + t.symbol + ')' })), h('td', { t: t.network }), h('td', {}, h('code', { t: t.address })), h('td', {}, st(t.status))); });
      var addr = h('input', { type: 'text', placeholder: 'Endereço do token (mint)', 'aria-label': 'Endereço do token' }), out = h('div');
      app.appendChild(h('main', {},
        h('div', { c: 'card' }, h('h3', { t: 'Este token é oficial?' }), h('p', { c: 'note', t: 'Cole o endereço (mint). O identificador de um token é rede + endereço — nome e símbolo qualquer um pode copiar.' }),
          h('div', { c: 'try' }, addr, h('button', { t: 'Verificar', onclick: function () { check(out, { network: 'solana', address: addr.value.trim() }); } })), out),
        h('div', { c: 'card' }, h('h3', { t: 'Tokens registrados' }), rows.length ? table(['Token', 'Rede', 'Endereço', 'Status'], rows) : h('div', { c: 'empty', t: 'Nenhum token registrado ainda.' }),
          h('p', { c: 'note', t: '"pending_verification" significa registrado, mas ainda NÃO verificado.' }))));
    }, function () { fail('Falha de rede ao carregar a lista.'); });
  }
  function check(out, body) {
    clear(out);
    if (!body.address) { out.appendChild(h('p', { c: 'note', t: 'Informe um endereço.' })); return; }
    api('POST', '/tokens/check', body).then(function (r) {
      clear(out);
      if (!r.ok) { out.appendChild(h('div', { c: 'warn bad', t: (r.json && r.json.error && r.json.error.message) || 'Consulta recusada (' + r.status + ').' })); return; }
      var c = r.json;
      out.appendChild(h('div', { c: 'warn' + (c.verdict === 'official_verified' ? '' : ' bad') }, 'Veredito: ', st(c.verdict)));
      out.appendChild(h('p', { c: 'note', t: c.note }));
      if (c.tokenKey) { var p = c.tokenKey.split(':'); out.appendChild(h('p', { c: 'note' }, h('a', { href: '/t/' + encodeURIComponent(p[0]) + '/' + encodeURIComponent(p.slice(1).join(':')), t: 'Abrir o registro →' }))); }
      (c.matches || []).forEach(function (m) { out.appendChild(kv({ 'Imita': (m.officialName || '') + ' (' + (m.officialSymbol || '') + ')', 'Registro oficial': m.officialTokenKey, 'Motivos': (m.reasons || []).map(function (x) { return x.code + ' [' + x.severity + ']'; }).join(', ') })); });
    }, function () { clear(out); out.appendChild(h('div', { c: 'warn bad', t: 'Falha de rede.' })); });
  }

  // ───────── token ─────────
  function token(network, address) {
    var base = '/tokens/' + encodeURIComponent(network) + '/' + encodeURIComponent(address);
    Promise.all([api('GET', base), api('GET', base + '/identity'), api('GET', base + '/price'), api('GET', base + '/liquidity'), api('GET', base + '/reserves'), api('GET', base + '/history')]).then(function (rs) {
      if (rs[0].status === 404) return fail('Este endereço não consta no registro Kiryat. Isso não diz nada sobre a segurança do token — só que ele não é um registro oficial daqui.');
      if (!rs.every(function (r) { return r.ok; })) return fail('Não foi possível carregar o registro (' + rs.map(function (r) { return r.status; }).join(', ') + ').');
      draw({ T: rs[0].json, I: rs[1].json, P: rs[2].json, L: rs[3].json, R: rs[4].json, H: rs[5].json }, 'overview');
    }, function () { fail('Falha de rede ao carregar o registro.'); });
  }
  var names = { overview: 'Visão geral', identity: 'Identidade', price: 'Preço', reserves: 'Reservas', liquidity: 'Liquidez e resgate', check: 'Anti-falsificação', history: 'Histórico' };
  function draw(D, tab) {
    var T = D.T, I = D.I, P = D.P, L = D.L, R = D.R, rep = R.report, cv = T.contractVerification || {};
    var views = {
      overview: function () {
        var b = (I.trust && I.trust.badges) || {};
        // Preço em destaque: o mesmo `displayPrice` da API, sempre com a origem. Sem dado real, diz que não há.
        function priceStat() {
          var d = P.displayPrice;
          if (!d) return stat('Preço', 'sem dados', h('p', { c: 'note', t: 'Sem cotação de mercado e sem cofre lido na rede.' }));
          return stat(d.kind === 'market' ? 'Preço de mercado' : 'Preço do cofre', money(d.value), h('p', { c: 'note', t: (d.kind === 'market' ? 'Medido em fontes de mercado' : 'Praticado pelo contrato do cofre; não é preço de mercado') + ' · ' + d.asOf }));
        }
        var bd = Object.keys(b).map(function (k) { var x = b[k]; return h('tr', {}, h('td', { t: x.label || k }), h('td', {}, tag(x.granted ? 'concedido' : 'não concedido', x.granted ? 'ok' : 'nu')), h('td', { t: x.granted ? (x.evidence || []).map(function (e) { return typeof e === 'string' ? e : JSON.stringify(e); }).join('; ') : 'falta: ' + (x.missing || []).join(', ') })); });
        return [h('div', { c: 'grid' }, stat('Status do token', T.status), stat('Verificação do emissor', I.issuer.verification.status), stat('Manifesto assinado', I.manifest ? (I.manifest.verification && I.manifest.verification.valid ? 'válido' : 'inválido') : 'não publicado'), stat('Cobertura confirmada', rep ? pct(rep.coverage.confirmedBps) : 'sem relatório'), priceStat()),
          T.status === 'verified' ? null : h('div', { c: 'warn bad', t: 'Este registro NÃO está verificado' + (T.statusReason ? ': ' + T.statusReason : '.') + ' Enquanto não estiver, nada aqui atesta quem emitiu o token.' }),
          h('div', { c: 'warn', t: I.notice || I.issuer.verification.notice }),
          h('div', { c: 'card' }, h('h3', { t: 'Selos (derivados do estado atual)' }), table(['Selo', 'Situação', 'Evidência / o que falta'], bd), h('p', { c: 'note', t: (I.trust && I.trust.notice) || '' })),
          json(I)];
      },
      identity: function () {
        var is = I.issuer, ct = cv.control;
        // Circulante = total lido da rede menos o saldo dos endereços provados (cofre, reserva, tesouraria). Sem cálculo on-chain, não é exibido como fato.
        function circ(T) {
          var c = T.circulatingSupply; if (!c) return NA;
          if (!c.verified) return units(c.raw, T.decimals) + '  (declarado, não calculado na rede)';
          var ex = (c.excludedBalances || []).map(function (e) { return units(e.amountRaw, T.decimals) + ' em ' + e.role + ' ' + e.address; }).join('; ');
          return units(c.raw, T.decimals) + '  (calculado na rede em ' + c.asOf + (ex ? '; fora de circulação: ' + ex : '; nenhum endereço descontado') + ')';
        }
        return [h('div', { c: 'card' }, h('h3', { t: 'Identidade do token' }), kv({ Nome: T.name, 'Símbolo': T.symbol, Rede: T.network, 'Endereço (mint)': h('code', { t: T.address }), 'Padrão': T.standard, Decimais: T.decimals, 'Supply total': units(T.totalSupplyRaw, T.decimals) + (T.supplySource && T.supplySource.source === 'onchain' ? '  (lido da rede)' : '  (declarado no cadastro — ainda não lido da rede)'), 'Supply circulante': circ(T), Status: st(T.status) }), h('p', { c: 'note', t: 'Identificador fundamental = rede + endereço. Nome e símbolo nunca identificam um token.' })),
          h('div', { c: 'card' }, h('h3', { t: 'Conferência com a rede' }), kv({ 'Contrato/mint': st(cv.status), 'Conferido em': cv.checkedAt, 'Divergências': (cv.mismatches || []).map(function (m) { return m.field + ': registro "' + m.registry + '" ≠ rede "' + m.onchain + '"'; }).join('; ') || 'nenhuma', 'Controle do emissor': ct ? (ct.proven ? 'provado — ' + ct.via.map(function (v) { return v.role + ' = ' + v.address; }).join('; ') : 'NÃO provado (' + ct.reason + ')') : 'não avaliado', 'Autoridades ativas na rede': ct ? (ct.activeAuthorities.map(function (v) { return v.role + ': ' + v.address; }).join('; ') || 'nenhuma') : NA }), h('p', { c: 'note', t: 'O controle só é dado como provado quando uma autoridade ativa do token, lida da rede, é uma carteira do emissor verificada por assinatura.' })),
          h('div', { c: 'card' }, h('h3', { t: 'Emissor' }), kv({ Nome: is.name, 'Verificação': st(is.verification.status), 'Certificação jurídica': is.legalCertification.status + ' — ' + is.legalCertification.note, 'Redes autorizadas': (is.authorizedNetworks || []).join(', '), 'Domínios': (is.officialDomains || []).map(function (d) { return d.domain + ' (' + d.verification.status + (d.verification.method ? ' via ' + d.verification.method : '') + ')'; }).join('; ') || 'nenhum', Carteiras: (is.wallets || []).map(function (w) { return w.address + ' [' + (w.verification.method || w.verification.status) + ']'; }).join('; ') || 'nenhuma' }), h('p', { c: 'note', t: is.verification.notice })),
          h('div', { c: 'card' }, h('h3', { t: 'Manifesto assinado (Ed25519)' }), I.manifest ? kv({ 'Válido': String(!!(I.manifest.verification && I.manifest.verification.valid)), ID: I.manifest.manifestId || (I.manifest.manifest && I.manifest.manifest.manifestId), Chave: (I.manifest.verification && I.manifest.verification.keyId) || NA }) : h('p', { c: 'note', t: 'Nenhum manifesto publicado. Só tokens verificados recebem manifesto assinado.' }), I.manifest ? json(I.manifest) : null)];
      },
      price: function () {
        var why = (P.warnings || []).map(function (w) { return w.message || w.code; }).join(' ');
        var srcs = P.snapshot ? (P.snapshot.usable || []).map(function (u) { return h('tr', {}, h('td', { t: u.source }), h('td', { t: money(u.price) }), h('td', { t: u.liquidityUsd == null ? NA : money(u.liquidityUsd) }), h('td', { t: 'usada' })); }).concat((P.snapshot.excluded || []).map(function (u) { return h('tr', {}, h('td', { t: u.source }), h('td', { t: NA }), h('td', { t: u.liquidityUsd == null ? NA : money(u.liquidityUsd) }), h('td', { t: (u.reason === 'SOURCE_ERROR' ? 'sem cotação de mercado nesta fonte' : 'descartada') + ': ' + (u.detail || u.reason) })); })).concat(P.vaultPrice ? [h('tr', {}, h('td', { t: P.vaultPrice.source }), h('td', { t: money(P.vaultPrice.value) }), h('td', { t: NA }), h('td', { t: 'preço do cofre, lido na rede (não entra no preço de mercado)' }))] : []) : [];
        return [h('div', { c: 'warn', t: 'Seis categorias SEMPRE separadas. Não existe preço padrão de US$ 1: sem fonte, o campo fica vazio.' }),
          h('div', { c: 'grid' },
            stat('1. Nominal (declarado)', P.nominalValue ? money(P.nominalValue.value) : 'não declarado', P.nominalValue && P.nominalValue.note ? h('p', { c: 'note', t: P.nominalValue.note }) : null),
            stat('2. Resgate contratual', P.redemptionValue ? money(P.redemptionValue.value) : 'não declarado', P.redemptionValue ? h('p', { c: 'note', t: P.redemptionValue.conditions }) : null),
            stat('3. Mercado', P.marketPrice ? money(P.marketPrice.value) : 'sem dados', h('p', { c: 'note', t: P.marketPrice ? [P.marketPrice.note, P.marketPrice.asOf].filter(Boolean).join(' · ') : (why || 'Sem cotação utilizável.') })),
            stat('4. Referência calculada', P.referencePrice ? money(P.referencePrice.value) : 'indisponível', h('p', { c: 'note', t: 'Exige ≥ 2 fontes frescas e independentes.' })),
            stat('6. Preço do cofre', P.vaultPrice ? money(P.vaultPrice.value) : 'indisponível', h('p', { c: 'note', t: P.vaultPrice ? [P.vaultPrice.note, P.vaultPrice.asOf].filter(Boolean).join(' · ') : 'Sem cofre lido na rede para este token.' })),
            stat('5. Estimado', P.estimatedPrice ? money(P.estimatedPrice.value) : 'indisponível', h('p', { c: 'note', t: P.estimatedPrice ? [P.estimatedPrice.methodology, 'confiança ' + P.estimatedPrice.confidence, P.estimatedPrice.note].filter(Boolean).join(' · ') : '' }))),
          h('div', { c: 'card' }, h('h3', { t: 'Fontes consultadas' }), srcs.length ? table(['Fonte', 'Preço', 'Liquidez', 'Situação'], srcs) : h('p', { c: 'note', t: 'Nenhuma consulta registrada.' }), kv({ 'Confiança geral': P.confidence, 'Última consulta': P.snapshot ? P.snapshot.takenAt : NA }), h('p', { c: 'note', t: P.disclaimer })),
          json(P)];
      },
      reserves: function () {
        if (!rep) return [h('div', { c: 'warn bad', t: R.message || 'Nenhum relatório de reservas publicado. Reservas NÃO estão confirmadas.' }), json(R)];
        var c = rep.coverage, a = rep.assets;
        var bars = function (label, b, color) { var i = h('i'); i.style.width = Math.max(0, Math.min(100, (b || 0) / 100)) + '%'; i.style.background = color; return h('div', {}, h('div', { c: 'k', t: label + ' — ' + pct(b) }), h('div', { c: 'bar' }, i)); };
        var rows = a.items.map(function (i) { return h('tr', {}, h('td', { t: i.label }), h('td', {}, tag(i.evidenceClass, i.evidenceClass === 'onchain_verified' || i.evidenceClass === 'bank_confirmed' ? 'ok' : 'wa')), h('td', { t: money(i.valueUsd) }), h('td', { t: i.valuationBasis }), h('td', { t: i.classNote || '' })); });
        return [h('div', { c: 'grid' }, stat('Nível de prova', rep.proofLevel), stat('Ativos confirmados', money(a.verifiedTotalUsd)), (c.basis === 'issued_minus_proven_vault_stock' ? stat('Passivo (tokens fora do cofre)', money(rep.liabilities.totalOutstandingUsd)) : stat('Passivo (todos os emitidos)', money(rep.liabilities.totalIssuedUsd))), stat('Relatório', R.status)),
          h('div', { c: 'card' }, h('h3', { t: 'Cobertura' }), bars(c.basis === 'issued_minus_proven_vault_stock' ? 'Confirmada (on-chain + banco confirmado), sobre os tokens fora do cofre provado' : 'Confirmada (on-chain + banco confirmado), sobre todos os tokens emitidos', c.confirmedBps, 'var(--ok)'), c.basis === 'issued_minus_proven_vault_stock' ? bars('Confirmada, sobre todos os tokens emitidos (inclui o estoque ainda não vendido do cofre)', c.confirmedVsIssuedBps, '#8A94AD') : null, bars('Confirmada + informada (NÃO confirmada, só informativo)', c.confirmedPlusReportedBps, '#8A94AD'), h('p', { c: 'note', t: c.note })),
          (rep.warnings || []).length ? h('div', { c: 'warn bad' }, h('ul', {}, rep.warnings.map(function (w) { return h('li', { t: w.message || w.code }); }))) : null,
          h('div', { c: 'card' }, h('h3', { t: 'Itens (classe de evidência derivada pelo sistema)' }), table(['Item', 'Evidência', 'Valor', 'Base de valoração', 'Observação'], rows)), json(R)];
      },
      liquidity: function () {
        var rd = L.redemption || {}, pools = (L.tradingLiquidity && L.tradingLiquidity.pools) || [];
        var V = L.vaultLiquidity;
        // Cofre: venda e recompra a preço fixo. Tudo lido da rede ou do contrato; campo sem dado fica como "não calculado".
        var vault = V ? h('div', { c: 'card' }, h('h3', { t: 'Cofre do emissor (venda e recompra a preço fixo)' }),
          V.paused ? h('div', { c: 'warn bad', t: 'O cofre está pausado: não vende nem recompra agora.' }) : null,
          kv({ 'Preço de venda do cofre': money(V.buy.pricePerTokenUsd) + '  (' + V.buy.pricePerTokenInQuote + ' no ativo de reserva)',
            'Recompra pelo cofre': V.sellBack ? money(V.sellBack.netPerTokenUsd) + ' por token, já descontada a taxa de ' + pct(V.sellBack.feeBps) : 'não calculado para esta fase do cofre',
            'Reserva no cofre': money(V.reserve.usd) + '  (' + V.reserve.amount + ' do ativo de reserva)',
            'Tokens que a reserva recompra hoje': V.reserve.buybackCapacityTokens == null ? 'não calculado' : V.reserve.buybackCapacityTokens,
            'Estoque ainda não vendido': V.stock.amount,
            'Endereço do cofre': h('code', { t: V.address }), 'Conta de reserva': h('code', { t: V.reserve.account }), 'Ativo de reserva (mint)': h('code', { t: V.quoteAsset.mint }),
            'Saldos lidos em': V.balances.readAt + (V.stale ? '  (leitura antiga)' : ''), 'Preço e taxa': 'contrato do cofre, via ' + V.policy.source + ' · ' + V.policy.asOf }),
          h('p', { c: 'note', t: V.note })) : null;
        return [vault, h('div', { c: 'card' }, h('h3', { t: 'Fundos disponíveis para resgate' }), kv({ 'Disponível (verificado, não bloqueado)': rd.fundsAvailableForRedemptionUsd == null ? 'não confirmado' : money(rd.fundsAvailableForRedemptionUsd), Fonte: rd.fundsSource ? 'relatório ' + rd.fundsSource.reportId + ' · prova ' + rd.fundsSource.proofLevel : 'sem relatório de reservas publicado', 'Condições de resgate': rd.terms ? 'publicadas' : 'não publicadas' })),
          h('div', { c: 'card' }, h('h3', { t: 'Liquidez de negociação' }), pools.length ? json(pools) : h('p', { c: 'note', t: 'Nenhum pool registrado — não há dados de liquidez de negociação.' })),
          h('div', { c: 'card' }, h('h3', { t: 'Limitações declaradas (não existe veredito "suficiente")' }), h('ul', {}, (L.limitations || []).map(function (x) { return h('li', { t: x.code + (x.message ? ': ' + x.message : '') }); })), h('p', { c: 'note', t: L.notice })), json(L)];
      },
      check: function () {
        var out = h('div'), addr = h('input', { type: 'text', placeholder: 'Endereço do token suspeito', 'aria-label': 'Endereço' }), sy = h('input', { type: 'text', placeholder: 'Símbolo (opcional)', 'aria-label': 'Símbolo' }), nm = h('input', { type: 'text', placeholder: 'Nome (opcional)', 'aria-label': 'Nome' });
        return [h('div', { c: 'card' }, h('h3', { t: 'Anti-falsificação — outro endereço está imitando este token?' }), h('p', { c: 'note', t: 'Consulta real a POST /api/v1/tokens/check: compara endereço, nome e símbolo (inclusive caracteres confundíveis, como 0 no lugar de O) com os registros oficiais.' }),
          h('div', { c: 'try' }, addr, sy, nm, h('button', { t: 'Verificar', onclick: function () { check(out, { network: T.network, address: addr.value.trim(), symbol: sy.value.trim() || undefined, name: nm.value.trim() || undefined }); } })), out)];
      },
      history: function () {
        var rows = ((D.H.changes && D.H.changes.data) || []).map(function (c) { return h('tr', {}, h('td', { t: c.ts }), h('td', { t: c.action }), h('td', { t: (c.changedFields || []).length > 6 ? c.changedFields.length + ' campos' : (c.changedFields || []).join(', ') }), h('td', { t: c.note || '' })); });
        return [h('div', { c: 'card' }, h('h3', { t: 'Histórico de alterações (trilha por entidade)' }), table(['Quando', 'Ação', 'Campos', 'Observação'], rows)), json(D.H)];
      }
    };
    clear(app);
    var nav = h('nav'); Object.keys(names).forEach(function (k) { nav.appendChild(h('button', { c: k === tab ? 'on' : '', t: names[k], onclick: function () { draw(D, k); window.scrollTo(0, 0); } })); });
    var main = h('main'); views[tab]().forEach(function (n) { if (n) main.appendChild(n); });
    var right = h('div', { c: 'row' }, h('div', {}, h('h1', { t: T.name + ' (' + T.symbol + ')' }), h('div', { c: 'sub mono', t: T.network + ' · ' + T.address })), st(T.status));
    app.appendChild(shell(right)); app.appendChild(nav); app.appendChild(main);
    document.title = T.symbol + ' · Kiryat Identity & Trust';
  }

  var m = /^\/t\/([^/]+)\/([^/]+)\/?$/.exec(location.pathname);
  if (m) token(decodeURIComponent(m[1]), decodeURIComponent(m[2])); else list();
})();
