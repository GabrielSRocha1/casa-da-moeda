import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import {
  Connection,
  PublicKey,
  VersionedTransaction,
  TransactionMessage,
  ComputeBudgetProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as M from "./math";
import { configPda, poolPda, reserveVaultPda, feeVaultPda, ata, lockedVault } from "./pdas";

export const POOL_ERRORS: Record<string, string> = {
  ZeroAmount: "Valor deve ser maior que zero.",
  ZeroOutput: "Operação resultaria em zero.",
  MathOverflow: "Estouro aritmético.",
  DivByZero: "Divisão por zero.",
  Unauthorized: "Operação não autorizada.",
  InvalidFeeBps: "Taxa acima do limite (máximo 5%).",
  ReserveMintNotAllowed: "Moeda de lastro não autorizada.",
  SlippageExceeded: "Slippage excedido.",
  BuyPaused: "Compras e injeções estão pausadas.",
  NoCirculatingSupply: "Sem circulante: injeção bloqueada.",
  InsufficientReserve: "Reserva de lastro insuficiente.",
  InsufficientInventory: "Estoque de tokens no cofre insuficiente.",
  ForbiddenTokenExtension: "Extensão Token-2022 proibida.",
  MintAuthorityNotBurned: "A Mint Authority não foi queimada.",
  FreezeAuthorityPresent: "O token possui freeze authority.",
  SupplyMismatch: "Supply difere do cofre travado.",
};
// ordem do errors.rs (códigos a partir de 6000)
const ERR_ORDER = [
  "ZeroAmount", "ZeroOutput", "MathOverflow", "DivByZero", "Unauthorized", "InvalidFeeBps",
  "InvalidDecimals", "InvalidPrice", "InvalidDeposit", "SameMint", "ReserveMintNotAllowed",
  "AllowlistFull", "InvalidIssuer", "MintAuthorityNotBurned", "FreezeAuthorityPresent",
  "SupplyMismatch", "InvalidReleased", "ForbiddenTokenExtension", "SlippageExceeded",
  "BuyPaused", "NoCirculatingSupply", "InsufficientReserve", "InsufficientInventory",
  "NotPendingFeeAuthority", "AccountingMismatch",
];

function translateLogs(logs: string[] | null, err: any): string {
  const txt = (logs || []).join("\n");
  let m = txt.match(/Error Code:\s*(\w+)/);
  if (m && POOL_ERRORS[m[1]]) return POOL_ERRORS[m[1]];
  const hex = txt.match(/custom program error:\s*0x([0-9a-fA-F]+)/);
  const num = typeof err === "object" && err ? JSON.stringify(err).match(/"Custom":\s*(\d+)/) : null;
  const code = hex ? parseInt(hex[1], 16) : num ? parseInt(num[1], 10) : null;
  if (code != null) {
    const name = ERR_ORDER[code - 6000];
    if (name) return POOL_ERRORS[name] || name;
    return "Erro on-chain (código " + code + ").";
  }
  return "Falha na simulação.";
}

export interface PoolView {
  pool: string; tokenMint: string; reserveMint: string;
  tokenDecimals: number; reserveDecimals: number;
  totalSupply: string; circulatingSupply: string; reserveBalance: string; feeBalance: string;
  initialPrice: string; feeBps: number; buyPaused: boolean;
  price: string; priceVsInitial: string; releasedPct: string; stockTokens: string;
  lockedTokenVault: string; reserveVault: string; feeVault: string;
}

export class PoolSdk {
  readonly program: anchor.Program;
  readonly programId: PublicKey;
  constructor(public connection: Connection, idl: anchor.Idl) {
    const wallet = { publicKey: PublicKey.default, signTransaction: async (t: any) => t, signAllTransactions: async (t: any) => t } as any;
    const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });
    this.program = new anchor.Program(idl, provider);
    this.programId = this.program.programId;
  }

  async reserveTokenProgram(reserveMint: PublicKey): Promise<PublicKey> {
    const info = await this.connection.getAccountInfo(reserveMint);
    if (!info) throw new Error("Mint de lastro não encontrado.");
    return info.owner;
  }

  async getPool(tokenMint: PublicKey, reserveMint: PublicKey): Promise<PoolView> {
    const pool = poolPda(this.programId, tokenMint, reserveMint);
    const ps: any = await (this.program.account as any).poolState.fetch(pool);
    const reserve = BigInt(ps.reserveBalance.toString());
    const circ = BigInt(ps.circulatingSupply.toString());
    const total = BigInt(ps.totalSupply.toString());
    const dec = ps.tokenDecimals;
    const initialPrice = BigInt(ps.initialPrice.toString());
    const price = M.currentPriceScaled(reserve, circ, dec, initialPrice);
    const priceVsInitial = initialPrice === 0n ? "0" : ((price * 10000n) / (initialPrice * M.PRICE_SCALE)).toString(); // × 1e4 (bps)
    const releasedPct = total === 0n ? "0" : ((circ * 10000n) / total).toString(); // em bps
    const stock = total - circ;
    return {
      pool: pool.toBase58(), tokenMint: tokenMint.toBase58(), reserveMint: reserveMint.toBase58(),
      tokenDecimals: dec, reserveDecimals: ps.reserveDecimals,
      totalSupply: total.toString(), circulatingSupply: circ.toString(), reserveBalance: reserve.toString(), feeBalance: ps.feeBalance.toString(),
      initialPrice: initialPrice.toString(), feeBps: ps.feeBps, buyPaused: ps.buyPaused,
      price: price.toString(), priceVsInitial, releasedPct, stockTokens: stock.toString(),
      lockedTokenVault: ps.lockedTokenVault.toBase58(), reserveVault: ps.reserveVault.toBase58(), feeVault: ps.feeVault.toBase58(),
    };
  }

  async quote(side: "buy" | "sell", tokenMint: PublicKey, reserveMint: PublicKey, amount: bigint, slippageBps: number) {
    const v = await this.getPool(tokenMint, reserveMint);
    const reserve = BigInt(v.reserveBalance), circ = BigInt(v.circulatingSupply), dec = v.tokenDecimals, ip = BigInt(v.initialPrice);
    const priceBefore = M.currentPriceScaled(reserve, circ, dec, ip).toString();
    if (side === "buy") {
      const q = M.quoteBuy(amount, circ, reserve, dec, ip, v.feeBps);
      const minOut = M.applySlippage(q.tokensOut, slippageBps);
      const priceAfter = M.currentPriceScaled(reserve + q.net, circ + q.tokensOut, dec, ip).toString();
      return { side, amountIn: amount.toString(), fee: q.feeAmt.toString(), net: q.net.toString(), tokensOut: q.tokensOut.toString(), minOut: minOut.toString(), priceBefore, priceAfter };
    } else {
      const q = M.quoteSell(amount, reserve, circ);
      const minOut = M.applySlippage(q.amountOut, slippageBps);
      const priceAfter = M.currentPriceScaled(reserve - q.amountOut, circ - amount, dec, ip).toString();
      return { side, tokensIn: amount.toString(), amountOut: q.amountOut.toString(), minOut: minOut.toString(), priceBefore, priceAfter };
    }
  }

  private async swapIx(action: "buy" | "sell" | "inject", user: PublicKey, tokenMint: PublicKey, reserveMint: PublicKey, amount: bigint, slippageBps: number): Promise<TransactionInstruction> {
    const pool = poolPda(this.programId, tokenMint, reserveMint);
    const reserveProg = await this.reserveTokenProgram(reserveMint);
    const reserveVault = reserveVaultPda(this.programId, pool);
    const feeVault = feeVaultPda(this.programId, pool);
    const locked = lockedVault(tokenMint, pool);
    const userReserve = ata(reserveMint, user, reserveProg);
    if (action === "buy") {
      const q: any = await this.quote("buy", tokenMint, reserveMint, amount, slippageBps);
      return this.program.methods.buyTokens(new BN(amount.toString()), new BN(q.minOut)).accountsPartial({
        buyer: user, pool, tokenMint, reserveMint, lockedTokenVault: locked, reserveVault, feeVault,
        buyerTokenAccount: ata(tokenMint, user, TOKEN_2022_PROGRAM_ID), buyerReserveAccount: userReserve,
        tokenProgram: TOKEN_2022_PROGRAM_ID, reserveTokenProgram: reserveProg, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: anchor.web3.SystemProgram.programId,
      }).instruction();
    } else if (action === "sell") {
      const q: any = await this.quote("sell", tokenMint, reserveMint, amount, slippageBps);
      return this.program.methods.sellTokens(new BN(amount.toString()), new BN(q.minOut)).accountsPartial({
        seller: user, pool, tokenMint, reserveMint, lockedTokenVault: locked, reserveVault,
        sellerTokenAccount: ata(tokenMint, user, TOKEN_2022_PROGRAM_ID), sellerReserveAccount: userReserve,
        tokenProgram: TOKEN_2022_PROGRAM_ID, reserveTokenProgram: reserveProg, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: anchor.web3.SystemProgram.programId,
      }).instruction();
    } else {
      return this.program.methods.injectLiquidity(new BN(amount.toString())).accountsPartial({
        depositor: user, pool, tokenMint, reserveMint, reserveVault, depositorReserveAccount: userReserve, reserveTokenProgram: reserveProg,
      }).instruction();
    }
  }

  /** Monta transação v0 NÃO ASSINADA (base64), feePayer=user, com simulação prévia. */
  async buildTx(action: "buy" | "sell" | "inject", user: PublicKey, tokenMint: PublicKey, reserveMint: PublicKey, amount: bigint, slippageBps: number) {
    const ix = await this.swapIx(action, user, tokenMint, reserveMint, amount, slippageBps);
    const cu = ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions: [cu, ix] }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    let simulation: any;
    try {
      const sim = await this.connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
      simulation = sim.value.err
        ? { ok: false, unitsConsumed: sim.value.unitsConsumed ?? null, error: translateLogs(sim.value.logs, sim.value.err) }
        : { ok: true, unitsConsumed: sim.value.unitsConsumed ?? null };
    } catch (e: any) {
      simulation = { ok: false, error: e.message || String(e) };
    }
    return {
      tx: Buffer.from(tx.serialize()).toString("base64"),
      blockhash,
      lastValidBlockHeight,
      feePayer: user.toBase58(),
      simulation,
    };
  }
}

export { translateLogs };
