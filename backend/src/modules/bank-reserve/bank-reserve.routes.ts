import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import type { BankReserveService } from './bank-reserve.service.js';

/** Rotas do lastro bancário off-chain (PROMPT_MESTRE v6). ADITIVO. */

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest('INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

const SetBalanceSchema = z.object({
  availableUsd: z.union([z.number(), z.string()]).optional(),
  minUsd: z.union([z.number(), z.string()]).optional(),
  invalid: z.boolean().optional(),
  reason: z.string().max(200).optional(),
});

const ReleaseSchema = z.object({
  amountTokens: z.union([z.number(), z.string()]),
  recipient: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/).optional(),
});

/** Converte tokens inteiros (string/number) para unidades-base. */
function toBaseUnits(amount: number | string, decimals: number): bigint {
  const [i = '0', f = ''] = String(amount).trim().split('.');
  const frac = (f + '0'.repeat(decimals)).slice(0, decimals);
  return BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt(frac || '0');
}

export function bankReserveRoutes(
  service: BankReserveService,
  tokenDecimals: number,
  guards: { write: RequestHandler },
): Router {
  const r = Router();

  // Em produção (Vercel) o módulo de lastro depende de um RPC local/oráculos que
  // não existem — as leituras falham. Degradamos para 200 "indisponível" em vez de
  // 500 para não inundar o console do front com o polling de 6s.
  r.get('/status', async (_req, res) => {
    try {
      res.json(await service.status());
    } catch {
      res.json({
        enabled: false,
        available: false,
        holderCnpj: '—',
        oracle: { threshold: 0, operators: [] },
        credentialsVersion: 0,
        credentialsRevoked: false,
      });
    }
  });

  r.get('/view', async (_req, res) => {
    try {
      res.json(await service.view());
    } catch {
      res.json({ available: false, registered: false, account: null, liquidity: null, mock: null });
    }
  });

  // Dev: ajusta o saldo simulado (depositar/sacar/forçar inválido).
  r.post('/mock-balance', guards.write, async (req, res, next) => {
    try {
      res.json(service.setMockBalance(parse(SetBalanceSchema, req.body)));
    } catch (err) {
      next(err);
    }
  });

  // Puxa o saldo, assina (M-de-N) e submete a atestação on-chain.
  r.post('/attest', guards.write, async (_req, res, next) => {
    try {
      res.json(await service.attest());
    } catch (err) {
      next(err);
    }
  });

  // Libera tokens lastreado pelo banco.
  r.post('/release', guards.write, async (req, res, next) => {
    try {
      const data = parse(ReleaseSchema, req.body);
      res.json(await service.release(toBaseUnits(data.amountTokens, tokenDecimals), data.recipient));
    } catch (err) {
      next(err);
    }
  });

  // Reavalia status (permissionless on-chain): VENCIDO/SUB_LASTREADO.
  r.post('/refresh', async (_req, res, next) => {
    try {
      res.json(await service.refresh());
    } catch (err) {
      next(err);
    }
  });

  return r;
}
