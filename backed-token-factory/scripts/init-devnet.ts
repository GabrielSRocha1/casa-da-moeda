/**
 * init-devnet.ts — inicializa a configuracao da fabrica em devnet.
 *
 * Cria dois mints de teste (USDC/USDT, 6 casas), chama initialize_config com o
 * ID do programa de Pool (pool_stub) e imprime todos os enderecos.
 *
 * Uso:
 *   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
 *   ANCHOR_WALLET=$HOME/.config/solana/id.json \
 *   npx ts-node scripts/init-devnet.ts
 */
import * as anchor from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { createMint, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import idl from "../target/idl/backed_token_factory.json";
import poolIdl from "../target/idl/pool_stub.json";

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = new anchor.Program(idl as anchor.Idl, provider);
  const poolProgramId = new PublicKey((poolIdl as any).address);
  const payer = (provider.wallet as anchor.Wallet).payer;
  const conn = provider.connection;

  console.log("Cluster     :", provider.connection.rpcEndpoint);
  console.log("Admin/wallet:", payer.publicKey.toBase58());
  console.log("Factory     :", program.programId.toBase58());
  console.log("Pool (stub) :", poolProgramId.toBase58());

  const usdc = await createMint(conn, payer, payer.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
  const usdt = await createMint(conn, payer, payer.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
  console.log("USDC (teste):", usdc.toBase58());
  console.log("USDT (teste):", usdt.toBase58());

  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const BPF = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF);

  const sig = await program.methods
    .initializeConfig(poolProgramId, [usdc, usdt])
    .accountsPartial({
      authority: payer.publicKey,
      config,
      programData,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  console.log("Config PDA  :", config.toBase58());
  console.log("initialize_config tx:", sig);
  console.log(`  https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  console.log("\nGuarde o endereco do USDC de teste para usar no create-token-devnet.ts.");
  console.log("Para trocar pela USDC real de devnet, use update_config.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
