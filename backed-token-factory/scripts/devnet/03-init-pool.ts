/**
 * 03-init-pool.ts — inicializa o pool em devnet pelo caminho `devnet` (admin),
 * com os parâmetros do Vetor A (depósito 100 USDC, preço 1,00, 100 tokens liberados,
 * taxa 1%). Requer 01-setup.ts e init_config (02-deploy.sh) já executados.
 */
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { poolPda, lockedVault, reserveVaultPda, feeVaultPda, configPda } from "../../sdk/src";
import poolIdl from "../../idl/liquidity_pool.json";

const STATE = path.join(__dirname, ".state.json");
const U = 1_000_000n;

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const me = payer.publicKey;
  const s = JSON.parse(fs.readFileSync(STATE, "utf8"));
  const program = new anchor.Program(poolIdl as anchor.Idl, provider);

  const token = new PublicKey(s.token), usdc = new PublicKey(s.usdc);
  const pool = poolPda(program.programId, token, usdc);
  const locked = lockedVault(token, pool);
  const reserveVault = reserveVaultPda(program.programId, pool);
  const feeVault = feeVaultPda(program.programId, pool);
  const rec = (await getOrCreateAssociatedTokenAccount(conn, payer, token, me, false, undefined, undefined, TOKEN_2022_PROGRAM_ID)).address;

  const sig = await program.methods.initializePool({
    initialDeposit: new BN((100n * U).toString()), initialPrice: new BN(U.toString()),
    tokensReleased: new BN((100n * U).toString()), totalSupply: new BN(s.totalSupply), feeBps: 100,
  }).accountsPartial({
    issuerAuthority: me, config: configPda(program.programId), payer: me, pool, tokenMint: token, reserveMint: usdc,
    lockedTokenVault: locked, reserveVault, feeVault, payerReserveAccount: new PublicKey(s.adminUsdcAta), initialRecipientTokenAccount: rec,
    tokenProgram: TOKEN_2022_PROGRAM_ID, reserveTokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  await conn.confirmTransaction(sig, "finalized");

  s.pool = pool.toBase58(); s.reserveVault = reserveVault.toBase58(); s.feeVault = feeVault.toBase58(); s.recipient = rec.toBase58();
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
  console.log("Pool inicializado:", pool.toBase58());
  console.log("  https://explorer.solana.com/tx/" + sig + "?cluster=devnet");
})().catch((e) => { console.error(e); process.exit(1); });
