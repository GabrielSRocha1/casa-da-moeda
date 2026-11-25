/**
 * create-token-devnet.ts — cria um token backed de 25M em devnet.
 *
 * 100 USDC a 1,00 (preco), supply 25.000.000, 6 casas. Usa o USDC de teste ja
 * registrado na config (quote_mints[0]). Imprime os links do Explorer do mint,
 * do cofre travado e da transacao.
 *
 * Uso:
 *   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
 *   ANCHOR_WALLET=$HOME/.config/solana/id.json \
 *   npx ts-node scripts/create-token-devnet.ts
 */
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  ComputeBudgetProgram,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import idl from "../target/idl/backed_token_factory.json";
import poolIdl from "../target/idl/pool_stub.json";

const EXP = (kind: string, id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new anchor.Program(idl as anchor.Idl, provider);
  const poolProgramId = new PublicKey((poolIdl as any).address);
  const payer = (provider.wallet as anchor.Wallet).payer;
  const conn = provider.connection;
  const creator = payer.publicKey;

  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const cfg: any = await program.account.config.fetch(config);
  const usdc: PublicKey = cfg.quoteMints[0];
  console.log("USDC (quote[0]):", usdc.toBase58());

  // Garante 100 USDC no criador (admin e a mint authority do USDC de teste).
  const creatorUsdc = await getOrCreateAssociatedTokenAccount(conn, payer, usdc, creator, false, undefined, undefined, TOKEN_PROGRAM_ID);
  await mintTo(conn, payer, usdc, creatorUsdc.address, payer, 100n * 1_000_000n, [], undefined, TOKEN_PROGRAM_ID);

  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;

  const [factoryAuthority] = PublicKey.findProgramAddressSync([Buffer.from("factory")], program.programId);
  const [mintAuthority] = PublicKey.findProgramAddressSync([Buffer.from("mint_authority"), mint.toBuffer()], program.programId);
  const [pool] = PublicKey.findProgramAddressSync([Buffer.from("pool"), mint.toBuffer()], poolProgramId);
  const lockedTokenVault = getAssociatedTokenAddressSync(mint, pool, true, TOKEN_2022_PROGRAM_ID);
  const poolQuoteVault = getAssociatedTokenAddressSync(usdc, pool, true, TOKEN_PROGRAM_ID);

  const args = {
    name: "Casa da Moeda Token",
    symbol: "CMT",
    uri: "https://casadamoeda.exemplo/meta.json",
    decimals: 6,
    totalSupply: new BN(25_000_000),
    initialPrice: new BN(1_000_000),
    initialDeposit: new BN(100_000_000),
  };

  const sig = await program.methods
    .createBackedToken(args)
    .accountsPartial({
      creator,
      config,
      factoryAuthority,
      poolProgram: poolProgramId,
      mint,
      mintAuthority,
      pool,
      lockedTokenVault,
      quoteMint: usdc,
      creatorQuoteAta: creatorUsdc.address,
      poolQuoteVault,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      quoteTokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })])
    .signers([mintKp])
    .rpc();

  console.log("\n=== Token criado (supply 100% travado, Mint Authority: nenhuma) ===");
  console.log("Mint          :", mint.toBase58());
  console.log("  ", EXP("address", mint.toBase58()));
  console.log("Cofre travado :", lockedTokenVault.toBase58());
  console.log("  ", EXP("address", lockedTokenVault.toBase58()));
  console.log("Pool          :", pool.toBase58());
  console.log("Transacao     :", sig);
  console.log("  ", EXP("tx", sig));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
