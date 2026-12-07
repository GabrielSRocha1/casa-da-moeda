/* eslint-disable no-console */
// Bootstrap do lastro bancário em LOCALNET (demonstração do PROMPT_MESTRE v6).
//
// Cria o cenário mínimo para você ver a função no painel:
//   1) USDC (lastro, SPL clássico) + token da empresa (Token-2022, 100% no cofre,
//      mint/freeze authority queimadas);
//   2) pool (pool_initialize, modo devnet: o admin assina direto);
//   3) config de lastro bancário (init_bank_reserve_config) com 3 operadores 2-de-3;
//   4) credenciais (set_credentials_ref v1);
//   5) conta bancária registrada (register_bank_account, USD_NATIVO/SEGREGADA).
//
// Ao final, imprime e grava em backend/.env as variáveis BANK_DEMO_* para o
// backend subir o módulo /api/bank-reserve apontando para este pool.
//
// Uso (a partir de backend/):
//   npx tsx scripts/bank-reserve-bootstrap.ts <ADMIN_KEYPAIR_PATH> [RPC_URL]

import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createMint,
  getOrCreateAssociatedTokenAccount,
  createAssociatedTokenAccountIdempotent,
  mintTo,
  setAuthority,
  AuthorityType,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { BankReserveClient, accountFingerprint } from '../src/modules/bank-reserve/bank-reserve-client.js';
import { OracleSet } from '../src/modules/bank-reserve/oracle.js';

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require('@coral-xyz/anchor');

const HERE = dirname(fileURLToPath(import.meta.url));
const IDL_PATH = resolve(HERE, '../src/modules/bank-reserve/idl/verum_protocol.json');
const BPF = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

const DEC = 6;
const U = 1_000_000n; // 1 unidade com 6 casas

function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8').trim()) as number[]));
}

async function main() {
  const adminPath = process.argv[2];
  const rpcUrl = process.argv[3] ?? 'http://127.0.0.1:8899';
  if (!adminPath) throw new Error('uso: tsx scripts/bank-reserve-bootstrap.ts <ADMIN_KEYPAIR_PATH> [RPC_URL]');

  const admin = loadKeypair(adminPath);
  const conn = new Connection(rpcUrl, 'confirmed');
  const me = admin.publicKey;
  console.log('Admin/deployer:', me.toBase58(), '| RPC:', rpcUrl);

  const idl = JSON.parse(readFileSync(IDL_PATH, 'utf8'));
  const provider = new AnchorProvider(conn, new Wallet(admin), { commitment: 'confirmed' });
  const program = new Program(idl, provider);
  const programId: PublicKey = program.programId;

  const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, programId)[0];
  const lpConfig = pda([Buffer.from('lp_config')]);

  // ---- saldo SOL (airdrop se preciso) ----
  const bal = await conn.getBalance(me);
  if (bal < 2e9) {
    console.log('Airdrop de 5 SOL...');
    await conn.confirmTransaction(await conn.requestAirdrop(me, 5e9), 'confirmed');
  }

  // ---- 1) USDC (lastro) + token da empresa (Token-2022) ----
  console.log('Criando USDC (lastro)...');
  const usdc = await createMint(conn, admin, me, null, DEC, undefined, undefined, TOKEN_PROGRAM_ID);
  const myUsdc = (await getOrCreateAssociatedTokenAccount(conn, admin, usdc, me, false, undefined, undefined, TOKEN_PROGRAM_ID)).address;
  await mintTo(conn, admin, usdc, myUsdc, me, 1_000_000n * U, [], undefined, TOKEN_PROGRAM_ID);

  console.log('Criando token da empresa (Token-2022)...');
  const mintKp = Keypair.generate();
  const tokenMint = mintKp.publicKey;
  await createMint(conn, admin, me, null, DEC, mintKp, undefined, TOKEN_2022_PROGRAM_ID);

  const pool = pda([Buffer.from('lp_pool'), tokenMint.toBuffer(), usdc.toBuffer()]);
  const reserveVault = pda([Buffer.from('reserve_vault'), pool.toBuffer()]);
  const feeVault = pda([Buffer.from('fee_vault'), pool.toBuffer()]);
  const lockedVault = getAssociatedTokenAddressSync(tokenMint, pool, true, TOKEN_2022_PROGRAM_ID);

  // cofre travado = ATA(token, pool) com 100% do supply; depois queima a mint authority
  await getOrCreateAssociatedTokenAccount(conn, admin, tokenMint, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
  const totalSupply = 1_000_000n * U; // 1.000.000 tokens
  await mintTo(conn, admin, tokenMint, lockedVault, me, totalSupply, [], undefined, TOKEN_2022_PROGRAM_ID);
  await setAuthority(conn, admin, tokenMint, me, AuthorityType.MintTokens, null, [], undefined, TOKEN_2022_PROGRAM_ID);
  const recipientAta = await createAssociatedTokenAccountIdempotent(conn, admin, tokenMint, me, {}, TOKEN_2022_PROGRAM_ID);

  // ---- 2) init_config (allowlist USDC) + pool_initialize ----
  const cfgInfo = await conn.getAccountInfo(lpConfig);
  if (!cfgInfo) {
    console.log('init_config (allowlist USDC)...');
    const programData = PublicKey.findProgramAddressSync([programId.toBuffer()], BPF)[0];
    await program.methods
      .initConfig(programId, [usdc])
      .accountsPartial({ authority: me, config: lpConfig, programData, systemProgram: SystemProgram.programId })
      .rpc();
  } else {
    console.log('init_config já existe — pulando.');
  }

  console.log('pool_initialize...');
  await program.methods
    .poolInitialize({
      initialDeposit: new BN((1n * U).toString()),
      initialPrice: new BN(U.toString()), // 1,00 USDC por token
      tokensReleased: new BN((1n * U).toString()), // 1 token circulante inicial
      totalSupply: new BN(totalSupply.toString()),
      feeBps: 100,
    })
    .accountsPartial({
      issuerAuthority: me,
      config: lpConfig,
      payer: me,
      pool,
      tokenMint,
      reserveMint: usdc,
      lockedTokenVault: lockedVault,
      reserveVault,
      feeVault,
      payerReserveAccount: myUsdc,
      initialRecipientTokenAccount: recipientAta,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log('Pool criado:', pool.toBase58());

  // ---- 3) operadores do oráculo (2-de-3) ----
  const demoDir = resolve(HERE, '../.bank-demo');
  mkdirSync(demoDir, { recursive: true });
  const opPaths: string[] = [];
  for (let i = 1; i <= 3; i++) {
    const p = resolve(demoDir, `oracle-op${i}.json`);
    if (!existsSync(p)) writeFileSync(p, JSON.stringify(Array.from(Keypair.generate().secretKey)));
    opPaths.push(p);
  }
  const oracle = new OracleSet({ operators: opPaths, threshold: 2 });
  const operatorPubkeys = oracle.operators.map((k) => k.publicKey);
  console.log('Operadores do oráculo (2-de-3):', oracle.publicKeys.join(', '));

  const client = new BankReserveClient({
    rpcUrl, cluster: 'localnet', clusterId: 0,
    adminKeypairPath: adminPath, oracle,
    logger: { info: () => {}, error: console.error, warn: () => {}, debug: () => {} } as never,
  });

  // ---- 4) init_bank_reserve_config ----
  const bankCfg = await client.getBankConfig();
  if (!bankCfg) {
    console.log('init_bank_reserve_config...');
    await client.initConfig({
      oracleOperators: operatorPubkeys,
      oracleThreshold: 2,
      maxStalenessSecs: 3600,
      observationWindowSecs: 86_400,
      credentialCooldownSecs: 0,
      haircutBaseBps: 200, // 2%
      haircutFxBps: 500,
      haircutNaoSegregadaBps: 1000,
      breakerVariationBps: 5000, // 50% de variação tolerada na demo
      breakerDivergenceBps: 2000,
      limitPerRelease: 100_000n * U, // 100.000 tokens por liberação
      limitDaily: 500_000n * U,
    });
  } else {
    console.log('init_bank_reserve_config já existe — pulando.');
  }

  // ---- 5) credenciais v1 ----
  console.log('set_credentials_ref v1...');
  const commitment = Buffer.alloc(32, 7); // compromisso de demonstração
  try {
    await client.setCredentialsRef(1, commitment);
  } catch (e) {
    console.log('  (credencial já estava em v1 ou maior — ok)');
  }

  // ---- 6) register_bank_account ----
  const demoAccount = { institution: 'ACME-INVEST', agency: '0001', account: '000123456', currency: 'USD', salt: 'dev-salt-kiryat' };
  const fp = accountFingerprint(demoAccount);
  const existing = await client.getBankAccount(tokenMint, usdc);
  if (!existing) {
    console.log('register_bank_account (USD_NATIVO / SEGREGADA)...');
    await client.registerBankAccount({ tokenMint, reserveMint: usdc, fingerprint: fp, currencyMode: 'usdNativo', segregation: 'segregada' });
  } else {
    console.log('conta bancária já registrada — pulando.');
  }

  // ---- grava .env do backend ----
  const envLines = [
    '',
    '# --- Lastro bancário (gerado pelo bank-reserve-bootstrap) ---',
    `BANK_RESERVE_RPC_URL=${rpcUrl}`,
    'BANK_RESERVE_CLUSTER_ID=0',
    `BANK_ADMIN_KEYPAIR_PATH=${adminPath}`,
    `BANK_ORACLE_KEYS=${opPaths.join(',')}`,
    'BANK_ORACLE_THRESHOLD=2',
    'BANK_FINGERPRINT_SALT=dev-salt-kiryat',
    `BANK_DEMO_TOKEN_MINT=${tokenMint.toBase58()}`,
    `BANK_DEMO_RESERVE_MINT=${usdc.toBase58()}`,
    'BANK_DEMO_TOKEN_DECIMALS=6',
    'BANK_DEMO_RESERVE_DECIMALS=6',
    'BANK_CREDENTIALS_VERSION=1',
    '',
  ].join('\n');
  const envPath = resolve(HERE, '../.env');
  appendFileSync(envPath, envLines);

  console.log('\n================= PRONTO =================');
  console.log('Pool:        ', pool.toBase58());
  console.log('Token (mint):', tokenMint.toBase58());
  console.log('USDC (lastro):', usdc.toBase58());
  console.log('Variáveis BANK_* adicionadas a backend/.env');
  console.log('=========================================');
  console.log('Agora rode o backend (npm run dev) e abra o painel.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
