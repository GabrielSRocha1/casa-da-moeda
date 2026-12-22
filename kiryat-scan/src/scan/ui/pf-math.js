/* Kiryat — matemática do portfólio no navegador. Espelha src/util/decimal.ts, src/portfolio/{secrets,diff,alerts}.ts
   (a equivalência é verificada em tests/portfolio-ui.test.ts). Sem ponto flutuante nos valores: BigInt escalado. */
(function (root) {
  'use strict';
  var RE = /^-?\d{1,40}(\.\d{1,40})?$/;
  var ZERO = { n: 0n, s: 0 };
  function isDec(x) { return typeof x === 'string' && RE.test(x); }
  function parse(x) {
    if (!RE.test(x)) throw new Error('invalid decimal');
    var neg = x.charAt(0) === '-'; var p = (neg ? x.slice(1) : x).split('.'); var f = p[1] || '';
    var n = BigInt(p[0] + f); return { n: neg ? -n : n, s: f.length };
  }
  function up(a, s) { return a.n * (10n ** BigInt(s - a.s)); }
  function add(a, b) { var s = Math.max(a.s, b.s); return { n: up(a, s) + up(b, s), s: s }; }
  function sub(a, b) { var s = Math.max(a.s, b.s); return { n: up(a, s) - up(b, s), s: s }; }
  function mul(a, b) { return { n: a.n * b.n, s: a.s + b.s }; }
  function cmp(a, b) { var s = Math.max(a.s, b.s); var x = up(a, s), y = up(b, s); return x < y ? -1 : x > y ? 1 : 0; }
  function fmt(a, dp) {
    var n = a.n, s = a.s;
    if (s > dp) { var div = 10n ** BigInt(s - dp); var neg0 = n < 0n; var abs = neg0 ? -n : n; var r = (abs + div / 2n) / div; n = neg0 ? -r : r; s = dp; }
    else if (s < dp) { n *= 10n ** BigInt(dp - s); s = dp; }
    var neg = n < 0n; var t = (neg ? -n : n).toString().padStart(s + 1, '0');
    var body = s === 0 ? t : t.slice(0, t.length - s) + '.' + t.slice(t.length - s);
    return neg && /[1-9]/.test(body) ? '-' + body : body;
  }
  function pct(a, b) {
    var s = Math.max(a.s, b.s); var x = up(a, s), y = up(b, s);
    if (y === 0n) return null;
    var num = x * 10000n; var neg = (num < 0n) !== (y < 0n);
    var q = (num < 0n ? -num : num) / (y < 0n ? -y : y);
    return (neg ? -Number(q) : Number(q)) / 100;
  }
  function sum(xs) { return xs.reduce(add, ZERO); }

  var B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
  function looksLikeSecret(text) {
    var t = String(text).trim();
    if (/\s/.test(t)) {
      var w = t.split(/\s+/);
      if ([12, 15, 18, 21, 24].indexOf(w.length) >= 0 && w.every(function (x) { return /^[a-z]{3,8}$/.test(x); })) return true;
      if (w.length >= 11 && w.every(function (x) { return /^[a-zA-Z]{2,12}$/.test(x); })) return true;
      return false;
    }
    if (/^[0-9a-fA-F]{64}$/.test(t)) return true;
    if ((t.length === 51 || t.length === 52) && /^[5KLc9]/.test(t) && B58.test(t)) return true;
    if (/^(xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]{100,120}$/.test(t)) return true;
    return false;
  }

  function toLite(s) {
    var holdings = [];
    s.entries.forEach(function (e) { e.holdings.forEach(function (h) { holdings.push({ key: h.key, assetKey: h.assetKey, network: h.network, address: h.address, symbol: h.symbol, qty: h.amount.value, priceUsd: h.priceUsd }); }); });
    var complete = s.coverage.entriesFailed === 0 && s.coverage.unpriced.length === 0 && s.totals.value !== null && s.entries.every(function (e) { return e.tokens.origin === 'onchain'; });
    var ok = s.entries.filter(function (e) { return e.wallet.origin === 'onchain' && e.tokens.origin === 'onchain'; }).map(function (e) { return e.key; });
    return { t: Date.parse(s.generatedAt), holdings: holdings, totalUsd: s.totals.value ? s.totals.value.usd : null, complete: complete, ok: ok };
  }
  function val(h) { return h && h.priceUsd !== null ? mul(parse(h.qty), parse(h.priceUsd)) : null; }
  function variation(a, b) {
    var notes = [];
    var ma = new Map(a.holdings.map(function (h) { return [h.key, h]; }));
    var mb = new Map(b.holdings.map(function (h) { return [h.key, h]; }));
    var priceFx = ZERO, balFx = ZERO, un = ZERO, ta = ZERO, tb = ZERO;
    var keys = new Set(Array.from(ma.keys()).concat(Array.from(mb.keys())));
    keys.forEach(function (k) {
      var x = ma.get(k), y = mb.get(k); var va = val(x), vb = val(y);
      if (va) ta = add(ta, va); if (vb) tb = add(tb, vb);
      var qa = x ? parse(x.qty) : ZERO, qb = y ? parse(y.qty) : ZERO;
      var d = sub(vb || ZERO, va || ZERO);
      if (va && vb) { var pa = parse(x.priceUsd), pb = parse(y.priceUsd); priceFx = add(priceFx, mul(qb, sub(pb, pa))); balFx = add(balFx, mul(sub(qb, qa), pa)); }
      else if (vb && qa.n === 0n) balFx = add(balFx, d);
      else if (va && qb.n === 0n) balFx = add(balFx, d);
      else if (va || vb) un = add(un, d);
    });
    function addrs(s) { return new Set(s.holdings.map(function (h) { return h.network + '|' + h.address; })); }
    var A = addrs(a), B = addrs(b);
    var setChanged = Array.from(A).some(function (x) { return !B.has(x); }) || Array.from(B).some(function (x) { return !A.has(x); });
    if (setChanged) notes.push('O conjunto de endereços mudou entre as leituras: a variação inclui entrada/saída de endereços, não só mercado.');
    if (!a.complete || !b.complete) notes.push('Alguma leitura estava incompleta (endereço com falha, ativo sem preço ou tokens parciais): o total pode não refletir o patrimônio inteiro.');
    if (un.n !== 0n) notes.push('Parte da variação não pôde ser atribuída (posições que passaram a ter ou perderam preço).');
    var abs = sub(tb, ta);
    return { from: a.t, to: b.t, totalFromUsd: a.totalUsd, totalToUsd: b.totalUsd, absoluteUsd: fmt(abs, 2), pct: pct(abs, ta), priceEffectUsd: fmt(priceFx, 2), balanceEffectUsd: fmt(balFx, 2), unattributedUsd: fmt(un, 2), comparable: !setChanged && a.complete && b.complete && un.n === 0n, notes: notes };
  }
  function comparable(prev, curr) {
    if (!prev.ok || !curr.ok) return [prev, curr];
    var both = new Set(prev.ok.filter(function (k) { return curr.ok.indexOf(k) >= 0; }));
    function f(x) { return Object.assign({}, x, { holdings: x.holdings.filter(function (h) { return both.has(h.network + '|' + h.address); }) }); }
    return [f(prev), f(curr)];
  }
  function series(list) { return list.filter(function (s) { return s.complete && s.totalUsd !== null; }).sort(function (x, y) { return x.t - y.t; }).map(function (s) { return { t: s.t, totalUsd: s.totalUsd }; }); }

  var ALERT_NOTE = 'Alerta gerado a partir de leituras pontuais via RPC; pode chegar com atraso e não substitui monitoramento em tempo real. Movimentações recebidas de terceiros desconhecidos (ex.: tokens não solicitados) podem ser golpes: não interaja com contratos que você não reconhece.';
  var KINDS = ['movement', 'balance', 'new-asset', 'value-change'];
  function validateRule(x) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^[\w-]{1,64}$/.test(x.id) || KINDS.indexOf(x.kind) < 0) throw new Error('invalid alert rule');
    if (x.threshold !== undefined && !isDec(x.threshold)) throw new Error('invalid threshold');
    if (x.kind === 'balance' && (!x.threshold || (x.op !== 'below' && x.op !== 'above') || !x.asset)) throw new Error('balance rule needs asset, op and threshold');
    if (x.kind === 'value-change' && !(typeof x.pct === 'number' && x.pct > 0 && x.pct <= 1000)) throw new Error('value-change rule needs pct');
    if (x.direction !== undefined && ['in', 'out', 'any'].indexOf(x.direction) < 0) throw new Error('invalid direction');
    return x;
  }
  function scope(r, n, a) { return (!r.network || r.network === n) && (!r.address || r.address === a); }
  function qtyOf(s, n, a, asset) { var t = ZERO; s.holdings.forEach(function (h) { if (h.network === n && h.address === a && h.assetKey === asset) t = add(t, parse(h.qty)); }); return fmt(t, t.s); }
  function evaluate(i) {
    var out = []; var cp = i.prev ? comparable(i.prev, i.curr) : [null, i.curr]; var prevC = cp[0], currC = cp[1]; var at = new Date(i.curr.t).toISOString();
    function label(n, a) { var l = i.labels && i.labels[n + '|' + a]; return l == null ? null : l; }
    i.rules.forEach(function (r) {
      if (r.enabled === false) return;
      var base = { ruleId: r.id, ruleName: r.name == null ? null : r.name, kind: r.kind, at: at, note: ALERT_NOTE };
      if (r.kind === 'movement') {
        i.movements.forEach(function (m) {
          if (!scope(r, m.network, m.address)) return;
          var dir = r.direction || 'any';
          if (dir !== 'any' && m.direction !== dir && m.direction !== 'self') return;
          if (r.asset && r.asset !== m.network + '|' + (m.assetId == null ? 'native' : m.assetId)) return;
          if (r.threshold && isDec(m.amount) && cmp(parse(m.amount), parse(r.threshold)) < 0) return;
          out.push(Object.assign({}, base, { id: r.id + '|' + m.network + '|' + m.address + '|' + m.txHash + '|' + m.index, network: m.network, address: m.address, label: label(m.network, m.address), severity: m.direction === 'out' ? 'attention' : 'info', message: (m.direction === 'in' ? 'Entrada' : m.direction === 'out' ? 'Saída' : 'Movimento interno') + ' de ' + m.amount + ' ' + (m.symbol || 'token sem símbolo') + (m.counterparty && m.direction !== 'self' ? ' ' + (m.direction === 'in' ? 'de' : 'para') + ' ' + m.counterparty : ''), evidence: { txHash: m.txHash, block: m.block, time: m.time, amount: m.amount, asset: m.assetId == null ? 'native' : m.assetId } }));
        });
      } else if (r.kind === 'balance' && prevC && r.asset && r.threshold) {
        var keys = new Set(currC.holdings.concat(prevC.holdings).filter(function (h) { return scope(r, h.network, h.address) && h.assetKey === r.asset; }).map(function (h) { return h.network + '|' + h.address; }));
        keys.forEach(function (k) {
          var p = k.split('|'); var n = p[0], a = p[1];
          var q0 = qtyOf(prevC, n, a, r.asset), q1 = qtyOf(currC, n, a, r.asset); var th = parse(r.threshold);
          function hit(q) { return r.op === 'below' ? cmp(parse(q), th) < 0 : cmp(parse(q), th) > 0; }
          if (!hit(q0) && hit(q1)) out.push(Object.assign({}, base, { id: r.id + '|' + n + '|' + a + '|' + r.op + '|' + currC.t, network: n, address: a, label: label(n, a), severity: 'attention', message: 'Saldo ' + (r.op === 'below' ? 'abaixo' : 'acima') + ' de ' + r.threshold + ': agora ' + q1 + ' (antes ' + q0 + ')', evidence: { before: q0, after: q1, threshold: r.threshold, asset: r.asset } }));
        });
      } else if (r.kind === 'new-asset' && prevC) {
        var before = new Set(prevC.holdings.filter(function (h) { return cmp(parse(h.qty), ZERO) > 0; }).map(function (h) { return h.key; }));
        currC.holdings.forEach(function (h) {
          if (!scope(r, h.network, h.address) || before.has(h.key) || cmp(parse(h.qty), ZERO) <= 0) return;
          out.push(Object.assign({}, base, { id: r.id + '|' + h.key, network: h.network, address: h.address, label: label(h.network, h.address), severity: 'attention', message: 'Novo ativo no endereço: ' + (h.symbol || 'token sem símbolo') + ' (' + h.qty + ')', evidence: { asset: h.assetKey, qty: h.qty } }));
        });
      } else if (r.kind === 'value-change' && prevC && r.pct) {
        var v = variation(prevC, currC);
        if (v.comparable && v.pct !== null && Math.abs(v.pct) >= r.pct) out.push(Object.assign({}, base, { id: r.id + '|' + currC.t, network: r.network || '*', address: r.address || '*', label: null, severity: 'attention', message: 'Patrimônio estimado variou ' + v.pct.toFixed(2) + '% (' + v.absoluteUsd + ' USD): preço ' + v.priceEffectUsd + ', saldo ' + v.balanceEffectUsd, evidence: { pct: v.pct, absoluteUsd: v.absoluteUsd, priceEffectUsd: v.priceEffectUsd, balanceEffectUsd: v.balanceEffectUsd } }));
      }
    });
    return out;
  }
  root.KiryatPF = { isDec: isDec, parse: parse, add: add, sub: sub, mul: mul, cmp: cmp, fmt: fmt, pct: pct, sum: sum, ZERO: ZERO, looksLikeSecret: looksLikeSecret, toLite: toLite, comparable: comparable, variation: variation, series: series, evaluate: evaluate, validateRule: validateRule, ALERT_NOTE: ALERT_NOTE };
})(typeof window !== 'undefined' ? window : globalThis);
