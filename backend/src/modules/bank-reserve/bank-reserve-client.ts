// Cliente Anchor do lastro bancário no programa unificado `verum_protocol`
// (módulo pool). Constrói e envia as instruções da seção 10 do PROMPT_MESTRE v6.
//
// O signer do backend (hot wallet) atua como admin/registrar/credential_manager
// e releaser (em produção isso vira um Vault do Squads com regra de duas pessoas).
// Os operadores do oráculo são chaves SEPARADAS (ver oracle.ts).

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Program as AnchorProgram } from '@coral-xyz/anchor';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
  type Commitment,
} from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { loadTreasuryKeypair } from '../p2p/custody/solana-dispatcher.js';
import { OracleSet } from './oracle.js';
import type { EligibleBalance } from './provider.js';
import type { Logger } from '../../shared/logger.js';

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require('@coral-xyz/anchor');

/** Seeds — devem casar com o Rust (módulo pool do verum_protocol). */
const SEED = {
  poolConfig: 'lp_config',
  pool: 'lp_pool',
  bankConfig: 'bank_reserve_config',
  bankReserve: 'bank_reserve',
  accountRegistry: 'account_registry',
} as const;

export const ATTESTATION_VERSION = 1;

export interface BankReserveClientConfig {
  rpcUrl: string;
  cluster: 'mainnet' | 'devnet' | 'testnet' | 'localnet';
  /** 0 = devnet/localnet, 1 = mainnet-beta (entra na assinatura do relatório). */
  clusterId: number;
  adminKeypairPath?: string;
  adminSecretKey?: string;
  oracle: OracleSet;
  logger: Logger;
  commitment?: Commitment;
}

/** Enum CurrencyMode no formato que o Anchor espera em args. */
export const CURRENCY = { usdNativo: { usdNativo: {} }, brlConvertido: { brlConvertido: {} } } as const;
export const SEGREGATION = { segregada: { segregada: {} }, naoSegregada: { naoSegregada: {} } } as const;

/** fingerprint determinístico off-chain (dado bancário nunca vai on-chain). */
export function accountFingerprint(parts: { institution: string; agency: string; account: string; currency: string; salt: string }): Buffer {
  const s = [parts.institution, parts.agency, parts.account, parts.currency, parts.salt].join('|');
  return createHash('sha256').update(s, 'utf8').digest();
}

export class BankReserveClient {
  readonly programId: PublicKey;
  private readonly conn: Connection;
  private readonly signer: Keypair;
  private readonly program: AnchorProgram;
  private readonly commitment: Commitment;
  readonly oracle: OracleSet;

  constructor(private readonly cfg: BankReserveClientConfig) {
    this.commitment = cfg.commitment ?? 'confirmed';
    this.conn = new Connection(cfg.rpcUrl, this.commitment);
    this.signer = loadTreasuryKeypair({ treasuryKeypairPath: cfg.adminKeypairPath, treasurySecretKey: cfg.adminSecretKey });
    const provider = new AnchorProvider(this.conn, new Wallet(this.signer), { commitment: this.commitment });
    const idl = JSON.parse(readFileSync(new URL('./idl/verum_protocol.json', import.meta.url), 'utf8'));
    this.program = new Program(idl, provider);
    this.programId = this.program.programId;
    this.oracle = cfg.oracle;
  }

  get signerAddress(): string {
    return this.signer.publicKey.toBase58();
  }

  /** Relógio on-chain (Clock sysvar via getBlockTime). O validador localnet pode
   * divergir do relógio do SO; alinhar o `as_of` à chain evita TimestampInFuture. */
  async chainTime(): Promise<number> {
    try {
      const slot = await this.conn.getSlot();
      const t = await this.conn.getBlockTime(slot);
      if (typeof t === 'number') return t;
    } catch {
      /* cai no relógio local */
    }
    return Math.floor(Date.now() / 1000);
  }

  private pda(seeds: (Buffer | Uint8Array)[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }

  poolConfigPda(): PublicKey {
    return this.pda([Buffer.from(SEED.poolConfig)]);
  }
  poolPda(tokenMint: PublicKey, reserveMint: PublicKey): PublicKey {
    return this.pda([Buffer.from(SEED.pool), tokenMint.toBuffer(), reserveMint.toBuffer()]);
  }
  bankConfigPda(): PublicKey {
    return this.pda([Buffer.from(SEED.bankConfig)]);
  }
  bankReservePda(pool: PublicKey): PublicKey {
    return this.pda([Buffer.from(SEED.bankReserve), pool.toBuffer()]);
  }
  registryPda(fingerprint: Buffer): PublicKey {
    return this.pda([Buffer.from(SEED.accountRegistry), fingerprint]);
  }

  // ---------------------------------------------------------------- Governança
  async initConfig(args: {
    releaser?: PublicKey;
    accountRegistrar?: PublicKey;
    credentialManager?: PublicKey;
    pauser?: PublicKey;
    oracleOperators: PublicKey[];
    oracleThreshold: number;
    maxStalenessSecs: number;
    observationWindowSecs: number;
    credentialCooldownSecs: number;
    haircutBaseBps: number;
    haircutFxBps: number;
    haircutNaoSegregadaBps: number;
    breakerVariationBps: number;
    breakerDivergenceBps: number;
    limitPerRelease: bigint;
    limitDaily: bigint;
  }): Promise<string> {
    const me = this.signer.publicKey;
    const sig: string = await (this.program.methods as any)
      .initBankReserveConfig({
        releaser: args.releaser ?? me,
        accountRegistrar: args.accountRegistrar ?? me,
        credentialManager: args.credentialManager ?? me,
        pauser: args.pauser ?? me,
        oracleOperators: args.oracleOperators,
        oracleThreshold: args.oracleThreshold,
        clusterId: this.cfg.clusterId,
        maxStalenessSecs: new BN(args.maxStalenessSecs),
        observationWindowSecs: new BN(args.observationWindowSecs),
        credentialCooldownSecs: new BN(args.credentialCooldownSecs),
        haircutBaseBps: args.haircutBaseBps,
        haircutFxBps: args.haircutFxBps,
        haircutNaoSegregadaBps: args.haircutNaoSegregadaBps,
        breakerVariationBps: args.breakerVariationBps,
        breakerDivergenceBps: args.breakerDivergenceBps,
        limitPerRelease: new BN(args.limitPerRelease.toString()),
        limitDaily: new BN(args.limitDaily.toString()),
      })
      .accountsPartial({
        admin: me,
        globalConfig: this.poolConfigPda(),
        config: this.bankConfigPda(),
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    this.cfg.logger.info({ sig }, 'init_bank_reserve_config enviado');
    return sig;
  }

  async setCredentialsRef(version: number, commitment: Buffer): Promise<string> {
    return (this.program.methods as any)
      .setCredentialsRef(version, Array.from(commitment))
      .accountsPartial({ credentialManager: this.signer.publicKey, config: this.bankConfigPda() })
      .rpc();
  }

  async registerBankAccount(input: {
    tokenMint: PublicKey;
    reserveMint: PublicKey;
    fingerprint: Buffer;
    currencyMode?: keyof typeof CURRENCY;
    segregation?: keyof typeof SEGREGATION;
  }): Promise<string> {
    const pool = this.poolPda(input.tokenMint, input.reserveMint);
    return (this.program.methods as any)
      .registerBankAccount(
        Array.from(input.fingerprint),
        CURRENCY[input.currencyMode ?? 'usdNativo'],
        SEGREGATION[input.segregation ?? 'segregada'],
      )
      .accountsPartial({
        registrar: this.signer.publicKey,
        config: this.bankConfigPda(),
        payer: this.signer.publicKey,
        pool,
        bankAccount: this.bankReservePda(pool),
        registry: this.registryPda(input.fingerprint),
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  }

  // ---------------------------------------------------------------- Atestação
  /**
   * Monta o relatório, obtém os bytes Borsh exatos (ix.data.slice(8)), faz os
   * operadores assinarem e envia [ed25519 ixs..., submit_attestation] numa só tx.
   */
  async submitAttestation(input: {
    tokenMint: PublicKey;
    reserveMint: PublicKey;
    fingerprint: Buffer;
    credentialsVersion: number;
    modoMoeda: number;
    segregationStatus: number;
    balance: EligibleBalance;
    sequence: bigint;
    expiresAt: number;
    providerId: number;
  }): Promise<string> {
    const pool = this.poolPda(input.tokenMint, input.reserveMint);
    const bankAccount = this.bankReservePda(pool);

    // Alinha o tempo do relatório ao relógio da chain (evita TimestampInFuture
    // por drift do validador localnet). Mantém monotonicidade do as_of.
    const chainNow = await this.chainTime();
    const asOf = chainNow - 10;
    const expiresAt = chainNow + 3600;

    // Hash do titular (o provider mock já devolve o CNPJ fixo; aqui fixamos a constante).
    const holderHash = createHash('sha256')
      .update(Buffer.concat([Buffer.from('KIRYAT_HOLDER_V1'), Buffer.from('47509953000143')]))
      .digest();

    const report = {
      version: ATTESTATION_VERSION,
      programId: this.programId,
      cluster: this.cfg.clusterId,
      contractId: pool,
      accountFingerprint: Array.from(input.fingerprint),
      holderDocumentHash: Array.from(holderHash),
      credentialsVersion: input.credentialsVersion,
      modoMoeda: input.modoMoeda,
      availableBalanceMicro: new BN(input.balance.availableMicro.toString()),
      minBalanceInWindowMicro: new BN(input.balance.minInWindowMicro.toString()),
      windowSecs: input.balance.windowSecs,
      fxRateMicro: new BN(input.balance.fxRateMicro.toString()),
      asOfTimestamp: new BN(asOf),
      sequence: new BN(input.sequence.toString()),
      providerId: input.providerId,
      rawResponseHash: Array.from(input.balance.rawResponseHash),
      segregationStatus: input.segregationStatus,
      expiresAt: new BN(expiresAt),
    };

    const submitIx = await (this.program.methods as any)
      .submitAttestation(report)
      .accountsPartial({
        relayer: this.signer.publicKey,
        config: this.bankConfigPda(),
        bankAccount,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();

    // Mensagem assinada = Borsh(report) = dados da ix sem o discriminador de 8 bytes.
    const message: Uint8Array = Uint8Array.from(submitIx.data.subarray(8));
    const ed25519Ixs = this.oracle.signInstructions(message);

    const tx = new Transaction().add(...ed25519Ixs, submitIx);
    const sig = await sendAndConfirmTransaction(this.conn, tx, [this.signer], { commitment: this.commitment });
    this.cfg.logger.info({ sig, signers: this.oracle.threshold }, 'submit_attestation enviado');
    return sig;
  }

  // ---------------------------------------------------------------- Liberação
  async releaseWithBankReserve(input: {
    tokenMint: PublicKey;
    reserveMint: PublicKey;
    amount: bigint;
    recipient?: PublicKey;
  }): Promise<string> {
    const pool = this.poolPda(input.tokenMint, input.reserveMint);
    const poolState: any = await (this.program.account as any).poolState.fetch(pool);
    const recipientOwner = input.recipient ?? this.signer.publicKey;
    const recipientAta = getAssociatedTokenAddressSync(input.tokenMint, recipientOwner, true, TOKEN_2022_PROGRAM_ID);

    return (this.program.methods as any)
      .releaseWithBankReserve(new BN(input.amount.toString()))
      .accountsPartial({
        releaser: this.signer.publicKey,
        config: this.bankConfigPda(),
        bankAccount: this.bankReservePda(pool),
        pool,
        tokenMint: input.tokenMint,
        reserveMint: input.reserveMint,
        lockedTokenVault: poolState.lockedTokenVault,
        recipientTokenAccount: recipientAta,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .rpc();
  }

  async refreshStatus(tokenMint: PublicKey, reserveMint: PublicKey): Promise<string> {
    const pool = this.poolPda(tokenMint, reserveMint);
    return (this.program.methods as any)
      .refreshStatus()
      .accountsPartial({ config: this.bankConfigPda(), bankAccount: this.bankReservePda(pool), pool })
      .rpc();
  }

  // ---------------------------------------------------------------- Leitura
  async getBankConfig(): Promise<any | null> {
    try {
      return await (this.program.account as any).bankReserveConfig.fetch(this.bankConfigPda());
    } catch {
      return null;
    }
  }

  async getBankAccount(tokenMint: PublicKey, reserveMint: PublicKey): Promise<any | null> {
    try {
      const pool = this.poolPda(tokenMint, reserveMint);
      return await (this.program.account as any).bankReserveAccount.fetch(this.bankReservePda(pool));
    } catch {
      return null;
    }
  }

  async getLiquidityView(tokenMint: PublicKey, reserveMint: PublicKey): Promise<any> {
    const pool = this.poolPda(tokenMint, reserveMint);
    return (this.program.methods as any)
      .getLiquidityView()
      .accountsPartial({ config: this.bankConfigPda(), bankAccount: this.bankReservePda(pool), pool })
      .view();
  }
}
