import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Program as AnchorProgram } from '@coral-xyz/anchor';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  type Commitment,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { loadTreasuryKeypair } from '../p2p/custody/solana-dispatcher.js';
import type { Logger } from '../../shared/logger.js';

// @coral-xyz/anchor é CommonJS: sob ESM os named exports (BN, Program…) não são detectados.
const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet, EventParser } = require('@coral-xyz/anchor');

/** Sementes das PDAs — devem casar com os SEED_* do programa Rust (modelo casa_da_moeda). */
const SEED = {
  // MERGE verum_protocol: o cofre (ex-mastter_factory) usa seed `mf_pool`
  // (renomeada de `pool` para não colidir com o pool de liquidez no programa único).
  pool: 'mf_pool',
  tokenVault: 'token_vault',
  quoteVault: 'quote_vault',
  deposit: 'deposit',
} as const;

export interface FactoryClientConfig {
  rpcUrl: string;
  cluster: 'mainnet' | 'devnet' | 'testnet';
  /** Hot wallet custodial que assina (authority/buyer/seller/depositor). Default: a tesouraria. */
  buyerKeypairPath?: string;
  buyerSecretKey?: string;
  /** Mint da moeda de cotação (USDC) usada ao criar novos pools. */
  quoteMint?: string;
  /** Carteira imutável da Casa da Moeda que recebe o 1,5%. Default: o signer. */
  casaRecipient?: string;
  logger: Logger;
  commitment?: Commitment;
}

export interface InitializePoolInput {
  /** Identidade on-chain (Metaplex): nome (≤32), símbolo (≤10), URI do JSON (≤200). */
  name?: string;
  symbol?: string;
  uri?: string;
  /** Mint da moeda de cotação (USDC). Default: cfg.quoteMint. */
  quoteMint?: string;
  tokenDecimals: number;
  /** Supply máximo em unidades-base (tokens inteiros × 10^decimais). 100% pré-cunhado. */
  maxSupply: bigint | string | number;
  /** Preço inicial: unidades-base de quote por 1 token inteiro × 1e9. */
  initialPrice: bigint | string | number;
  /** Carteira da Casa da Moeda (recebe 1% imutável). Default: cfg.casaRecipient ou o signer. */
  casaRecipient?: string;
  /** Carteira de taxa 1 (recebe feeBps1 do 1% extra). Default: a carteira da Casa. */
  feeRecipient1?: string;
  /** Fatia da carteira 1 em bps (0..100). Default: 100 − feeBps2. */
  feeBps1?: number;
  /** Carteira de taxa 2 (opcional). Omissão = nenhuma. */
  feeRecipient2?: string;
  /** Fatia da carteira 2 em bps (0..100). Default: 0. Exige feeRecipient2 quando > 0. */
  feeBps2?: number;
  simulate?: boolean;
}

export interface BuyInput {
  /** Mint do token (identifica o pool). */
  tokenMint: string;
  /** Quanto pagar em unidades-base da quote (ex.: micro-USDC). */
  quoteIn: bigint | string | number;
  /** Mínimo de tokens a receber (slippage). 0 = sem proteção. */
  minTokensOut?: bigint | string | number;
  simulate?: boolean;
}

export interface SellInput {
  tokenMint: string;
  /** Tokens a vender em unidades-base. */
  tokensIn: bigint | string | number;
  /** Mínimo de quote a receber (slippage). */
  minQuoteOut?: bigint | string | number;
  simulate?: boolean;
}

export interface InjectInput {
  tokenMint: string;
  /** Quanto injetar em unidades-base da quote. */
  amount: bigint | string | number;
  /** Referência única do depósito (idempotência). Qualquer string → 32 bytes (sha256). */
  reference: string;
  simulate?: boolean;
}

const EXPLORER_SUFFIX: Record<string, string> = { mainnet: '', devnet: '?cluster=devnet', testnet: '?cluster=testnet' };

export interface HoldersResult {
  mint: string;
  supply: string;
  decimals: number;
  count: number;
  holders: { address: string; amount: string; uiAmount: string | null; pct: number }[];
  rateLimited?: boolean;
}

/** Normaliza uma referência arbitrária para 32 bytes determinísticos. */
function toReference32(reference: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(reference)) return Buffer.from(reference, 'hex');
  return createHash('sha256').update(reference, 'utf8').digest();
}

/**
 * Cliente Anchor do programa `mastter_factory` (modelo Cofre de Cunhagem Evolutiva,
 * pool único por token). O hot wallet do backend assina como authority/comprador.
 */
export class FactoryClient {
  readonly programId: PublicKey;
  private readonly conn: Connection;
  private readonly signer: Keypair;
  private readonly program: AnchorProgram;
  private readonly commitment: Commitment;
  private readonly defaultQuoteMint: PublicKey | null;
  /** Carteira imutável da Casa da Moeda (recebe o 1,5%). Default: o signer. */
  private readonly casaRecipient: PublicKey;
  private readonly holdersCache = new Map<string, { at: number; data: HoldersResult }>();

  constructor(private readonly cfg: FactoryClientConfig) {
    this.commitment = cfg.commitment ?? 'confirmed';
    this.conn = new Connection(cfg.rpcUrl, this.commitment);
    this.signer = loadTreasuryKeypair({ treasuryKeypairPath: cfg.buyerKeypairPath, treasurySecretKey: cfg.buyerSecretKey });
    const provider = new AnchorProvider(this.conn, new Wallet(this.signer), { commitment: this.commitment });
    // MERGE: IDL do programa unificado. O programId vem do campo `address` dele.
    const idl = JSON.parse(readFileSync(new URL('./idl/verum_protocol.json', import.meta.url), 'utf8'));
    this.program = new Program(idl, provider);
    this.programId = this.program.programId;
    this.defaultQuoteMint = cfg.quoteMint ? new PublicKey(cfg.quoteMint) : null;
    this.casaRecipient = cfg.casaRecipient ? new PublicKey(cfg.casaRecipient) : this.signer.publicKey;
  }

  /** ATA de quote de uma carteira (criada sob demanda, paga pelo signer). */
  private async casaQuoteAta(quoteMint: PublicKey, owner: PublicKey): Promise<PublicKey> {
    return (await getOrCreateAssociatedTokenAccount(this.conn, this.signer, quoteMint, owner)).address;
  }

  /** ATAs de quote das carteiras de taxa 1 (obrigatória) e 2 (opcional → null). */
  private async feeAccounts(
    quoteMint: PublicKey,
    p: any,
  ): Promise<{ feeAccount1: PublicKey; feeAccount2: PublicKey | null }> {
    const feeAccount1 = await this.casaQuoteAta(quoteMint, p.feeRecipient1 as PublicKey);
    const fr2 = p.feeRecipient2 as PublicKey;
    const feeAccount2 = fr2 && !fr2.equals(PublicKey.default) ? await this.casaQuoteAta(quoteMint, fr2) : null;
    return { feeAccount1, feeAccount2 };
  }

  get signerAddress(): string {
    return this.signer.publicKey.toBase58();
  }

  private pda(seeds: (Buffer | Uint8Array)[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }

  private poolPda(tokenMint: PublicKey): PublicKey {
    return this.pda([Buffer.from(SEED.pool), tokenMint.toBuffer()]);
  }

  private vaults(pool: PublicKey): { tokenVault: PublicKey; quoteVault: PublicKey } {
    return {
      tokenVault: this.pda([Buffer.from(SEED.tokenVault), pool.toBuffer()]),
      quoteVault: this.pda([Buffer.from(SEED.quoteVault), pool.toBuffer()]),
    };
  }

  explorerUrl(sig: string): string {
    return `https://explorer.solana.com/tx/${sig}${EXPLORER_SUFFIX[this.cfg.cluster] ?? ''}`;
  }

  /**
   * Histórico de eventos do pool do token (criação/compra/venda/injeção), lido on-chain:
   * pega as assinaturas da conta do pool e decodifica os eventos Anchor com o coder do IDL.
   * Somente leitura (não assina). Shape consumido pelo "Histórico" do contrato.html.
   */
  async getHistory(
    mint: string,
    limit = 50,
  ): Promise<{ events: Array<{ kind: string; priceAfter: string | null; signature: string; slot: number; blockTime: string | null }> }> {
    const pool = this.poolPda(new PublicKey(mint));
    const sigs = await this.conn.getSignaturesForAddress(pool, { limit: Math.min(100, Math.max(1, limit)) });
    if (!sigs.length) return { events: [] };
    const parser = new EventParser(this.programId, this.program.coder);
    const KIND: Record<string, string> = {
      VaultPoolInitialized: 'poolInitialized',
      VaultTokensBought: 'tokensBought',
      VaultTokensSold: 'tokensSold',
      VaultQuoteInjected: 'liquidityInjected',
    };
    const events: Array<{ kind: string; priceAfter: string | null; signature: string; slot: number; blockTime: string | null }> = [];
    for (const si of sigs) {
      if (si.err) continue;
      let logs: string[] | null | undefined;
      try {
        const tx = await this.conn.getTransaction(si.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
        logs = tx?.meta?.logMessages;
      } catch {
        continue; // transação indisponível na RPC (histórico limitado)
      }
      if (!logs) continue;
      try {
        for (const ev of parser.parseLogs(logs)) {
          const kind = KIND[ev.name as string];
          if (!kind) continue;
          const d = ev.data as Record<string, unknown>;
          const price = (d.priceAfter ?? d.initialPrice ?? null) as { toString(): string } | null;
          events.push({
            kind,
            priceAfter: price != null ? price.toString() : null,
            signature: si.signature,
            slot: si.slot,
            blockTime: si.blockTime ? new Date(si.blockTime * 1000).toISOString() : null,
          });
        }
      } catch {
        // logs sem eventos deste programa — ignora
      }
    }
    return { events };
  }

  /** Lista TODOS os pools on-chain. Decodifica conta a conta com try/catch (pula layouts antigos). */
  async listPools(): Promise<Array<{ pool: string; tokenMint: string; quoteMint: string; tokenDecimals: number; quoteDecimals: number; initialPrice: string; maxSupply: string }>> {
    const idlAcc: any = ((this.program as any).idl?.accounts ?? []).find((a: any) => String(a.name).toLowerCase() === 'pool');
    if (!idlAcc?.discriminator) return [];
    const discB58 = bs58.encode(Buffer.from(idlAcc.discriminator as number[]));
    const accounts = await this.conn.getProgramAccounts(this.programId, {
      filters: [{ memcmp: { offset: 0, bytes: discB58 } }],
    });
    const out: Array<{ pool: string; tokenMint: string; quoteMint: string; tokenDecimals: number; quoteDecimals: number; initialPrice: string; maxSupply: string }> = [];
    for (const { pubkey, account } of accounts) {
      try {
        const a: any = (this.program as any).coder.accounts.decode(idlAcc.name, account.data);
        out.push({
          pool: pubkey.toBase58(),
          tokenMint: a.tokenMint.toBase58(),
          quoteMint: a.quoteMint.toBase58(),
          tokenDecimals: Number(a.tokenDecimals),
          quoteDecimals: Number(a.quoteDecimals),
          initialPrice: a.initialPrice.toString(),
          maxSupply: a.maxSupply.toString(),
        });
      } catch {
        /* conta com layout incompatível (pool antigo) — ignora */
      }
    }
    return out;
  }

  async status() {
    return {
      programId: this.programId.toBase58(),
      cluster: this.cfg.cluster,
      rpcUrl: this.cfg.rpcUrl,
      signer: this.signerAddress,
      defaultQuoteMint: this.defaultQuoteMint?.toBase58() ?? null,
      casaRecipient: this.casaRecipient.toBase58(),
    };
  }

  /** Lê o Pool on-chain pelo mint do token, incluindo os saldos reais dos cofres. */
  async getPool(tokenMint: string) {
    const mint = new PublicKey(tokenMint);
    const pool = this.poolPda(mint);
    const p: any = await (this.program.account as any).pool.fetch(pool);

    // Saldos reais on-chain: reserva (quote_vault), estoque (token_vault), supply do mint.
    let reserve = 0n;
    let inventory = 0n;
    let supply = 0n;
    try {
      const [qv, tv, sup] = await Promise.all([
        this.conn.getTokenAccountBalance(p.quoteVault).catch(() => null),
        this.conn.getTokenAccountBalance(p.tokenVault).catch(() => null),
        this.conn.getTokenSupply(p.tokenMint).catch(() => null),
      ]);
      reserve = qv ? BigInt(qv.value.amount) : 0n;
      inventory = tv ? BigInt(tv.value.amount) : 0n;
      supply = sup ? BigInt(sup.value.amount) : 0n;
    } catch {
      /* mantém zeros se o RPC falhar */
    }
    const circulating = supply > inventory ? supply - inventory : 0n;

    return {
      pool: pool.toBase58(),
      authority: p.authority.toBase58(),
      pendingAuthority: p.pendingAuthority.toBase58(),
      tokenMint: p.tokenMint.toBase58(),
      quoteMint: p.quoteMint.toBase58(),
      tokenVault: p.tokenVault.toBase58(),
      quoteVault: p.quoteVault.toBase58(),
      tokenDecimals: p.tokenDecimals,
      quoteDecimals: p.quoteDecimals,
      maxSupply: p.maxSupply.toString(),
      mintedTotal: p.mintedTotal.toString(),
      initialPrice: p.initialPrice.toString(),
      // Taxa total fixa de 2% (1% Casa + 1% carteiras). Mantém buy/sellFeeBps p/ exibição.
      buyFeeBps: 200,
      sellFeeBps: 200,
      casaRecipient: p.casaRecipient.toBase58(),
      feeRecipient1: p.feeRecipient1.toBase58(),
      feeBps1: p.feeBps1,
      feeRecipient2: p.feeRecipient2.toBase58(),
      feeBps2: p.feeBps2,
      mintingCompleted: p.mintingCompleted,
      paused: p.paused,
      totalQuoteFromBuys: p.totalQuoteFromBuys.toString(),
      totalQuoteInjected: p.totalQuoteInjected.toString(),
      totalQuotePaidOnSells: p.totalQuotePaidOnSells.toString(),
      totalTokensBought: p.totalTokensBought.toString(),
      totalTokensSold: p.totalTokensSold.toString(),
      depositCount: p.depositCount.toString(),
      // saldos reais (unidades-base)
      reserve: reserve.toString(),
      inventory: inventory.toString(),
      supply: supply.toString(),
      circulating: circulating.toString(),
    };
  }

  /** Top holders reais de um mint (via getTokenLargestAccounts), com % sobre o supply.
   * Usa apenas 2 chamadas RPC (largest accounts + supply) para não estourar o rate limit
   * do RPC público. O `address` é a conta de token (não a carteira dona, que exigiria
   * uma chamada extra por conta). */
  async getHolders(mint: string, limit = 20): Promise<HoldersResult> {
    const m = new PublicKey(mint);
    const key = m.toBase58();
    const hit = this.holdersCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.data;

    const once = () =>
      Promise.all([this.conn.getTokenLargestAccounts(m), this.conn.getTokenSupply(m).catch(() => null)]);

    let largest: Awaited<ReturnType<typeof this.conn.getTokenLargestAccounts>>;
    let supply: Awaited<ReturnType<typeof this.conn.getTokenSupply>> | null;
    try {
      [largest, supply] = await once();
    } catch {
      // RPC público costuma 429 nesse método: um retry curto e, se falhar, resposta vazia graciosa.
      await new Promise((r) => setTimeout(r, 900));
      try {
        [largest, supply] = await once();
      } catch {
        const data: HoldersResult = { mint: key, supply: '0', decimals: 0, count: 0, holders: [], rateLimited: true };
        this.holdersCache.set(key, { at: Date.now(), data });
        return data;
      }
    }

    const accts = largest.value.slice(0, Math.max(1, Math.min(50, limit)));
    const total = supply ? BigInt(supply.value.amount) : 0n;
    const decimals = supply ? supply.value.decimals : accts[0]?.decimals ?? 0;
    const holders = accts.map((a) => {
      const amt = BigInt(a.amount);
      const pct = total > 0n ? Number((amt * 1_000_000n) / total) / 10_000 : 0;
      return { address: a.address.toBase58(), amount: a.amount, uiAmount: a.uiAmountString ?? null, pct };
    });
    const data: HoldersResult = { mint: key, supply: total.toString(), decimals, count: holders.length, holders };
    this.holdersCache.set(key, { at: Date.now(), data });
    return data;
  }

  /** Cria um novo token (supply 0) e seu pool. Retorna o mint gerado. */
  async initializePool(input: InitializePoolInput): Promise<{ signature: string; explorer: string; tokenMint: string; pool: string }> {
    const quoteMint = input.quoteMint ? new PublicKey(input.quoteMint) : this.defaultQuoteMint;
    if (!quoteMint) throw new Error('quoteMint é obrigatório (configure FACTORY_QUOTE_MINT ou envie no corpo).');

    const mintKp = Keypair.generate();
    const tokenMint = mintKp.publicKey;
    const pool = this.poolPda(tokenMint);
    const { tokenVault, quoteVault } = this.vaults(pool);

    const casaRecipient = input.casaRecipient ? new PublicKey(input.casaRecipient) : this.casaRecipient;
    // Rateio do 1% extra entre até 2 carteiras (bps somando 100). Default: tudo na carteira 1.
    const feeBps2 = input.feeBps2 ?? 0;
    const feeBps1 = input.feeBps1 ?? 100 - feeBps2;
    if (feeBps1 + feeBps2 !== 100) throw new Error('feeBps1 + feeBps2 deve somar 100 (1%).');
    const feeRecipient1 = input.feeRecipient1 ? new PublicKey(input.feeRecipient1) : casaRecipient;
    const feeRecipient2 = input.feeRecipient2 ? new PublicKey(input.feeRecipient2) : PublicKey.default;
    if (feeBps2 > 0 && feeRecipient2.equals(PublicKey.default))
      throw new Error('feeRecipient2 é obrigatório quando feeBps2 > 0.');
    // Identidade on-chain (Metaplex Token Metadata). PDA: ["metadata", mpl, mint].
    const TOKEN_METADATA_PROGRAM_ID = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
    const [metadata] = PublicKey.findProgramAddressSync(
      [Buffer.from('metadata'), TOKEN_METADATA_PROGRAM_ID.toBuffer(), tokenMint.toBuffer()],
      TOKEN_METADATA_PROGRAM_ID,
    );
    const params = {
      name: String(input.name ?? '').slice(0, 32),
      symbol: String(input.symbol ?? '').slice(0, 10),
      uri: String(input.uri ?? '').slice(0, 200),
      tokenDecimals: input.tokenDecimals,
      maxSupply: new BN(input.maxSupply.toString()),
      initialPrice: new BN(input.initialPrice.toString()),
      casaRecipient,
      feeRecipient1,
      feeBps1,
      feeRecipient2,
      feeBps2,
    };

    const builder = (this.program.methods as any)
      // MERGE: `initialize_pool` do cofre virou `vault_initialize_pool` no programa único.
      .vaultInitializePool(params)
      .accountsStrict({
        authority: this.signer.publicKey,
        pool,
        tokenMint,
        quoteMint,
        tokenVault,
        quoteVault,
        metadata,
        tokenProgram: TOKEN_PROGRAM_ID,
        tokenMetadataProgram: TOKEN_METADATA_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .signers([mintKp]);

    if (input.simulate) {
      await builder.simulate();
      return { signature: 'SIMULATED', explorer: '', tokenMint: tokenMint.toBase58(), pool: pool.toBase58() };
    }
    const signature: string = await builder.rpc();
    this.cfg.logger.info({ tokenMint: tokenMint.toBase58(), pool: pool.toBase58(), signature }, 'initialize_pool enviado on-chain');
    return { signature, explorer: this.explorerUrl(signature), tokenMint: tokenMint.toBase58(), pool: pool.toBase58() };
  }

  /**
   * NÃO-CUSTODIAL: monta (sem assinar) a tx de criação do pool com o USUÁRIO como
   * `authority`/payer. O `mint` vem do cliente (keypair gerado lá, co-assina no cliente).
   * O backend só constrói — quem assina/paga é o usuário.
   */
  async buildInitPoolTx(input: InitializePoolInput & { mint: string; authority: string }): Promise<{ txBase64: string; tokenMint: string; pool: string }> {
    const quoteMint = input.quoteMint ? new PublicKey(input.quoteMint) : this.defaultQuoteMint;
    if (!quoteMint) throw new Error('quoteMint é obrigatório.');
    const tokenMint = new PublicKey(input.mint);
    const authority = new PublicKey(input.authority);
    const pool = this.poolPda(tokenMint);
    const { tokenVault, quoteVault } = this.vaults(pool);

    const casaRecipient = input.casaRecipient ? new PublicKey(input.casaRecipient) : this.casaRecipient;
    const feeBps2 = input.feeBps2 ?? 0;
    const feeBps1 = input.feeBps1 ?? 100 - feeBps2;
    if (feeBps1 + feeBps2 !== 100) throw new Error('feeBps1 + feeBps2 deve somar 100 (1%).');
    const feeRecipient1 = input.feeRecipient1 ? new PublicKey(input.feeRecipient1) : casaRecipient;
    const feeRecipient2 = input.feeRecipient2 ? new PublicKey(input.feeRecipient2) : PublicKey.default;
    if (feeBps2 > 0 && feeRecipient2.equals(PublicKey.default)) throw new Error('feeRecipient2 é obrigatório quando feeBps2 > 0.');

    const TOKEN_METADATA_PROGRAM_ID = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
    const [metadata] = PublicKey.findProgramAddressSync(
      [Buffer.from('metadata'), TOKEN_METADATA_PROGRAM_ID.toBuffer(), tokenMint.toBuffer()],
      TOKEN_METADATA_PROGRAM_ID,
    );
    const params = {
      name: String(input.name ?? '').slice(0, 32),
      symbol: String(input.symbol ?? '').slice(0, 10),
      uri: String(input.uri ?? '').slice(0, 200),
      tokenDecimals: input.tokenDecimals,
      maxSupply: new BN(input.maxSupply.toString()),
      initialPrice: new BN(input.initialPrice.toString()),
      casaRecipient, feeRecipient1, feeBps1, feeRecipient2, feeBps2,
    };

    const ix = await (this.program.methods as any)
      .vaultInitializePool(params)
      .accountsStrict({
        authority, pool, tokenMint, quoteMint, tokenVault, quoteVault, metadata,
        tokenProgram: TOKEN_PROGRAM_ID, tokenMetadataProgram: TOKEN_METADATA_PROGRAM_ID,
        systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
      })
      .instruction();

    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix);
    tx.feePayer = authority;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash('confirmed')).blockhash;
    return {
      txBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
      tokenMint: tokenMint.toBase58(),
      pool: pool.toBase58(),
    };
  }

  /** Compra tokens pagando em USDC (dinheiro entra, token sai). */
  async buy(input: BuyInput): Promise<{ signature: string; explorer: string; signer: string }> {
    const tokenMint = new PublicKey(input.tokenMint);
    const pool = this.poolPda(tokenMint);
    const p: any = await (this.program.account as any).pool.fetch(pool);
    const quoteMint: PublicKey = p.quoteMint;
    const { tokenVault, quoteVault } = this.vaults(pool);
    const buyer = this.signer.publicKey;

    const buyerQuoteAccount = (await getOrCreateAssociatedTokenAccount(this.conn, this.signer, quoteMint, buyer)).address;
    const buyerTokenAccount = getAssociatedTokenAddressSync(tokenMint, buyer, false, TOKEN_PROGRAM_ID);
    // Taxa total 2% = 1% Casa + 1% carteiras. ATAs de quote das carteiras imutáveis do pool.
    const casaQuoteAccount = await this.casaQuoteAta(quoteMint, p.casaRecipient as PublicKey);
    const { feeAccount1, feeAccount2 } = await this.feeAccounts(quoteMint, p);

    const builder = (this.program.methods as any)
      .buy(new BN(input.quoteIn.toString()), new BN((input.minTokensOut ?? 0).toString()))
      .accountsStrict({
        buyer,
        pool,
        tokenMint,
        quoteMint,
        tokenVault,
        quoteVault,
        buyerQuoteAccount,
        buyerTokenAccount,
        casaQuoteAccount,
        feeAccount1,
        feeAccount2,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 })]);

    if (input.simulate) {
      await builder.simulate();
      return { signature: 'SIMULATED', explorer: '', signer: this.signerAddress };
    }
    const signature: string = await builder.rpc();
    this.cfg.logger.info({ tokenMint: input.tokenMint, quoteIn: input.quoteIn.toString(), signature }, 'buy enviado on-chain');
    return { signature, explorer: this.explorerUrl(signature), signer: this.signerAddress };
  }

  /** Vende tokens recebendo USDC (única saída de USDC do cofre). */
  async sell(input: SellInput): Promise<{ signature: string; explorer: string; signer: string }> {
    const tokenMint = new PublicKey(input.tokenMint);
    const pool = this.poolPda(tokenMint);
    const p: any = await (this.program.account as any).pool.fetch(pool);
    const quoteMint: PublicKey = p.quoteMint;
    const { tokenVault, quoteVault } = this.vaults(pool);
    const seller = this.signer.publicKey;

    const sellerTokenAccount = getAssociatedTokenAddressSync(tokenMint, seller, false, TOKEN_PROGRAM_ID);
    const sellerQuoteAccount = (await getOrCreateAssociatedTokenAccount(this.conn, this.signer, quoteMint, seller)).address;
    // Taxa total 2% = 1% Casa + 1% carteiras (além do líquido ao vendedor).
    const casaQuoteAccount = await this.casaQuoteAta(quoteMint, p.casaRecipient as PublicKey);
    const { feeAccount1, feeAccount2 } = await this.feeAccounts(quoteMint, p);

    const builder = (this.program.methods as any)
      .sell(new BN(input.tokensIn.toString()), new BN((input.minQuoteOut ?? 0).toString()))
      .accountsStrict({
        seller,
        pool,
        tokenMint,
        quoteMint,
        tokenVault,
        quoteVault,
        sellerTokenAccount,
        sellerQuoteAccount,
        casaQuoteAccount,
        feeAccount1,
        feeAccount2,
        tokenProgram: TOKEN_PROGRAM_ID,
      });

    if (input.simulate) {
      await builder.simulate();
      return { signature: 'SIMULATED', explorer: '', signer: this.signerAddress };
    }
    const signature: string = await builder.rpc();
    this.cfg.logger.info({ tokenMint: input.tokenMint, tokensIn: input.tokensIn.toString(), signature }, 'sell enviado on-chain');
    return { signature, explorer: this.explorerUrl(signature), signer: this.signerAddress };
  }

  /**
   * Monta (sem assinar) a transação de COMPRA com `buyer` como signatário.
   * NÃO-CUSTODIAL: o backend só constrói; quem assina é o usuário na própria carteira.
   * Inclui pre-instruções idempotentes para criar as ATAs de quote necessárias (pagas pelo buyer).
   */
  async buildBuyTx(input: { tokenMint: string; buyer: string; quoteIn?: string | number; quoteUi?: string | number; minTokensOut?: string | number }): Promise<{ txBase64: string }> {
    const tokenMint = new PublicKey(input.tokenMint);
    const buyer = new PublicKey(input.buyer);
    const pool = this.poolPda(tokenMint);
    const p: any = await (this.program.account as any).pool.fetch(pool);
    const quoteMint: PublicKey = p.quoteMint;
    // Aceita valor em UI (quoteUi) e converte com as casas decimais do pool — evita o
    // frontend ter que chamar GET /pool antes (o que deixava a compra lenta/504).
    const quoteDecimals = Number(p.quoteDecimals ?? 6);
    const quoteInBase = input.quoteUi != null
      ? BigInt(Math.round(Number(input.quoteUi) * Math.pow(10, quoteDecimals)))
      : BigInt(String(input.quoteIn ?? 0));
    if (!(quoteInBase > 0n)) throw new Error('Valor de compra inválido.');
    const { tokenVault, quoteVault } = this.vaults(pool);

    const buyerQuoteAccount = getAssociatedTokenAddressSync(quoteMint, buyer, false, TOKEN_PROGRAM_ID);
    const buyerTokenAccount = getAssociatedTokenAddressSync(tokenMint, buyer, false, TOKEN_PROGRAM_ID);
    const casaRecipient: PublicKey = p.casaRecipient;
    const feeRecipient1: PublicKey = p.feeRecipient1;
    const feeRecipient2: PublicKey = p.feeRecipient2;
    const casaQuoteAccount = getAssociatedTokenAddressSync(quoteMint, casaRecipient, false, TOKEN_PROGRAM_ID);
    const feeAccount1 = getAssociatedTokenAddressSync(quoteMint, feeRecipient1, false, TOKEN_PROGRAM_ID);
    const hasFee2 = Number(p.feeBps2 ?? 0) > 0 && !feeRecipient2.equals(PublicKey.default);
    const feeAccount2 = hasFee2 ? getAssociatedTokenAddressSync(quoteMint, feeRecipient2, false, TOKEN_PROGRAM_ID) : null;

    const pre = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      createAssociatedTokenAccountIdempotentInstruction(buyer, buyerQuoteAccount, buyer, quoteMint, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountIdempotentInstruction(buyer, casaQuoteAccount, casaRecipient, quoteMint, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountIdempotentInstruction(buyer, feeAccount1, feeRecipient1, quoteMint, TOKEN_PROGRAM_ID),
    ];
    if (hasFee2 && feeAccount2) pre.push(createAssociatedTokenAccountIdempotentInstruction(buyer, feeAccount2, feeRecipient2, quoteMint, TOKEN_PROGRAM_ID));

    const buyIx = await (this.program.methods as any)
      .buy(new BN(quoteInBase.toString()), new BN(String(input.minTokensOut ?? 0)))
      .accountsStrict({
        buyer, pool, tokenMint, quoteMint, tokenVault, quoteVault,
        buyerQuoteAccount, buyerTokenAccount, casaQuoteAccount, feeAccount1,
        feeAccount2, // null → Anchor usa o programId (conta opcional)
        tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .instruction();

    const tx = new Transaction().add(...pre, buyIx);
    tx.feePayer = buyer;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash('confirmed')).blockhash;
    return { txBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64') };
  }

  /** Monta (sem assinar) a transação de VENDA com `seller` como signatário. Não-custodial. */
  async buildSellTx(input: { tokenMint: string; seller: string; tokensIn?: string | number; tokensUi?: string | number; minQuoteOut?: string | number }): Promise<{ txBase64: string }> {
    const tokenMint = new PublicKey(input.tokenMint);
    const seller = new PublicKey(input.seller);
    const pool = this.poolPda(tokenMint);
    const p: any = await (this.program.account as any).pool.fetch(pool);
    const quoteMint: PublicKey = p.quoteMint;
    const tokenDecimals = Number(p.tokenDecimals ?? 6);
    const tokensInBase = input.tokensUi != null
      ? BigInt(Math.round(Number(input.tokensUi) * Math.pow(10, tokenDecimals)))
      : BigInt(String(input.tokensIn ?? 0));
    if (!(tokensInBase > 0n)) throw new Error('Quantidade de venda inválida.');
    const { tokenVault, quoteVault } = this.vaults(pool);

    const sellerTokenAccount = getAssociatedTokenAddressSync(tokenMint, seller, false, TOKEN_PROGRAM_ID);
    const sellerQuoteAccount = getAssociatedTokenAddressSync(quoteMint, seller, false, TOKEN_PROGRAM_ID);
    const casaRecipient: PublicKey = p.casaRecipient;
    const feeRecipient1: PublicKey = p.feeRecipient1;
    const feeRecipient2: PublicKey = p.feeRecipient2;
    const casaQuoteAccount = getAssociatedTokenAddressSync(quoteMint, casaRecipient, false, TOKEN_PROGRAM_ID);
    const feeAccount1 = getAssociatedTokenAddressSync(quoteMint, feeRecipient1, false, TOKEN_PROGRAM_ID);
    const hasFee2 = Number(p.feeBps2 ?? 0) > 0 && !feeRecipient2.equals(PublicKey.default);
    const feeAccount2 = hasFee2 ? getAssociatedTokenAddressSync(quoteMint, feeRecipient2, false, TOKEN_PROGRAM_ID) : null;

    const pre = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      createAssociatedTokenAccountIdempotentInstruction(seller, sellerQuoteAccount, seller, quoteMint, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountIdempotentInstruction(seller, casaQuoteAccount, casaRecipient, quoteMint, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountIdempotentInstruction(seller, feeAccount1, feeRecipient1, quoteMint, TOKEN_PROGRAM_ID),
    ];
    if (hasFee2 && feeAccount2) pre.push(createAssociatedTokenAccountIdempotentInstruction(seller, feeAccount2, feeRecipient2, quoteMint, TOKEN_PROGRAM_ID));

    const sellIx = await (this.program.methods as any)
      .sell(new BN(tokensInBase.toString()), new BN(String(input.minQuoteOut ?? 0)))
      .accountsStrict({
        seller, pool, tokenMint, quoteMint, tokenVault, quoteVault,
        sellerTokenAccount, sellerQuoteAccount, casaQuoteAccount, feeAccount1,
        feeAccount2,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();

    const tx = new Transaction().add(...pre, sellIx);
    tx.feePayer = seller;
    tx.recentBlockhash = (await this.conn.getLatestBlockhash('confirmed')).blockhash;
    return { txBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64') };
  }

  /** Injeta USDC no cofre sem emitir tokens (idempotente por referência). */
  async injectQuote(input: InjectInput): Promise<{ signature: string; explorer: string; signer: string }> {
    const tokenMint = new PublicKey(input.tokenMint);
    const pool = this.poolPda(tokenMint);
    const p: any = await (this.program.account as any).pool.fetch(pool);
    const quoteMint: PublicKey = p.quoteMint;
    const { tokenVault, quoteVault } = this.vaults(pool);
    const depositor = this.signer.publicKey;
    const reference = toReference32(input.reference);
    const depositRecord = this.pda([Buffer.from(SEED.deposit), pool.toBuffer(), reference]);

    const depositorQuoteAccount = (await getOrCreateAssociatedTokenAccount(this.conn, this.signer, quoteMint, depositor)).address;

    const builder = (this.program.methods as any)
      .injectQuote(new BN(input.amount.toString()), Array.from(reference))
      .accountsStrict({
        depositor,
        pool,
        tokenMint,
        quoteMint,
        tokenVault,
        quoteVault,
        depositorQuoteAccount,
        depositRecord,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      });

    if (input.simulate) {
      await builder.simulate();
      return { signature: 'SIMULATED', explorer: '', signer: this.signerAddress };
    }
    const signature: string = await builder.rpc();
    this.cfg.logger.info({ tokenMint: input.tokenMint, amount: input.amount.toString(), signature }, 'inject_quote enviado on-chain');
    return { signature, explorer: this.explorerUrl(signature), signer: this.signerAddress };
  }

  /** Pausa/retoma compras e injeções (vendas nunca pausam). Só a authority do pool. */
  async setPaused(tokenMint: string, paused: boolean): Promise<{ signature: string; explorer: string }> {
    const mint = new PublicKey(tokenMint);
    const pool = this.poolPda(mint);
    const signature: string = await (this.program.methods as any)
      .setPaused(paused)
      .accountsStrict({ authority: this.signer.publicKey, pool })
      .rpc();
    this.cfg.logger.info({ tokenMint, paused, signature }, 'set_paused enviado on-chain');
    return { signature, explorer: this.explorerUrl(signature) };
  }
}
