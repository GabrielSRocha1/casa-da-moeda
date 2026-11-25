/**
 * 02-init-config.ts — inicializa a GlobalConfig do liquidity_pool em devnet.
 * issuer_program = backed_token_factory; allowed_reserve_mints = [USDC de teste].
 * Chamado por 02-deploy.sh após o deploy. Idempotente (se já existir, atualiza a allowlist).
 */
import * as anchor from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { configPda } from "../../sdk/src";
import poolIdl from "../../idl/liquidity_pool.json";
import factoryIdl from "../../idl/backed_token_factory.json";

const STATE = path.join(__dirname, ".state.json");

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const me = (provider.wallet as anchor.Wallet).publicKey;
  const s = JSON.parse(fs.readFileSync(STATE, "utf8"));
  const program = new anchor.Program(poolIdl as anchor.Idl, provider);
  const issuerProgram = new PublicKey((factoryIdl as any).address);
  const usdc = new PublicKey(s.usdc);
  const config = configPda(program.programId);
  const BPF = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF);

  try {
    await program.methods.initConfig(issuerProgram, [usdc]).accountsPartial({
      authority: me, config, programData, systemProgram: SystemProgram.programId,
    }).rpc();
    console.log("init_config OK. issuer_program =", issuerProgram.toBase58(), "| allowlist = [", usdc.toBase58(), "]");
  } catch (e) {
    await program.methods.setReserveMints([usdc]).accountsPartial({ admin: me, config }).rpc();
    console.log("config já existia — allowlist atualizada para [", usdc.toBase58(), "]");
  }
})().catch((e) => { console.error(e); process.exit(1); });
