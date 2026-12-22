import { createHash } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { IntegrationOutboxRow } from '../../db/integration-schema.js';
import { badRequest, forbidden } from '../../shared/errors.js';
import { asyncHandler, ok } from '../../shared/http.js';
import type { AuthService } from '../auth/auth.service.js';
import { tokenIssuedEventId, type KutrNetwork } from './kutr.js';
import type { CreationValidation, RegistryOutbox } from './outbox.service.js';

const bearerToken = (h: string | undefined) => (h && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '');

/** Referência OPACA e estável do titular no Kiryat Ident. Não é o id do banco, nem e-mail, nem documento. */
export const issuerRefOf = (userId: string) => 'usr_' + createHash('sha256').update(`kutr-issuer:${userId}`).digest('hex').slice(0, 24);

export type RegistrationStage = 'awaiting_confirmation' | 'sending' | 'registered' | 'rejected' | 'dead';

/** Visão pública do andamento. Mantém separados: confirmação na rede, registro de identidade e verificação. */
export function registrationView(row: IntegrationOutboxRow) {
  const p = row.payload as { event?: unknown; validation?: CreationValidation };
  const r = row.result as { asset?: { status?: Record<string, { state: string }> } } | null;
  const stage: RegistrationStage = row.status === 'sent' ? 'registered' : row.status === 'rejected' ? 'rejected' : row.status === 'dead' ? 'dead' : p.event ? 'sending' : 'awaiting_confirmation';
  const s = r?.asset?.status;
  return {
    assetId: row.assetId,
    eventId: row.eventId,
    stage,
    attempts: row.attempts,
    lastError: row.lastError,
    capturedAt: row.createdAt,
    registeredAt: row.sentAt,
    /** Conferência on-chain feita pelo Kiryat Bit antes do envio (null enquanto a transação não finaliza). */
    validation: p.validation ?? null,
    /** O que o Kiryat Ident respondeu. Registrada NÃO significa verificada. */
    identity: s ? { confirmation: s.confirmation?.state ?? null, registration: s.identityRegistration?.state ?? null, verification: s.identityVerification?.state ?? null } : null,
  };
}

export interface RegistrationRoutesOptions {
  auth: AuthService;
  /** null = integração desligada (IDENT_ENABLED=false): as rotas respondem `enabled: false` e nada é gravado. */
  outbox: RegistryOutbox | null;
  network: KutrNetwork;
  /** Quem pode criar tokens na plataforma (mesma lista que libera a página do contrato). */
  allowedEmails: string[];
  /** Protege o disparo manual/agendado do processamento da fila. */
  processGuard: RequestHandler;
}

/**
 * Encaminhamento de tokens criados ao Kiryat Ident (Kiryat Universal Token Registry).
 * NÃO participa da criação: é chamado DEPOIS que a transação já foi enviada pela carteira do usuário.
 * Falha aqui nunca desfaz nem bloqueia a criação do token.
 */
export function registrationRoutes(o: RegistrationRoutesOptions): Router {
  const r = Router();
  const allowed = new Set(o.allowedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const user = async (authorization: string | undefined) => {
    const u = await o.auth.userFromToken(bearerToken(authorization));
    if (!allowed.has(u.email.toLowerCase())) throw forbidden('CONTRATO_FORBIDDEN', 'Acesso ao contrato restrito a usuários autorizados.');
    return u;
  };

  r.post(
    '/created',
    asyncHandler(async (req, res) => {
      const u = await user(req.header('authorization'));
      if (!o.outbox) return ok(res, { enabled: false });
      const b = (req.body ?? {}) as Record<string, unknown>;
      const declared = { ...(typeof b.name === 'string' && b.name ? { name: b.name } : {}), ...(typeof b.symbol === 'string' && b.symbol ? { symbol: b.symbol } : {}), ...(typeof b.decimals === 'number' ? { decimals: b.decimals } : {}) };
      const { created, row } = await o.outbox.captureCreation({
        // Nome neutro: nenhum dado pessoal sai do Bit. O tipo vem só do TAMANHO do documento já cadastrado (CPF/CNPJ).
        issuer: { externalRef: issuerRefOf(u.id), name: `Emissor ${issuerRefOf(u.id).slice(-8)}`, subjectType: u.cpfCnpj && u.cpfCnpj.length === 14 ? 'legal_entity' : 'natural_person' },
        capture: { network: o.network, mintAddress: b.mint, creationSignature: b.signature, ...(Object.keys(declared).length ? { declared } : {}) },
      });
      // Tenta já (a transação pode ainda não estar finalizada: nesse caso fica aguardando e o acompanhamento reprocessa).
      await o.outbox.processDue({ eventId: row.eventId, limit: 1 }).catch(() => undefined);
      return ok(res, { enabled: true, created, ...registrationView(await o.outbox.get(row.eventId)) }, undefined, created ? 201 : 200);
    }),
  );

  r.get(
    '/created/:mint',
    asyncHandler(async (req, res) => {
      await user(req.header('authorization'));
      if (!o.outbox) return ok(res, { enabled: false });
      const mint = String(req.params.mint ?? '');
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw badRequest('INVALID_MINT', 'Endereço de mint inválido.');
      const eventId = tokenIssuedEventId(o.network, mint);
      await o.outbox.get(eventId); // 404 se nunca foi capturado
      await o.outbox.processDue({ eventId, limit: 1 }).catch(() => undefined); // só age se a espera já venceu
      return ok(res, { enabled: true, ...registrationView(await o.outbox.get(eventId)) });
    }),
  );

  // Reprocessamento da fila (agendador/operador). Protegido pelo mesmo segredo das rotas de escrita do contrato.
  r.post(
    '/registry/process',
    o.processGuard,
    asyncHandler(async (_req, res) => {
      if (!o.outbox) return ok(res, { enabled: false });
      return ok(res, await o.outbox.processDue({ limit: 25 }));
    }),
  );

  return r;
}
