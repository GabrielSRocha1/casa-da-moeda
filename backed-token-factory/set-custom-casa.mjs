// Define/atualiza a carteira da Casa (1%) na config on-chain do módulo custom.
// Uso: RPC=... WALLET=<keypair upgrade-authority/admin> CASA=<pubkey> node set-custom-casa.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet } = require('@coral-xyz/anchor');

const RPC = process.env.RPC;
const CASA = new PublicKey(process.env.CASA);
const BPF_LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const opts = { commitment: 'confirmed' };
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.WALLET, 'utf8'))));

(async () => {
  const conn = new Connection(RPC, 'confirmed');
  const provider = new AnchorProvider(conn, new Wallet(payer), opts);
  const program = new Program(JSON.parse(readFileSync(new URL('./target/idl/verum_protocol.json', import.meta.url), 'utf8')), provider);
  const pid = program.programId;
  const config = PublicKey.findProgramAddressSync([Buffer.from('custom_cfg')], pid)[0];
  const programData = PublicKey.findProgramAddressSync([pid.toBuffer()], BPF_LOADER)[0];
  const exists = await conn.getAccountInfo(config);
  let sig;
  if (!exists) {
    sig = await program.methods.customInitializeConfig(CASA).accountsStrict({
      authority: payer.publicKey, config, programData, systemProgram: SystemProgram.programId,
    }).rpc(opts);
    console.log('config INICIALIZADA. casa =', CASA.toBase58(), 'sig', sig);
  } else {
    sig = await program.methods.customUpdateConfig(CASA, null).accountsStrict({
      admin: payer.publicKey, config,
    }).rpc(opts);
    console.log('config ATUALIZADA. casa =', CASA.toBase58(), 'sig', sig);
  }
})().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
