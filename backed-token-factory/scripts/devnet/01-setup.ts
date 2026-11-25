/**
 * 01-setup.ts — cria, em devnet: USDC de teste (6 casas) e o token do pool
 * (Token-2022, supply 25M 100% no cofre do pool, Mint/Freeze authorities queimadas).
 * Salva os endereços em scripts/devnet/.state.json (ignorado no git).
 *
 * Uso:
 *   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
 *   ANCHOR_WALLET=$HOME/.config/solana/id.json \
 *   npx ts-node scripts/devnet/01-setup.ts
 */
import * as anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, createMint, getOrCreateAssociatedTokenAccount,
  mintTo, setAuthority, AuthorityType, getMint,
} from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { poolPda, lockedVault } from "../../sdk/src";
import poolIdl from "../../idl/liquidity_pool.json";

const STATE = path.join(__dirname, ".state.json");
const U = 1_000_000n; // 6 casas

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const me = payer.publicKey;
  const poolProgram = new PublicKey((poolIdl as any).address);

  console.log("Admin/deployer:", me.toBase58());

  const usdc = await createMint(conn, payer, me, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
  const myUsdc = await getOrCreateAssociatedTokenAccount(conn, payer, usdc, me, false, undefined, undefined, TOKEN_PROGRAM_ID);
  await mintTo(conn, payer, usdc, myUsdc.address, me, 1_000_000n * U, [], undefined, TOKEN_PROGRAM_ID);
  console.log("USDC de teste:", usdc.toBase58());

  // token do pool: Token-2022, supply 25M (6 casas), 100% no cofre do pool, authorities queimadas
  const total = 25_000_000n * U;
  const mintKp = Keypair.generate();
  const token = mintKp.publicKey;
  await createMint(conn, payer, me, null, 6, mintKp, undefined, TOKEN_2022_PROGRAM_ID);
  const pool = poolPda(poolProgram, token, usdc);
  await getOrCreateAssociatedTokenAccount(conn, payer, token, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
  const locked = lockedVault(token, pool);
  await mintTo(conn, payer, token, locked, me, total, [], undefined, TOKEN_2022_PROGRAM_ID);
  // garante que a cunhagem propagou ANTES de queimar a authority (evita corrida na devnet)
  for (let i = 0; i < 20; i++) {
    const m = await getMint(conn, token, "confirmed", TOKEN_2022_PROGRAM_ID);
    if (m.supply === total) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i === 19) throw new Error("cunhagem não propagou (supply=" + (await getMint(conn, token, "confirmed", TOKEN_2022_PROGRAM_ID)).supply + ")");
  }
  await setAuthority(conn, payer, token, me, AuthorityType.MintTokens, null, [], undefined, TOKEN_2022_PROGRAM_ID);
  console.log("Token do pool (25M, authorities queimadas):", token.toBase58());

  const state = {
    cluster: "devnet",
    poolProgram: poolProgram.toBase58(),
    usdc: usdc.toBase58(),
    adminUsdcAta: myUsdc.address.toBase58(),
    token: token.toBase58(),
    pool: pool.toBase58(),
    lockedVault: locked.toBase58(),
    totalSupply: total.toString(),
  };
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
  console.log("\nEstado salvo em", STATE);
})().catch((e) => { console.error(e); process.exit(1); });
