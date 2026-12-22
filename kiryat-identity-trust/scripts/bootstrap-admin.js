#!/usr/bin/env node
// Cria o PRIMEIRO administrador. Só funciona se ainda não existir nenhum usuário. Chave e TOTP são exibidos uma única vez.
import { Store } from '../src/core/store.js';
import { createKiryat } from '../src/index.js';
const file = process.env.KIRYAT_DATA_FILE; const dataKey = process.env.KIRYAT_DATA_KEY;
if (!file || !dataKey) { console.error('Defina KIRYAT_DATA_FILE e KIRYAT_DATA_KEY (64 hex).'); process.exit(1); }
const k = createKiryat({ store: new Store({ file }), dataKey });
if (k.store.count('users') > 0) { console.error('Já existem usuários; use o painel (papel admin) para criar outros.'); process.exit(1); }
const r = k.auth.createUser({ name: process.argv[2] ?? 'admin', role: 'admin' }, 'bootstrap');
console.log(JSON.stringify({ user: r.user, apiKey: r.apiKey, totpSecret: r.totpSecret, otpauthUri: r.otpauthUri, notice: r.notice }, null, 2));
