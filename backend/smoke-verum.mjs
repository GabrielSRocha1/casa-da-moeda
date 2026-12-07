// Smoke test do programa unificado verum_protocol em devnet.
// Passo 1-2: cria 2 mints de teste e inicializa os configs (pool + issuer).
// Roda: node smoke-verum.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import { createMint } from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet } = require('@coral-xyz/anchor');

const RPC = 'https://api.devnet.solana.com';
const BPF_LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const IDL_PATH = new URL('./src/modules/factory/idl/verum_protocol.json', import.meta.url);
const WALLET_PATH = process.env.WALLET || '/root/.config/solana/id.json';

function loadKp(path) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}
const log = (...a) => console.log(...a);

(async () => {
  const conn = new Connection(RPC, 'confirmed');
  const payer = loadKp(WALLET_PATH);
  const wallet = new Wallet(payer);
  const provider = new AnchorProvider(conn, wallet, { commitment: 'confirmed' });
  const idl = JSON.parse(readFileSync(IDL_PATH, 'utf8'));
  const program = new Program(idl, provider);
  const pid = program.programId;
  log('Program:', pid.toBase58());
  log('Wallet :', payer.publicKey.toBase58(), '| saldo:', (await conn.getBalance(payer.publicKey)) / 1e9, 'SOL');

  // PDAs
  const [poolCfg] = PublicKey.findProgramAddressSync([Buffer.from('lp_config')], pid);
  const [issuerCfg] = PublicKey.findProgramAddressSync([Buffer.from('btf_config')], pid);
  const [programData] = PublicKey.findProgramAddressSync([pid.toBuffer()], BPF_LOADER);
  log('pool  config PDA:', poolCfg.toBase58());
  log('issuer config PDA:', issuerCfg.toBase58());
  log('programData PDA  :', programData.toBase58());

  // --- 0) mints de teste (USDC/USDT fake, 6 casas) ---
  log('\n[0] criando 2 mints de teste (6 dec)...');
  const mintA = await createMint(conn, payer, payer.publicKey, null, 6);
  const mintB = await createMint(conn, payer, payer.publicKey, null, 6);
  log('   mintA:', mintA.toBase58());
  log('   mintB:', mintB.toBase58());

  // --- 1) init_config (pool) ---
  log('\n[1] init_config (pool)...');
  try {
    const sig = await program.methods
      .initConfig(pid, [mintA, mintB])
      .accountsStrict({ authority: payer.publicKey, config: poolCfg, programData, systemProgram: SystemProgram.programId })
      .rpc();
    log('   OK sig:', sig);
    const c = await program.account.globalConfig.fetch(poolCfg);
    log('   GlobalConfig.issuer_program:', c.issuerProgram.toBase58(), '| reserve_mint_count:', c.reserveMintCount);
  } catch (e) {
    log('   FALHOU:', e.message || e);
    if (e.logs) log(e.logs.join('\n'));
  }

  // --- 2) issuer_initialize_config ---
  log('\n[2] issuer_initialize_config...');
  try {
    const sig = await program.methods
      .issuerInitializeConfig(pid, [mintA, mintB])
      .accountsStrict({ authority: payer.publicKey, config: issuerCfg, programData, systemProgram: SystemProgram.programId })
      .rpc();
    log('   OK sig:', sig);
    const c = await program.account.config.fetch(issuerCfg);
    log('   issuer Config.pool_program:', c.poolProgram.toBase58());
  } catch (e) {
    log('   FALHOU:', e.message || e);
    if (e.logs) log(e.logs.join('\n'));
  }

  // guarda mints p/ proximos passos
  log('\nMINTS=' + mintA.toBase58() + ',' + mintB.toBase58());
  log('\n[smoke 1-2] fim.');
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
