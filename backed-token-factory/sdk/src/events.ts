import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PoolSdk } from "./client";
import { poolPda } from "./pdas";

/**
 * Holders REAIS do mint (contas de token), excluindo os cofres/PDAs do pool,
 * com % sobre o circulante. Sem dados fictícios.
 */
export async function getHolders(
  conn: Connection,
  tokenMint: PublicKey,
  excludeOwners: PublicKey[],
  circulating: bigint
) {
  const largest = await conn.getTokenLargestAccounts(tokenMint);
  const exclude = new Set(excludeOwners.map((p) => p.toBase58()));
  const out: { account: string; owner: string; amount: string; pct: string }[] = [];
  for (const acc of largest.value) {
    const info = await conn.getParsedAccountInfo(acc.address);
    const owner: string | undefined = (info.value?.data as any)?.parsed?.info?.owner;
    if (!owner || exclude.has(owner) || exclude.has(acc.address.toBase58())) continue;
    const amt = BigInt(acc.amount);
    if (amt === 0n) continue;
    const pct = circulating === 0n ? "0" : ((amt * 10000n) / circulating).toString(); // bps
    out.push({ account: acc.address.toBase58(), owner, amount: amt.toString(), pct });
  }
  return out;
}

/** Histórico a partir dos eventos on-chain (parse dos logs das transações do pool). */
export async function getHistory(sdk: PoolSdk, tokenMint: PublicKey, reserveMint: PublicKey, limit = 50) {
  const pool = poolPda(sdk.programId, tokenMint, reserveMint);
  const sigs = await sdk.connection.getSignaturesForAddress(pool, { limit });
  const parser = new anchor.EventParser(sdk.programId, sdk.program.coder);
  const events: any[] = [];
  for (const s of sigs) {
    const tx = await sdk.connection.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx?.meta?.logMessages) continue;
    for (const ev of parser.parseLogs(tx.meta.logMessages)) {
      if (["poolInitialized", "tokensBought", "tokensSold", "liquidityInjected"].includes(ev.name)) {
        events.push({
          kind: ev.name,
          signature: s.signature,
          slot: s.slot,
          blockTime: tx.blockTime ?? null,
          priceAfter: ev.data.priceAfter?.toString?.() ?? null,
          reserveBalance: ev.data.reserveBalance?.toString?.() ?? null,
          circulatingSupply: ev.data.circulatingSupply?.toString?.() ?? null,
          amount: (ev.data.amountIn ?? ev.data.tokensIn ?? ev.data.reserveBalance)?.toString?.() ?? null,
        });
      }
    }
  }
  return events;
}

export { TOKEN_2022_PROGRAM_ID };
