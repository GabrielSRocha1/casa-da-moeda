import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Database } from '../../db/client.js';
import { integrationOutbox, type IntegrationOutboxRow } from '../../db/integration-schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { IdentError, type IdentClient } from './ident-client.js';
import { fieldProblems, IssuerCandidateSchema, TOKEN_ISSUED_V2, TokenIssuedV2Schema, assetIdOf, type IssuerCandidate, type TokenIssuedV2 } from './kutr.js';

const DESTINATION = 'kiryat-ident';

export interface OutboxOptions {
  now?: () => Date;
  /** Tentativas antes de desistir (`dead`). */
  maxAttempts?: number;
  /** Espera após a 1ª falha; dobra a cada nova falha até `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
}
export interface ProcessSummary {
  enabled: boolean;
  processed: number;
  sent: number;
  retried: number;
  rejected: number;
  dead: number;
}
interface TokenIssuedPayload {
  issuer: IssuerCandidate;
  event: Omit<TokenIssuedV2, 'issuerId'>;
}

/**
 * Fila de saída dos eventos do registro de tokens para o Kiryat Ident.
 *
 * Garantias: (1) o evento é gravado antes de qualquer envio; (2) o mesmo evento nunca entra duas vezes
 * (`event_id` único); (3) falha de comunicação não perde o evento — ele é reenviado com espera crescente;
 * (4) recusa definitiva do Ident vira `rejected` e não é repetida às cegas. O Ident também é idempotente,
 * então um reenvio duplicado (ex.: resposta perdida) é inofensivo.
 */
export class RegistryOutbox {
  private readonly now: () => Date;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;

  constructor(
    private readonly db: Database,
    private readonly client: IdentClient | null,
    private readonly logger: Logger,
    opts: OutboxOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.maxAttempts = opts.maxAttempts ?? 10;
    this.baseDelayMs = opts.baseDelayMs ?? 30_000;
    this.maxDelayMs = opts.maxDelayMs ?? 3_600_000;
  }

  /** Grava o evento de criação para envio. Idempotente: repetir devolve o registro existente (`created: false`). */
  async enqueueTokenIssued(input: { issuer: unknown; event: unknown }): Promise<{ created: boolean; row: IntegrationOutboxRow }> {
    const issuer = IssuerCandidateSchema.safeParse(input.issuer);
    if (!issuer.success) throw badRequest('INVALID_ISSUER', 'Candidato a emissor inválido.', { fields: fieldProblems(issuer.error) });
    const event = TokenIssuedV2Schema.safeParse({ ...(input.event as object), issuerId: 'pendente' });
    if (!event.success) throw badRequest('INVALID_EVENT', 'Evento de criação de token inválido.', { fields: fieldProblems(event.error), schema: TOKEN_ISSUED_V2 });
    const { issuerId: _omit, ...ev } = event.data;
    const payload: TokenIssuedPayload = { issuer: issuer.data, event: ev };
    const inserted = await this.db
      .insert(integrationOutbox)
      .values({
        eventId: ev.eventId,
        eventType: TOKEN_ISSUED_V2,
        destination: DESTINATION,
        assetId: assetIdOf(ev.token.network, ev.token.mintAddress),
        payload,
        nextAttemptAt: this.now(),
        createdAt: this.now(),
        updatedAt: this.now(),
      })
      .onConflictDoNothing({ target: [integrationOutbox.destination, integrationOutbox.eventId] })
      .returning();
    if (inserted[0]) return { created: true, row: inserted[0] };
    return { created: false, row: await this.get(ev.eventId) };
  }

  async get(eventId: string): Promise<IntegrationOutboxRow> {
    const [row] = await this.db
      .select()
      .from(integrationOutbox)
      .where(and(eq(integrationOutbox.destination, DESTINATION), eq(integrationOutbox.eventId, eventId)))
      .limit(1);
    if (!row) throw notFound('OUTBOX_EVENT_NOT_FOUND', 'Evento não encontrado na fila de integração.');
    return row;
  }

  /** Recoloca na fila um evento `rejected` ou `dead` (depois de corrigida a causa). */
  async requeue(eventId: string): Promise<IntegrationOutboxRow> {
    const [row] = await this.db
      .update(integrationOutbox)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: this.now(), updatedAt: this.now() })
      .where(and(eq(integrationOutbox.destination, DESTINATION), eq(integrationOutbox.eventId, eventId), inArray(integrationOutbox.status, ['rejected', 'dead'])))
      .returning();
    if (!row) throw badRequest('OUTBOX_NOT_REQUEUABLE', 'Só eventos recusados ou esgotados podem voltar à fila.');
    return row;
  }

  private delayFor(attempts: number): number {
    return Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** Math.max(0, attempts - 1));
  }

  /** Envia o que está vencido. Seguro para rodar em paralelo: cada evento é reservado antes do envio. */
  async processDue({ limit = 20 }: { limit?: number } = {}): Promise<ProcessSummary> {
    const summary: ProcessSummary = { enabled: this.client !== null, processed: 0, sent: 0, retried: 0, rejected: 0, dead: 0 };
    if (!this.client) return summary; // integração desligada: os eventos ficam guardados, nada é enviado
    const due = await this.db
      .select({ id: integrationOutbox.id })
      .from(integrationOutbox)
      .where(and(eq(integrationOutbox.destination, DESTINATION), eq(integrationOutbox.status, 'pending'), lte(integrationOutbox.nextAttemptAt, this.now())))
      .orderBy(asc(integrationOutbox.nextAttemptAt))
      .limit(limit);

    for (const { id } of due) {
      const now = this.now();
      // Reserva: conta a tentativa e empurra a próxima ANTES de enviar. Se o processo morrer no meio, o evento volta sozinho.
      const [row] = await this.db
        .update(integrationOutbox)
        .set({ attempts: sql`${integrationOutbox.attempts} + 1`, nextAttemptAt: new Date(now.getTime() + this.baseDelayMs), updatedAt: now })
        .where(and(eq(integrationOutbox.id, id), eq(integrationOutbox.status, 'pending'), lte(integrationOutbox.nextAttemptAt, now)))
        .returning();
      if (!row) continue; // outro processo reservou primeiro
      summary.processed++;
      try {
        const p = row.payload as TokenIssuedPayload;
        const { issuerId } = await this.client.ensureIssuer(p.issuer, p.event.token.network);
        const out = await this.client.sendTokenIssued({ ...p.event, issuerId });
        await this.db
          .update(integrationOutbox)
          .set({ status: 'sent', sentAt: this.now(), updatedAt: this.now(), lastError: null, result: { issuerId, idempotent: out.idempotent, asset: out.asset } })
          .where(eq(integrationOutbox.id, id));
        summary.sent++;
      } catch (e) {
        const ident = e instanceof IdentError ? e : null;
        const lastError = `${ident?.code ?? 'UNEXPECTED_ERROR'}: ${String((e as Error)?.message ?? e).slice(0, 400)}`;
        const retryable = ident ? ident.retryable : true;
        const status = !retryable ? 'rejected' : row.attempts >= this.maxAttempts ? 'dead' : 'pending';
        await this.db
          .update(integrationOutbox)
          .set({ status, lastError, updatedAt: this.now(), nextAttemptAt: new Date(this.now().getTime() + this.delayFor(row.attempts)) })
          .where(eq(integrationOutbox.id, id));
        if (status === 'pending') summary.retried++;
        else if (status === 'rejected') summary.rejected++;
        else summary.dead++;
        this.logger.warn({ eventId: row.eventId, attempts: row.attempts, status, code: ident?.code ?? null }, 'Registro de tokens: envio ao Kiryat Ident falhou');
      }
    }
    return summary;
  }
}
