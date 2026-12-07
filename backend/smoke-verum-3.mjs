// Smoke passo 3: create_custom_token (SPL + Token-2022) e o HOOK unificado via fallback.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount,
  createTransferCheckedWithTransferHookInstruction,
} from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet, BN } = require('@coral-xyz/anchor');

const RPC = 'https://api.devnet.solana.com';
const IDL_PATH = new URL('./src/modules/factory/idl/verum_protocol.json', import.meta.url);
const WALLET_PATH = process.env.WALLET;
const loadKp = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));
const log = (...a) => console.log(...a);
const sendOpts = { commitment: 'confirmed', skipPreflight: false };

(async () => {
  const conn = new Connection(RPC, 'confirmed');
  const payer = loadKp(WALLET_PATH);
  const provider = new AnchorProvider(conn, new Wallet(payer), { commitment: 'confirmed' });
  const idl = JSON.parse(readFileSync(IDL_PATH, 'utf8'));
  const program = new Program(idl, provider);
  const pid = program.programId;
  log('Program:', pid.toBase58(), '| wallet:', payer.publicKey.toBase58());

  const infoPda = (mint) => PublicKey.findProgramAddressSync([Buffer.from('info'), mint.toBuffer()], pid)[0];
  const policyPda = (mint) => PublicKey.findProgramAddressSync([Buffer.from('policy'), mint.toBuffer()], pid)[0];
  const metaPda = (mint) => PublicKey.findProgramAddressSync([Buffer.from('extra-account-metas'), mint.toBuffer()], pid)[0];

  const mkArgs = (over) => ({
    name: 'Smoke', symbol: 'SMK', uri: 'https://x/t.json', decimals: 6, category: 0,
    isToken2022: false, initialSupply: new BN(1_000_000_000000), revokeMint: false,
    revokeFreeze: false, revokeUpdate: false, transferFeeBps: 0, hookEnabled: false,
    deflationEnabled: false, reflectionEnabled: false, ...over,
  });

  async function createToken(label, over, tokenProgram) {
    const mintKp = Keypair.generate();
    const mint = mintKp.publicKey;
    const ata = getAssociatedTokenAddressSync(mint, payer.publicKey, false, tokenProgram);
    log(`\n[${label}] create_custom_token mint=${mint.toBase58()}`);
    const sig = await program.methods.createCustomToken(mkArgs(over))
      .accountsStrict({
        creator: payer.publicKey, mint, creatorTokenAccount: ata, tokenInfo: infoPda(mint),
        tokenProgram, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .signers([mintKp]).rpc(sendOpts);
    log(`   OK sig: ${sig}`);
    const info = await program.account.tokenInfo.fetch(infoPda(mint));
    log(`   TokenInfo: is_token_2022=${info.isToken2022} category=${info.category} supply=${info.initialSupply.toString()}`);
    return mint;
  }

  // 3a) SPL classico
  try { await createToken('3a SPL', { isToken2022: false }, TOKEN_PROGRAM_ID); }
  catch (e) { log('   FALHOU 3a:', e.message); if (e.logs) log(e.logs.join('\n')); }

  // 3b) Token-2022 + hook
  let t22mint = null;
  try { t22mint = await createToken('3b T22+hook', { isToken2022: true, hookEnabled: true }, TOKEN_2022_PROGRAM_ID); }
  catch (e) { log('   FALHOU 3b:', e.message); if (e.logs) log(e.logs.join('\n')); }

  if (t22mint) {
    // 3c) policy permissiva
    try {
      const sig = await program.methods.initializePolicy({
        antiWhale: false, maxWallet: new BN(0), maxTx: new BN(0), antiBot: false, antiBotWindowSlots: new BN(0),
      }).accountsStrict({
        authority: payer.publicKey, mint: t22mint, policy: policyPda(t22mint), systemProgram: SystemProgram.programId,
      }).rpc(sendOpts);
      log('[3c] initialize_policy OK:', sig);
    } catch (e) { log('   FALHOU 3c:', e.message); if (e.logs) log(e.logs.join('\n')); }

    // 3d) extra-account-metas
    try {
      const sig = await program.methods.initializeExtraAccountMetaList()
        .accountsStrict({
          payer: payer.publicKey, extraAccountMetaList: metaPda(t22mint), mint: t22mint, systemProgram: SystemProgram.programId,
        }).rpc(sendOpts);
      log('[3d] initialize_extra_account_meta_list OK:', sig);
    } catch (e) { log('   FALHOU 3d:', e.message); if (e.logs) log(e.logs.join('\n')); }

    // 3e) transferencia com hook -> reentra via fallback (PROVA DO MERGE)
    try {
      const srcAta = getAssociatedTokenAddressSync(t22mint, payer.publicKey, false, TOKEN_2022_PROGRAM_ID);
      const recipient = Keypair.generate();
      const dst = await getOrCreateAssociatedTokenAccount(conn, payer, t22mint, recipient.publicKey, false, 'confirmed', undefined, TOKEN_2022_PROGRAM_ID);
      log('[3e] transfer com hook: dst=', dst.address.toBase58());
      const ix = await createTransferCheckedWithTransferHookInstruction(
        conn, srcAta, t22mint, dst.address, payer.publicKey, 1000n * 1000000n, 6, [], 'confirmed', TOKEN_2022_PROGRAM_ID);
      const { Transaction } = await import('@solana/web3.js');
      const tx = new Transaction().add(ix);
      const sig = await provider.sendAndConfirm(tx, []);
      log('   >>> TRANSFER COM HOOK OK (reentrou no programa via fallback):', sig);
    } catch (e) { log('   FALHOU 3e (hook transfer):', e.message); if (e.logs) log(e.logs.join('\n')); }
  }

  log('\n[smoke 3] fim.');
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
