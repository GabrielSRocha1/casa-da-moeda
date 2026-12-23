// Painel administrativo: o script REAL do painel roda aqui contra a API real, com um DOM mínimo de teste.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { setup } from './helpers.js';
import { createApp } from '../src/api/app.js';
import { totpAt } from '../src/core/crypto.js';

class Node {
  constructor() { this.children = []; this.attrs = {}; this.listeners = {}; this.className = ''; this._text = ''; }
  appendChild(c) { if (!(c instanceof Node)) throw new TypeError('appendChild: o parâmetro não é um Node'); this.children.push(c); return c; }
  removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); }
  scrollIntoView() {}
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const r = c.find(pred); if (r) return r; } return null; }
  findAll(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) c.findAll(pred, out); return out; }
}
class Element extends Node { constructor(tag) { super(); this.tag = tag; this.value = ''; this.type = ''; this.disabled = false; } }
class Text extends Node { constructor(t) { super(); this._text = t; } }

/** Abre o painel numa "aba": `storage` é o sessionStorage dela (o mesmo objeto = recarregar; outro = aba nova). */
async function openPanel(app, storage, ip = '10.0.0.1') {
  const html = (await app.handleRequest({ method: 'GET', url: '/admin', headers: {}, ip })).body;
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const root = new Element('div'); root.attrs.id = 'app';
  const document = {
    createElement: (t) => new Element(t), createTextNode: (t) => new Text(t),
    getElementById: (id) => root.find((n) => n.attrs.id === id),
  };
  const sessionStorage = { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } };
  const errors = [];
  const fetch = async (url, o = {}) => {
    const r = await app.handleRequest({ method: o.method ?? 'GET', url, headers: o.headers ?? {}, body: o.body ?? null, ip });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body };
  };
  const ctx = vm.createContext({ document, sessionStorage, fetch, Node, confirm: () => true, console, JSON, Promise, Error, Array, Object, encodeURIComponent });
  vm.runInContext(script, ctx);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  process.once('unhandledRejection', (e) => errors.push(e));
  await settle();
  const click = async (el) => { for (const fn of el.listeners.click ?? []) await fn({ target: el }); await settle(); };
  const button = (text) => root.find((n) => n.tag === 'button' && n.textContent === text);
  return { root, errors, click, button, settle, text: () => root.textContent };
}

async function loginInPanel(p, user, clock) {
  const inputs = p.root.findAll((n) => n.tag === 'input');
  inputs[0].value = user.apiKey; inputs[1].value = totpAt(user.totpSecret, clock.now);
  await p.click(p.button('Entrar'));
}

test('Painel: com emissor cadastrado a seção Emissores mostra a tabela e as ações (não fica em branco)', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const p = await openPanel(app, {});
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Emissores'));
  assert.match(p.text(), /Nenhum registro\./);

  // Registrar emissor pelo próprio formulário do painel.
  const card = p.root.find((n) => n.className === 'card' && n.children[0]?.textContent === 'Registrar emissor');
  const fields = card.findAll((n) => n.tag === 'input');
  fields[0].value = 'Emissor Teste'; fields[2].value = 'solana';
  await p.click(card.find((n) => n.tag === 'button'));
  assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /Emissor Teste/);

  // Redesenhar a seção com o emissor na lista: antes a tela ficava só com o título.
  await p.click(p.button('Atualizar listas'));
  assert.deepEqual(p.errors, []);
  const table = p.root.find((n) => n.tag === 'table');
  assert.ok(table, 'tabela de emissores desenhada');
  assert.deepEqual(table.findAll((n) => n.tag === 'th').map((n) => n.textContent), ['Nome', 'ID', 'Verificação técnica', 'Redes']);
  assert.match(table.textContent, /Emissor Teste/);
  assert.ok(p.root.find((n) => n.attrs.id === 'res'), 'cartão de resultado presente');
  assert.ok(p.root.findAll((n) => n.tag === 'button' && n.textContent === 'Executar').length >= 10, 'ações da seção presentes');
});

test('Painel: recarregar a página mantém a sessão e a seção; aba nova pede login; Sair apaga o token', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const tab = {};
  const p = await openPanel(app, tab);
  assert.ok(p.button('Entrar'), 'sem sessão guardada: tela de login');
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Tokens'));
  assert.ok(!JSON.stringify(tab).includes(user.apiKey), 'a chave de API nunca é guardada');

  const reloaded = await openPanel(app, tab);
  assert.equal(reloaded.button('Entrar'), null, 'F5 não volta para o login');
  assert.match(reloaded.text(), /Ana · admin/);
  assert.equal(reloaded.root.find((n) => n.tag === 'h2').textContent, 'Tokens', 'volta na mesma seção');

  assert.ok((await openPanel(app, {})).button('Entrar'), 'aba nova (sem sessionStorage) pede login');

  await reloaded.click(reloaded.button('Sair'));
  assert.deepEqual(tab, {}, 'Sair apaga o token guardado');
  assert.ok((await openPanel(app, tab)).button('Entrar'));
});

test('Painel: sessão guardada que o servidor não aceita mais é apagada e o login aparece', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const tab = {};
  await loginInPanel(await openPanel(app, tab), user, ctx.clock);
  ctx.clock.advance(9 * 3600_000);
  const p = await openPanel(app, tab);
  assert.ok(p.button('Entrar'));
  assert.deepEqual(tab, {});
});
