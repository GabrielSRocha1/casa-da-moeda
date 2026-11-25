import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";

export function configPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0];
}
export function poolPda(programId: PublicKey, tokenMint: PublicKey, reserveMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pool"), tokenMint.toBuffer(), reserveMint.toBuffer()],
    programId
  )[0];
}
export function reserveVaultPda(programId: PublicKey, pool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("reserve_vault"), pool.toBuffer()], programId)[0];
}
export function feeVaultPda(programId: PublicKey, pool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("fee_vault"), pool.toBuffer()], programId)[0];
}
/** ATA genérica (allowOwnerOffCurve) para qualquer token program. */
export function ata(mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}
export function lockedVault(tokenMint: PublicKey, pool: PublicKey): PublicKey {
  return ata(tokenMint, pool, TOKEN_2022_PROGRAM_ID);
}
