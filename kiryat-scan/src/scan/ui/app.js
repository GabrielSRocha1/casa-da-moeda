(() => {
'use strict';
/* Kiryat Scan — interface. Todo dado externo entra via textContent/atributos controlados (nunca HTML montado a partir de texto). */
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } } };
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(3)) { if (c == null || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return e;
}
const enc = encodeURIComponent;
const T = (x) => (window.KIRYAT_TR ? window.KIRYAT_TR(x) : x);
function toast(m) { const t = $('#toast'); t.textContent = m; t.className = 'show'; clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 2600); }

// ───────── API ─────────
const cache = new Map();
let nets = null;
async function api(path, params, sig) {
  const u = new URL('/api/v1' + path, location.origin);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  const key = u.pathname + u.search;
  const c = cache.get(key);
  if (c && Date.now() - c.t < 4000) return c.v;
  const r = await fetch(u, { signal: sig, headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((j && j.error && j.error.message) || 'HTTP ' + r.status); e.code = j && j.error && j.error.code; e.status = r.status; e.retriable = !!(j && j.error && j.error.retriable); throw e; }
  cache.set(key, { t: Date.now(), v: j.data });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return j.data;
}
async function networks(sig) { if (!nets) nets = (await api('/networks', {}, sig)).networks; return nets; }
const netOf = (id) => (nets || []).find((n) => n.networkId === id);

// ───────── formatação ─────────
const NA = (why) => h('span', { class: 'na', title: why || 'Informação não disponível' }, '— não disponível');
const SECTION = { ok: ['Disponível', 'ok'], partial: ['Parcial', 'warn'], unverified: ['Não verificado', 'warn'], unsupported: ['Não suportado', 'na'], unavailable: ['Indisponível', 'na'], error: ['Erro', 'bad'] };
const badge = (state) => { const [t, c] = SECTION[state] || [state, 'na']; return h('span', { class: 'pill ' + c }, t); };
const FIN = { finalized: ['Finalizada', 'ok'], confirmed: ['Confirmada', 'ok'], unconfirmed: ['Não confirmada', 'warn'], pending: ['Pendente', 'warn'], unknown: ['Desconhecida', 'na'] };
const finBadge = (f) => { const [t, c] = FIN[f] || [f || '—', 'na']; return h('span', { class: 'pill ' + c }, t); };
const TXST = { success: ['Sucesso', 'ok'], failed: ['Falhou', 'bad'], pending: ['Pendente', 'warn'], unknown: ['Desconhecido', 'na'] };
const stBadge = (s) => { const [t, c] = TXST[s] || [s || '—', 'na']; return h('span', { class: 'pill ' + c }, t); };
function short(s, a = 8, b = 6) { s = String(s); return s.length > a + b + 3 ? s.slice(0, a) + '…' + s.slice(-b) : s; }
function copyBtn(text) { return h('button', { class: 'ghost sm copy', title: 'Copiar', 'aria-label': 'Copiar', onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(text); toast('Copiado'); b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 1400); } catch { toast('Não foi possível copiar'); } } }, h('span', { class: 'ic-copy', 'aria-hidden': 'true' })); }
function mono(s, link) { return h('span', {}, link ? h('a', { class: 'mono', href: link, title: s }, s) : h('span', { class: 'mono' }, s), copyBtn(s)); }
function when(ts) {
  if (!ts) return NA('A rede não informou o horário');
  const d = new Date(ts); const s = Math.round((Date.now() - d.getTime()) / 1000);
  const rel = s < 0 ? 'no futuro' : s < 60 ? 'há ' + s + ' s' : s < 3600 ? 'há ' + Math.floor(s / 60) + ' min' : s < 86400 ? 'há ' + Math.floor(s / 3600) + ' h' : 'há ' + Math.floor(s / 86400) + ' d';
  return h('span', { title: d.toISOString() }, d.toLocaleString('pt-BR'), ' ', h('span', { class: 'muted' }, '(' + rel + ')'));
}
function group(v) { const m = /^(-?)(\d+)(\.\d+)?$/.exec(String(v)); return m ? m[1] + m[2].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (m[3] ? ',' + m[3].slice(1) : '') : String(v); }
function amt(a, sym) { if (!a) return NA(); return h('span', { title: a.raw !== null && a.raw !== undefined ? 'bruto: ' + a.raw + (a.decimals !== null ? ' (' + a.decimals + ' casas)' : ' (casas decimais desconhecidas)') : '' }, group(a.value), sym ? ' ' + sym : '', a.decimals === null ? h('span', { class: 'muted' }, ' (unidade mínima)') : null); }
const href = (n, kind, v) => '/n/' + enc(n) + '/' + kind + '/' + enc(v);
const okHref = (x) => (typeof x === 'string' && /^\/n\/[a-z0-9-]+(\/[a-z]+\/[^\s]+)?$/.test(x) ? x : '/');
function addr(n, a) { return a ? mono(a, href(n, 'address', a)) : NA('A rede não informou este endereço'); }
function kv(rows) { const g = h('div', { class: 'kv' }); for (const [k, v] of rows) g.append(h('div', { class: 'k' }, k), h('div', {}, v == null ? NA() : v)); return g; }

function table(cols, rows, empty) {
  if (!rows.length) return h('div', { class: 'empty' }, empty || 'Nenhum item.');
  return h('table', { class: 'stack' }, h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c.l)))), h('tbody', {}, rows.map((r) => h('tr', {}, cols.map((c) => h('td', { 'data-l': c.l }, c.r(r)))))));
}
function notice(sec, retry) {
  const cls = sec.state === 'error' ? 'bad' : sec.state === 'unsupported' || sec.state === 'unavailable' ? 'na' : '';
  return h('div', { class: 'notice ' + cls }, h('strong', {}, (SECTION[sec.state] || [sec.state])[0] + (sec.reason ? ': ' : '')), T(sec.reason) || '',
    sec.requires ? h('small', {}, 'O que habilita: ' + T(sec.requires)) : null,
    sec.retriable && retry ? h('div', {}, h('button', { class: 'sm', onclick: retry }, 'Tentar novamente')) : null);
}
function box(title, sec, render, retry, extra) {
  const hd = h('div', { class: 'hd' }, h('h2', {}, title), badge(sec.state), sec.source ? h('span', { class: 'src', title: 'Origem do dado' }, sec.source) : null, h('span', { class: 'sp' }), extra || null);
  const card = h('section', { class: 'card' }, hd);
  if (sec.warnings && sec.warnings.length) card.append(h('ul', { class: 'warns' }, sec.warnings.map((w) => h('li', {}, T(w)))));
  if (sec.data == null) card.append(notice(sec, retry)); else card.append(render(sec.data));
  return card;
}
function skeleton() { return h('div', { 'aria-busy': 'true', 'aria-label': 'Carregando' }, h('div', { class: 'sk h1' }), h('div', { class: 'sk blk' }), h('div', { class: 'sk' }), h('div', { class: 'sk w70' }), h('div', { class: 'sk' })); }
function pager(next, key) {
  if (!next) return null;
  const u = new URL(location.href); u.searchParams.set(key, next);
  return h('div', { class: 'pager' }, h('a', { href: u.pathname + u.search }, 'Próxima página →'));
}
function setParam(obj) { const u = new URL(location.href); for (const [k, v] of Object.entries(obj)) { if (v === '' || v == null) u.searchParams.delete(k); else u.searchParams.set(k, v); } return u.pathname + u.search; }
function tabs(list, active) { return h('nav', { class: 'tabs', 'aria-label': 'Seções' }, list.map(([id, l]) => h('a', { class: id === active ? 'on' : '', href: setParam({ tab: id === list[0][0] ? '' : id, c: '', hc: '' }) }, l))); }
function jsonBox(label, v) { let t; try { t = JSON.stringify(v, null, 2); } catch { t = String(v); } if (t.length > 20000) t = t.slice(0, 20000) + '\n… (truncado)'; return h('details', {}, h('summary', {}, label), h('pre', {}, t)); }

// ───────── histórico de consultas (somente neste navegador) ─────────
function remember(kind, network, value) {
  const list = LS.get('kiryat-scan-history', []).filter((x) => !(x.kind === kind && x.network === network && x.value === value));
  list.unshift({ kind, network, value, t: Date.now() });
  LS.set('kiryat-scan-history', list.slice(0, 60));
}

// ───────── chrome ─────────
function chrome(seg) {
  const top = $('#top');
  const cur = LS.get('kiryat-scan-net', '');
  const navItems = [['/', 'Início'], ['/networks', 'Redes'], ['/portfolio', 'Portfólio'], ['/market', 'Mercado'], ['/identified', 'Identificados'], ['/wallet', 'Carteira'], ['/compare', 'Comparar'], ['/status', 'Status'], ['/history', 'Histórico']];
  const isOn = (p) => (p === '/' ? seg.length === 0 || seg[0] === 'n' : '/' + seg[0] === p);
  top.replaceChildren(h('div', { class: 'in' },
    h('a', { class: 'brand', href: '/', 'aria-label': 'Kiryat Scan — início' }, h('img', { src: '/logo.svg', alt: '', width: 32, height: 32 }), h('span', {}, 'Kiryat ', h('b', {}, 'Scan'))),
    h('nav', { class: 'nav', 'aria-label': 'Principal' }, navItems.map(([p, l]) => h('a', { href: p, class: isOn(p) ? 'on' : '' }, l)), h('a', { href: '/docs' }, 'API')),
    h('span', { class: 'sp' }),
    seg.length === 0 || seg[0] === 'search' ? null : headSearch(),
    h('button', { class: 'ghost icbtn', title: 'Tema claro/escuro', 'aria-label': 'Alternar tema claro/escuro', onclick: () => { const r = document.documentElement; const next = (r.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) === 'dark' ? 'light' : 'dark'; r.dataset.theme = next; LS.set('kiryat-scan-theme', next); } }, h('span', { class: 'ic-theme', 'aria-hidden': 'true' }))));
  void cur;
  $('#foot').replaceChildren(h('span', {}, 'Kiryat Scan · dados somente leitura · cada seção informa origem e disponibilidade · '), h('a', { href: '/docs' }, 'API pública'));
}
function headSearch() {
  const inp = h('input', { type: 'search', name: 'q', placeholder: 'Buscar endereço, hash, bloco…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Busca rápida', maxlength: 256 });
  return h('form', { class: 'hsearch', role: 'search', onsubmit: (e) => { e.preventDefault(); const v = inp.value.trim(); if (v) go('/search?q=' + enc(v)); } }, inp, h('span', { class: 'kbd', title: 'Atalho: tecla /', 'aria-hidden': 'true' }, '/'));
}
/* Palpite local do formato digitado — só uma dica; quem decide o que existe é a busca no servidor. */
function guessKind(v) {
  if (!v) return '';
  if (/^\d{1,30}$/.test(v)) return 'número de bloco';
  if (/^0x[0-9a-fA-F]{64}$/.test(v)) return 'hash de transação ou de bloco (ou endereço Sui/Aptos)';
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) return 'endereço ou contrato EVM';
  if (/^[0-9a-fA-F]{64}$/.test(v)) return 'hash de transação ou de bloco';
  if (/^(bc1[a-z0-9]{20,80}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(v)) return 'endereço Bitcoin';
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v)) return 'endereço TRON';
  if (/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(v)) return 'endereço XRP Ledger';
  if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(v)) return 'assinatura de transação Solana';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return 'endereço ou token Solana';
  if (v.length <= 12) return 'símbolo de token ou nome de rede';
  return 'formato não reconhecido — a busca tentará mesmo assim';
}
function searchBox(compact, q, net) {
  const sel = h('select', { name: 'network', 'aria-label': 'Rede' }, (nets || []).filter((n) => n.configured).length > 1 ? h('option', { value: '' }, 'Todas as redes') : null, (nets || []).filter((n) => n.configured).map((n) => h('option', { value: n.networkId, selected: n.networkId === net }, n.name)));
  const inp = h('input', { type: 'search', name: 'q', value: q || '', placeholder: 'Endereço, hash de transação, bloco, token ou contrato', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Busca universal', maxlength: 256 });
  const guess = h('span', { 'aria-live': 'polite' }, 'Cole um endereço, hash, número de bloco ou símbolo de token.');
  const hint = h('div', { class: 'hint' }, guess, h('span', { class: 'kbd', title: 'Atalho: tecla / foca a busca', 'aria-hidden': 'true' }, '/'));
  inp.addEventListener('input', () => { const k = guessKind(inp.value.trim()); guess.replaceChildren(k ? 'Parece: ' : 'Cole um endereço, hash, número de bloco ou símbolo de token.', k ? h('b', {}, k) : ''); });
  return h('form', { class: 'search' + (compact ? ' compact' : ''), role: 'search', onsubmit: (e) => { e.preventDefault(); const v = inp.value.trim(); if (v) go('/search?q=' + enc(v) + (sel.value ? '&network=' + enc(sel.value) : '')); } }, inp, sel, h('button', { class: 'pri', type: 'submit' }, 'Buscar'), hint);
}

// ───────── páginas ─────────
async function pageHome(sig) {
  await networks(sig);
  const en = nets.filter((n) => n.configured);
  let sel = new URL(location.href).searchParams.get('network') || (location.pathname.startsWith('/n/') ? decodeURIComponent(location.pathname.split('/')[2] || '') : '') || LS.get('kiryat-scan-net', '');
  if (!en.find((n) => n.networkId === sel)) sel = en[0] ? en[0].networkId : '';
  if (sel) LS.set('kiryat-scan-net', sel);
  const out = h('div', {});
  out.append(h('div', { class: 'hero' }, h('h1', {}, 'Explore a blockchain com ', h('em', {}, 'transparência')), h('p', {}, 'Pesquise endereços, transações, blocos, tokens e contratos. Cada informação mostra de onde veio e se está disponível — nada é inventado.'), searchBox(false, '', sel)));
  if (!en.length) { out.append(h('div', { class: 'card empty' }, 'Nenhuma rede está habilitada nesta instância. O operador precisa configurar endpoints (veja a documentação).')); return out; }
  out.append(h('div', { class: 'chips', role: 'list', 'aria-label': 'Redes disponíveis' }, nets.map((n) => h('a', { role: 'listitem', class: 'chip' + (n.networkId === sel ? ' on' : '') + (n.configured ? '' : ' off'), href: n.configured ? '/n/' + enc(n.networkId) : '/networks', title: n.configured ? n.name : 'Rede não habilitada nesta instância' }, n.name, n.verification === 'fixture' ? h('span', { class: 'pill warn', title: 'Adaptador testado apenas com respostas simuladas' }, 'simulado') : null))));
  const d = await api('/home', { network: sel }, sig);
  const act = d.activity;
  out.append(h('section', { class: 'card', style: false }, h('div', { class: 'hd' }, h('h2', {}, 'Indicadores de atividade'), badge(act.state), act.source ? h('span', { class: 'src' }, act.source) : null, h('span', { class: 'sp' }), h('span', { class: 'live', title: 'Esta página consulta a API novamente a cada 20 segundos' }, 'atualiza a cada 20 s')),
    act.warnings && act.warnings.length ? h('ul', { class: 'warns' }, act.warnings.map((w) => h('li', {}, T(w)))) : null,
    act.data ? h('div', { class: 'grid g4' }, stat('Último bloco', act.data.latestBlock ? group(act.data.latestBlock) : '—'), stat('Tempo médio de bloco', act.data.avgBlockTimeSeconds != null ? act.data.avgBlockTimeSeconds + ' s' : '—'), stat('Transações por bloco', act.data.avgTxPerBlock != null ? String(act.data.avgTxPerBlock) : '—'), stat('TPS estimado', act.data.estimatedTps != null ? String(act.data.estimatedTps) : '—'))
      : notice(act),
    act.data && act.data.fee.length ? h('div', { class: 'muted', style: false }, 'Taxas sugeridas: ', act.data.fee.map((f) => f.label + ' ' + f.value + ' ' + f.unit).join(' · ')) : null));
  const symbol = (netOf(sel) || {}).nativeSymbol;
  out.append(h('div', { class: 'grid g2', style: false },
    box('Últimos blocos', d.blocks, (rows) => table([
      { l: 'Bloco', r: (b) => (b.number ? h('a', { href: href(sel, 'block', b.number) }, group(b.number)) : NA()) },
      { l: 'Hash', r: (b) => (b.hash ? h('span', { class: 'mono', title: b.hash }, short(b.hash)) : NA()) },
      { l: 'Tempo', r: (b) => when(b.time) },
      { l: 'Txs', r: (b) => (b.txCount == null ? NA() : String(b.txCount)) },
      { l: 'Finalidade', r: (b) => finBadge(b.finality) }], rows)),
    box('Últimas transações', d.transactions, (rows) => table([
      { l: 'Hash', r: (t) => h('a', { class: 'mono', href: href(sel, 'tx', t.hash), title: t.hash }, short(t.hash)) },
      { l: 'Status', r: (t) => stBadge(t.status) },
      { l: 'Bloco', r: (t) => (t.block ? h('a', { href: href(sel, 'block', t.block) }, group(t.block)) : NA()) },
      { l: 'Taxa', r: (t) => (t.fee == null ? NA() : group(t.fee) + ' ' + (symbol || '')) },
      { l: 'Tempo', r: (t) => when(t.time) }], rows))));
  out.append(servicesCard(d.services, sel));
  return out;
}
const stat = (l, v) => h('div', { class: 'stat' }, h('span', { class: 'v' }, v), h('span', { class: 'l' }, l));
function servicesCard(s, sel) {
  return box('Status dos serviços', s, (x) => h('div', {},
    h('div', { class: 'grid g3' },
      stat('Rede', x.networkStatus === 'ready' ? 'Identidade verificada' : x.networkStatus === 'identity-unchecked' ? 'Identidade não conferida' : x.networkStatus),
      stat('Validação do adaptador', x.verification === 'live' ? 'Nó real' : x.verification === 'fixture' ? 'Somente simulação' : '—'),
      stat('Indexador próprio', x.indexer ? (x.indexer.state === 'blocked' ? 'Bloqueado' : 'Ativo') + (x.indexer.lagHeights != null ? ' · atraso ' + x.indexer.lagHeights : '') : 'Não utilizado')),
    x.indexer && x.indexer.alerts.length ? h('div', { class: 'notice' }, 'Alertas do indexador: ' + x.indexer.alerts.join(', ')) : null,
    h('h3', { class: 'muted' }, 'Dados oferecidos nesta rede'),
    h('div', { class: 'chips', style: false }, Object.entries(x.sections).map(([k, v]) => h('span', { class: 'pill ' + (v === 'supported' ? 'ok' : v === 'partial' ? 'warn' : 'na'), title: v }, k)))));
}

async function pageNetworks(sig) {
  const list = await networks(sig);
  return h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Redes')), h('div', { class: 'grid g3' }, list.map((n) => h('div', { class: 'card' },
    h('div', { class: 'hd' }, h('h2', {}, n.configured ? h('a', { href: '/n/' + enc(n.networkId) }, n.name) : n.name), h('span', { class: 'pill ' + (n.configured ? 'ok' : 'na') }, n.configured ? 'habilitada' : 'não habilitada')),
    kv([['Família', n.family], ['Ambiente', n.environment], ['Ativo nativo', n.nativeSymbol], ['Finalização', n.finalityModel], ['Identidade', n.configured ? n.status : '—'], ['Validação', n.verification === 'live' ? 'Nó real' : n.verification === 'fixture' ? 'Somente respostas simuladas' : '—'], ['Indexador próprio', n.localIndex ? 'Sim' : 'Não']]),
    n.notices.length ? h('ul', { class: 'warns' }, n.notices.map((x) => h('li', {}, T(x)))) : null))));
}
async function pageStatus(sig) {
  const list = await networks(sig);
  const hl = await api('/health', {}, sig);
  const feats = ['block', 'transaction', 'wallet', 'balance', 'tokenBalances', 'token', 'contract', 'transfers', 'nft', 'events', 'fees', 'history'];
  return h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Status e disponibilidade dos dados')),
    h('div', { class: 'grid g4' }, stat('Redes conhecidas', String(hl.networks.total)), stat('Habilitadas', String(hl.networks.enabled)), stat('Identidade verificada', String(hl.networks.ready)), stat('Somente simuladas', String(hl.networks.fixtureOnly))),
    h('section', { class: 'card', style: false }, h('div', { class: 'hd' }, h('h2', {}, 'Matriz de dados por rede')),
      h('div', { style: false, class: 'x' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Rede'), feats.map((f) => h('th', {}, f)))), h('tbody', {}, list.filter((n) => n.configured).map((n) => h('tr', {}, h('td', {}, h('a', { href: '/n/' + enc(n.networkId) }, n.name)), feats.map((f) => { const v = n.features ? n.features[f] : null; return h('td', {}, h('span', { class: 'pill ' + (v === 'supported' ? 'ok' : v === 'partial' ? 'warn' : 'na') }, v === 'supported' ? 'sim' : v === 'partial' ? 'parcial' : 'não')); })))))),
      h('p', { class: 'muted' }, 'sim = o adaptador entrega o dado · parcial = com restrições descritas na própria página · não = a rede/adaptador não oferece (a página informa o motivo).')),
    h('section', { class: 'card', style: false }, h('div', { class: 'hd' }, h('h2', {}, 'Legenda dos indicadores')), table([{ l: 'Indicador', r: (r) => badge(r[0]) }, { l: 'Significado', r: (r) => r[1] }], [
      ['ok', 'Dado obtido de uma fonte indicada.'], ['partial', 'Dado obtido, mas incompleto ou aproximado (veja os avisos).'], ['unverified', 'Existe resposta, mas não foi verificada (ex.: código-fonte de contrato).'], ['unsupported', 'A rede ou o adaptador não oferece este dado.'], ['unavailable', 'Não encontrado ou nenhuma fonte configurada o fornece.'], ['error', 'Falha ao consultar; pode ser temporária.']])));
}
function pageHistory() {
  const list = LS.get('kiryat-scan-history', []);
  const label = { tx: 'Transação', transaction: 'Transação', address: 'Endereço', block: 'Bloco', contract: 'Contrato', token: 'Token', search: 'Busca' };
  return h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Histórico de consultas'), h('span', { class: 'crumbs' }, 'Guardado apenas neste navegador; o servidor não registra o que você consulta.')),
    h('div', { class: 'card' }, list.length ? [table([{ l: 'Tipo', r: (x) => label[x.kind] || x.kind }, { l: 'Rede', r: (x) => x.network || 'todas' }, { l: 'Consulta', r: (x) => h('a', { class: 'mono', href: x.kind === 'search' ? '/search?q=' + enc(x.value) + (x.network ? '&network=' + enc(x.network) : '') : href(x.network, x.kind === 'transaction' ? 'tx' : x.kind, x.value) }, short(x.value, 14, 10)) }, { l: 'Quando', r: (x) => when(new Date(x.t).toISOString()) }], list), h('div', { class: 'pager' }, h('button', { onclick: () => { LS.set('kiryat-scan-history', []); route(); } }, 'Limpar histórico'))] : h('div', { class: 'empty' }, 'Nenhuma consulta ainda.')));
}

async function pageSearch(sig, q) {
  const text = q.get('q') || ''; const net = q.get('network') || '';
  await networks(sig);
  const out = h('div', {}, searchBox(true, text, net), h('div', { class: 'title' }, h('h1', {}, 'Resultados para '), h('span', { class: 'mono' }, text)));
  if (!text) return h('div', {}, searchBox(true, '', net), h('div', { class: 'empty' }, 'Digite algo para buscar.'));
  const r = await api('/search', { q: text, network: net, resolve: 'true' }, sig);
  remember('search', net, text);
  const found = r.interpretations.filter((i) => i.exists === true);
  const only = r.interpretations.length === 1 && r.interpretations[0].confidence === 'exact' && r.interpretations[0].exists !== false;
  if ((found.length === 1 && r.interpretations.every((i) => i === found[0] || i.exists === false)) || only) { const t = found[0] || r.interpretations[0]; history.replaceState(null, '', okHref(t.href)); route(); return null; }
  const K = { transaction: 'Transação', address: 'Endereço', contract: 'Contrato', block: 'Bloco', token: 'Token' };
  if (r.interpretations.length) out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Interpretações possíveis')), table([
    { l: 'Tipo', r: (i) => h('span', { class: 'pill info' }, K[i.kind] || i.kind) }, { l: 'Rede', r: (i) => i.networkName },
    { l: 'Valor', r: (i) => h('a', { class: 'mono', href: okHref(i.href) }, short(i.value, 16, 10)) },
    { l: 'Na rede', r: (i) => (i.exists === true ? h('span', { class: 'pill ok' }, 'encontrado') : i.exists === false ? h('span', { class: 'pill na' }, 'não encontrado') : h('span', { class: 'pill warn' }, 'não verificado')) },
    { l: 'Obs.', r: (i) => T(i.note) || '' }], r.interpretations)));
  if (r.tokens.length) out.append(h('section', { class: 'card', style: false }, h('div', { class: 'hd' }, h('h2', {}, 'Tokens e ativos')), table([{ l: 'Símbolo', r: (t) => t.symbol || NA() }, { l: 'Nome', r: (t) => t.name || NA() }, { l: 'Rede', r: (t) => t.networkName }, { l: 'Origem', r: (t) => (t.origin === 'native' ? 'ativo nativo' : t.origin === 'directory' ? 'diretório do operador' : 'visto pelo indexador') }, { l: 'Abrir', r: (t) => h('a', { href: okHref(t.href) }, 'ver') }], r.tokens)));
  if (r.networks.length) out.append(h('section', { class: 'card', style: false }, h('div', { class: 'hd' }, h('h2', {}, 'Redes')), h('div', { class: 'chips' }, r.networks.map((n) => h('a', { class: 'chip', href: okHref(n.href) }, n.name)))));
  if (!r.interpretations.length && !r.tokens.length && !r.networks.length) out.append(h('div', { class: 'card empty' }, 'Nada encontrado. Formatos aceitos: endereço de carteira/contrato, hash de transação, número ou hash de bloco, símbolo de ativo nativo e tokens do diretório configurado.'));
  if (r.notes.length) out.append(h('ul', { class: 'warns', style: false }, r.notes.map((n) => h('li', {}, T(n)))));
  return out;
}

function finalityBlock(f) {
  if (!f) return NA();
  const parts = [finBadge(f.state)];
  if (f.confirmations != null) parts.push(' ', h('span', {}, f.confirmations + ' confirmações' + (f.recommended ? ' (recomendado: ' + f.recommended + ')' : '')));
  parts.push(h('div', { class: 'muted' }, 'Modelo da rede: ' + f.model + ' · ' + f.basis));
  return h('div', {}, parts);
}
async function pageTx(sig, n, hash) {
  const d = await api('/networks/' + enc(n) + '/transactions/' + enc(hash), {}, sig);
  remember('transaction', n, d.hash);
  const info = netOf(n) || {}; const sym = info.nativeSymbol;
  const t = d.tx.data;
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Transação'), h('span', { class: 'crumbs' }, h('a', { href: '/n/' + enc(n) }, info.name || n))), searchBox(true, '', n));
  out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Resumo'), badge(d.tx.state), d.tx.source ? h('span', { class: 'src' }, d.tx.source) : null),
    d.tx.warnings ? h('ul', { class: 'warns' }, d.tx.warnings.map((w) => h('li', {}, T(w)))) : null,
    kv([['Hash', mono(t.hash)], ['Rede', h('a', { href: '/n/' + enc(n) }, info.name || n)], ['Status', h('span', {}, stBadge(t.status), t.nativeStatus ? h('span', { class: 'muted' }, ' ' + t.nativeStatus) : null)], ['Finalidade', finalityBlock(d.finality)],
      ['Bloco', t.block && t.block.number ? h('a', { href: href(n, 'block', t.block.number) }, group(t.block.number)) : NA('A rede não informou o bloco (transação pendente?)')],
      ['Data e horário', when(t.timestamp && t.timestamp.iso)], ['Origem', addr(n, t.from)], ['Destino', addr(n, t.to)], ['Valor', t.value ? amt(t.value, sym) : NA('Valor não informado ou não aplicável a este tipo de transação')], ['Taxa', t.fee ? amt(t.fee, sym) : NA('A rede não informou a taxa')], ['Tipo', t.kind || NA()]]),
    jsonBox('Dados nativos (como retornados pela fonte)', t.native)));
  out.append(box('Transferências de tokens e ativos', d.transfers, (rows) => table([{ l: 'Ativo', r: (x) => (x.asset.kind === 'native' ? (x.asset.symbol || sym) : x.asset.id ? h('a', { class: 'mono', href: href(n, 'token', x.asset.id), title: x.asset.id }, x.asset.symbol || short(x.asset.id)) : NA()) },
    { l: 'De', r: (x) => addr(n, x.from) }, { l: 'Para', r: (x) => addr(n, x.to) }, { l: 'Valor', r: (x) => amt(x.amount) }, { l: 'Natureza', r: (x) => h('span', { class: 'muted', title: 'transfer = evento explícito · balance-change = derivado de saldos · payload-derived = derivado do conteúdo' }, x.kind) }], rows, 'Esta transação não gerou transferências registradas.')));
  out.append(box('Eventos', d.events, (rows) => table([{ l: '#', r: (e) => e.index }, { l: 'Emissor', r: (e) => (e.emitter ? h('a', { class: 'mono', href: href(n, 'contract', e.emitter), title: e.emitter }, short(e.emitter)) : NA()) }, { l: 'Evento', r: (e) => e.name || h('span', { class: 'muted' }, 'sem nome decodificado') }, { l: 'Campos', r: (e) => jsonBox(Object.keys(e.fields).length + ' campo(s)', e.fields) }], rows, 'Nenhum evento.')));
  return out;
}

async function pageBlock(sig, n, ref, q) {
  const d = await api('/networks/' + enc(n) + '/blocks/' + enc(ref), { cursor: q.get('c') || '' }, sig);
  const b = d.block.data; const info = netOf(n) || {};
  if (b.number) remember('block', n, b.number);
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Bloco ' + (b.number ? group(b.number) : '')), h('span', { class: 'crumbs' }, h('a', { href: '/n/' + enc(n) }, info.name || n)), h('span', { class: 'sp' }),
    d.previous != null ? h('a', { href: href(n, 'block', d.previous) }, '← anterior') : null, d.next != null ? h('a', { href: href(n, 'block', d.next) }, 'próximo →') : null), searchBox(true, '', n));
  out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Informações'), badge(d.block.state), d.block.source ? h('span', { class: 'src' }, d.block.source) : null),
    d.block.warnings ? h('ul', { class: 'warns' }, d.block.warnings.map((w) => h('li', {}, T(w)))) : null,
    kv([['Número', b.number ? group(b.number) : NA()], ['Hash', b.hash ? mono(b.hash) : NA()], ['Bloco pai', b.parentHash ? mono(b.parentHash) : NA()], ['Data e horário', when(b.timestamp && b.timestamp.iso)], ['Transações', b.transactionCount == null ? NA() : String(b.transactionCount)], ['Finalidade', finalityBlock(d.finality)],
      ['Produtor / validador', d.producer.data ? h('span', {}, mono(d.producer.data.address, href(n, 'address', d.producer.data.address)), h('div', { class: 'muted' }, T(d.producer.data.role))) : NA(T(d.producer.reason))]])));
  out.append(box('Informações específicas da rede', d.networkSpecific, (o) => kv(Object.entries(o).map(([k, v]) => [k, v === null ? 'null' : String(v)]))));
  out.append(box('Transações do bloco', d.transactions, (x) => h('div', {}, table([{ l: 'Hash', r: (t) => h('a', { class: 'mono', href: href(n, 'tx', t), title: t }, short(t, 14, 10)) }], x.hashes, 'Bloco sem transações.'), pager(x.hashes.length && x.total != null && (Number(q.get('c') || 0) + x.hashes.length) < x.total ? String(Number(q.get('c') || 0) + x.hashes.length) : null, 'c'))));
  return out;
}

async function pageAddress(sig, n, a, q) {
  const info = netOf(n) || {}; const sym = info.nativeSymbol;
  const tab = q.get('tab') || 'overview';
  const d = await api('/networks/' + enc(n) + '/addresses/' + enc(a), {}, sig);
  remember('address', n, d.address);
  const w = d.wallet.data;
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Endereço'), h('span', { class: 'crumbs' }, h('a', { href: '/n/' + enc(n) }, info.name || n)), w.isContract ? h('a', { class: 'pill info', href: href(n, 'contract', d.address) }, 'é contrato → abrir') : null), searchBox(true, '', n));
  out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Carteira'), badge(d.wallet.state), h('span', { class: 'src' }, d.wallet.source)), kv([
    ['Endereço', mono(d.address)], ['Saldo nativo', w.nativeBalance ? h('strong', {}, amt(w.nativeBalance, sym)) : NA()],
    ['Existe na rede', w.exists === null ? NA('Esta rede não distingue contas sem uso de contas inexistentes') : w.exists ? 'Sim' : 'Não (saldo 0; conta ainda não ativada)'], ['Nonce / sequência', w.sequence == null ? NA() : w.sequence]])));
  out.append(tabs([['overview', 'Ativos'], ['txs', 'Transações'], ['transfers', 'Transferências'], ['nfts', 'NFTs'], ['networks', 'Outras redes']], tab));
  if (tab === 'overview') {
    out.append(distribution(d.distribution, sym));
    out.append(box('Tokens', d.tokens, (p) => h('div', {}, table([{ l: 'Token', r: (b) => (b.asset.id ? h('a', { class: 'mono', href: href(n, 'token', b.asset.id), title: b.asset.id }, b.asset.symbol || short(b.asset.id)) : b.asset.symbol || NA()) }, { l: 'Padrão', r: (b) => b.asset.standard || NA() }, { l: 'Saldo', r: (b) => amt(b.amount) }], p.items, 'Nenhum token encontrado.'), p.nextCursor ? h('p', { class: 'muted' }, 'Há mais tokens; exibindo os primeiros 100.') : null)));
  } else if (tab === 'txs') {
    const f = { status: q.get('status') || '', from: q.get('from') || '', to: q.get('to') || '', fromBlock: q.get('fromBlock') || '', toBlock: q.get('toBlock') || '' };
    out.append(filtersForm([['status', 'Status', 'select', [['', 'Todos'], ['success', 'Sucesso'], ['failed', 'Falhou'], ['pending', 'Pendente']]], ['from', 'De (data)', 'date'], ['to', 'Até (data)', 'date'], ['fromBlock', 'Bloco ≥', 'text'], ['toBlock', 'Bloco ≤', 'text']], f));
    const r = await api('/networks/' + enc(n) + '/addresses/' + enc(a) + '/history', { ...f, cursor: q.get('hc') || '' }, sig);
    out.append(box('Histórico de transações', r, (p) => h('div', {}, table([{ l: 'Hash', r: (t) => h('a', { class: 'mono', href: href(n, 'tx', t.hash), title: t.hash }, short(t.hash)) }, { l: 'Status', r: (t) => stBadge(t.status) }, { l: 'Bloco', r: (t) => (t.block && t.block.number ? h('a', { href: href(n, 'block', t.block.number) }, group(t.block.number)) : NA()) }, { l: 'Tempo', r: (t) => when(t.timestamp && t.timestamp.iso) }], p.items, 'Nenhuma transação nesta página.'), pager(p.nextCursor, 'hc'))));
  } else if (tab === 'transfers') {
    const f = { asset: q.get('asset') || '', direction: q.get('direction') || '', fromBlock: q.get('fromBlock') || '', toBlock: q.get('toBlock') || '' };
    out.append(filtersForm([['asset', 'Token (id)', 'text'], ['direction', 'Direção', 'select', [['', 'Todas'], ['in', 'Recebidas'], ['out', 'Enviadas']]], ['fromBlock', 'Bloco ≥', 'text'], ['toBlock', 'Bloco ≤', 'text']], f));
    const r = await api('/networks/' + enc(n) + '/addresses/' + enc(a) + '/transfers', { ...f, cursor: q.get('hc') || '' }, sig);
    out.append(box('Transferências', r, (p) => h('div', {}, table([{ l: 'Tx', r: (t) => h('a', { class: 'mono', href: href(n, 'tx', t.txHash) }, short(t.txHash)) }, { l: 'Ativo', r: (t) => t.asset.symbol || (t.asset.id ? short(t.asset.id) : sym) }, { l: 'De', r: (t) => addr(n, t.from) }, { l: 'Para', r: (t) => addr(n, t.to) }, { l: 'Valor', r: (t) => amt(t.amount) }], p.items, 'Nenhuma transferência nesta página.'), pager(p.nextCursor, 'hc'))));
  } else if (tab === 'nfts') {
    const r = await api('/networks/' + enc(n) + '/addresses/' + enc(a) + '/nfts', { cursor: q.get('hc') || '' }, sig);
    out.append(box('NFTs', r, (p) => h('div', {}, table([{ l: 'Coleção', r: (x) => x.collection || NA() }, { l: 'Token ID', r: (x) => h('span', { class: 'mono' }, x.tokenId) }, { l: 'Padrão', r: (x) => x.standard }, { l: 'Qtd', r: (x) => (x.balance ? x.balance.value : NA()) }], p.items, 'Nenhum NFT encontrado.'), pager(p.nextCursor, 'hc'))));
  } else if (tab === 'networks') {
    const r = await api('/addresses/' + enc(a) + '/activity', {}, sig);
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Atividade por rede'), h('span', { class: 'muted' }, 'o mesmo endereço em redes que aceitam este formato')), table([{ l: 'Rede', r: (x) => h('a', { href: href(x.network, 'address', r.address) }, x.name) }, { l: 'Estado', r: (x) => (x.state === 'ok' ? (x.exists === false ? h('span', { class: 'pill na' }, 'sem conta') : h('span', { class: 'pill ok' }, x.isContract ? 'contrato' : 'consultado')) : badge(x.state)) }, { l: 'Saldo nativo', r: (x) => (x.nativeBalance == null ? NA(T(x.reason)) : group(x.nativeBalance) + ' ' + x.symbol) }, { l: 'Nonce', r: (x) => (x.sequence == null ? NA() : x.sequence) }], r.networks, 'Nenhuma rede habilitada aceita este formato.'), r.skipped.length ? h('ul', { class: 'warns' }, r.skipped.map((s) => h('li', {}, 'não consultada: ' + T(s)))) : null));
  }
  return out;
}
const PALETTE = ['#dcb668', '#3fd0b6', '#6aa8ff', '#e8b34a', '#c78bff', '#f06a6a', '#8fd16a', '#8a97a8'];
function distribution(sec, sym) {
  return box('Distribuição de ativos', sec, (d) => {
    const wrap = h('div', {});
    if (d.valuation === 'priced') {
      const bar = h('div', { class: 'bar', role: 'img', 'aria-label': 'Distribuição por valor estimado' }); const lg = h('div', { class: 'legend' });
      d.items.filter((i) => i.sharePct != null).forEach((i, k) => { const seg = h('i', { title: (i.asset.symbol || short(i.asset.id || '')) + ' ' + i.sharePct + '%' }); seg.style.width = Math.max(i.sharePct, 0.5) + '%'; seg.style.background = PALETTE[k % PALETTE.length]; bar.append(seg); const sw = h('i'); sw.style.background = PALETTE[k % PALETTE.length]; lg.append(h('span', {}, sw, (i.asset.symbol || (i.asset.id ? short(i.asset.id) : sym)) + ' ' + i.sharePct + '% (US$ ' + i.usd + ')')); });
      wrap.append(h('p', {}, 'Valor total estimado: ', h('strong', {}, 'US$ ' + group(d.totalUsd))), bar, lg);
    } else {
      wrap.append(h('p', { class: 'muted' }, 'Composição: ' + d.composition.native + ' ativo nativo · ' + d.composition.tokens + ' token(s). Sem fonte de preços, não é possível comparar quantias de ativos diferentes.'));
      wrap.append(table([{ l: 'Ativo', r: (i) => i.asset.symbol || (i.asset.id ? short(i.asset.id) : sym) }, { l: 'Quantidade', r: (i) => group(i.amount) }], d.items, 'Sem ativos.'));
    }
    return wrap;
  });
}
function filtersForm(fields, vals) {
  const inputs = fields.map(([name, label, type, opts]) => h('label', {}, label, type === 'select' ? h('select', { name }, opts.map(([v, l]) => h('option', { value: v, selected: v === vals[name] }, l))) : h('input', { type: type === 'date' ? 'date' : 'text', name, value: vals[name] || '', maxlength: 64 })));
  return h('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); const o = { hc: '' }; for (const [name] of fields) o[name] = e.target.elements[name].value.trim(); go(setParam(o)); } }, inputs, h('button', { class: 'pri', type: 'submit' }, 'Filtrar'), h('button', { type: 'button', onclick: () => { const o = { hc: '' }; for (const [name] of fields) o[name] = ''; go(setParam(o)); } }, 'Limpar'));
}

async function pageContract(sig, n, a, q) {
  const info = netOf(n) || {}; const tab = q.get('tab') || 'overview';
  const d = await api('/networks/' + enc(n) + '/contracts/' + enc(a), {}, sig);
  remember('contract', n, d.address);
  const c = d.contract.data;
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Contrato'), h('span', { class: 'crumbs' }, h('a', { href: '/n/' + enc(n) }, info.name || n)), h('a', { class: 'pill info', href: href(n, 'address', d.address) }, 'ver como carteira')), searchBox(true, '', n));
  out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Resumo'), badge(d.contract.state), h('span', { class: 'src' }, d.contract.source)), d.contract.warnings ? h('ul', { class: 'warns' }, d.contract.warnings.map((w) => h('li', {}, T(w)))) : null,
    kv([['Endereço', mono(d.address)], ['Rede', info.name || n], ['Tipo', c.kind], ['É contrato', c.isContract ? 'Sim' : 'Não'], ['Padrões detectados', c.standards.length ? c.standards.map((s) => h('span', { class: 'pill info' }, s)) : NA('Nenhum padrão reconhecido (a detecção é feita por sondagem on-chain)')], ['Implementação (proxy)', c.implementation ? addr(n, c.implementation) : NA()], ['Tamanho do código', c.codeSize == null ? NA() : c.codeSize + ' bytes'], ['Hash do código', c.codeHash ? mono(c.codeHash) : NA()]])));
  out.append(tabs([['overview', 'Código verificado'], ['abi', 'ABI / interface'], ['events', 'Eventos'], ['txs', 'Transações'], ['tokens', 'Tokens']], tab));
  if (tab === 'overview') out.append(box('Código-fonte verificado', d.verification, (v) => h('div', {}, kv([['Fonte', v.provider], ['Nome', v.name || NA()], ['Compilador', v.compiler || NA()], ['Licença', v.license || NA()], ['Correspondência', v.matchType || NA()], ['Verificado em', when(v.checkedAt)]]), v.files.slice(0, 20).map((f) => h('details', {}, h('summary', {}, f.path), h('pre', {}, f.content.length > 60000 ? f.content.slice(0, 60000) + '\n… (truncado)' : f.content))))));
  if (tab === 'abi') out.append(box('ABI / interface', d.abi, (x) => h('div', {}, h('p', { class: 'muted' }, x.origin === 'verified-source' ? 'ABI de fonte verificada.' : 'Interface do padrão ' + x.standard.toUpperCase() + ' (não é a ABI verificada deste contrato).'), table([{ l: 'Tipo', r: (i) => i.type }, { l: 'Nome', r: (i) => i.name || '' }, { l: 'Assinatura', r: (i) => h('span', { class: 'mono' }, (i.inputs || []).map((p) => p.type + (p.indexed ? ' indexed' : '') + (p.name ? ' ' + p.name : '')).join(', ')) }], x.abi.filter((i) => i && i.type), 'Sem itens.'), jsonBox('JSON completo', x.abi))));
  if (tab === 'events') { const r = q.get('hc') ? await api('/networks/' + enc(n) + '/contracts/' + enc(a) + '/events', { cursor: q.get('hc') }, sig) : null; out.append(box('Eventos', r || d.events, (p) => { const items = Array.isArray(p) ? p : p.items; return h('div', {}, table([{ l: 'Tx', r: (e) => (e.txHash ? h('a', { class: 'mono', href: href(n, 'tx', e.txHash) }, short(e.txHash)) : NA()) }, { l: 'Bloco', r: (e) => (e.block && e.block.number ? h('a', { href: href(n, 'block', e.block.number) }, group(e.block.number)) : NA()) }, { l: 'Evento', r: (e) => e.name || h('span', { class: 'muted' }, 'sem nome decodificado') }, { l: 'Campos', r: (e) => jsonBox(Object.keys(e.fields).length + ' campo(s)', e.fields) }], items, 'Nenhum evento.'), pager(Array.isArray(p) ? null : p.nextCursor, 'hc')); })); }
  if (tab === 'txs') out.append(box('Transações', d.transactions, (p) => h('div', {}, table([{ l: 'Hash', r: (t) => h('a', { class: 'mono', href: href(n, 'tx', t.hash) }, short(t.hash)) }, { l: 'Status', r: (t) => stBadge(t.status) }, { l: 'Bloco', r: (t) => (t.block && t.block.number ? h('a', { href: href(n, 'block', t.block.number) }, group(t.block.number)) : NA()) }, { l: 'Tempo', r: (t) => when(t.timestamp && t.timestamp.iso) }], p.items, 'Nenhuma transação.'))));
  if (tab === 'tokens') out.append(box('Token associado', d.tokens, (t) => kv([['Símbolo', t.symbol || NA()], ['Nome', t.name || NA()], ['Padrão', t.standard], ['Casas decimais', t.decimals == null ? NA() : t.decimals], ['Fornecimento total', t.totalSupply ? amt(t.totalSupply) : NA()], ['Página do token', h('a', { href: href(n, 'token', t.id) }, 'abrir')]])));
  return out;
}
// ───────── Token Intelligence ─────────
const ORIGIN = { onchain: ['On-chain', 'ok', 'Lido da blockchain (ou reconstruído do índice próprio com verificação cruzada).'], 'third-party': ['Terceiros', 'tp', 'Informado por uma fonte externa configurada pelo operador; não verificado pelo Kiryat.'], estimated: ['Estimado', 'est', 'Calculado pelo Kiryat; veja o método abaixo do valor.'], unavailable: ['Indisponível', 'na', 'Não há dado; veja o motivo.'] };
const oBadge = (f) => { const [t, c, tip] = ORIGIN[f.origin] || [f.origin, 'na', '']; return h('span', { class: 'pill ' + c, title: tip }, t); };
const LV = { elevated: ['Atenção elevada', 'bad'], caution: ['Cautela', 'warn'], info: ['Informativo', 'na'] };
const CAP = { mint: 'Emissão (mint)', freeze: 'Congelamento', pause: 'Pausa', blacklist: 'Lista de bloqueio', upgrade: 'Upgrade / proxy', ownership: 'Owner', fees: 'Taxas', 'trading-restriction': 'Restrições de negociação', 'permanent-delegate': 'Delegado permanente', 'transfer-hook': 'Transfer hook', close: 'Fechamento do mint', other: 'Outras' };
const CST = { active: ['Ativo', 'bad'], present: ['Presente (controle não determinado)', 'warn'], renounced: ['Sem autoridade / renunciado', 'ok'], 'not-detected': ['Não detectado', 'na'], unknown: ['Desconhecido', 'na'] };
const usd = (v) => h('span', {}, 'US$ ', group(v));
function meta(f) {
  const bits = [];
  if (f.source) bits.push(h('span', { class: 'src', title: 'Fonte' }, f.source));
  if (f.asOf) bits.push(h('span', { class: 'muted' }, 'em ' + new Date(f.asOf).toLocaleString('pt-BR')));
  return bits;
}
function factNote(f) {
  const out = [];
  if (f.basis) out.push(h('div', { class: 'muted basis' }, f.basis));
  if (f.warnings && f.warnings.length) out.push(h('ul', { class: 'warns' }, f.warnings.map((w) => h('li', {}, w))));
  return out;
}
function factNA(f) { return h('div', { class: 'notice na' }, h('strong', {}, 'Indisponível: '), f.reason || 'sem dado', f.requires ? h('small', {}, 'O que habilita: ' + f.requires) : null); }
function factBox(title, f, render, extra) {
  const card = h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, title), oBadge(f), meta(f), h('span', { class: 'sp' }), extra || null));
  if (f.value == null) card.append(factNA(f)); else card.append(...factNote(f), render(f.value));
  return card;
}
function factRow(label, f, fmt) { return [label, h('div', { class: 'frow' }, f.value == null ? NA(f.reason) : (fmt ? fmt(f.value) : String(f.value)), ' ', oBadge(f), f.value != null && f.basis ? h('div', { class: 'muted basis' }, f.basis) : null, f.value != null && f.warnings && f.warnings.length ? h('div', { class: 'muted basis' }, '⚠ ' + f.warnings.join(' · ')) : null)]; }
function spark(points) {
  const ns = 'http' + '://www.w3.org/2000/svg'; // identificador de namespace XML do SVG, não é um recurso de rede
  const W = 520, H = 90; const ys = points.map((p) => Number(p.usd)); const lo = Math.min(...ys), hi = Math.max(...ys); const t0 = points[0].t, t1 = points[points.length - 1].t;
  const pts = points.map((p) => ((p.t - t0) / Math.max(1, t1 - t0) * W).toFixed(1) + ',' + (H - 6 - (hi === lo ? 0.5 : (Number(p.usd) - lo) / (hi - lo)) * (H - 12)).toFixed(1)).join(' ');
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'spark'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Histórico de preço informado por terceiros');
  const pl = document.createElementNS(ns, 'polyline'); pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'currentColor'); pl.setAttribute('stroke-width', '2'); svg.append(pl);
  return svg;
}
const cmpList = () => LS.get('kiryat-scan-compare', []);
function cmpToggle(n, id, sym) {
  const l = cmpList(); const i = l.findIndex((x) => x.network === n && x.id.toLowerCase() === id.toLowerCase());
  const btn = h('button', { class: 'sm' }, '');
  const paint = () => { const on = cmpList().some((x) => x.network === n && x.id.toLowerCase() === id.toLowerCase()); btn.textContent = on ? '✓ Na comparação (remover)' : '+ Adicionar à comparação'; };
  btn.addEventListener('click', () => { let c = cmpList(); const k = c.findIndex((x) => x.network === n && x.id.toLowerCase() === id.toLowerCase()); if (k >= 0) c.splice(k, 1); else if (c.length >= 5) { toast('Máximo de 5 tokens na comparação'); return; } else c.push({ network: n, id, symbol: sym || null }); LS.set('kiryat-scan-compare', c); paint(); toast(k >= 0 ? 'Removido' : 'Adicionado'); });
  void i; paint(); return btn;
}
async function pageToken(sig, n, id, q) {
  const info = netOf(n) || {};
  const tab = q.get('tab') || 'overview';
  const p = await api('/networks/' + enc(n) + '/tokens/' + enc(id) + '/intelligence', {}, sig);
  remember('token', n, p.id);
  const sym = p.identity.symbol.value, nm = p.identity.name.value;
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, (sym || 'Token') + (nm ? ' · ' + nm : '')), h('span', { class: 'crumbs' }, h('a', { href: '/n/' + enc(n) }, info.name || n)), h('span', { class: 'sp' }), cmpToggle(n, p.id, sym), ' ', h('a', { class: 'btnlink', href: '/compare?items=' + enc(n + ':' + p.id) }, 'Comparar…')), searchBox(true, '', n));
  out.append(h('div', { class: 'notice' }, h('strong', {}, 'Leia com cuidado. '), p.risk.value ? p.risk.value.disclaimer : 'Este módulo descreve fatos técnicos e a origem de cada dado; não afirma que um token é seguro, legítimo ou lastreado.',
    h('div', { class: 'legend' }, Object.keys(ORIGIN).map((k) => h('span', { class: 'lg' }, oBadge({ origin: k }), ' ', ORIGIN[k][2])))));
  out.append(tabs([['overview', 'Visão geral'], ['holders', 'Holders'], ['transfers', 'Transferências'], ['issuance', 'Emissão e queima'], ['market', 'Mercado'], ['perms', 'Permissões e risco']], tab));
  const S = p.supply, I = p.identity;
  if (tab === 'overview') {
    // Identidade Kiryat (registro oficial conferido na rede). Opcional: sem o módulo, a página segue igual.
    const idCard = window.KIRYAT_PAGES && window.KIRYAT_PAGES.identityCard ? await window.KIRYAT_PAGES.identityCard(UI, sig, n, p.id).catch(() => null) : null;
    if (idCard) out.append(idCard);
    // Pools AMM conferidos na rede (opcional; preenche depois, sem travar a página).
    const poolsCard = window.KIRYAT_PAGES && window.KIRYAT_PAGES.poolsCard ? window.KIRYAT_PAGES.poolsCard(UI, sig, n, p.id) : null;
    const priceCard = window.KIRYAT_PAGES && window.KIRYAT_PAGES.priceCard ? window.KIRYAT_PAGES.priceCard(UI, sig, n, p.id) : null;
    if (priceCard) out.append(priceCard);
    const gpCard = window.KIRYAT_PAGES && window.KIRYAT_PAGES.globalPriceCard ? window.KIRYAT_PAGES.globalPriceCard(UI, sig, n, p.id) : null;
    if (gpCard) out.append(gpCard);
    if (poolsCard) out.append(poolsCard);
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Identidade')), kv([['Contrato', mono(p.id, href(n, 'contract', p.id))], ['Rede', info.name || n], factRow('Padrão', I.standard), factRow('Nome (autodeclarado)', I.name), factRow('Símbolo (autodeclarado)', I.symbol), factRow('Casas decimais', I.decimals)])));
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Supply')), kv([factRow('Supply total', S.total, (a) => amt(a)), factRow('Em endereços de queima', S.burned, (a) => amt(a)), factRow('Supply circulante', S.circulating, (c) => h('span', {}, amt(c.amount), ' ', h('span', { class: 'muted' }, c.method === 'upper-bound' ? '(limite superior — não verificado)' : c.method === 'third-party' ? '(informado por terceiros)' : '(total − queimado − bloqueado)')))])));
    const H = p.holders;
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Holders (resumo)'), h('span', { class: 'sp' }), h('a', { href: setParam({ tab: 'holders' }) }, 'detalhes →')), kv([factRow('Holders', H.count, (v) => group(v) + (H.count.origin === 'estimated' ? ' ou mais' : '')), factRow('Maior carteira', H.concentration, (c) => (c.top1Pct == null ? NA() : c.top1Pct + '% do supply')), factRow('10 maiores', H.concentration, (c) => (c.top10Pct == null ? NA() : c.top10Pct + '% do supply'))])));
    if (p.risk.value) out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Indicadores técnicos'), oBadge(p.risk), h('span', { class: 'sp' }), h('a', { href: setParam({ tab: 'perms' }) }, 'detalhes →')), h('p', {}, p.risk.value.summary), riskList(p.risk.value.indicators.slice(0, 5))));
  } else if (tab === 'holders') {
    const H = p.holders;
    out.append(factBox('Concentração', H.concentration, (c) => kv([['Maior carteira', c.top1Pct == null ? NA() : c.top1Pct + '%'], ['5 maiores', c.top5Pct == null ? NA() : c.top5Pct + '%'], ['10 maiores', c.top10Pct == null ? NA() : c.top10Pct + '%'], ['50 maiores', c.top50Pct == null ? NA() : c.top50Pct + '%'], ['Carteiras para > 50%', c.holdersFor50Pct == null ? 'não alcançado na lista' : c.holdersFor50Pct], ['Índice HHI (0–10000)', c.hhi == null ? NA() : c.hhi], ['Supply coberto pela lista', c.listedSharePct == null ? NA() : c.listedSharePct + '%'], ['Excluindo rotulados', c.excludingLabeled ? 'maior: ' + c.excludingLabeled.top1Pct + '% · 10 maiores: ' + c.excludingLabeled.top10Pct + '%' : 'sem endereços rotulados na lista']])));
    out.append(factBox('Faixas de saldo', H.buckets, (b) => table([{ l: 'Faixa', r: (x) => x.label }, { l: 'Carteiras', r: (x) => x.holders }, { l: '% do supply', r: (x) => x.sharePct + '%' }], b)));
    out.append(factBox('Maiores carteiras', H.top, (rows) => table([{ l: '#', r: (x) => x.rank }, { l: 'Endereço', r: (x) => addr(n, x.address) }, { l: 'Saldo', r: (x) => amt(x.balance) }, { l: '% do supply', r: (x) => (x.sharePct == null ? NA() : x.sharePct + '%') }, { l: 'Rótulo', r: (x) => (x.label ? h('span', {}, x.label.label, ' ', h('span', { class: 'muted' }, '(' + x.label.source + ')')) : '—') }], rows, 'Nenhuma carteira com saldo.')));
  } else if (tab === 'transfers') {
    out.append(factBox('Transferências recentes', p.transfers.recent, (rows) => table([{ l: 'Tx', r: (x) => h('a', { class: 'mono', href: href(n, 'tx', x.txHash) }, short(x.txHash)) }, { l: 'Tipo', r: (x) => (x.kind === 'mint' ? 'emissão' : x.kind === 'burn' ? 'queima' : 'transferência') }, { l: 'De', r: (x) => addr(n, x.from) }, { l: 'Para', r: (x) => addr(n, x.to) }, { l: 'Valor', r: (x) => group(x.amount) }, { l: 'Bloco', r: (x) => x.block || '—' }, { l: 'Quando', r: (x) => when(x.time) }], rows, 'Nenhuma transferência recente.')));
    out.append(factBox('Estatísticas da amostra', p.transfers.stats, (s) => kv([['Transferências na amostra', s.sampleSize], ['Endereços distintos', s.uniqueAddresses], ['Volume da amostra', group(s.volume)], ['Maior transferência', s.largest ? group(s.largest.amount) : NA()], ['Janela', (s.windowFrom ? new Date(s.windowFrom).toLocaleString('pt-BR') : '—') + ' → ' + (s.windowTo ? new Date(s.windowTo).toLocaleString('pt-BR') : '—')]])));
  } else if (tab === 'issuance') {
    const X = p.issuance;
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Totais na janela')), kv([factRow('Emitido na janela', X.mintedInWindow, group), factRow('Queimado na janela', X.burnedInWindow, group)])));
    out.append(factBox('Eventos de emissão e queima', X.events, (rows) => table([{ l: 'Tipo', r: (x) => (x.kind === 'mint' ? 'emissão' : 'queima') }, { l: 'Valor', r: (x) => group(x.amount) }, { l: 'Tx', r: (x) => h('a', { class: 'mono', href: href(n, 'tx', x.txHash) }, short(x.txHash)) }, { l: 'Bloco', r: (x) => x.block || '—' }, { l: 'Quando', r: (x) => when(x.time) }], rows, 'Nenhum evento de emissão ou queima na janela.')));
  } else if (tab === 'market') {
    const M = p.market;
    out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Mercado')), kv([factRow('Preço', M.price, (v) => usd(v.value)), factRow('Capitalização (estimada)', M.marketCap, (v) => usd(v.value)), factRow('Valor totalmente diluído (estimado)', M.fullyDilutedValue, (v) => usd(v.value)), factRow('Liquidez informada', M.liquidity, (v) => usd(v.value))])));
    out.append(factBox('Histórico de preço', M.priceHistory, (hs) => h('div', {}, spark(hs.points), h('p', { class: 'muted' }, hs.points.length + ' pontos em ' + hs.days + ' dias · variação ' + (hs.changePct == null ? '—' : hs.changePct + '%') + ' · mín. US$ ' + hs.min + ' · máx. US$ ' + hs.max))));
    out.append(factBox('Pools identificadas', M.pools, (rows) => table([{ l: 'Endereço', r: (x) => mono(x.address) }, { l: 'DEX', r: (x) => x.dex || '—' }, { l: 'Par', r: (x) => x.pair || '—' }, { l: 'Liquidez', r: (x) => (x.liquidityUsd ? usd(x.liquidityUsd) : NA()) }, { l: 'Volume 24h', r: (x) => (x.volume24hUsd ? usd(x.volume24hUsd) : NA()) }], rows, 'A fonte não identificou pools.')));
    out.append(factBox('Compra e venda (24h)', M.tradeActivity, (a) => kv([['Compras', a.buys == null ? NA() : a.buys], ['Vendas', a.sells == null ? NA() : a.sells], ['Volume de compra', a.buyVolumeUsd ? usd(a.buyVolumeUsd) : NA()], ['Volume de venda', a.sellVolumeUsd ? usd(a.sellVolumeUsd) : NA()]])));
  } else if (tab === 'perms') {
    out.append(factBox('Permissões administrativas', p.permissions, (pm) => h('div', {}, h('p', { class: 'muted' }, pm.method), table([{ l: 'Capacidade', r: (x) => CAP[x.capability] || x.capability }, { l: 'Situação', r: (x) => { const [t, c] = CST[x.status] || [x.status, 'na']; return h('span', { class: 'pill ' + c }, t); } }, { l: 'Controle', r: (x) => (x.holder ? addr(n, x.holder) : '—') }, { l: 'Evidência', r: (x) => h('div', {}, x.evidence, x.caveat ? h('div', { class: 'muted basis' }, x.caveat) : null) }], pm.findings))));
    if (p.risk.value) {
      const r = p.risk.value;
      out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Indicadores de risco técnico'), oBadge(p.risk)), h('p', { class: 'muted basis' }, p.risk.basis), h('p', {}, r.summary), riskList(r.indicators)));
      out.append(h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'O que NÃO foi avaliado')), h('ul', {}, r.notEvaluated.map((x) => h('li', {}, x))), h('p', { class: 'muted' }, r.disclaimer)));
    }
  } else return notFound();
  out.append(jsonBox('Origem dos dados desta página', p.provenance));
  return out;
}
function riskList(items) {
  if (!items.length) return h('div', { class: 'empty' }, 'Nenhum indicador gerado. Isso NÃO significa ausência de risco: veja o que não foi avaliado.');
  return h('ul', { class: 'risk' }, items.map((i) => { const [t, c] = LV[i.level] || [i.level, 'na']; return h('li', {}, h('span', { class: 'pill ' + c }, t), ' ', h('strong', {}, i.title), ' ', oBadge({ origin: i.origin }), h('div', { class: 'muted' }, i.detail), i.evidence ? h('div', { class: 'muted basis' }, i.evidence) : null); }));
}
async function pageCompare(sig, q) {
  const fromUrl = (q.get('items') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const saved = cmpList();
  const items = fromUrl.length ? fromUrl : saved.map((x) => x.network + ':' + x.id);
  const out = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Comparar tokens'), h('span', { class: 'crumbs' }, '2 a 5 tokens · sem ranking')));
  const inp = h('input', { type: 'text', name: 'items', value: items.join(', '), placeholder: 'rede:endereço, rede:endereço  (ex.: solana:<mint>)', 'aria-label': 'Tokens a comparar', maxlength: 900, spellcheck: 'false' });
  out.append(h('form', { class: 'search compact', onsubmit: (e) => { e.preventDefault(); const v = inp.value.split(',').map((s) => s.trim()).filter(Boolean).join(','); go('/compare' + (v ? '?items=' + enc(v) : '')); } }, inp, h('button', { class: 'pri', type: 'submit' }, 'Comparar')));
  if (saved.length) out.append(h('p', { class: 'muted' }, 'Lista salva neste navegador: ' + saved.map((x) => (x.symbol || short(x.id)) + ' (' + x.network + ')').join(', ') + ' — ', h('button', { class: 'ghost sm', onclick: () => { LS.set('kiryat-scan-compare', []); route(); } }, 'limpar lista')));
  if (items.length < 2) { out.append(h('div', { class: 'card empty' }, 'Adicione ao menos 2 tokens: abra a página de um token e use "Adicionar à comparação", ou digite rede:endereço acima.')); return out; }
  const c = await api('/tokens/compare', { items: items.join(',') }, sig);
  const onlyDiff = q.get('diff') === '1';
  out.append(h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: onlyDiff, onchange: (e) => go(setParam({ diff: e.target.checked ? '1' : '' })) }), ' mostrar só as linhas que diferem'));
  const head = h('tr', {}, h('th', {}, ''), c.tokens.map((t) => h('th', {}, t.error ? h('span', {}, short(t.id), h('div', { class: 'muted' }, t.network)) : h('a', { href: href(t.network, 'token', t.id) }, t.symbol || short(t.id)), t.name ? h('div', { class: 'muted' }, t.name) : null, h('div', { class: 'muted' }, (netOf(t.network) || {}).name || t.network), t.error ? h('div', { class: 'notice bad' }, t.error.message) : null)));
  const body = []; let g = '';
  for (const r of c.rows) {
    if (onlyDiff && !r.differs) continue;
    if (r.group !== g) { g = r.group; body.push(h('tr', { class: 'grp' }, h('th', { colspan: c.tokens.length + 1 }, g))); }
    body.push(h('tr', { class: r.differs ? 'diff' : '' }, h('th', { scope: 'row' }, r.label, r.differs ? h('span', { class: 'neq', title: 'Os valores diferem' }, ' ≠') : null), r.cells.map((x) => h('td', {}, x.text == null ? NA() : x.text, ' ', oBadge({ origin: x.origin })))));
  }
  out.append(h('div', { class: 'scroll' }, h('table', { class: 'cmp' }, h('thead', {}, head), h('tbody', {}, body))));
  out.append(h('ul', { class: 'muted' }, c.notes.map((x) => h('li', {}, x))));
  return out;
}

// ───────── roteador ─────────
let ctl = null; let refresh = null;
function go(p) { history.pushState(null, '', p); route(); }
async function route(soft) {
  if (ctl) ctl.abort();
  clearInterval(refresh);
  ctl = new AbortController(); const sig = ctl.signal;
  const url = new URL(location.href); const q = url.searchParams;
  const seg = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  chrome(seg);
  if (!soft) { app.replaceChildren(skeleton()); }
  try {
    await networks(sig);
    let view; let title = 'Kiryat Scan';
    if (seg.length === 0 || (seg[0] === 'n' && seg.length === 2)) { view = await pageHome(sig); if (seg.length === 0 || seg.length === 2) refresh = setInterval(() => route(true), 20000); }
    else if (seg[0] === 'n' && seg.length >= 4) {
      const [, n, kind, ...rest] = seg; const v = rest.join('/'); title = kind + ' ' + short(v, 8, 6);
      view = kind === 'tx' ? await pageTx(sig, n, v) : kind === 'block' ? await pageBlock(sig, n, v, q) : kind === 'address' ? await pageAddress(sig, n, v, q) : kind === 'contract' ? await pageContract(sig, n, v, q) : kind === 'token' ? await pageToken(sig, n, v, q) : notFound();
    }
    else if (seg[0] === 'search') view = await pageSearch(sig, q);
    else if (seg[0] === 'wallet' && window.KIRYAT_PAGES && window.KIRYAT_PAGES.wallet) { title = 'Carteira'; view = await window.KIRYAT_PAGES.wallet(UI, sig, q); }
    else if (seg[0] === 'market' && window.KIRYAT_PAGES && window.KIRYAT_PAGES.market) { title = 'Mercado'; view = await window.KIRYAT_PAGES.market(UI, sig, q); }
    else if (seg[0] === 'portfolio' && window.KIRYAT_PAGES && window.KIRYAT_PAGES.portfolio) { title = 'Portfólio'; view = await window.KIRYAT_PAGES.portfolio(UI, sig, q); }
    else if (seg[0] === 'identified' && window.KIRYAT_PAGES && window.KIRYAT_PAGES.identified) { title = 'Tokens identificados'; view = await window.KIRYAT_PAGES.identified(UI, sig, q); }
    else if (seg[0] === 'compare') view = await pageCompare(sig, q);
    else if (seg[0] === 'networks') view = await pageNetworks(sig);
    else if (seg[0] === 'status') view = await pageStatus(sig);
    else if (seg[0] === 'history') view = pageHistory();
    else view = notFound();
    if (!view) return;
    document.title = title + ' · Kiryat Scan';
    app.replaceChildren(view);
    if (!soft) { app.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  } catch (e) {
    if (e.name === 'AbortError') return;
    app.replaceChildren(errorView(e));
  }
}
/* Interface para módulos de página adicionais (portfolio.js). `setRefresh` é limpo a cada troca de rota. */
const UI = { h, api, NA, mono, short, LS, toast, kv, table, group, when, T, enc, okHref, networks, netOf, pill: (t, c, title) => h('span', { class: 'pill ' + c, title: title || false }, t), setRefresh: (fn, ms) => { clearInterval(refresh); refresh = ms > 0 ? setInterval(fn, ms) : null; }, go, route, nets: () => nets || [] };
function notFound() { return h('div', { class: 'card empty' }, h('h2', {}, 'Página não encontrada'), h('a', { href: '/' }, 'Voltar ao início')); }
function errorView(e) {
  const nf = e.code === 'not_found' || e.status === 404;
  return h('div', { class: 'card' }, h('h2', {}, nf ? 'Não encontrado' : 'Não foi possível carregar'), h('div', { class: 'notice ' + (nf ? 'na' : 'bad') }, e.message || 'Erro desconhecido', e.code ? h('small', {}, 'código: ' + e.code) : null),
    nf ? h('p', { class: 'muted' }, 'Verifique o valor digitado e a rede selecionada. Uma transação muito recente pode ainda não estar disponível no nó consultado.') : null,
    h('div', { class: 'row' }, h('button', { onclick: () => route() }, 'Tentar novamente'), ' ', h('a', { href: '/' }, 'Início')));
}
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin || u.pathname.startsWith('/api') || u.pathname === '/docs' || u.pathname === '/logo.svg') return;
  e.preventDefault(); history.pushState(null, '', u.pathname + u.search); route();
});
addEventListener('popstate', () => route());
document.addEventListener('keydown', (e) => { if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) { const i = $('input[type=search]'); if (i) { e.preventDefault(); i.focus(); } } });
const savedTheme = LS.get('kiryat-scan-theme', ''); if (savedTheme) document.documentElement.dataset.theme = savedTheme;
route();
})();
