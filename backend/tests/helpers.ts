import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import bs58 from 'bs58';
import { createApp, type AppDeps } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createDatabase } from '../src/db/client.js';
import { seedNativeTokens } from '../src/db/seed.js';
import { createLogger } from '../src/shared/logger.js';

export const WEBHOOK_SECRET = 'test-webhook-secret-123456';

/** Sobe a API com um Postgres em memória (PGlite), migrations e seed aplicados. */
export async function buildTestApp(envOverrides: Record<string, unknown> = {}, extra: Partial<AppDeps> = {}) {
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'memory://',
    LOG_LEVEL: 'silent',
    RATE_LIMIT_ENABLED: 'false',
    WEBHOOK_SECRET,
    AUTO_SETTLE: 'false',
    // Taxa e validade fixas nos testes: as contas esperadas não dependem do .env local nem dos defaults.
    P2P_FEE_BPS: '150',
    ORDER_TTL_MINUTES: '15',
    // Testes nunca fazem transferências on-chain reais; isola do .env local.
    DISPATCHER_MODE: 'simulated',
    // Idem para o Pix: a chave real do .env local não entra nos testes (sandbox = provedor simulado).
    PIX_KEY: 'pix-sandbox@casadamoeda.dev',
    // O gate de e-mail do cadastro tem suíte própria (auth.test.ts); os demais testes
    // registram contas direto, sem o passo do código.
    REGISTER_EMAIL_CODE_REQUIRED: 'false',
    // Padrões de segurança fixos: o .env local (ex.: MFA_REQUIRED_FOR_ADMIN=true) não entra nos testes.
    // Cada suíte liga o que quer testar.
    VERCEL_ENV: undefined,
    MFA_TOTP_KEY: undefined,
    MFA_REQUIRED_FOR_ADMIN: 'false',
    P2P_VERIFY_MANUAL_DELIVERY: 'false',
    P2P_FOUR_EYES: 'auto',
    CORS_ORIGINS: '*',
    ...envOverrides,
  });
  const database = await createDatabase(env.DATABASE_URL);
  await database.migrate();
  await seedNativeTokens(database.db);
  const logger = createLogger('silent');
  const container = createApp({ env, database, logger, ...extra });
  return { ...container, env, database, close: () => database.close() };
}

/** Endereço Solana válido (chave pública Ed25519 real, na curva). */
export function solanaAddress(): string {
  return bs58.encode(ed25519.getPublicKey(ed25519.utils.randomPrivateKey()));
}

/** Endereço Solana fora da curva Ed25519 (formato de PDA). */
export function offCurveSolanaAddress(): string {
  for (;;) {
    const bytes = randomBytes(32);
    try {
      ed25519.ExtendedPoint.fromHex(bytes);
    } catch {
      return bs58.encode(bytes);
    }
  }
}

/** Exemplo oficial da EIP-55 (checksum correto). */
export const EVM_CHECKSUMMED = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';

/** CPF aleatório VÁLIDO (dígitos verificadores calculados) — cada conta precisa de um documento único. */
export function validCpf(): string {
  const base = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  const dv = (digits: number[]) => {
    const sum = digits.reduce((acc, d, i) => acc + d * (digits.length + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d10 = dv(base);
  const d11 = dv([...base, d10]);
  return [...base, d10, d11].join('');
}
