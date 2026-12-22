#!/usr/bin/env node
// Ambiente de integração LOCAL e ISOLADO dos três sistemas (Kiryat Bit, Ident, Scan).
//   node integracao/ambiente.mjs check   → sobe os três, confere que respondem, derruba e sai (0 = ok)
//   node integracao/ambiente.mjs start   → sobe os três e mantém rodando (Ctrl+C encerra)
// Isolamento: banco PGlite, dados, chaves e logs ficam em integracao/.local/ (fora do Git). O backend NÃO lê
// backend/.env (que pode apontar para banco remoto): recebe só integracao/.local/backend.env. Nada é publicado.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOCAL = path.join(HERE, '.local');
const LOGS = path.join(LOCAL, 'logs');
const PORTS = { backend: Number(process.env.INTEG_PORT_BACKEND ?? 3433), ident: Number(process.env.INTEG_PORT_IDENT ?? 8887), scan: Number(process.env.INTEG_PORT_SCAN ?? 8180) };
const mode = process.argv[2] ?? 'check';
if (!['check', 'start'].includes(mode)) { console.error('uso: node integracao/ambiente.mjs <check|start>'); process.exit(2); }
const fwd = (p) => p.replace(/\\/g, '/');

function parseEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
/** Copia o exemplo para .local na primeira vez; depois o arquivo local é do desenvolvedor e nunca é sobrescrito. */
function localEnv(name) {
  const dst = path.join(LOCAL, `${name}.env`);
  if (!fs.existsSync(dst)) fs.copyFileSync(path.join(HERE, `${name}.env.example`), dst);
  return dst;
}
function ensureKey(file) {
  if (fs.existsSync(file)) return;
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(file + '.pub', publicKey.export({ type: 'spki', format: 'pem' }));
}
function ensureSecret(file) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}
/** Ambiente mínimo do sistema operacional: nada do shell do desenvolvedor (nem credenciais) vaza para os processos. */
function baseEnv() {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC', 'PATHEXT', 'LANG'];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
}

fs.mkdirSync(LOGS, { recursive: true });
const identDir = path.join(LOCAL, 'ident'); fs.mkdirSync(identDir, { recursive: true });
fs.mkdirSync(path.join(LOCAL, 'scan'), { recursive: true });
ensureKey(path.join(identDir, 'manifestos.pem')); ensureKey(path.join(identDir, 'servico-jwt.pem'));

const backendEnvFile = localEnv('backend');
const backendEnv = parseEnv(backendEnvFile);
const dbUrl = `pglite://${fwd(path.join(LOCAL, 'pglite'))}`;
// Trava: este ambiente nunca fala com banco remoto nem com mainnet pelo backend.
for (const k of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_DB_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (backendEnv[k]) { console.error(`RECUSADO: ${k} não pode ser definido em ${path.relative(ROOT, backendEnvFile)} — o ambiente de integração usa só o banco local.`); process.exit(2); }
}
for (const k of ['SOLANA_RPC_URL', 'FACTORY_RPC_URL', 'SOLANA_DISPATCH_RPC_URL']) {
  if (backendEnv[k] && /mainnet/i.test(backendEnv[k])) { console.error(`RECUSADO: ${k} aponta para mainnet; este ambiente é devnet.`); process.exit(2); }
}
if (backendEnv.NODE_ENV === 'production') { console.error('RECUSADO: NODE_ENV=production no ambiente de integração.'); process.exit(2); }

const systems = [
  { name: 'backend', label: 'Kiryat Bit (API)', cwd: path.join(ROOT, 'backend'), args: ['--import', 'tsx', 'src/server.ts'], health: `http://127.0.0.1:${PORTS.backend}/health`,
    env: { ...backendEnv, PORT: String(PORTS.backend), DATABASE_URL: dbUrl, DATABASE_SSL: 'false', DOTENV_CONFIG_PATH: fwd(backendEnvFile) } },
  { name: 'ident', label: 'Kiryat Ident', cwd: path.join(ROOT, 'kiryat-identity-trust'), args: ['src/server.js'], health: `http://127.0.0.1:${PORTS.ident}/api/v1/health`,
    env: { ...parseEnv(localEnv('ident')), HOST: '127.0.0.1', PORT: String(PORTS.ident), KIRYAT_PUBLIC_URL: `http://127.0.0.1:${PORTS.ident}`, KIRYAT_DATA_FILE: fwd(path.join(identDir, 'data.json')),
      KIRYAT_DATA_KEY: ensureSecret(path.join(identDir, 'data.key')), KIRYAT_SIGNING_KEY_FILE: fwd(path.join(identDir, 'manifestos.pem')), KIRYAT_SERVICE_JWT_KEY_FILE: fwd(path.join(identDir, 'servico-jwt.pem')) } },
  { name: 'scan', label: 'Kiryat Scan', cwd: path.join(ROOT, 'kiryat-scan'), args: ['--disable-warning=ExperimentalWarning', 'scripts/serve-scan.ts'], health: `http://127.0.0.1:${PORTS.scan}/health`,
    env: { ...parseEnv(localEnv('scan')), KIRYAT_SCAN_HOST: '127.0.0.1', KIRYAT_SCAN_PORT: String(PORTS.scan), KIRYAT_DATA_DIR: fwd(path.join(LOCAL, 'scan')) } },
];

const children = [];
function stopAll() { for (const c of children) if (c.exitCode === null) c.kill(); }
process.on('SIGINT', () => { stopAll(); process.exit(130); });
process.on('SIGTERM', () => { stopAll(); process.exit(143); });

async function portFree(url) { try { await fetch(url, { signal: AbortSignal.timeout(800) }); return false; } catch (e) { return e.name !== 'TimeoutError'; } }
async function waitHealthy(sys, child, ms = 90_000) {
  const until = Date.now() + ms; let last = 'sem resposta';
  while (Date.now() < until) {
    if (child.exitCode !== null) return { ok: false, detail: `processo saiu com código ${child.exitCode}` };
    try { const r = await fetch(sys.health, { signal: AbortSignal.timeout(3000) }); if (r.ok) return { ok: true, detail: `HTTP ${r.status}`, body: await r.text() }; last = `HTTP ${r.status}`; } catch (e) { last = e.cause?.code ?? e.name; }
    await new Promise((r) => setTimeout(r, 700));
  }
  return { ok: false, detail: `tempo esgotado (${last})` };
}

let failed = false;
for (const sys of systems) {
  if (!(await portFree(sys.health))) { console.log(`FALHA ${sys.label}: a porta de ${sys.health} já está em uso — ajuste INTEG_PORT_${sys.name.toUpperCase()}.`); failed = true; continue; }
  const log = fs.openSync(path.join(LOGS, `${sys.name}.log`), 'a');
  fs.writeSync(log, `\n===== ${new Date().toISOString()} início (${mode}) =====\n`);
  const child = spawn(process.execPath, sys.args, { cwd: sys.cwd, env: { ...baseEnv(), ...sys.env }, stdio: ['ignore', log, log], windowsHide: true });
  children.push(child);
  const r = await waitHealthy(sys, child);
  console.log(`${r.ok ? 'ok   ' : 'FALHA'} ${sys.label.padEnd(18)} ${sys.health}  ${r.detail}${r.ok ? '' : `  (veja integracao/.local/logs/${sys.name}.log)`}`);
  if (r.ok && sys.name === 'backend' && !/"database":"pglite"/.test(r.body)) { console.log('FALHA Kiryat Bit (API): o banco em uso NÃO é o PGlite local.'); failed = true; }
  if (!r.ok) failed = true;
}
if (mode === 'check' || failed) { stopAll(); await new Promise((r) => setTimeout(r, 800)); console.log(failed ? 'RESULTADO: falhou' : 'RESULTADO: os três sistemas iniciam no ambiente isolado'); process.exit(failed ? 1 : 0); }
console.log(`Rodando. Logs em integracao/.local/logs/. Ctrl+C encerra os três.`);
