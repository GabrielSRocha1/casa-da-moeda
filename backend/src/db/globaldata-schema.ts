import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

/**
 * Kiryat Global Data API — camada ADITIVA: nenhuma tabela anterior é alterada.
 * Guarda a última leitura on-chain de cada token, o histórico das mudanças, as chaves de parceiro (só o hash),
 * os webhooks e a fila de entregas. Nenhum dado pessoal, bancário ou de cliente.
 */

/** Última leitura validada de cada mint (uma linha por mint). */
export const gdTokenState = pgTable('gd_token_state', {
  mint: varchar('mint', { length: 44 }).primaryKey(),
  slot: bigint('slot', { mode: 'number' }).notNull(),
  /** Leitura serializada (inteiros como string). */
  observation: jsonb('observation').notNull(),
  /** Quando a rede foi lida com sucesso pela última vez. */
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Uma linha a cada MUDANÇA de valor ou de status (não a cada consulta). */
export const gdHistory = pgTable(
  'gd_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mint: varchar('mint', { length: 44 }).notNull(),
    slot: bigint('slot', { mode: 'number' }).notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    status: varchar('status', { length: 20 }).notNull(),
    statusReason: varchar('status_reason', { length: 60 }),
    /** Valores em unidades mínimas, como texto (inteiros além de 2^53). null quando a leitura não foi validada. */
    totalSupply: text('total_supply'),
    lockedInPool: text('locked_in_pool'),
    availableForSale: text('available_for_sale'),
    circulating: text('circulating'),
    reserve: text('reserve'),
    coverageBps: text('coverage_bps'),
    decimals: integer('decimals'),
    reserveDecimals: integer('reserve_decimals'),
  },
  (t) => [uniqueIndex('gd_history_mint_slot_uq').on(t.mint, t.slot), index('gd_history_mint_time_idx').on(t.mint, t.observedAt)],
);

/** Chave por parceiro. A chave em si NUNCA é guardada: só o SHA-256. */
export const gdApiKeys = pgTable(
  'gd_api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partner: varchar('partner', { length: 80 }).notNull(),
    keyHash: varchar('key_hash', { length: 64 }).notNull(),
    /** Prefixo público da chave, só para o operador reconhecê-la em listagens. */
    keyPrefix: varchar('key_prefix', { length: 12 }).notNull(),
    /** Escopos separados por espaço: read, webhooks. */
    scopes: varchar('scopes', { length: 120 }).notNull().default('read'),
    limitPerMinute: integer('limit_per_minute').notNull().default(600),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('gd_api_keys_hash_uq').on(t.keyHash)],
);

export const gdWebhooks = pgTable(
  'gd_webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    keyId: uuid('key_id').notNull(),
    url: text('url').notNull(),
    /** Tipos de evento assinados, separados por espaço. */
    events: varchar('events', { length: 240 }).notNull(),
    /** Segredo do HMAC, cifrado (AES-256-GCM). Devolvido em claro uma única vez, na criação. */
    secretEnc: text('secret_enc').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('gd_webhooks_key_idx').on(t.keyId)],
);

export const gdWebhookDeliveries = pgTable(
  'gd_webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    webhookId: uuid('webhook_id').notNull(),
    /** Identificador idempotente do evento (tipo:mint:slot). */
    eventId: varchar('event_id', { length: 160 }).notNull(),
    eventType: varchar('event_type', { length: 60 }).notNull(),
    payload: jsonb('payload').notNull(),
    /** pending → delivered | dead. */
    status: varchar('status', { length: 12 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: varchar('last_error', { length: 200 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('gd_deliveries_event_uq').on(t.webhookId, t.eventId), index('gd_deliveries_due_idx').on(t.status, t.nextAttemptAt)],
);
