import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import type { Logger } from '../../shared/logger.js';
import type { KuspRegistryService } from '../kusp/registry.service.js';
import type { FactoryClient } from './factory-client.js';
import { getMarkets } from './markets.js';

const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'endereço base58 inválido');
const uintStr = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]);
const posStr = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]);

const InitPoolSchema = z.object({
  name: z.string().max(32).optional(),
  symbol: z.string().max(10).optional(),
  uri: z.string().max(200).optional(),
  quoteMint: base58.optional(),
  tokenDecimals: z.number().int().min(0).max(9),
  maxSupply: posStr,
  initialPrice: posStr,
  /** Carteira da Casa da Moeda (recebe 1% imutável). Default: o signer do backend. */
  casaRecipient: base58.optional(),
  /** Carteira de taxa 1 (recebe feeBps1 do 1% extra). Default: a carteira da Casa. */
  feeRecipient1: base58.optional(),
  feeBps1: z.number().int().min(0).max(100).optional(),
  /** Carteira de taxa 2 opcional (recebe feeBps2). */
  feeRecipient2: base58.optional(),
  feeBps2: z.number().int().min(0).max(100).optional(),
  simulate: z.boolean().optional(),
});

const BuySchema = z.object({
  tokenMint: base58,
  quoteIn: posStr,
  minTokensOut: uintStr.optional(),
  simulate: z.boolean().optional(),
});

const SellSchema = z.object({
  tokenMint: base58,
  tokensIn: posStr,
  minQuoteOut: uintStr.optional(),
  simulate: z.boolean().optional(),
});

// Monta a tx (não assina) para o USUÁRIO assinar — não-custodial.
const PoolTxSchema = InitPoolSchema.extend({ mint: base58, authority: base58 });
const amountUi = z.union([z.number().positive(), z.string().regex(/^\d*\.?\d+$/)]);
const BuyTxSchema = z.object({ tokenMint: base58, buyer: base58, quoteIn: posStr.optional(), quoteUi: amountUi.optional(), minTokensOut: uintStr.optional() });
const SellTxSchema = z.object({ tokenMint: base58, seller: base58, tokensIn: posStr.optional(), tokensUi: amountUi.optional(), minQuoteOut: uintStr.optional() });

const PausedSchema = z.object({ tokenMint: base58, paused: z.boolean() });

// Auto-registro no KUSP: símbolo é o código global do ativo; nome e preço de referência opcionais.
const KuspRegisterSchema = z.object({
  mint: base58,
  symbol: z.string().trim().min(1).max(10),
  name: z.string().trim().max(60).optional(),
  referencePrice: z.string().regex(/^\d+(\.\d+)?$/).optional(),
});

function parse<T>(schema: z.ZodSchema<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw badRequest('INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return r.data;
}

/**
 * Rotas do programa on-chain `mastter_factory` (modelo Cofre de Cunhagem Evolutiva).
 * `guards.webhook` + `guards.write` protegem as rotas de escrita (custodiais).
 */
export function factoryRoutes(
  factory: FactoryClient,
  guards: { webhook: RequestHandler; write: RequestHandler },
  opts: { kuspRegistry: KuspRegistryService | null; logger: Logger } = { kuspRegistry: null, logger: console as unknown as Logger },
): Router {
  const r = Router();
  const write: RequestHandler[] = [guards.webhook, guards.write];

  // Mapeia o cluster on-chain para a key da rede no KUSP.
  const kuspChainKey = () =>
    factory.cluster === 'mainnet' ? 'solana-mainnet' : factory.cluster === 'testnet' ? 'solana-testnet' : 'solana-devnet';

  /**
   * Registra (idempotente) um token da Cunhagem como ativo DRAFT no KUSP.
   * Verifica o pool on-chain antes (getPool lança se não existir) e usa o token_vault
   * do cofre como treasuryAddress (inventário pré-cunhado que o KUSP lê como "cofre").
   */
  async function autoRegisterKusp(mint: string, symbol: string, name?: string, referencePrice?: string) {
    if (!opts.kuspRegistry) return { enabled: false as const };
    const pool = await factory.getPool(mint);
    const result = await opts.kuspRegistry.ensureFactoryRegistration('system:factory-autoregister', {
      assetCode: symbol,
      name: name || symbol,
      symbol,
      decimals: Number(pool.tokenDecimals),
      mint,
      treasuryAddress: pool.tokenVault,
      chainKey: kuspChainKey(),
      referencePrice,
    });
    return { enabled: true as const, ...result };
  }

  r.get('/status', async (_req, res, next) => {
    try {
      res.json(await factory.status());
    } catch (err) {
      next(err);
    }
  });

  // Dados de mercado p/ o terminal: majors reais (CoinGecko) + tokens on-chain.
  r.get('/markets', async (_req, res, next) => {
    try {
      res.json(await getMarkets());
    } catch (err) {
      next(err);
    }
  });

  // Top holders reais on-chain de um mint (para o mapa de holders).
  r.get('/holders/:mint', async (req, res, next) => {
    try {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(req.params.mint)) throw badRequest('INVALID_MINT', 'mint inválido.');
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      res.json(await factory.getHolders(req.params.mint, limit));
    } catch (err) {
      next(err);
    }
  });

  // Lista todos os pools on-chain (para o seletor de moedas do swap no painel).
  r.get('/pools', async (_req, res, next) => {
    try {
      res.json({ pools: await factory.listPools() });
    } catch (err) {
      next(err);
    }
  });

  r.get('/pool/:mint', async (req, res, next) => {
    try {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(req.params.mint)) throw badRequest('INVALID_MINT', 'mint inválido.');
      res.json(await factory.getPool(req.params.mint));
    } catch (err) {
      // Caso comum: o mint não tem pool no mastter_factory (ex.: token criado pelo
      // criador de tokens, que não gera pool). Devolve 404 limpo em vez de 500.
      const msg = (err as Error)?.message || '';
      if (/does not exist|has no data|could not find|account not found|não existe/i.test(msg)) {
        return res.status(404).json({
          error: { code: 'POOL_NOT_FOUND', message: 'Nenhum pool de liquidez encontrado para este mint. Este token não possui um pool no mastter_factory — crie um pool antes de carregar.' },
        });
      }
      next(err);
    }
  });

  // Histórico de eventos do pool (criação/compra/venda/injeção), lido on-chain. Só-leitura.
  r.get('/pool/:mint/history', async (req, res, next) => {
    try {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(req.params.mint)) throw badRequest('INVALID_MINT', 'mint inválido.');
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      res.json(await factory.getHistory(req.params.mint, limit));
    } catch (err) {
      next(err);
    }
  });

  // Cria um novo token (supply 0) + pool.
  r.post('/pool', ...write, async (req, res, next) => {
    try {
      const data = parse(InitPoolSchema, req.body);
      const result = await factory.initializePool(data);
      // Auto-registro no KUSP (best-effort: não bloqueia nem falha a criação do token).
      if (!data.simulate && data.symbol && opts.kuspRegistry) {
        autoRegisterKusp(result.tokenMint, data.symbol, data.name).catch((err) =>
          opts.logger.warn({ err, mint: result.tokenMint }, 'KUSP auto-registro (custodial) falhou — ignorado'),
        );
      }
      res.status(data.simulate ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Auto-registro no KUSP de um token criado na Cunhagem (fluxo não-custodial do frontend).
  // Idempotente; verifica o pool on-chain. Sem guard de escrita: o próprio contrato on-chain
  // é a prova (getPool falha p/ mint sem pool) e o ativo nasce DRAFT, revisado pelo admin.
  r.post('/kusp-register', async (req, res, next) => {
    try {
      const data = parse(KuspRegisterSchema, req.body);
      if (!opts.kuspRegistry) return res.json({ enabled: false, registered: false });
      const out = await autoRegisterKusp(data.mint, data.symbol, data.name, data.referencePrice);
      const created = 'createdAsset' in out && (out.createdAsset || out.createdDeployment);
      res.status(created ? 201 : 200).json({ registered: !('skipped' in out && out.skipped), ...out });
    } catch (err) {
      // Lag de confirmação: o pool pode ainda não estar visível no RPC logo após criar.
      const msg = (err as Error)?.message || '';
      if (/does not exist|has no data|could not find|account not found|não existe/i.test(msg)) {
        return res.status(202).json({ registered: false, pending: true, reason: 'POOL_NOT_FOUND_YET' });
      }
      next(err);
    }
  });

  // Compra custodial: dinheiro entra, token sai.
  r.post('/buy', ...write, async (req, res, next) => {
    try {
      const data = parse(BuySchema, req.body);
      const result = await factory.buy(data);
      res.status(data.simulate ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Venda custodial: token volta ao cofre, USDC sai (única saída de USDC).
  r.post('/sell', ...write, async (req, res, next) => {
    try {
      const data = parse(SellSchema, req.body);
      const result = await factory.sell(data);
      res.status(data.simulate ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // NÃO-CUSTODIAL: monta a tx de criação do pool para o USUÁRIO assinar/pagar.
  r.post('/pool-tx', async (req, res, next) => {
    try {
      res.json(await factory.buildInitPoolTx(parse(PoolTxSchema, req.body)));
    } catch (err) {
      next(err);
    }
  });

  // NÃO-CUSTODIAL: monta a tx de compra para o USUÁRIO assinar (sem guard: não move fundos).
  r.post('/buy-tx', async (req, res, next) => {
    try {
      res.json(await factory.buildBuyTx(parse(BuyTxSchema, req.body)));
    } catch (err) {
      next(err);
    }
  });

  // NÃO-CUSTODIAL: monta a tx de venda para o USUÁRIO assinar.
  r.post('/sell-tx', async (req, res, next) => {
    try {
      res.json(await factory.buildSellTx(parse(SellTxSchema, req.body)));
    } catch (err) {
      next(err);
    }
  });

  // Pausa/retoma compras (vendas nunca pausam).
  r.post('/paused', ...write, async (req, res, next) => {
    try {
      const data = parse(PausedSchema, req.body);
      res.json(await factory.setPaused(data.tokenMint, data.paused));
    } catch (err) {
      next(err);
    }
  });

  return r;
}
