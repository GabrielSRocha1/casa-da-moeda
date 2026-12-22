import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

/**
 * Fila de saída (outbox) das integrações servidor-servidor — hoje, eventos do Kiryat Universal Token
 * Registry enviados ao Kiryat Ident. Camada ADITIVA: nenhuma tabela anterior é alterada.
 *
 * Um evento é gravado aqui ANTES de qualquer tentativa de envio. Se o destino estiver fora, o evento
 * permanece e é reenviado depois; `event_id` único impede registrar o mesmo evento duas vezes.
 * Não guarda dado pessoal: o emissor aparece só como referência opaca dentro de `payload`.
 */
export const integrationOutbox = pgTable(
  'integration_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Identificador idempotente do evento (ex.: kiryat.token.issued:solana:<mint>). */
    eventId: varchar('event_id', { length: 200 }).notNull(),
    /** Schema versionado do evento (ex.: kiryat.token.issued/2). */
    eventType: varchar('event_type', { length: 80 }).notNull(),
    /** Sistema de destino (ex.: kiryat-ident). */
    destination: varchar('destination', { length: 40 }).notNull(),
    /** Identificador canônico do ativo: <rede>:<mint>. */
    assetId: varchar('asset_id', { length: 120 }).notNull(),
    payload: jsonb('payload').notNull(),
    /** pending → sent | rejected | dead. `rejected` = o destino recusou (não adianta repetir); `dead` = tentativas esgotadas. */
    status: varchar('status', { length: 16 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    /** Resposta do destino quando aceito (ex.: registro canônico devolvido pelo Ident). */
    result: jsonb('result'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('integration_outbox_event_uq').on(t.destination, t.eventId),
    index('integration_outbox_due_idx').on(t.status, t.nextAttemptAt),
    index('integration_outbox_asset_idx').on(t.assetId),
  ],
);

export type IntegrationOutboxRow = typeof integrationOutbox.$inferSelect;
