/* Kiryat — regras de alerta de mercado (espelho de src/market/alerts.ts; equivalência verificada por teste).
   Depende de pf-math.js (decimais exatos). Sem rede, sem DOM. */
(function (root) {
  'use strict';
  var D = root.KiryatPF;
  var NOTE = 'Alerta calculado a partir de leituras periódicas de preços de fontes públicas; pode atrasar e não indica oportunidade de negociação nem liquidez disponível.';
  var KINDS = { change: 1, threshold: 1, divergence: 1, anomaly: 1 };
  function validateRule(r) {
    var x = r;
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^[\w-]{1,64}$/.test(x.id) || !KINDS[x.kind] || typeof x.pair !== 'string' || !/^[A-Z0-9]{2,12}\/[A-Z0-9]{2,12}$/.test(x.pair)) throw new Error('invalid market alert rule');
    if (x.source !== undefined && !/^[a-z0-9*-]{1,30}$/.test(x.source)) throw new Error('invalid source');
    if ((x.kind === 'change' || x.kind === 'divergence') && !(typeof x.pct === 'number' && x.pct > 0 && x.pct <= 1000)) throw new Error('rule needs pct');
    if (x.windowSec !== undefined && !(Number.isInteger(x.windowSec) && x.windowSec >= 30 && x.windowSec <= 7 * 86400)) throw new Error('invalid window');
    if (x.kind === 'threshold' && (!x.price || !D.isDec(x.price) || (x.op !== 'above' && x.op !== 'below'))) throw new Error('threshold rule needs op and price');
    if (x.direction !== undefined && ['up', 'down', 'any'].indexOf(x.direction) < 0) throw new Error('invalid direction');
    return x;
  }
  function evaluate(i) {
    var out = [];
    var at = new Date(i.now).toISOString();
    i.rules.forEach(function (r) {
      if (r.enabled === false) return;
      var src = r.source === undefined ? '*' : r.source;
      var base = { ruleId: r.id, ruleName: r.name === undefined ? null : r.name, kind: r.kind, pair: r.pair, source: src, at: at, note: NOTE };
      var ss = i.samples.filter(function (s) { return s.pair === r.pair && s.source === src; }).sort(function (a, b) { return a.t - b.t; });
      var L = ss[ss.length - 1];
      var who = src === '*' ? 'referência' : src;
      if (r.kind === 'change' && L && r.pct) {
        var win = (r.windowSec || 3600) * 1000;
        var B = ss.find(function (s) { return s.t >= L.t - win; });
        if (!B || B === L || L.t - B.t < win / 2) return;
        var ch = D.pct(D.sub(D.parse(L.price), D.parse(B.price)), D.parse(B.price));
        var dir = r.direction || 'any';
        if (ch === null || Math.abs(ch) < r.pct || (dir === 'up' && ch < 0) || (dir === 'down' && ch > 0)) return;
        out.push(Object.assign({}, base, { id: r.id + '|' + (ch > 0 ? 'up' : 'down') + '|' + Math.floor(L.t / win), severity: 'attention', message: r.pair + ' (' + who + ') ' + (ch > 0 ? 'subiu' : 'caiu') + ' ' + Math.abs(ch).toFixed(2) + '% em ' + Math.round((L.t - B.t) / 60000) + ' min (' + B.price + ' → ' + L.price + ')', evidence: { changePct: ch, from: B.price, to: L.price, windowSec: r.windowSec || 3600 } }));
      } else if (r.kind === 'threshold' && L && r.price && r.op && ss.length >= 2) {
        var P = ss[ss.length - 2], th = D.parse(r.price);
        var hit = r.op === 'above' ? D.cmp(D.parse(P.price), th) <= 0 && D.cmp(D.parse(L.price), th) > 0 : D.cmp(D.parse(P.price), th) >= 0 && D.cmp(D.parse(L.price), th) < 0;
        if (hit) out.push(Object.assign({}, base, { id: r.id + '|' + r.op + '|' + L.t, severity: 'attention', message: r.pair + ' (' + who + ') cruzou ' + (r.op === 'above' ? 'acima' : 'abaixo') + ' de ' + r.price + ': agora ' + L.price, evidence: { price: L.price, previous: P.price, threshold: r.price } }));
      } else if (r.kind === 'divergence' && r.pct) {
        var v = (i.validations || []).find(function (x) { return x.pair === r.pair; });
        if (v && v.spreadAcrossPct !== null && v.spreadAcrossPct >= r.pct) out.push(Object.assign({}, base, { id: r.id + '|' + Math.floor(i.now / 300000), source: '*', severity: 'attention', message: r.pair + ': fontes divergem ' + v.spreadAcrossPct.toFixed(2) + '% entre si (limite ' + r.pct + '%)', evidence: { spreadAcrossPct: v.spreadAcrossPct, status: v.status } }));
      } else if (r.kind === 'anomaly') {
        var v2 = (i.validations || []).find(function (x) { return x.pair === r.pair; });
        ((v2 && v2.checks) || []).forEach(function (c) {
          if (c.severity !== 'info' && (src === '*' || c.source === src)) out.push(Object.assign({}, base, { id: r.id + '|' + c.source + '|' + c.flag + '|' + Math.floor(i.now / 300000), source: c.source, severity: c.severity === 'critical' ? 'attention' : 'info', message: r.pair + ' · ' + c.source + ': ' + c.detail, evidence: { flag: c.flag, severity: c.severity } }));
        });
      }
    });
    return out;
  }
  root.KiryatMK = { validateRule: validateRule, evaluate: evaluate, NOTE: NOTE };
})(typeof window !== 'undefined' ? window : globalThis);
