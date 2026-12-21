// Gera frontend/assets/env.js a partir do .env da raiz do projeto.
// Roda automaticamente no `npm run dev` / `npm run serve` (importado por dev.mjs e serve.mjs).
// APENAS variáveis públicas vão para o frontend — nunca a service_role.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROJECT_ROOT = resolve(FRONTEND, '..');

/** Parser simples de .env (KEY=valor, ignora comentários e linhas vazias). */
function parseDotEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

async function loadEnv() {
  for (const file of [resolve(PROJECT_ROOT, '.env'), resolve(FRONTEND, '.env')]) {
    try { return parseDotEnv(await readFile(file, 'utf8')); } catch (_) { /* tenta o próximo */ }
  }
  return {};
}

const env = await loadEnv();
// Variáveis do processo (ex.: painel da Vercel) têm prioridade sobre o .env em disco.
for (const key of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'API_URL', 'PHONE_VERIFICATION_REQUIRED', 'POOL_API_URL', 'SOLANA_PUBLIC_RPC_URL']) {
  if (process.env[key] !== undefined) env[key] = process.env[key];
}
// Rede on-chain do SITE = a mesma do backend (FACTORY_*). São dados públicos (cluster, id do
// programa e mint do quote); a RPC do backend NÃO entra aqui porque carrega chave privada.
const fromBackend = { SOLANA_CLUSTER: 'FACTORY_CLUSTER', VERUM_PROGRAM_ID: 'FACTORY_PROGRAM_ID', QUOTE_MINT: 'FACTORY_QUOTE_MINT' };
for (const [pub, src] of Object.entries(fromBackend)) {
  const v = process.env[src] !== undefined ? process.env[src] : env[src];
  if (v) env[pub] = v;
}
env.SOLANA_CLUSTER = /^mainnet/i.test(env.SOLANA_CLUSTER || '') ? 'mainnet' : 'devnet';

// Lista de permissão: só chaves PÚBLICAS entram no bundle do site.
// Na Vercel a API é servida na mesma origem (/api), então o default é '' (same-origin).
// PHONE_VERIFICATION_REQUIRED='false' por padrão → cadastro conclui só com o e-mail.
const PUBLIC_KEYS = {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  API_URL: process.env.VERCEL ? '' : 'http://localhost:3333',
  PHONE_VERIFICATION_REQUIRED: 'false',
  // URL do serviço pool-api (histórico/compra/venda/injeção do pool). Em produção,
  // defina no painel da Vercel; sem valor, usa same-origin (''). Em dev local: :3334.
  POOL_API_URL: process.env.VERCEL ? '' : 'http://localhost:3334',
  // Rede on-chain usada pelo site ('mainnet' | 'devnet'), id do programa e mint do quote (USDC).
  SOLANA_CLUSTER: 'devnet',
  VERUM_PROGRAM_ID: '',
  QUOTE_MINT: '',
  // RPC usada PELO NAVEGADOR (opcional; sem valor o site usa a RPC padrão da rede).
  SOLANA_PUBLIC_RPC_URL: '',
};
const publicEnv = {};
for (const key of Object.keys(PUBLIC_KEYS)) publicEnv[key] = env[key] || PUBLIC_KEYS[key];

// Na Vercel o site e a API são servidos na MESMA origem. Qualquer API_URL absoluto
// (localhost, OU um domínio antigo copiado para o painel que depois mudou) aponta o
// front para fora e quebra o site publicado. Força same-origin nesse caso — assim o
// site funciona em qualquer domínio que o sirva, imune a troca de domínio.
if (process.env.VERCEL && /^https?:\/\//i.test(publicEnv.API_URL || '')) {
  console.warn(`API_URL absoluto (${publicEnv.API_URL}) em deploy Vercel — ignorando (same-origin).`);
  publicEnv.API_URL = '';
}

const banner =
  '// ARQUIVO GERADO — não edite: edite o .env na raiz do projeto e rode `npm run dev`.\n' +
  '// Contém apenas chaves públicas (a anon key do Supabase é protegida pelo RLS).\n';
await writeFile(
  resolve(FRONTEND, 'assets', 'env.js'),
  banner + 'window.CMMD_ENV = ' + JSON.stringify(publicEnv, null, 2) + ';\n',
  'utf8'
);

const configured = publicEnv.SUPABASE_URL && publicEnv.SUPABASE_ANON_KEY;
console.log(configured
  ? 'Supabase configurado via .env → assets/env.js'
  : 'Supabase ainda sem chaves no .env (modo local) → assets/env.js');
