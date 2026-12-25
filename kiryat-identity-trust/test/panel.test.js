// Painel administrativo: o script REAL do painel roda aqui contra a API real, com um DOM mínimo de teste.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setup, newSolWallet, makeVerifiedIssuer, makeVerifiedToken, tokenInput } from './helpers.js';
import { base58Encode, base58Decode } from '../src/core/crypto.js';
import { signChallenge } from '../scripts/sign-wallet-challenge.js';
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
async function openPanel(app, storage, { ip = '10.0.0.1', window = {} } = {}) {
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
  const ctx = vm.createContext({ window, location: { href: 'https://ident.exemplo/admin' }, TextEncoder, btoa, document, sessionStorage, fetch, Node, confirm: () => true, console, JSON, Promise, Error, Array, Object, encodeURIComponent });
  vm.runInContext(script, ctx);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  process.once('unhandledRejection', (e) => errors.push(e));
  await settle();
  const click = async (el) => { for (const fn of el.listeners.click ?? []) await fn({ target: el }); await settle(); };
  const button = (text) => root.find((n) => n.tag === 'button' && n.textContent === text);
  return { root, errors, click, button, settle, text: () => root.textContent };
}

const TABS = ['reg', 'dom', 'wal', 'man', 'sit', 'ver'];
const openTab = (p, id) => p.click(p.root.find((n) => n.tag === 'button' && n.attrs['data-tab'] === id));
const issuerRows = (p) => p.root.findAll((n) => n.tag === 'tr' && n.className.startsWith('click'));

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
  assert.equal(fields.length, 2, 'sem campo de redes: o painel é só Solana');
  fields[0].value = 'Emissor Teste';
  await p.click(card.find((n) => n.tag === 'button'));
  assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /Emissor Teste/);

  // Redesenhar a seção com o emissor na lista: antes a tela ficava só com o título.
  await p.click(p.button('Atualizar listas'));
  assert.deepEqual(p.errors, []);
  const table = p.root.find((n) => n.tag === 'table');
  assert.ok(table, 'tabela de emissores desenhada');
  assert.deepEqual(table.findAll((n) => n.tag === 'th').map((n) => n.textContent), ['Nome', 'ID', 'Verificação técnica', 'Domínios verificados', 'Carteiras verificadas']);
  assert.match(table.textContent, /Emissor Teste/);
  assert.deepEqual(ctx.k.issuers.list()[0].authorizedNetworks, ['solana']);
  assert.ok(p.root.find((n) => n.attrs.id === 'res'), 'cartão de resultado presente');
  // As etapas ficam em abas; o resultado da última ação continua visível em todas elas.
  assert.deepEqual(p.root.find((n) => n.className === 'tabs').children.map((n) => n.textContent), ['1Registrar emissor', '2Domínio', '3Carteira', '4Manifesto', 'Suspender / revogar', 'Consultar']);
  let total = 0; const perTab = {};
  for (const id of TABS) {
    await openTab(p, id);
    assert.equal(p.root.find((n) => n.tag === 'button' && n.attrs['data-tab'] === id).className, 'on');
    perTab[id] = p.root.findAll((n) => n.tag === 'button' && n.textContent === 'Executar').length; total += perTab[id];
    assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /Emissor Teste/, 'resultado mantido na aba ' + id);
    assert.equal(p.root.findAll((n) => n.attrs.id === 'res').length, 1);
  }
  assert.deepEqual(perTab, { reg: 1, dom: 2, wal: 0, man: 1, sit: 3, ver: 1 }); assert.equal(total, 8);
  await openTab(p, 'wal');
  assert.ok(p.button('Gerar mensagem para assinar'), 'formulário único de carteira presente');
  // Trocar de seção limpa o resultado; voltar mantém a aba em que estava.
  await p.click(p.button('Tokens')); assert.equal(p.root.find((n) => n.attrs.id === 'res').textContent, '—');
  await p.click(p.button('Emissores')); assert.equal(p.root.find((n) => n.tag === 'button' && n.attrs['data-tab'] === 'wal').className, 'on');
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

// ---------- carteira do emissor: formulário único ----------
const cardOf = (p, title) => p.root.find((n) => n.className === 'card' && n.children[0]?.textContent === title);
async function panelWithIssuer(window) {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const issuer = ctx.k.issuers.create({ name: 'Emissor Teste', authorizedNetworks: ['solana'] }, 'test');
  const p = await openPanel(app, {}, { window });
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Emissores'));
  return { ctx, app, p, issuer };
}
async function generate(p, issuer, address) {
  await openTab(p, 'wal');
  const card = cardOf(p, 'Verificar carteira do emissor (Solana)');
  card.find((n) => n.tag === 'select').value = issuer.id;
  card.findAll((n) => n.tag === 'input')[0].value = address;
  await p.click(p.button('Gerar mensagem para assinar'));
  return { card: cardOf(p, 'Verificar carteira do emissor (Solana)'), message: card.find((n) => n.tag === 'textarea')?.value };
}

test('Painel: os cinco formulários de carteira viraram um só, sem campo de rede', async () => {
  const { p } = await panelWithIssuer({});
  for (const id of TABS) { await openTab(p, id);
    for (const t of ['Adicionar carteira institucional', 'Criar desafio de assinatura da carteira', 'Verificar carteira por assinatura (Solana)', 'Atestar carteira manualmente (EVM)', 'Cadastrar chave pública Ed25519']) assert.equal(cardOf(p, t), null, t); }
  await openTab(p, 'wal');
  const card = cardOf(p, 'Verificar carteira do emissor (Solana)');
  assert.deepEqual(card.findAll((n) => n.tag === 'label').map((n) => n.textContent), ['Emissor', 'Endereço da carteira', 'Rótulo (opcional)']);
});

test('Painel: carteira verificada colando a assinatura (base58 ou base64), digitando o endereço uma vez', async () => {
  for (const format of ['base64', 'base58']) {
    const { ctx, p, issuer } = await panelWithIssuer({});
    const w = newSolWallet();
    const { card, message } = await generate(p, issuer, w.address);
    assert.match(message, new RegExp('address:' + w.address));
    assert.match(p.text(), /Nenhuma carteira encontrada neste navegador/);
    assert.match(p.root.find((n) => n.tag === 'a').attrs.href, /^verumwallet:\/\/browse\?url=/);
    const b64 = w.sign(message);
    card.findAll((n) => n.tag === 'input')[2].value = format === 'base64' ? b64 : base58Encode(Buffer.from(b64, 'base64'));
    await p.click(p.button('Verificar assinatura colada'));
    assert.deepEqual(p.errors, []);
    const saved = ctx.k.issuers.get(issuer.id).wallets[0];
    assert.equal(saved.verification.status, 'verified', format); assert.equal(saved.verification.method, 'challenge_signature');
    assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /precisa do domínio verificado/);
    assert.match(p.root.find((n) => n.tag === 'table').textContent, /1 de 1/);
  }
});

test('Painel: assinatura de outra carteira é recusada e nada fica verificado', async () => {
  const { ctx, p, issuer } = await panelWithIssuer({});
  const w = newSolWallet();
  const { card, message } = await generate(p, issuer, w.address);
  card.findAll((n) => n.tag === 'input')[2].value = newSolWallet().sign(message);
  await p.click(p.button('Verificar assinatura colada'));
  assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /INVALID_SIGNATURE/);
  assert.equal(ctx.k.issuers.get(issuer.id).wallets[0].verification.status, 'pending');
});

test('Painel: carteira do navegador assina com um clique; conta diferente da informada é barrada antes de assinar', async () => {
  const w = newSolWallet(); const other = newSolWallet();
  let connected = other.address; let signCalls = 0;
  const provider = {
    connect: async () => ({ publicKey: { toString: () => connected } }),
    signMessage: async (bytes) => { signCalls++; return { signature: new Uint8Array(Buffer.from(w.sign(Buffer.from(bytes).toString('utf8')), 'base64')) }; },
  };
  const { ctx, p, issuer } = await panelWithIssuer({ phantom: { solana: provider } });
  await generate(p, issuer, w.address);
  await p.click(p.button('Assinar com a carteira do navegador'));
  assert.deepEqual(p.root.find((n) => n.attrs.id === 'wallet-choices').findAll((n) => n.tag === 'button').map((n) => n.textContent), ['Phantom']);
  await p.click(p.button('Phantom'));
  assert.match(p.root.find((n) => n.attrs.id === 'res').textContent, /não é a carteira informada/);
  assert.equal(signCalls, 0); assert.equal(ctx.k.issuers.get(issuer.id).wallets[0].verification.status, 'pending');
  connected = w.address;
  await p.click(p.button('Phantom'));
  assert.deepEqual(p.errors, []);
  assert.equal(signCalls, 1); assert.equal(ctx.k.issuers.get(issuer.id).wallets[0].verification.status, 'verified');
});

test('Script sign-wallet-challenge: assina o desafio real com arquivo de chave; chave de outra carteira é recusada', () => {
  const ctx = setup();
  const mk = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32); const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
    return { address: base58Encode(pub), json: JSON.stringify([...priv, ...pub]) }; };
  const a = mk(); const b = mk();
  const issuer = ctx.k.issuers.create({ name: 'Emissor Teste', authorizedNetworks: ['solana'] }, 'test');
  ctx.k.issuers.addWallet(issuer.id, { network: 'solana', address: a.address }, 'test');
  const { message } = ctx.k.issuers.createWalletChallenge(issuer.id, { network: 'solana', address: a.address });
  assert.throws(() => signChallenge(b.json, message), /mas a mensagem pede a carteira/);
  assert.throws(() => signChallenge('[1,2,3]', message), /64 números/);
  const out = signChallenge(a.json, message.replace(/\n/g, '\r\n') + '\n');
  assert.equal(out.address, a.address); assert.equal(base58Decode(out.signature).length, 64);
  assert.ok(!JSON.stringify(out).includes(a.json));
  const saved = ctx.k.issuers.verifyWalletSignature(issuer.id, { network: 'solana', address: a.address, signature: out.signature }, 'test');
  assert.equal(saved.wallets[0].verification.status, 'verified');
  // Pela linha de comando: só a assinatura sai na saída padrão.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-sign-')); const kf = path.join(dir, 'k.json'); const mf = path.join(dir, 'm.txt');
  try { fs.writeFileSync(kf, a.json); fs.writeFileSync(mf, message);
    const r = spawnSync(process.execPath, ['scripts/sign-wallet-challenge.js', kf, mf], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), out.signature);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Painel: dados do emissor ficam visíveis (domínio, registro TXT, carteira, o que falta) e o emissor vem preenchido nos formulários', async () => {
  const { ctx, p, issuer } = await panelWithIssuer({});
  const w = newSolWallet();
  ctx.k.issuers.addDomain(issuer.id, 'exemplo.com', 'test');
  ctx.k.issuers.addWallet(issuer.id, { network: 'solana', address: w.address, label: 'principal' }, 'test');
  await p.click(p.button('Atualizar listas'));
  assert.deepEqual(p.errors, []);
  // Os dados ficam recolhidos; a seta da linha abre e fecha.
  assert.equal(p.root.find((n) => n.attrs.id === 'issuer-detail'), null, 'recolhido por padrão');
  assert.ok(issuerRows(p)[0].find((n) => n.className === 'chev'), 'seta na linha do emissor');
  await p.click(issuerRows(p)[0]);
  assert.equal(issuerRows(p)[0].className, 'click open');
  const det = p.root.find((n) => n.attrs.id === 'issuer-detail');
  assert.ok(det, 'dados do emissor abertos');
  assert.equal(p.root.find((n) => n.tag === 'tr' && n.className === 'detail').children[0].attrs.colspan, '5', 'abre dentro da tabela, logo abaixo da linha');
  const token = ctx.k.issuers.get(issuer.id).officialDomains[0].challengeToken;
  // Nome e valor do TXT em células separadas (juntos numa célula só, foram copiados inteiros para o campo de valor do DNS).
  const cells = det.findAll((n) => n.tag === 'td').map((n) => n.textContent);
  assert.ok(cells.includes('_kiryat.exemplo.com') && cells.includes('kiryat-verify=' + token), 'nome e valor do TXT separados');
  assert.ok(!det.textContent.includes('→'));
  assert.ok(det.textContent.includes(w.address)); assert.match(det.textContent, /ainda não assinada/);
  assert.match(det.textContent, /Falta: verificar o domínio .*; assinar com a carteira/);
  assert.match(issuerRows(p)[0].textContent, /0 de 10 de 1/, 'colunas de domínios e carteiras na lista');
  await p.click(issuerRows(p)[0]);
  assert.equal(p.root.find((n) => n.attrs.id === 'issuer-detail'), null, 'segundo clique recolhe');
  await p.click(issuerRows(p)[0]);
  for (const id of ['dom', 'wal', 'man', 'sit', 'ver']) { await openTab(p, id); for (const sel of p.root.findAll((n) => n.tag === 'select')) assert.equal(sel.value, issuer.id, 'emissor já preenchido na aba ' + id); }
  assert.ok(!p.text().includes('token de trabalho'), 'seletor de token não aparece em Emissores');

  // Depois de assinar, o cartão passa a mostrar a carteira provada e deixa de pedir a assinatura.
  const { card, message } = await generate(p, issuer, w.address);
  card.findAll((n) => n.tag === 'input')[2].value = w.sign(message);
  await p.click(p.button('Verificar assinatura colada'));
  const after = p.root.find((n) => n.attrs.id === 'issuer-detail').textContent;
  assert.match(after, /assinatura da carteira/); assert.match(after, /Falta: verificar o domínio[^;]*\.Domínios/);
});

test('Painel: com dois emissores nenhum vem escolhido; clicar na linha abre os dados daquele emissor e sobrevive ao F5', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  ctx.k.issuers.create({ name: 'Primeiro', authorizedNetworks: ['solana'] }, 'test');
  const b = ctx.k.issuers.create({ name: 'Segundo', authorizedNetworks: ['solana'] }, 'test');
  const tab = {};
  const p = await openPanel(app, tab);
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Emissores'));
  assert.equal(p.root.find((n) => n.attrs.id === 'issuer-detail'), null);
  await p.click(issuerRows(p)[1]);
  assert.deepEqual(issuerRows(p).map((n) => n.className), ['click ', 'click open']);
  assert.ok(issuerRows(p)[1].textContent.includes(b.id));
  await openTab(p, 'dom');
  const reloaded = await openPanel(app, tab);
  assert.deepEqual(issuerRows(reloaded).map((n) => n.className), ['click ', 'click open'], 'emissor aberto continua aberto');
  assert.ok(reloaded.root.find((n) => n.attrs.id === 'issuer-detail'));
  assert.equal(reloaded.root.find((n) => n.tag === 'button' && n.attrs['data-tab'] === 'dom').className, 'on', 'aba continua a mesma');
  assert.equal(reloaded.root.find((n) => n.tag === 'select').value, b.id);
});

test('Painel: escolha de carteira lista Verum, Phantom e Solflare sem repetir; a Verum (assinatura em base64) verifica a carteira', async () => {
  const w = newSolWallet(); const calls = [];
  const mk = (name, sign) => ({ connect: async () => ({ publicKey: { toString: () => w.address } }), signMessage: async (bytes) => { calls.push(name); return sign(Buffer.from(bytes).toString('utf8')); } });
  // Verum: window.verum com isVerum, window.solana é o MESMO objeto (apelido) e signMessage devolve base64 em texto.
  const verum = { isVerum: true, isPhantom: true, ...mk('verum', (m) => ({ signature: w.sign(m), publicKey: w.address })) };
  const phantom = mk('phantom', (m) => ({ signature: new Uint8Array(Buffer.from(w.sign(m), 'base64')) }));
  const solflare = mk('solflare', (m) => ({ signature: new Uint8Array(Buffer.from(w.sign(m), 'base64')) }));
  const { ctx, p, issuer } = await panelWithIssuer({ verum, solana: verum, phantom: { solana: phantom }, solflare });
  await generate(p, issuer, w.address);
  assert.equal(p.root.find((n) => n.attrs.id === 'wallet-choices').children.length, 0, 'a lista só abre ao clicar');
  await p.click(p.button('Assinar com a carteira do navegador'));
  assert.deepEqual(p.root.find((n) => n.attrs.id === 'wallet-choices').findAll((n) => n.tag === 'button').map((n) => n.textContent), ['Verum Wallet', 'Phantom', 'Solflare']);
  assert.deepEqual(calls, [], 'nada é assinado antes de escolher');
  await p.click(p.button('Verum Wallet'));
  assert.deepEqual(p.errors, []); assert.deepEqual(calls, ['verum']);
  const saved = ctx.k.issuers.get(issuer.id).wallets[0];
  assert.equal(saved.verification.status, 'verified'); assert.equal(saved.verification.method, 'challenge_signature');
});

test('Painel: recusa na carteira (WalletError com code e detail) aparece no resultado e nada é verificado', async () => {
  const w = newSolWallet();
  const verum = { isVerum: true, connect: async () => ({ publicKey: { toString: () => w.address } }), signMessage: async () => { const e = new Error('Solicitação recusada'); e.name = 'WalletError'; e.code = 'USER_REJECTED'; e.detail = 'o usuário fechou a aprovação'; throw e; } };
  const { ctx, p, issuer } = await panelWithIssuer({ verum });
  await generate(p, issuer, w.address);
  await p.click(p.button('Assinar com a carteira do navegador'));
  await p.click(p.button('Verum Wallet'));
  const res = p.root.find((n) => n.attrs.id === 'res').textContent;
  assert.match(res, /USER_REJECTED: Solicitação recusada/); assert.match(res, /o usuário fechou a aprovação/);
  assert.equal(ctx.k.issuers.get(issuer.id).wallets[0].verification.status, 'pending');
});

// ---------- seção Tokens: abas, seta que abre os dados e formulário único de endereço ----------
const TOKEN_TABS = ['reg', 'con', 'end', 'dad', 'sit', 'ver'];
const resText = (p) => p.root.find((n) => n.attrs.id === 'res').textContent;
const tokenDetailOf = (p) => p.root.find((n) => n.attrs.id === 'token-detail');
async function panelOnTokens(prepare = async () => ({})) {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  const extra = await prepare(ctx);
  const storage = {};
  const p = await openPanel(app, storage);
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Tokens'));
  return { ctx, app, p, storage, ...extra };
}

test('Painel Tokens: cadastro por formulário, abas, seta que abre os dados e o que falta até virar verified', async () => {
  const { ctx, app, p, storage, issuer, wallet } = await panelOnTokens((ctx) => makeVerifiedIssuer(ctx.k));
  assert.deepEqual(p.root.findAll((n) => n.tag === 'button' && n.attrs['data-tab']).map((n) => n.attrs['data-tab']), TOKEN_TABS);
  // Sem token escolhido, as ações que dependem dele avisam em vez de quebrar.
  await openTab(p, 'end');
  await p.click(p.button('Gerar mensagem para assinar'));
  assert.match(resText(p), /Selecione um token/);
  await openTab(p, 'reg');
  assert.match(resText(p), /Selecione um token/, 'o resultado continua visível ao trocar de aba');
  assert.equal(cardOf(p, 'Verificar contrato on-chain e tentar promover'), null, 'cada aba mostra só os seus formulários');

  const mint = newSolWallet().address;
  ctx.readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Dolar Teste', symbol: 'USDT1', totalSupplyRaw: '5000000', authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: wallet.address }, metadata: null, observedAt: { slot: 9 } };
  const card = cardOf(p, 'Cadastrar token');
  assert.deepEqual(card.findAll((n) => n.tag === 'label').map((n) => n.textContent).slice(0, 6), ['Emissor', 'Endereço do mint', 'Nome', 'Símbolo', 'Decimais', 'Supply total em unidades mínimas (só dígitos)']);
  assert.equal(card.findAll((n) => n.tag === 'textarea').length, 0, 'sem JSON para preencher');
  card.find((n) => n.tag === 'select').value = issuer.id;
  const f = card.findAll((n) => n.tag === 'input');
  assert.equal(f[3].value, '6'); assert.equal(f[8].value, 'USD');
  f[0].value = mint; f[1].value = 'Dolar Teste'; f[2].value = 'USDT1'; f[4].value = '5000000'; f[6].value = wallet.address; f[7].value = '1';
  await p.click(card.find((n) => n.tag === 'button'));
  assert.deepEqual(p.errors, []);
  const saved = ctx.k.tokens.get('solana', mint);
  assert.equal(saved.decimals, 6); assert.equal(saved.issuerAddress, wallet.address); assert.equal(saved.pricing.nominal.value, '1'); assert.equal(saved.pricing.redemption, undefined);

  // O token recém-cadastrado fica marcado e aberto, com o que falta.
  let rows = issuerRows(p);
  assert.equal(rows.length, 1); assert.ok(rows[0].find((n) => n.className === 'chev'), 'seta na linha do token'); assert.match(rows[0].className, /open/);
  assert.match(tokenDetailOf(p).textContent, /Falta: conferir o contrato na rede \(aba 2\)\./);
  assert.match(tokenDetailOf(p).textContent, /Contrato ainda não conferido na rede/);

  await openTab(p, 'con');
  await p.click(cardOf(p, 'Verificar contrato on-chain e tentar promover').find((n) => n.tag === 'button'));
  assert.match(resText(p), /"promoted": true/);
  assert.equal(ctx.k.tokens.get('solana', mint).status, 'verified');
  assert.match(tokenDetailOf(p).textContent, /Nada pendente: token verificado\./);
  assert.match(tokenDetailOf(p).textContent, new RegExp('updateAuthority' + wallet.address + 'sim'));

  // Seta fecha e abre; F5 mantém token, aba e dados abertos.
  await p.click(issuerRows(p)[0]);
  assert.equal(tokenDetailOf(p), null);
  await p.click(issuerRows(p)[0]);
  assert.ok(tokenDetailOf(p));
  const p2 = await openPanel(app, storage);
  assert.ok(tokenDetailOf(p2), 'dados continuam abertos depois de recarregar');
  assert.equal(p2.root.find((n) => n.tag === 'button' && n.attrs['data-tab'] === 'con').className, 'on');
  assert.deepEqual(p2.errors, []);
});

test('Painel Tokens: token com pendência mostra o motivo (controle não provado)', async () => {
  const { ctx, p } = await panelOnTokens(async (ctx) => {
    const { issuer } = await makeVerifiedIssuer(ctx.k);
    const mint = newSolWallet().address; const stranger = newSolWallet().address;
    ctx.readerState.tokens[mint] = { standard: 'SPL Token', decimals: 6, name: 'Kiryat Dollar', symbol: 'KUSD', totalSupplyRaw: '1000000000000', authorities: { mintAuthority: stranger, freezeAuthority: null, updateAuthority: null }, metadata: null, observedAt: { slot: 1 } };
    ctx.k.tokens.register(tokenInput(issuer.id, mint), 'test');
    return { mint, stranger };
  });
  await p.click(issuerRows(p)[0]); // único token: já vem marcado; o clique abre
  await openTab(p, 'con');
  await p.click(cardOf(p, 'Verificar contrato on-chain e tentar promover').find((n) => n.tag === 'button'));
  assert.match(resText(p), /ISSUER_CONTROL_NOT_PROVEN/);
  assert.match(tokenDetailOf(p).textContent, /Falta: provar o controle/);
  assert.match(tokenDetailOf(p).textContent, /mintAuthority[1-9A-HJ-NP-Za-km-z]+não/);
  assert.match(tokenDetailOf(p).textContent, /freezeAuthorityrevogada/);
  assert.equal(ctx.k.tokens.all()[0].status, 'pending_verification');
});

test('Painel Tokens: os três formulários de endereço viraram um só; assinatura errada é recusada e a certa verifica', async () => {
  const { ctx, p, key, mint } = await panelOnTokens((ctx) => makeVerifiedToken(ctx));
  for (const id of TOKEN_TABS) { await openTab(p, id);
    for (const t of ['Cadastrar endereço de reserva/vault/pool', 'Desafio de assinatura do endereço', 'Verificar endereço por assinatura (Solana)', 'Verificar endereço manualmente (com evidência)']) assert.equal(cardOf(p, t), null, t); }
  await openTab(p, 'end');
  const title = 'Verificar endereço de reserva do token (Solana)';
  let card = cardOf(p, title);
  assert.deepEqual(card.findAll((n) => n.tag === 'label').map((n) => n.textContent), ['Papel', 'Endereço', 'Rótulo (opcional)']);
  const w = newSolWallet();
  card.findAll((n) => n.tag === 'input')[0].value = w.address;
  await p.click(p.button('Gerar mensagem para assinar'));
  const message = card.find((n) => n.tag === 'textarea').value;
  assert.match(message, /^kiryat-address-verification:v1\n/); assert.match(message, /role:reserve/); assert.match(message, new RegExp('address:' + w.address));

  card.findAll((n) => n.tag === 'input')[2].value = newSolWallet().sign(message);
  await p.click(p.button('Verificar assinatura colada'));
  assert.match(resText(p), /INVALID_SIGNATURE/);
  assert.equal(ctx.k.tokens.all()[0].reserveAddresses[0].verification.status, 'unverified');

  ctx.readerState.balances[w.address + '|' + mint] = { amountRaw: '250000500000', slot: 3 };
  card.findAll((n) => n.tag === 'input')[2].value = base58Encode(Buffer.from(w.sign(message), 'base64'));
  await p.click(p.button('Verificar assinatura colada'));
  assert.deepEqual(p.errors, []);
  const a = ctx.k.tokens.all()[0].reserveAddresses[0];
  assert.equal(a.address, w.address); assert.equal(a.verification.status, 'verified'); assert.equal(a.verification.method, 'challenge_signature');
  assert.match(resText(p), /challenge_signature/);
  await p.click(issuerRows(p)[0]);
  assert.match(tokenDetailOf(p).textContent, new RegExp('reserve' + w.address + '—verifiedassinatura do endereço'));
  // Verificar o endereço recalcula o circulante, e os dados do token mostram a conta em números legíveis.
  assert.match(tokenDetailOf(p).textContent, /Supply circulante/);
  assert.match(tokenDetailOf(p).textContent, /1\.000\.000749\.999,5calculado com saldos lidos da rede/);
  assert.match(tokenDetailOf(p).textContent, new RegExp('reserve' + w.address + '250\\.000,5'));
  assert.match(tokenDetailOf(p).textContent, /em dia/);
  assert.match(tokenDetailOf(p).textContent, /Recalculado sozinho a cada 24 h/);
  assert.equal(key, ctx.k.tokens.all()[0].key);
});

test('Painel Preço: mostra o preço do cofre como preço exibido, com a origem; mercado e referência ficam vazios sem cotação', async () => {
  const vaultSource = { id: 'fonte-cofre', name: 'Fonte de teste', kind: 'onchain',
    async quote() { throw Object.assign(new Error('sem mercado'), { code: 'SCAN_PRICE_UNAVAILABLE' }); },
    async vaultQuote() { return { price: '0.9998', currency: 'USD', asOf: vaultSource.now(), vaultAddress: 'CofreDeTeste', programId: 'Prog', phase: 1, feeBps: 200, method: 'vault_fixed_price' }; } };
  const ctx = setup({ priceSources: [vaultSource] }); vaultSource.now = () => ctx.clock.now;
  const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  await makeVerifiedToken(ctx);
  const p = await openPanel(app, {});
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Preço'));
  const card = cardOf(p, 'Preço atual do token');
  assert.match(card.find((n) => n.attrs.id === 'price-display').textContent, /^US\$ 0,9998 — preço do cofre \(política do contrato — não é preço de mercado\)/);
  const cells = card.findAll((n) => n.tag === 'td').map((n) => n.textContent);
  assert.deepEqual([cells[1], cells[4], cells[7], cells[10], cells[13], cells[16]], ['US$ 1', 'US$ 1', 'sem dados', 'indisponível', 'indisponível', 'US$ 0,9998']);
  assert.match(cells[17], /cofre CofreDeTeste · taxa de venda 2%/);
  assert.match(card.textContent, /sem cotação de mercado em: fonte-cofre \(SCAN_PRICE_UNAVAILABLE\)/);
  assert.deepEqual(p.errors, []);
});

test('Painel Preço: sem fonte de preço nenhum preço de mercado ou de cofre aparece', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  await makeVerifiedToken(ctx);
  const p = await openPanel(app, {});
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Preço'));
  const card = cardOf(p, 'Preço atual do token');
  assert.match(card.find((n) => n.attrs.id === 'price-display').textContent, /^Sem preço para exibir/);
  const cells = card.findAll((n) => n.tag === 'td').map((n) => n.textContent);
  assert.deepEqual([cells[7], cells[10], cells[13], cells[16]], ['sem dados', 'indisponível', 'indisponível', 'indisponível']);
  assert.match(card.textContent, /Nenhuma fonte de preço configurada\./);
});

test('Painel: o Resultado fica num painel lateral único, com botão que copia exatamente o texto exibido', async () => {
  const copied = [];
  const window = { navigator: { clipboard: { writeText: async (t) => { copied.push(t); } } } };
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  await makeVerifiedToken(ctx);
  const p = await openPanel(app, {}, { window });
  await loginInPanel(p, user, ctx.clock);
  const side = p.root.find((n) => n.attrs.id === 'side');
  assert.ok(side.find((n) => n.attrs.id === 'res'), 'Resultado dentro do painel lateral');
  assert.equal(p.root.find((n) => n.attrs.id === 'main').find((n) => n.attrs.id === 'res'), null, 'não fica mais dentro da seção');
  const copy = () => p.root.find((n) => n.attrs.id === 'res-copy');
  assert.equal(copy().disabled, true, 'sem resultado não há o que copiar');
  await p.click(copy()); assert.deepEqual(copied, []);
  for (const sec of ['Emissores', 'Tokens', 'Metadados', 'Manifestos', 'Preço', 'Liquidez', 'Reservas', 'Selos', 'Listagens externas', 'Integrações', 'Auditoria', 'Acesso']) {
    await p.click(p.button(sec));
    assert.equal(p.root.findAll((n) => n.attrs.id === 'res').length, 1, 'um só Resultado em ' + sec);
    assert.equal(p.root.findAll((n) => n.attrs.id === 'res-copy').length, 1, 'um só botão de copiar em ' + sec);
  }
  await p.click(p.button('Preço'));
  await p.click(cardOf(p, 'Consultar Price Intelligence').find((n) => n.tag === 'button'));
  const shown = resText(p);
  assert.match(shown, /"displayPrice"/); assert.equal(copy().disabled, false);
  await p.click(copy());
  assert.deepEqual(copied, [shown]);
  assert.equal(copy().textContent, 'Copiado');
});

test('Painel: clicar numa aba leva a barra de abas à vista; redesenhar a seção devolve a rolagem; trocar de seção volta ao topo', async () => {
  const scrolls = [];
  const window = { pageYOffset: 640, scrollTo: (x, y) => scrolls.push([x, y]) };
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  await makeVerifiedToken(ctx);
  const p = await openPanel(app, {}, { window });
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Tokens'));
  assert.deepEqual(scrolls.at(-1), [0, 0], 'seção nova começa do topo');
  const bar = () => p.root.find((n) => n.attrs.id === 'tabs');
  scrolls.length = 0;
  for (const id of ['con', 'end', 'dad', 'sit', 'ver', 'reg']) {
    const before = bar();
    // a barra é recriada a cada desenho: o que rola é a NOVA barra
    const orig = Element.prototype.scrollIntoView; let hit = null;
    Element.prototype.scrollIntoView = function (o) { if (this.attrs.id === 'tabs') { hit = this; assert.equal(o.block, 'start'); } };
    await openTab(p, id);
    Element.prototype.scrollIntoView = orig;
    assert.ok(hit && hit !== before && hit === bar(), 'aba ' + id + ' rolou a barra nova');
    assert.equal(bar().find((n) => n.attrs['data-tab'] === id).className, 'on');
  }
  assert.deepEqual(scrolls, [], 'clique em aba não usa a posição antiga');
  await p.click(issuerRows(p)[0]); // abrir os dados do token redesenha a seção
  assert.deepEqual(scrolls.at(-1), [0, 640], 'rolagem devolvida');
});

test('Painel Liquidez: botões de ler o cofre e de buscar pools chamam as rotas e mostram a resposta real', async () => {
  const ctx = setup(); const app = createApp(ctx.k);
  const user = ctx.k.auth.createUser({ name: 'Ana', role: 'admin' }, 'test');
  await makeVerifiedToken(ctx);
  const p = await openPanel(app, {});
  await loginInPanel(p, user, ctx.clock);
  await p.click(p.button('Liquidez'));
  await p.click(cardOf(p, 'Ler o cofre na rede agora').find((n) => n.tag === 'button'));
  assert.match(resText(p), /VAULT_FEED_NOT_CONFIGURED/);
  await p.click(cardOf(p, 'Buscar pools no Kiryat Scan').find((n) => n.tag === 'button'));
  assert.match(resText(p), /POOL_DISCOVERY_NOT_CONFIGURED/);
  // Reservas: a leitura do cofre não pede saldo nem cotação; sem cofre provado, a resposta é a recusa do backend
  await p.click(p.button('Reservas'));
  await p.click(cardOf(p, 'Ler a reserva do cofre na rede agora').find((n) => n.tag === 'button'));
  assert.match(resText(p), /VAULT_FEED_NOT_CONFIGURED/);
});
