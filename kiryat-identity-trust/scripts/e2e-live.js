#!/usr/bin/env node
// E2E AO VIVO: sobe o servidor REAL (processo separado, arquivo de dados e chave temporários) e exercita o fluxo
// administrativo e público contra a Solana mainnet e as fontes de preço reais. Credenciais geradas aqui e apagadas no fim.
// Uso: node scripts/e2e-live.js   (KIRYAT_RPC_SOLANA opcional; leva ~1 min por causa das janelas de OTP)
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { totpAt } from '../src/core/crypto.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiryat-e2e-'));
const env = { ...process.env, KIRYAT_DATA_FILE: dir + '/data.json', KIRYAT_DATA_KEY: crypto.randomBytes(32).toString('hex'), KIRYAT_SIGNING_KEY_FILE: dir + '/sign.pem',
  KIRYAT_RPC_SOLANA: process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com', KIRYAT_PRICE_SOURCES: 'geckoterminal,dexscreener', PORT: '8797', HOST: '127.0.0.1' };
execFileSync(process.execPath, [root + '/scripts/gen-signing-key.js', dir + '/sign.pem'], { env });
const boot = JSON.parse(execFileSync(process.execPath, [root + '/scripts/bootstrap-admin.js', 'e2e-admin'], { env }).toString());
const srv = spawn(process.execPath, [root + '/src/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
await new Promise((r) => setTimeout(r, 2500));
const B = 'http://127.0.0.1:8797'; let session = null; let lastStep = 0;
const call = async (method, path, body, { otp = false } = {}) => {
  const headers = {}; if (body !== undefined) headers['content-type'] = 'application/json';
  if (session) headers.authorization = 'Bearer ' + session;
  if (otp) { // step-up exige um código de uma janela de 30 s ainda não usada
    while (Math.floor(Date.now() / 30000) <= lastStep) await new Promise((r) => setTimeout(r, 1000));
    lastStep = Math.floor(Date.now() / 30000); headers['x-kiryat-otp'] = totpAt(boot.totpSecret, Date.now());
  }
  const r = await fetch(B + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
};
const out = []; const ok = (name, cond, extra = '') => { out.push(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) process.exitCode = 1; };
try {
  ok('servidor subiu', /Kiryat Identity & Trust em http/.test(log));
  ok('GET /api/v1/health', (await call('GET', '/api/v1/health')).status === 200);
  const panel = await call('GET', '/admin'); ok('painel /admin (HTML + CSP)', panel.status === 200 && /content-security-policy/i.test([...panel.headers.keys()].join(',')) && panel.text.includes('<html'));
  ok('admin sem sessão → 401', (await call('GET', '/api/v1/admin/overview')).status === 401);
  ok('GET // não derruba', [400, 404].includes((await fetch(B + '//')).status) && (await call('GET', '/api/v1/health')).status === 200);
  lastStep = Math.floor(Date.now() / 30000);
  const login = await call('POST', '/api/v1/admin/session', { apiKey: boot.apiKey, otp: totpAt(boot.totpSecret, Date.now()) });
  ok('login chave + TOTP', login.status === 200 && !!login.json.token); session = login.json.token;
  const iss = await call('POST', '/api/v1/admin/issuers', { name: 'Emissor E2E (descartável)', authorizedNetworks: ['solana'] });
  ok('criar emissor', iss.status === 201, iss.json?.verification?.status);
  const MINT = 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9';
  const reg = await call('POST', '/api/v1/admin/tokens', { issuerId: iss.json.id, network: 'solana', address: MINT, name: 'BodeCoin', symbol: 'BDC', decimals: 9, totalSupplyRaw: '1' });
  ok('cadastrar BDC', reg.status === 201 && reg.json.status === 'pending_verification');
  const vc = await call('POST', `/api/v1/admin/tokens/solana/${MINT}/verify-contract`);
  ok('verificar contrato na mainnet', vc.status === 200 && vc.json.contract.status === 'verified', `supply lido ${vc.json?.contract?.observed?.totalSupplyRaw}, updateAuthority ${vc.json?.contract?.observed?.authorities?.updateAuthority}`);
  ok('NÃO promove sem prova de controle', vc.json.promotion.promoted === false && vc.json.promotion.blockers.includes('ISSUER_CONTROL_NOT_PROVEN'), vc.json.promotion.blockers.join(','));
  const wrong = await call('POST', '/api/v1/admin/tokens', { issuerId: iss.json.id, network: 'solana', address: '42NcQ9VEaWe8WaKFdbDxqLXsJTqPj2gMArAk7c5ZkgxY', name: 'Nome Errado', symbol: 'XXX', decimals: 9, totalSupplyRaw: '1' });
  const vw = await call('POST', '/api/v1/admin/tokens/solana/42NcQ9VEaWe8WaKFdbDxqLXsJTqPj2gMArAk7c5ZkgxY/verify-contract');
  ok('nome/símbolo divergentes da rede → contrato "failed"', wrong.status === 201 && vw.json.contract.status === 'failed', JSON.stringify(vw.json?.contract?.mismatches?.map((m) => `${m.field}: ${m.registry}≠${m.onchain}`)));
  const man = await call('POST', `/api/v1/admin/tokens/solana/${MINT}/manifest/publish`, undefined, { otp: true });
  ok('manifesto recusado para token não verificado', man.status >= 400, man.json?.error?.code);
  const forged = await call('POST', `/api/v1/admin/tokens/solana/${MINT}/reserves/items`, { label: 'Conta', category: 'bank', source: 'bank_api', providerConfirmed: true, evidenceRef: 'x', asset: 'USD', amount: '999999999', unitValueUsd: '1', valuationBasis: 'contractual', asOf: new Date().toISOString() });
  ok('reserva "confirmada" digitada é recusada', forged.status === 400 && forged.json.error.code === 'SOURCE_NOT_ALLOWED');
  const pr = await call('POST', `/api/v1/admin/tokens/solana/${MINT}/price/refresh`);
  ok('atualizar preço em fontes reais', pr.status === 200, `utilizáveis: ${pr.json?.usable?.map((u) => u.source + '=' + u.price).join(',') || 'nenhuma'}; descartadas: ${pr.json?.excluded?.map((u) => u.source + ':' + (u.detail ?? u.reason)).join(',') || '—'}`);
  session = null;
  const pub = await call('GET', `/api/v1/tokens/solana/${MINT}`);
  ok('API pública mostra o token como NÃO verificado', pub.status === 200 && pub.json.status === 'pending_verification');
  const chk = await call('POST', '/api/v1/tokens/check', { network: 'solana', address: MINT });
  ok('consulta anti-falsificação', chk.status === 200 && chk.json.verdict === 'registered_unverified', chk.json?.verdict);
  const pp = await call('GET', `/api/v1/tokens/solana/${MINT}/price`);
  ok('preço público', pp.status === 200, JSON.stringify(pp.json).slice(0, 260));
  const rv = await call('GET', `/api/v1/tokens/solana/${MINT}/reserves`);
  ok('reservas públicas: sem relatório → não confirmadas', rv.status === 200 && rv.json.status === 'no_published_report');
  ok('OpenAPI', (await call('GET', '/api/v1/openapi.json')).status === 200);
  const page = await call('GET', `/t/solana/${MINT}`); const js = await call('GET', '/assets/app.js');
  ok('página pública do token (HTML + CSP sem inline) e script', page.status === 200 && /script-src 'self'/.test(page.headers.get('content-security-policy') ?? '') && js.status === 200 && !/2Pr7QFemq7epxKvK1U3buAU4hhtgFXJBLdFnKcQXsy7h/.test(js.text));
  // persistência: reinicia o processo e confere que o registro continua lá
  srv.kill(); await new Promise((r) => setTimeout(r, 800));
  const srv2 = spawn(process.execPath, [root + '/src/server.js'], { env, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 2500));
  const again = await call('GET', `/api/v1/tokens/solana/${MINT}`);
  ok('dados persistem após reiniciar', again.status === 200 && again.json.totalSupplyRaw === vc.json.contract.observed.totalSupplyRaw && again.json.supplySource?.source === 'onchain', `supply público: ${again.json.totalSupplyRaw}`);
  srv2.kill();
} catch (e) { ok('execução', false, e.message); srv.kill(); }
console.log(out.join('\n'));
fs.rmSync(dir, { recursive: true, force: true });
