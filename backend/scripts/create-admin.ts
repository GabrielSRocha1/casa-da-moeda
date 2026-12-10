/* eslint-disable no-console */
// Cria (ou atualiza) uma conta de administrador diretamente na tabela `users`,
// com a senha no mesmo formato scrypt que o AuthService usa. Admin = e-mail
// presente em ADMIN_EMAILS (ver backend/.env) + esta conta para efetuar login.
//
// Lê os dados de variáveis de ambiente (nunca por argumento, para a senha não
// vazar no histórico de comandos / lista de processos):
//
//   ADMIN_EMAIL     (obrigatório)  e-mail da conta admin
//   ADMIN_WALLET    (obrigatório)  endereço Solana da carteira associada
//   ADMIN_PASSWORD  (obrigatório)  senha em texto puro (só para gerar o hash)
//   ADMIN_NAME      (opcional)     nome exibido (default: "Admin")
//
// Uso (a partir de backend/), com as variáveis já no ambiente:
//   npx tsx scripts/create-admin.ts
//
// Idempotente: se já existir conta com o e-mail, apenas atualiza a senha e marca
// e-mail/telefone como verificados.

import 'dotenv/config';
import { randomBytes, scryptSync } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { createDatabase } from '../src/db/client.js';
import { users } from '../src/db/schema.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 };

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function fail(msg: string): never {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const wallet = (process.env.ADMIN_WALLET || '').trim();
const password = process.env.ADMIN_PASSWORD || '';
const name = (process.env.ADMIN_NAME || 'Admin').trim().replace(/\s+/g, ' ');

if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('ADMIN_EMAIL inválido ou ausente.');
if (!wallet || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) fail('ADMIN_WALLET não parece um endereço Solana (base58, 32–44 chars).');
if (password.length < 8) fail('ADMIN_PASSWORD ausente ou com menos de 8 caracteres.');

const url = process.env.DATABASE_URL;
if (!url) fail('DATABASE_URL ausente no ambiente (.env).');
const ssl = /^true$/i.test(process.env.DATABASE_SSL || '');

const handle = await createDatabase(url, { ssl });
try {
  await handle.ping();
  const [existing] = await handle.db.select().from(users).where(eq(users.email, email)).limit(1);

  if (existing) {
    await handle.db
      .update(users)
      .set({ passHash: hashPassword(password), emailVerified: true, phoneVerified: true, updatedAt: sql`now()` })
      .where(eq(users.id, existing.id));
    console.log(`\n✓ Conta já existia — senha redefinida e verificada: ${email} (id ${existing.id})`);
  } else {
    const [row] = await handle.db
      .insert(users)
      .values({
        name,
        email,
        phoneDdi: '55',
        phoneNumber: '00000000000',
        phoneE164: '+5500000000000',
        walletAddress: wallet,
        walletNetwork: 'solana',
        passHash: hashPassword(password),
        emailVerified: true,
        phoneVerified: true,
      })
      .returning();
    console.log(`\n✓ Conta admin CRIADA: ${email} (id ${row!.id})`);
  }

  console.log('  Carteira:', wallet);
  console.log('  Lembre-se: o e-mail precisa estar em ADMIN_EMAILS (backend/.env) para ter acesso admin.');
  console.log('  Login em: frontend/login.html  →  painel admin: admin-kyc.html\n');
} finally {
  await handle.close();
}
