// Configuração por variáveis de ambiente. Só NOMES aparecem na documentação; nenhum valor é impresso.
// O serviço não usa chave privada, seed nem credencial de escrita: o único segredo é a chave do provedor de RPC.
import { readFileSync } from 'node:fs';
import { isAddress } from './solana/keys.js';

export const CLUSTERS = {
  'mainnet-beta': { genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', program: 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn', helius: 'https://mainnet.helius-rpc.com' },
  devnet: { genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', program: '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG', helius: 'https://devnet.helius-rpc.com' },
};

const httpsOrLocal = (name, value) => {
  const u = new URL(value), local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error(`${name} deve usar https (http só para 127.0.0.1/localhost)`);
  if (u.username || u.password) throw new Error(`${name} não pode conter credenciais`);
  return u;
};

export function loadConfig(env = process.env) {
  const cluster = env.KIRYAT_CONNECT_CLUSTER ?? 'mainnet-beta';
  const known = CLUSTERS[cluster];
  if (!known) throw new Error('KIRYAT_CONNECT_CLUSTER deve ser mainnet-beta ou devnet');
  const program = env.KIRYAT_CONNECT_PROGRAM ?? known.program;
  if (!isAddress(program)) throw new Error('KIRYAT_CONNECT_PROGRAM inválido');

  const endpoints = [];
  const keyFile = env.KIRYAT_CONNECT_HELIUS_KEY_FILE;
  if (keyFile) {
    const key = readFileSync(keyFile, 'utf8').trim();
    if (!key) throw new Error('KIRYAT_CONNECT_HELIUS_KEY_FILE está vazio');
    endpoints.push({ name: 'helius', url: known.helius, headers: { 'X-Api-Key': key } }); // chave em cabeçalho, nunca na URL
  }
  (env.KIRYAT_CONNECT_RPC_URLS ?? '').split(',').map((s) => s.trim()).filter(Boolean).forEach((url, i) => {
    const u = httpsOrLocal('KIRYAT_CONNECT_RPC_URLS', url);
    if (u.search) throw new Error('KIRYAT_CONNECT_RPC_URLS não aceita chave na URL; use KIRYAT_CONNECT_HELIUS_KEY_FILE');
    endpoints.push({ name: `rpc-${i + 1}`, url: u.toString() });
  });
  if (!endpoints.length) throw new Error('Defina KIRYAT_CONNECT_HELIUS_KEY_FILE ou KIRYAT_CONNECT_RPC_URLS');

  const int = (name, def, min, max) => {
    const v = Number(env[name] ?? def);
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} deve ser um inteiro de ${min} a ${max}`);
    return v;
  };
  const origin = (name) => (env[name] ? httpsOrLocal(name, env[name]).origin : null);
  return {
    cluster, program, genesis: known.genesis, endpoints,
    host: env.HOST ?? '127.0.0.1', port: int('PORT', 8792, 1, 65535),
    dataFile: env.KIRYAT_CONNECT_DATA_FILE ?? null,
    scanSeconds: int('KIRYAT_CONNECT_SCAN_SECONDS', 300, 30, 86_400),
    identUrl: origin('KIRYAT_CONNECT_IDENT_URL'), scanUrl: origin('KIRYAT_CONNECT_SCAN_URL'),
  };
}
