#!/usr/bin/env node
// Cadastra um cliente de serviço (outro sistema Kiryat) direto no arquivo do registro, pelo console do servidor.
// Use com o serviço PARADO: não há trava entre processos sobre o arquivo de dados. Só a chave PÚBLICA do cliente entra aqui.
// Fica registrado na auditoria com o autor "server-console".
//   node scripts/add-service-client.js <clientId> "<Nome>" <scope1,scope2> <arquivo .pub>
import fs from 'node:fs';
import { Store } from '../src/core/store.js';
import { createKiryat } from '../src/index.js';
const file = process.env.KIRYAT_DATA_FILE; const dataKey = process.env.KIRYAT_DATA_KEY;
const [clientId, name, scopes, pubFile] = process.argv.slice(2);
if (!file || !dataKey) { console.error('Defina KIRYAT_DATA_FILE e KIRYAT_DATA_KEY (64 hex).'); process.exit(1); }
if (!clientId || !name || !scopes || !pubFile) { console.error('Uso: add-service-client.js <clientId> "<Nome>" <scope1,scope2> <arquivo .pub>'); process.exit(1); }
if (!fs.existsSync(file)) { console.error(`Arquivo de dados não encontrado: ${file}. Crie o administrador primeiro.`); process.exit(1); }
try {
  const publicKeyPem = fs.readFileSync(pubFile, 'utf8');
  if (/PRIVATE KEY/.test(publicKeyPem)) throw new Error('O arquivo informado é uma chave PRIVADA. Informe o arquivo .pub.');
  const k = createKiryat({ store: new Store({ file }), dataKey });
  const c = k.serviceAuth.createClient({ clientId, name, allowedScopes: scopes.split(',').map((s) => s.trim()).filter(Boolean), publicKeyPem }, 'server-console');
  console.log(JSON.stringify({ clientId: c.clientId, name: c.name, allowedScopes: c.allowedScopes, kids: (c.keys ?? []).map((x) => x.kid) }, null, 2));
} catch (e) { console.error(`Falhou: ${e.code ?? ''} ${e.message}`); process.exit(1); }
