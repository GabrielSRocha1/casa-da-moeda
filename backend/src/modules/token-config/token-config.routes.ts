import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import type { TokenConfigService } from './token-config.service.js';

/**
 * Rotas do token "customizável" (novo modo do criador). ADITIVO.
 * POST protegido apenas por rate-limit (conteúdo do usuário, não custodial).
 */

const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'endereço base58 inválido');
const bps = z.number().int().min(0).max(10000);
// Parcela do USUÁRIO (0–900 = 0–9%). A Casa (1%) é cortada à parte, on-chain.
const feeBps = z.number().int().min(0).max(900);

const FeeRecipient = z.object({ wallet: base58, bps });

const CreateSchema = z.object({
  name: z.string().min(1).max(60),
  symbol: z.string().min(1).max(10),
  imageUrl: z.string().max(200).optional().or(z.literal('')),
  category: z.enum(['crypto_currency', 'utility_token']),
  standard: z.enum(['spl', 'token-2022']).default('spl'),
  revokeMint: z.boolean().default(false),
  revokeFreeze: z.boolean().default(false),
  revokeUpdate: z.boolean().default(false),
  transferFeeBps: feeBps.default(0),
  feeRecipients: z.array(FeeRecipient).max(4).default([]),
  antiWhaleEnabled: z.boolean().default(false),
  maxWalletBps: bps.default(0),
  maxTxBps: bps.default(0),
  antiWhaleExempt: z.array(base58).max(3).default([]),
  antiBotEnabled: z.boolean().default(false),
  antiBotWindowBlocks: z.number().int().min(0).max(1000).default(0),
  blacklistEnabled: z.boolean().default(false),
  blacklist: z.array(base58).max(500).default([]),
  creatorWallet: base58.optional(),
});

// PATCH: só campos mutáveis. Campos imutáveis são rejeitados no service (409).
const UpdateSchema = z
  .object({
    revokeMint: z.boolean(),
    revokeFreeze: z.boolean(),
    revokeUpdate: z.boolean(),
    transferFeeBps: feeBps,
    feeRecipients: z.array(FeeRecipient).max(4),
    antiWhaleEnabled: z.boolean(),
    maxWalletBps: bps,
    maxTxBps: bps,
    antiWhaleExempt: z.array(base58).max(3),
    antiBotEnabled: z.boolean(),
    antiBotWindowBlocks: z.number().int().min(0).max(1000),
    blacklistEnabled: z.boolean(),
    blacklist: z.array(base58).max(500),
    onchainMint: base58.nullable(),
    // imutáveis: aceitos no schema mas barrados no service se divergirem
    name: z.string().max(60),
    symbol: z.string().max(10),
    imageUrl: z.string().max(200),
    category: z.enum(['crypto_currency', 'utility_token']),
    standard: z.enum(['spl', 'token-2022']),
  })
  .partial();

const UUID = z.string().uuid();

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw badRequest('INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return r.data;
}

export function tokenConfigRoutes(service: TokenConfigService, guards: { write: RequestHandler }): Router {
  const r = Router();

  r.post('/', guards.write, async (req, res, next) => {
    try {
      const data = parse(CreateSchema, req.body);
      const created = await service.create({ ...data, imageUrl: data.imageUrl || undefined });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  r.get('/:id', async (req, res, next) => {
    try {
      const id = parse(UUID, req.params.id);
      res.json(await service.getById(id));
    } catch (err) {
      next(err);
    }
  });

  r.patch('/:id', guards.write, async (req, res, next) => {
    try {
      const id = parse(UUID, req.params.id);
      const patch = parse(UpdateSchema, req.body);
      res.json(await service.update(id, patch));
    } catch (err) {
      next(err);
    }
  });

  return r;
}
