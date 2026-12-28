// Configuração por variáveis de ambiente. Só NOMES aparecem na documentação; nenhum valor é impresso.
// O serviço não usa chave privada, seed nem credencial de escrita: o único segredo é a chave do provedor de RPC.
import { readFileSync } from 'node:fs';
import path from 'node:path';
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
  const flag = (name) => { const v = env[name] ?? '0'; if (v !== '0' && v !== '1') throw new Error(`${name} deve ser 0 ou 1`); return v === '1'; };
  const origin = (name) => (env[name] ? httpsOrLocal(name, env[name]).origin : null);
  if (!!env.KIRYAT_CONNECT_ADMIN_PORT !== !!env.KIRYAT_CONNECT_ADMIN_KEYS_FILE) throw new Error('KIRYAT_CONNECT_ADMIN_PORT e KIRYAT_CONNECT_ADMIN_KEYS_FILE devem ser definidos juntos');
  return {
    cluster, program, genesis: known.genesis, endpoints,
    host: env.HOST ?? '127.0.0.1', port: int('PORT', 8792, 1, 65535),
    dataFile: env.KIRYAT_CONNECT_DATA_FILE ?? null,
    scanSeconds: int('KIRYAT_CONNECT_SCAN_SECONDS', 300, 30, 86_400),
    identUrl: origin('KIRYAT_CONNECT_IDENT_URL'), scanUrl: origin('KIRYAT_CONNECT_SCAN_URL'),
    // histórico de preço: ao lado do registro, salvo indicação em contrário
    historyFile: env.KIRYAT_CONNECT_HISTORY_FILE ?? (env.KIRYAT_CONNECT_DATA_FILE ? path.join(path.dirname(env.KIRYAT_CONNECT_DATA_FILE), 'price-history.jsonl') : null),
    anonymousLimit: int('KIRYAT_CONNECT_RATE_LIMIT', 60, 1, 100_000), keyLimit: int('KIRYAT_CONNECT_KEY_RATE_LIMIT', 600, 1, 100_000),
    apiKeysFile: env.KIRYAT_CONNECT_API_KEYS_FILE ?? null,
    // só ligar atrás do proxy: faz o serviço confiar no último endereço de x-forwarded-for
    trustProxy: flag('KIRYAT_CONNECT_TRUST_PROXY'),
    publicUrl: origin('KIRYAT_CONNECT_PUBLIC_URL') ?? 'https://api.kiryatbit.com',
    // Fase 7. Área administrativa: só liga com porta E arquivo de chaves; escuta sempre em 127.0.0.1.
    adminPort: env.KIRYAT_CONNECT_ADMIN_PORT ? int('KIRYAT_CONNECT_ADMIN_PORT', 0, 1, 65535) : null,
    adminKeysFile: env.KIRYAT_CONNECT_ADMIN_KEYS_FILE ?? null,
    alertsFile: env.KIRYAT_CONNECT_ALERTS_FILE ?? (env.KIRYAT_CONNECT_DATA_FILE ? path.join(path.dirname(env.KIRYAT_CONNECT_DATA_FILE), 'alerts.jsonl') : null),
    integrationsFile: env.KIRYAT_CONNECT_INTEGRATIONS_FILE ?? null,
  };
}
