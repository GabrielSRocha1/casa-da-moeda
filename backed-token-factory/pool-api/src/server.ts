/**
 * API REST NÃO-CUSTODIAL do Pool de Liquidez.
 * Nunca assina nem recebe chave privada: /build-tx devolve transação v0 base64
 * para o usuário assinar localmente. u64/u128 trafegam como string.
 */
import express, { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { Connection, PublicKey } from "@solana/web3.js";
import * as anchor from "@coral-xyz/anchor";
import { PoolSdk, getHolders, getHistory, configPda } from "../../sdk/src";

export interface ApiConfig {
  rpcUrl: string;
  cluster: "devnet" | "mainnet" | "localnet";
  corsOrigins: string[]; // allowlist; vazio = libera (apenas dev)
}

const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "endereço base58 inválido");
const amountStr = z.string().regex(/^\d+$/, "valor deve ser inteiro em string");
const slippage = z.coerce.number().int().min(0).max(5000).default(50);

function err(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ code, message });
}

export function createApp(cfg: ApiConfig, idl: anchor.Idl) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));

  // CORS por allowlist (fixo por env)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (cfg.corsOrigins.length === 0 || (origin && cfg.corsOrigins.includes(origin))) {
      res.setHeader("Access-Control-Allow-Origin", origin || "*");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  const conn = new Connection(cfg.rpcUrl, "confirmed");
  const sdk = new PoolSdk(conn, idl as anchor.Idl);

  async function defaultReserve(): Promise<PublicKey> {
    const cfgAcc: any = await (sdk.program.account as any).globalConfig.fetch(configPda(sdk.programId));
    return cfgAcc.reserveMints[0];
  }
  async function resolveMints(req: Request): Promise<{ token: PublicKey; reserve: PublicKey }> {
    const token = new PublicKey(pubkey.parse(req.params.mint));
    const r = req.query.reserve as string | undefined;
    const reserve = r ? new PublicKey(pubkey.parse(r)) : await defaultReserve();
    return { token, reserve };
  }

  app.get("/health", (_req, res) => res.json({ ok: true, cluster: cfg.cluster, programId: sdk.programId.toBase58() }));

  app.get("/api/v1/pool/:mint", async (req, res, next) => {
    try {
      const { token, reserve } = await resolveMints(req);
      res.json(await sdk.getPool(token, reserve));
    } catch (e) { next(e); }
  });

  app.get("/api/v1/pool/:mint/quote", async (req, res, next) => {
    try {
      const { token, reserve } = await resolveMints(req);
      const side = z.enum(["buy", "sell"]).parse(req.query.side);
      const amount = BigInt(amountStr.parse(req.query.amount));
      const slip = slippage.parse(req.query.slippageBps);
      res.json(await sdk.quote(side, token, reserve, amount, slip));
    } catch (e) { next(e); }
  });

  const BuildTxBody = z.object({
    action: z.enum(["buy", "sell", "inject"]),
    user: pubkey,
    amount: amountStr,
    slippageBps: z.number().int().min(0).max(5000).default(50),
  });
  app.post("/api/v1/pool/:mint/build-tx", async (req, res, next) => {
    try {
      const { token, reserve } = await resolveMints(req);
      const body = BuildTxBody.parse(req.body);
      const out = await sdk.buildTx(body.action, new PublicKey(body.user), token, reserve, BigInt(body.amount), body.slippageBps);
      res.json(out);
    } catch (e) { next(e); }
  });

  app.get("/api/v1/pool/:mint/holders", async (req, res, next) => {
    try {
      const { token, reserve } = await resolveMints(req);
      const v = await sdk.getPool(token, reserve);
      const exclude = [new PublicKey(v.lockedTokenVault), new PublicKey(v.pool), new PublicKey(v.reserveVault), new PublicKey(v.feeVault)];
      res.json({ circulating: v.circulatingSupply, holders: await getHolders(conn, token, exclude, BigInt(v.circulatingSupply)) });
    } catch (e) { next(e); }
  });

  app.get("/api/v1/pool/:mint/history", async (req, res, next) => {
    try {
      const { token, reserve } = await resolveMints(req);
      const limit = Math.min(100, Number(req.query.limit) || 50);
      res.json({ events: await getHistory(sdk, token, reserve, limit) });
    } catch (e) { next(e); }
  });

  // erros padronizados { code, message }
  app.use((e: any, _req: Request, res: Response, _next: NextFunction) => {
    if (e instanceof z.ZodError) return err(res, 400, "ValidationError", e.errors.map((x) => x.message).join("; "));
    const msg = e?.message || String(e);
    if (process.env.POOL_API_DEBUG) console.error("API error:", msg);
    if (/Account does not exist|could not find/i.test(msg)) return err(res, 404, "PoolNotFound", "Pool não encontrado para este mint/lastro.");
    err(res, 500, "InternalError", msg);
  });

  return app;
}

// entrypoint
if (require.main === module) {
  const cfg: ApiConfig = {
    rpcUrl: process.env.POOL_RPC_URL || "https://api.devnet.solana.com",
    cluster: (process.env.POOL_CLUSTER as any) || "devnet",
    corsOrigins: (process.env.POOL_CORS_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  };
  const port = Number(process.env.POOL_API_PORT || 3334);
  // lazy require: só no entrypoint (evita exigir o JSON quando importado como módulo)
  const idl = require("../../idl/liquidity_pool.json");
  createApp(cfg, idl).listen(port, () => console.log(`pool-api ${cfg.cluster} em :${port}`));
}
