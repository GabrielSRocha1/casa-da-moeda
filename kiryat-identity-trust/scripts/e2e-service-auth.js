#!/usr/bin/env node
// E2E da autenticação servidor-servidor: sobe o servidor REAL (processo separado, arquivos temporários), cria um cliente
// pelo painel (chave + TOTP + OTP novo), obtém um access token por HTTP de verdade e exercita rota de serviço e revogação.
// Não usa rede externa. Credenciais geradas aqui e apagadas no fim.  Uso: node scripts/e2e-service-auth.js  (~40 s)
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { totpAt, generateEd25519KeyPair, keyIdOf } from '../src/core/crypto.js';
import { signJwt, ASSERTION_TYPE } from '../src/service-auth.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-svc-'));
const PORT = '8798'; const B = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, KIRYAT_DATA_FILE: dir + '/data.json', KIRYAT_DATA_KEY: crypto.randomBytes(32).toString('hex'),
  KIRYAT_SERVICE_JWT_KEY_FILE: dir + '/svc.pem', KIRYAT_PUBLIC_URL: B, PORT, HOST: '127.0.0.1' };
delete env.KIRYAT_SIGNING_KEY_FILE; delete env.NODE_ENV;
execFileSync(process.execPath, [root + '/scripts/gen-signing-key.js', dir + '/svc.pem'], { env });
const boot = JSON.parse(execFileSync(process.execPath, [root + '/scripts/bootstrap-admin.js', 'e2e-admin'], { env }).toString());
const start = () => { const p = spawn(process.execPath, [root + '/src/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); p.log = ''; p.stdout.on('data', (d) => (p.log += d)); p.stderr.on('data', (d) => (p.log += d)); return p; };
let srv = start(); await new Promise((r) => setTimeout(r, 2500));
let session = null; let lastStep = 0;
const call = async (method, p, { body, form, bearer, otp = false } = {}) => {
  const headers = {}; let raw;
  if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; raw = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { headers['content-type'] = 'application/json'; raw = JSON.stringify(body); }
  if (bearer ?? session) headers.authorization = 'Bearer ' + (bearer ?? session);
  if (otp) { while (Math.floor(Date.now() / 30000) <= lastStep) await new Promise((r) => setTimeout(r, 1000)); lastStep = Math.floor(Date.now() / 30000); headers['x-kiryat-otp'] = totpAt(boot.totpSecret, Date.now()); }
  const r = await fetch(B + p, { method, headers, body: raw });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
};
const out = []; const ok = (name, cond, extra = '') => { out.push(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) process.exitCode = 1; };
const client = generateEd25519KeyPair(); const kid = keyIdOf(client.publicKeyPem);
const assertion = (over = {}) => { const now = Math.floor(Date.now() / 1000); return signJwt({ header: { kid }, payload: { iss: 'kiryat-bit', sub: 'kiryat-bit', aud: B + '/oauth/token', iat: now, exp: now + 60, jti: crypto.randomBytes(12).toString('hex'), ...over }, privateKey: client.privateKeyPem }); };
const getToken = (scope) => call('POST', '/oauth/token', { form: { grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(), ...(scope ? { scope } : {}) }, bearer: '' });
try {
  ok('servidor subiu com a autenticação de serviço ligada', /autenticação de serviço \(OAuth\): ligada/.test(srv.log), srv.log.split('\n').find((l) => l.includes('OAuth')) ?? '');
  const jwks = await call('GET', '/.well-known/jwks.json', { bearer: '' });
  ok('JWKS público', jwks.status === 200 && jwks.json.keys.length === 1 && jwks.json.keys[0].alg === 'EdDSA');
  ok('token sem cliente cadastrado → invalid_client', (await getToken()).json?.error === 'invalid_client');
  lastStep = Math.floor(Date.now() / 30000);
  const login = await call('POST', '/api/v1/admin/session', { body: { apiKey: boot.apiKey, otp: totpAt(boot.totpSecret, Date.now()) }, bearer: '' });
  ok('login do operador (chave + TOTP)', login.status === 200); session = login.json.token;
  const noOtp = await call('POST', '/api/v1/admin/service-clients', { body: { clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: client.publicKeyPem } });
  ok('criar cliente sem OTP novo → recusado', noOtp.status === 401 && noOtp.json.error.code === 'STEP_UP_REQUIRED');
  const mk = await call('POST', '/api/v1/admin/service-clients', { body: { clientId: 'kiryat-bit', name: 'Kiryat Bit', allowedScopes: ['issuers:register', 'tokens:register', 'tokens:read'], publicKeyPem: client.publicKeyPem }, otp: true });
  ok('criar cliente pelo painel (com OTP novo)', mk.status === 201 && mk.json.keys[0].kid === kid);
  const tok = await getToken();
  ok('POST /oauth/token → access token', tok.status === 200 && tok.json.token_type === 'Bearer' && tok.json.expires_in === 300, `scope: ${tok.json?.scope}`);
  const who = await call('GET', '/api/v1/service/whoami', { bearer: tok.json.access_token });
  ok('rota de serviço aceita o token', who.status === 200 && who.json.clientId === 'kiryat-bit', JSON.stringify(who.json));
  ok('token de serviço NÃO entra em rota administrativa', (await call('GET', '/api/v1/admin/tokens', { bearer: tok.json.access_token })).status === 401);
  ok('sessão de operador NÃO entra em rota de serviço', (await call('GET', '/api/v1/service/whoami')).status === 401);
  ok('scope não concedido → invalid_scope', (await getToken('verification:read')).json?.error === 'invalid_scope');
  // persistência do cliente + tokens antigos continuam verificáveis após reinício (mesma chave do servidor)
  srv.kill(); await new Promise((r) => setTimeout(r, 800)); srv = start(); await new Promise((r) => setTimeout(r, 2500));
  ok('após reinício o cliente continua cadastrado e o token ainda vale', (await call('GET', '/api/v1/service/whoami', { bearer: tok.json.access_token })).status === 200);
  const login2 = await call('POST', '/api/v1/admin/session', { body: { apiKey: boot.apiKey, otp: await (async () => { while (Math.floor(Date.now() / 30000) <= lastStep) await new Promise((r) => setTimeout(r, 1000)); lastStep = Math.floor(Date.now() / 30000); return totpAt(boot.totpSecret, Date.now()); })() }, bearer: '' });
  session = login2.json?.token;
  const rev = await call('POST', '/api/v1/admin/service-clients/kiryat-bit/disable', { otp: true });
  ok('revogar cliente pelo painel', rev.status === 200 && rev.json.disabled === true, `status ${rev.status} ${rev.json?.error?.code ?? ''}`);
  ok('token já emitido morre na hora', (await call('GET', '/api/v1/service/whoami', { bearer: tok.json.access_token })).status === 401);
  ok('cliente revogado não obtém token novo', (await getToken()).status === 401);
  const audit = await call('GET', '/api/v1/admin/audit?limit=200');
  const actions = new Set((audit.json?.entries ?? []).map((e) => e.action));
  ok('trilha de auditoria registra emissão, falha, criação e revogação', ['service.token_issued', 'service.auth_failed', 'client.created', 'client.revoked'].every((a) => actions.has(a)), [...actions].filter((a) => /service|client/.test(a)).join(','));
  const data = fs.readFileSync(dir + '/data.json', 'utf8');
  ok('arquivo de dados não guarda chave privada nem token', !/PRIVATE KEY/.test(data) && !data.includes(tok.json.access_token) && !data.includes(client.privateKeyPem.split('\n')[1]));
} catch (e) { ok('execução', false, e.message); }
finally { srv.kill(); await new Promise((r) => setTimeout(r, 500)); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(out.join('\n'));
