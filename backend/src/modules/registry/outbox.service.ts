import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import bs58 from 'bs58';
import type { Logger } from 'pino';
import type { Database } from '../../db/client.js';
import { integrationOutbox, type IntegrationOutboxRow } from '../../db/integration-schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import type { CreationCheck, CreationInspector } from './creation-inspector.js';
import { IdentError, type IdentClient } from './ident-client.js';
import { z } from 'zod';
import { buildTokenIssuedEvent, fieldProblems, IssuerCandidateSchema, KUTR_NETWORKS, TOKEN_ISSUED_V2, TokenIssuedV2Schema, assetIdOf, tokenIssuedEventId, type IssuerCandidate, type KutrNetwork, type TokenIssuedV2 } from './kutr.js';

const DESTINATION = 'kiryat-ident';

export interface OutboxOptions {
  now?: () => Date;
  /** Tentativas antes de desistir (`dead`). */
  maxAttempts?: number;
  /** Espera após a 1ª falha; dobra a cada nova falha até `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Espera entre conferências enquanto a transação de criação ainda não está finalizada. */
  confirmationDelayMs?: number;
  /** Tempo máximo esperando a finalização; depois disso a captura vira `dead` (transação provavelmente descartada). */
  confirmationTimeoutMs?: number;
  /** Leitor da blockchain usado para confirmar criações capturadas. Sem ele, capturas ficam aguardando. */
  inspector?: CreationInspector | null;
}
export interface ProcessSummary {
  enabled: boolean;
  processed: number;
  sent: number;
  retried: number;
  rejected: number;
  dead: number;
  /** Criações capturadas cuja transação ainda não está finalizada na rede. */
  waiting: number;
}
/** O que o navegador informou ao criar. É só pista: tudo é reconferido na rede antes de virar evento. */
export interface CreationCapture {
  network: KutrNetwork;
  mintAddress: string;
  creationSignature: string;
  capturedAt: string;
  declared?: { name?: string; symbol?: string; decimals?: number };
}
export interface CreationValidation {
  checkedAt: string;
  checks: CreationCheck[];
  onchain?: { tokenProgram: string; tokenStandard: string; decimals: number; supplyRaw: string; name: string | null; symbol: string | null; metadataUri: string | null; poolAddress: string | null; slot: number; blockTime: string | null };
}
interface TokenIssuedPayload {
  issuer: IssuerCandidate;
  /** Presente quando o evento nasceu de uma captura do fluxo de criação. */
  capture?: CreationCapture;
  /** Ausente enquanto a criação capturada ainda não foi confirmada na rede. */
  event?: Omit<TokenIssuedV2, 'issuerId'>;
  validation?: CreationValidation;
}

const b58len = (len: number) => (v: string) => { try { return bs58.decode(v).length === len; } catch { return false; } };
export const CreationCaptureInputSchema = z
  .object({
    network: z.enum(KUTR_NETWORKS),
    mintAddress: z.string().refine(b58len(32), 'invalid_address'),
    creationSignature: z.string().refine(b58len(64), 'invalid'),
    declared: z.object({ name: z.string().max(64).optional(), symbol: z.string().max(12).optional(), decimals: z.number().int().min(0).max(36).optional() }).strict().optional(),
  })
  .strict();
const norm = (s: string | null | undefined) => (s ?? '').replace(/\0+$/g, '').trim();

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
  private readonly confirmationDelayMs: number;
  private readonly confirmationTimeoutMs: number;
  private readonly inspector: CreationInspector | null;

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
    this.confirmationDelayMs = opts.confirmationDelayMs ?? 10_000;
    this.confirmationTimeoutMs = opts.confirmationTimeoutMs ?? 30 * 60_000;
    this.inspector = opts.inspector ?? null;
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

  /**
   * Captura um token recém-criado (mint + assinatura da transação) para registro de identidade.
   * Nada é enviado ao Ident aqui: primeiro a transação precisa estar FINALIZADA e o token conferido na rede.
   * Idempotente por ativo: capturar de novo devolve a captura existente (a primeira vale).
   */
  async captureCreation(input: { issuer: unknown; capture: unknown }): Promise<{ created: boolean; row: IntegrationOutboxRow }> {
    const issuer = IssuerCandidateSchema.safeParse(input.issuer);
    if (!issuer.success) throw badRequest('INVALID_ISSUER', 'Candidato a emissor inválido.', { fields: fieldProblems(issuer.error) });
    const cap = CreationCaptureInputSchema.safeParse(input.capture);
    if (!cap.success) throw badRequest('INVALID_CAPTURE', 'Dados do token criado inválidos.', { fields: fieldProblems(cap.error) });
    const c = cap.data;
    const eventId = tokenIssuedEventId(c.network, c.mintAddress);
    const payload: TokenIssuedPayload = { issuer: issuer.data, capture: { network: c.network, mintAddress: c.mintAddress, creationSignature: c.creationSignature, capturedAt: this.now().toISOString(), ...(c.declared ? { declared: c.declared } : {}) } };
    const inserted = await this.db
      .insert(integrationOutbox)
      .values({ eventId, eventType: TOKEN_ISSUED_V2, destination: DESTINATION, assetId: assetIdOf(c.network, c.mintAddress), payload, nextAttemptAt: this.now(), createdAt: this.now(), updatedAt: this.now() })
      .onConflictDoNothing({ target: [integrationOutbox.destination, integrationOutbox.eventId] })
      .returning();
    if (inserted[0]) return { created: true, row: inserted[0] };
    return { created: false, row: await this.get(eventId) };
  }

  /**
   * Confirma na rede uma criação capturada e monta o evento. Devolve o que fazer com a linha:
   * `wait` (ainda não finalizada), `reject` (não serve como criação) ou `ready` (evento pronto para envio).
   */
  private async confirm(p: TokenIssuedPayload): Promise<{ kind: 'wait'; reason: string } | { kind: 'reject'; code: string; validation: CreationValidation } | { kind: 'ready'; event: Omit<TokenIssuedV2, 'issuerId'>; validation: CreationValidation }> {
    const cap = p.capture!;
    if (!this.inspector) return { kind: 'wait', reason: 'CHAIN_INSPECTOR_NOT_CONFIGURED' };
    const r = await this.inspector.inspect({ network: cap.network, mintAddress: cap.mintAddress, signature: cap.creationSignature });
    if (r.state === 'not_finalized') return { kind: 'wait', reason: 'AWAITING_FINALIZATION' };
    const checkedAt = this.now().toISOString();
    if (r.state === 'invalid') return { kind: 'reject', code: r.reason, validation: { checkedAt, checks: r.checks } };
    const checks = [...r.checks];
    const validation: CreationValidation = { checkedAt, checks, onchain: { tokenProgram: r.tokenProgram, tokenStandard: r.tokenStandard, decimals: r.decimals, supplyRaw: r.supplyRaw, name: r.name, symbol: r.symbol, metadataUri: r.metadataUri, poolAddress: r.poolAddress, slot: r.slot, blockTime: r.blockTime ? r.blockTime.toISOString() : null } };
    const fail = (code: string) => ({ kind: 'reject' as const, code, validation });
    // Identidade só existe se o token tem nome e símbolo NA REDE. O que o navegador declarou não substitui isso.
    if (!r.name || !r.symbol) return fail('TOKEN_WITHOUT_ONCHAIN_METADATA');
    // O contrato corta nome (32) e símbolo (10) ao gravar. Só quando o valor da rede está NO LIMITE um declarado mais longo
    // que começa por ele conta como o mesmo dado; abaixo do limite, qualquer diferença é divergência.
    const d = cap.declared ?? {};
    const same = (name: string, declared: string | number | undefined, onchain: string | number, cut = 0) => { if (declared === undefined) return true; const ok = typeof declared === 'number' ? declared === onchain : norm(declared) === norm(String(onchain)) || (cut > 0 && String(onchain).length >= cut && norm(declared).startsWith(norm(String(onchain)))); checks.push({ name, ok, ...(ok ? {} : { detail: `declarado "${declared}" ≠ rede "${onchain}"` }) }); return ok; };
    const okName = same('name_matches_declared', d.name, r.name, 32);
    const okSymbol = same('symbol_matches_declared', d.symbol, r.symbol, 10);
    const okDecimals = same('decimals_match_declared', d.decimals, r.decimals);
    if (!okName || !okSymbol || !okDecimals) return fail('DECLARED_DATA_DIFFERS_FROM_CHAIN');
    try {
      const event = buildTokenIssuedEvent({ network: cap.network, mintAddress: cap.mintAddress, name: r.name, symbol: r.symbol, decimals: r.decimals, supplyRaw: r.supplyRaw, creatorWallet: r.feePayer, creationSignature: cap.creationSignature, finalizedSlot: r.slot, ...(r.programId && r.poolAddress ? { programId: r.programId, poolAddress: r.poolAddress } : {}), deployer: r.feePayer, occurredAt: r.blockTime ?? this.now() });
      return { kind: 'ready', event, validation };
    } catch {
      // nome/símbolo on-chain fora do que o registro aceita (ex.: símbolo com espaço)
      return fail('ONCHAIN_DATA_NOT_ACCEPTED_BY_REGISTRY');
    }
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
  async processDue({ limit = 20, eventId }: { limit?: number; eventId?: string } = {}): Promise<ProcessSummary> {
    const summary: ProcessSummary = { enabled: this.client !== null, processed: 0, sent: 0, retried: 0, rejected: 0, dead: 0, waiting: 0 };
    if (!this.client) return summary; // integração desligada: os eventos ficam guardados, nada é enviado
    const due = await this.db
      .select({ id: integrationOutbox.id })
      .from(integrationOutbox)
      .where(and(eq(integrationOutbox.destination, DESTINATION), eq(integrationOutbox.status, 'pending'), lte(integrationOutbox.nextAttemptAt, this.now()), ...(eventId ? [eq(integrationOutbox.eventId, eventId)] : [])))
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
        let p = row.payload as TokenIssuedPayload;
        if (!p.event) {
          // Etapa 1: a criação capturada precisa estar finalizada e conferida na rede antes de qualquer envio.
          const c = await this.confirm(p);
          if (c.kind === 'wait') {
            // Esperar a rede não é falha de envio: não consome tentativa. O limite é o TEMPO desde a captura.
            const exhausted = this.now().getTime() - new Date(p.capture!.capturedAt).getTime() > this.confirmationTimeoutMs;
            await this.db.update(integrationOutbox).set({ attempts: Math.max(0, row.attempts - 1), status: exhausted ? 'dead' : 'pending', lastError: `${c.reason}: transação de criação ainda não finalizada na rede`, updatedAt: this.now(), nextAttemptAt: new Date(this.now().getTime() + this.confirmationDelayMs) }).where(eq(integrationOutbox.id, id));
            if (exhausted) summary.dead++; else summary.waiting++;
            continue;
          }
          if (c.kind === 'reject') {
            await this.db.update(integrationOutbox).set({ status: 'rejected', lastError: `${c.code}: a criação não passou na conferência on-chain`, payload: { ...p, validation: c.validation }, updatedAt: this.now() }).where(eq(integrationOutbox.id, id));
            summary.rejected++;
            this.logger.warn({ eventId: row.eventId, code: c.code }, 'Registro de tokens: criação recusada na conferência on-chain');
            continue;
          }
          p = { ...p, event: c.event, validation: c.validation };
          await this.db.update(integrationOutbox).set({ payload: p, updatedAt: this.now() }).where(eq(integrationOutbox.id, id));
        }
        const ev = p.event!;
        const { issuerId } = await this.client.ensureIssuer(p.issuer, ev.token.network);
        const out = await this.client.sendTokenIssued({ ...ev, issuerId });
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
