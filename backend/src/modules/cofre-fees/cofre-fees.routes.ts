import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import type { CofreFeesService } from './cofre-fees.service.js';

/** Rotas das Taxas de Transações do cofre (Casa da Moeda). ADITIVO. */
const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'endereço base58 inválido');

const CreateSchema = z.object({
  tokenMint: base58,
  model: z.enum(['off', 'unica', 'evolutiva']),
  casaRecipient: base58.nullable().optional(),
});

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest('INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export function cofreFeesRoutes(service: CofreFeesService, guards: { webhook: RequestHandler; write: RequestHandler }): Router {
  const r = Router();

  r.get('/:mint', async (req, res, next) => {
    try {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(req.params.mint)) throw badRequest('INVALID_MINT', 'mint inválido.');
      res.json(await service.get(req.params.mint));
    } catch (err) {
      next(err);
    }
  });

  // Write-once: define as taxas imutáveis do cofre na criação do pool.
  r.post('/', guards.webhook, guards.write, async (req, res, next) => {
    try {
      const data = parse(CreateSchema, req.body);
      res.json(await service.create({ ...data, casaRecipient: data.casaRecipient ?? null }));
    } catch (err) {
      next(err);
    }
  });

  return r;
}
