import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/core/store.js';
import { createKiryat } from '../src/index.js';
import { generateEd25519KeyPair, keyIdOf } from '../src/core/crypto.js';

const script = fileURLToPath(new URL('../scripts/add-service-client.js', import.meta.url));

test('add-service-client: cadastra pelo console só com a chave pública e deixa rastro na auditoria', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-asc-'));
  const file = path.join(dir, 'registry.json'), dataKey = 'ab'.repeat(32);
  const env = { ...process.env, KIRYAT_DATA_FILE: file, KIRYAT_DATA_KEY: dataKey };
  const kp = generateEd25519KeyPair();
  const pub = path.join(dir, 'c.pem.pub'), priv = path.join(dir, 'c.pem');
  fs.writeFileSync(pub, kp.publicKeyPem); fs.writeFileSync(priv, kp.privateKeyPem);
  const run = (...a) => spawnSync(process.execPath, [script, ...a], { env, encoding: 'utf8' });

  // sem arquivo de dados (administrador ainda não criado) não cria nada
  assert.equal(run('kiryat-scan', 'Kiryat Scan', 'tokens:read', pub).status, 1);
  createKiryat({ store: new Store({ file }), dataKey }).auth.createUser({ name: 'a', role: 'admin' }, 'bootstrap');

  assert.equal(run('kiryat-scan', 'Kiryat Scan', 'tokens:read,nao:existe', pub).status, 1); // scope desconhecido
  const bad = run('kiryat-scan', 'Kiryat Scan', 'tokens:read', priv); // chave privada recusada
  assert.equal(bad.status, 1); assert.match(bad.stderr, /PRIVADA/);
  assert.equal(run('kiryat-scan').status, 1); // argumentos faltando

  const ok = run('kiryat-scan', 'Kiryat Scan', 'tokens:read,verification:read', pub);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), { clientId: 'kiryat-scan', name: 'Kiryat Scan', allowedScopes: ['tokens:read', 'verification:read'], kids: [keyIdOf(kp.publicKeyPem)] });
  assert.ok(!ok.stdout.includes('PRIVATE'));
  assert.equal(run('kiryat-scan', 'Kiryat Scan', 'tokens:read', pub).status, 1); // já existe

  const k = createKiryat({ store: new Store({ file }), dataKey });
  const c = k.store.get('serviceClients', 'kiryat-scan');
  assert.deepEqual([c.allowedScopes, c.disabled, c.createdBy, c.keys.length], [['tokens:read', 'verification:read'], false, 'server-console', 1]);
  assert.ok(JSON.stringify(k.store.all?.('audit') ?? fs.readFileSync(file, 'utf8')).includes('client.created'));
  fs.rmSync(dir, { recursive: true, force: true });
});
