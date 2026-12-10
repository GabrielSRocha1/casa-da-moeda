import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.js';

/** Tipo comum aos dois drivers (PGlite em dev/teste, node-postgres em produção). */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DatabaseHandle {
  db: Database;
  driver: 'pglite' | 'postgres';
  migrate: () => Promise<void>;
  ping: () => Promise<void>;
  close: () => Promise<void>;
}

const MIGRATIONS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/**
 * Cria a conexão com o banco a partir de DATABASE_URL:
 *  - postgres:// | postgresql://  → Postgres real (Supabase, RDS, Docker)
 *  - pglite://<pasta>             → Postgres embutido persistido em disco (dev)
 *  - memory://                    → Postgres embutido em memória (testes)
 */
export async function createDatabase(url: string, opts: { ssl?: boolean } = {}): Promise<DatabaseHandle> {
  if (/^postgres(ql)?:\/\//i.test(url)) {
    const pool = new pg.Pool({
      connectionString: url,
      max: 10,
      ssl: opts.ssl ? { rejectUnauthorized: false } : undefined,
    });
    const db = drizzlePg(pool, { schema }) as unknown as Database;
    return {
      db,
      driver: 'postgres',
      // Cliente dedicado (fora do pool) e pg_TRY_advisory_lock: o lock bloqueante (pg_advisory_lock)
      // ficava órfão em sessões do pooler do Supabase (pgbouncer transaction mode) e travava todo
      // cold start até o statement_timeout — as migrations novas nunca eram aplicadas em produção.
      // try_lock nunca espera: quem não pegar o lock pula (a migração acontece no cold start seguinte).
      // Chave nova (727275) para escapar de locks órfãos deixados pela chave antiga (727274).
      migrate: async () => {
        const client = new pg.Client({
          connectionString: url,
          ssl: opts.ssl ? { rejectUnauthorized: false } : undefined,
        });
        await client.connect();
        try {
          await client.query('set statement_timeout = 0').catch(() => {}); // pooler em modo transação pode recusar
          const { rows } = await client.query('select pg_try_advisory_lock(727275) as locked');
          if (!rows[0]?.locked) return; // outra instância está migrando agora
          await migratePg(drizzlePg(client), { migrationsFolder: MIGRATIONS_FOLDER });
        } finally {
          await client.query('select pg_advisory_unlock(727275)').catch(() => {});
          await client.end().catch(() => {});
        }
      },
      ping: async () => {
        await pool.query('select 1');
      },
      close: () => pool.end(),
    };
  }

  let dataDir: string | undefined;
  if (url.startsWith('memory://')) dataDir = undefined;
  else if (url.startsWith('pglite://')) dataDir = url.slice('pglite://'.length) || './data/pglite';
  else throw new Error(`DATABASE_URL não suportada: ${url.split(':')[0]}://`);

  // Cria a pasta-pai (ex.: ./data) caso ainda não exista.
  if (dataDir) mkdirSync(path.dirname(path.resolve(dataDir)), { recursive: true });
  // PGlite (Postgres em WASM) só é carregado AQUI (dev/teste). Import dinâmico para
  // não pesar o cold start em produção (que usa node-postgres acima).
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle: drizzlePglite } = await import('drizzle-orm/pglite');
  const { migrate: migratePglite } = await import('drizzle-orm/pglite/migrator');
  const client = new PGlite(dataDir);
  await client.waitReady;
  const pgliteDb = drizzlePglite(client, { schema });
  return {
    db: pgliteDb as unknown as Database,
    driver: 'pglite',
    migrate: () => migratePglite(pgliteDb, { migrationsFolder: MIGRATIONS_FOLDER }),
    ping: async () => {
      await client.query('select 1');
    },
    close: () => client.close(),
  };
}
