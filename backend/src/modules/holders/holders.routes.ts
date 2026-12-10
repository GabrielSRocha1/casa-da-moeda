import { Router, type RequestHandler } from 'express';
import { NATIVE_TOKENS } from '../../config/constants.js';
import { badRequest, badGateway } from '../../shared/errors.js';
import { asyncHandler } from '../../shared/http.js';
import type { SolanaRpcClient } from '../tokens/solana-rpc.js';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MINT_BY_SYMBOL = new Map(NATIVE_TOKENS.map((t) => [t.symbol.toUpperCase(), t.mint as string]));

/**
 * GET /api/holders/:mintOrSymbol  → top holders de um token SPL (somente leitura, sem keypair).
 * Lê direto da RPC pública (getTokenLargestAccounts + getTokenSupply) — serve os ativos nativos
 * (BDC/VRC/ESCT, mainnet) e qualquer mint da rede configurada em SOLANA_RPC_URL.
 *
 * Resposta: { mint, supply, decimals, count, holders: [{ address, amount, uiAmount, pct(0-100) }] }
 * (mesmo shape que o "Mapa de Holders" do contrato.html consome).
 */
export function holdersRoutes(rpc: SolanaRpcClient, guards: { write: RequestHandler }): Router {
  const router = Router();

  router.get(
    '/:mintOrSymbol',
    guards.write,
    asyncHandler(async (req, res) => {
      let mint = String(req.params.mintOrSymbol || '').trim();
      if (!BASE58.test(mint)) {
        const resolved = MINT_BY_SYMBOL.get(mint.toUpperCase());
        if (!resolved) throw badRequest('INVALID_MINT', 'Informe um endereço de mint (base58) ou um símbolo nativo (BDC, VRC, ESCT).');
        mint = resolved;
      }
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));

      let supply, largest;
      try {
        [supply, largest] = await Promise.all([rpc.getTokenSupply(mint), rpc.getTokenLargestAccounts(mint)]);
      } catch (err) {
        const m = err instanceof Error ? err.message : '';
        // A RPC pública da Solana estrangula getTokenLargestAccounts (429).
        if (/too many requests|429|rate limit/i.test(m)) {
          throw badGateway('HOLDERS_RPC_LIMITED', 'A RPC configurada não permite listar holders (limite atingido). Defina SOLANA_RPC_URL para uma RPC dedicada (ex.: Helius, QuickNode, Triton).');
        }
        throw badGateway('HOLDERS_RPC_ERROR', 'Não foi possível ler os holders na rede agora (RPC indisponível ou mint inexistente). Tente novamente.');
      }

      const total = BigInt(supply.amount || '0');
      const holders = largest
        .filter((a) => {
          try { return BigInt(a.amount) > 0n; } catch { return false; }
        })
        .slice(0, limit)
        .map((a) => ({
          address: a.address,
          amount: a.amount,
          uiAmount: a.uiAmountString ?? null,
          // percentual do circulante, 0-100 (mesma escala do /api/factory/holders)
          pct: total === 0n ? 0 : Number((BigInt(a.amount) * 1_000_000n) / total) / 10_000,
        }));

      res.json({ mint, supply: supply.amount, decimals: supply.decimals, count: holders.length, holders });
    }),
  );

  return router;
}
