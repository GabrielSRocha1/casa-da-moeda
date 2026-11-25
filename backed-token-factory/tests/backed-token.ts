import * as anchor from "@coral-xyz/anchor";
import { Program, AnchorError, BN } from "@coral-xyz/anchor";
import { BackedTokenFactory } from "../target/types/backed_token_factory";
import { PoolStub } from "../target/types/pool_stub";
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
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAssociatedTokenAddressSync,
  getMint,
  getAccount,
  getTokenMetadata,
  getMetadataPointerState,
  setAuthority,
  freezeAccount,
  AuthorityType,
} from "@solana/spl-token";
import { assert, expect } from "chai";

describe("backed_token_factory", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.backedTokenFactory as Program<BackedTokenFactory>;
  const poolProgram = anchor.workspace.poolStub as Program<PoolStub>;
  const connection = provider.connection;
  const wallet = provider.wallet as anchor.Wallet;
  const payer = wallet.payer; // Keypair do admin / upgrade authority
  const creator = wallet.publicKey;

  const BPF_LOADER_UPGRADEABLE = new PublicKey(
    "BPFLoaderUpgradeab1e11111111111111111111111"
  );

  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );
  const [programDataPda] = PublicKey.findProgramAddressSync(
    [program.programId.toBuffer()],
    BPF_LOADER_UPGRADEABLE
  );

  let usdc: PublicKey; // quote permitido [0]
  let usdt: PublicKey; // quote permitido [1]
  let rogue: PublicKey; // quote NAO permitido

  const SIX = 6;

  function pdas(mint: PublicKey) {
    const [factoryAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from("factory")],
      program.programId
    );
    const [mintAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from("mint_authority"), mint.toBuffer()],
      program.programId
    );
    const [pool] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), mint.toBuffer()],
      poolProgram.programId
    );
    return { factoryAuthority, mintAuthority, pool };
  }

  function buildAccounts(
    mint: PublicKey,
    quoteMint: PublicKey,
    quoteProgram: PublicKey,
    overrides: Partial<Record<string, PublicKey>> = {}
  ) {
    const { factoryAuthority, mintAuthority, pool } = pdas(mint);
    const lockedTokenVault = getAssociatedTokenAddressSync(
      mint,
      pool,
      true,
      TOKEN_2022_PROGRAM_ID
    );
    const poolQuoteVault = getAssociatedTokenAddressSync(
      quoteMint,
      pool,
      true,
      quoteProgram
    );
    const creatorQuoteAta = getAssociatedTokenAddressSync(
      quoteMint,
      creator,
      false,
      quoteProgram
    );
    return {
      creator,
      config: configPda,
      factoryAuthority,
      poolProgram: poolProgram.programId,
      mint,
      mintAuthority,
      pool,
      lockedTokenVault,
      quoteMint,
      creatorQuoteAta,
      poolQuoteVault,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      quoteTokenProgram: quoteProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      ...overrides,
    };
  }

  function makeArgs(over: Partial<any> = {}) {
    return {
      name: "Casa Moeda Token",
      symbol: "CMT",
      uri: "https://exemplo.org/meta.json",
      decimals: SIX,
      totalSupply: new BN(25_000_000),
      initialPrice: new BN(1_000_000), // 1,00 USDC
      initialDeposit: new BN(100_000_000), // 100 USDC
      ...over,
    };
  }

  async function createTokenRpc(
    mintKp: Keypair,
    args: any,
    quoteMint: PublicKey,
    quoteProgram: PublicKey,
    accOverrides: Partial<Record<string, PublicKey>> = {}
  ) {
    const accounts = buildAccounts(
      mintKp.publicKey,
      quoteMint,
      quoteProgram,
      accOverrides
    );
    return program.methods
      .createBackedToken(args)
      .accountsPartial(accounts)
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }),
      ])
      .signers([mintKp])
      .rpc();
  }

  async function expectError(p: Promise<any>, code: string) {
    try {
      await p;
      assert.fail(`esperava erro ${code}, mas a transacao foi aceita`);
    } catch (e) {
      if (e instanceof AnchorError) {
        expect(e.error.errorCode.code).to.equal(code);
      } else {
        throw e;
      }
    }
  }

  before(async () => {
    // Moedas de lastro de teste (Token classico, 6 casas).
    usdc = await createMint(connection, payer, payer.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
    usdt = await createMint(connection, payer, payer.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
    rogue = await createMint(connection, payer, payer.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);

    // ATA do criador para cada quote + saldo folgado para cobrir todos os testes.
    for (const m of [usdc, usdt, rogue]) {
      const ata = await getOrCreateAssociatedTokenAccount(connection, payer, m, creator, false, undefined, undefined, TOKEN_PROGRAM_ID);
      await mintTo(connection, payer, m, ata.address, payer, 2_000_000n * 1_000_000n, [], undefined, TOKEN_PROGRAM_ID);
    }
  });

  // ------------------------------------------------------------------
  // CONFIG
  // ------------------------------------------------------------------
  it("initialize_config: rejeita quem NAO e o upgrade authority", async () => {
    const intruso = Keypair.generate();
    const sig = await connection.requestAirdrop(intruso.publicKey, 2 * anchor.web3.LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig);
    await expectError(
      program.methods
        .initializeConfig(poolProgram.programId, [usdc, usdt])
        .accountsPartial({
          authority: intruso.publicKey,
          config: configPda,
          programData: programDataPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([intruso])
        .rpc(),
      "Unauthorized"
    );
  });

  it("initialize_config: aceito para o upgrade authority", async () => {
    await program.methods
      .initializeConfig(poolProgram.programId, [usdc, usdt])
      .accountsPartial({
        authority: payer.publicKey,
        config: configPda,
        programData: programDataPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const cfg = await program.account.config.fetch(configPda);
    expect(cfg.admin.toBase58()).to.equal(payer.publicKey.toBase58());
    expect(cfg.poolProgram.toBase58()).to.equal(poolProgram.programId.toBase58());
    expect(cfg.quoteMints[0].toBase58()).to.equal(usdc.toBase58());
    expect(cfg.quoteMints[1].toBase58()).to.equal(usdt.toBase58());
  });

  it("update_config: so o admin", async () => {
    // intruso nao consegue
    const intruso = Keypair.generate();
    const sig = await connection.requestAirdrop(intruso.publicKey, anchor.web3.LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig);
    await expectError(
      program.methods
        .updateConfig(null, [usdc, usdt], null)
        .accountsPartial({ admin: intruso.publicKey, config: configPda })
        .signers([intruso])
        .rpc(),
      "Unauthorized"
    );
    // admin consegue (reafirma a lista)
    await program.methods
      .updateConfig(poolProgram.programId, [usdc, usdt], null)
      .accountsPartial({ admin: payer.publicKey, config: configPda })
      .rpc();
  });

  // ------------------------------------------------------------------
  // CAMINHO FELIZ 25M
  // ------------------------------------------------------------------
  it("cria token 25M (6 casas): 100% travado, authorities queimadas, evento", async () => {
    const mintKp = Keypair.generate();
    const args = makeArgs();
    const sig = await createTokenRpc(mintKp, args, usdc, TOKEN_PROGRAM_ID);
    await connection.confirmTransaction(sig, "confirmed");

    const mint = mintKp.publicKey;
    const { pool } = pdas(mint);
    const supply = 25_000_000n * 1_000_000n;

    // mint: authorities nulas e supply correto
    const mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    expect(mintInfo.mintAuthority).to.equal(null);
    expect(mintInfo.freezeAuthority).to.equal(null);
    expect(mintInfo.supply).to.equal(supply);
    expect(mintInfo.decimals).to.equal(6);

    // cofre travado: ATA do pool, com 100%
    const vault = getAssociatedTokenAddressSync(mint, pool, true, TOKEN_2022_PROGRAM_ID);
    const vaultAcc = await getAccount(connection, vault, "confirmed", TOKEN_2022_PROGRAM_ID);
    expect(vaultAcc.amount).to.equal(supply);
    expect(vaultAcc.owner.toBase58()).to.equal(pool.toBase58());

    // UM unico detentor
    const largest = await connection.getTokenLargestAccounts(mint);
    expect(largest.value.length).to.equal(1);
    expect(largest.value[0].address.toBase58()).to.equal(vault.toBase58());

    // o criador NAO tem ATA do token
    const creatorTokenAta = getAssociatedTokenAddressSync(mint, creator, false, TOKEN_2022_PROGRAM_ID);
    let creatorHasAta = true;
    try {
      await getAccount(connection, creatorTokenAta, "confirmed", TOKEN_2022_PROGRAM_ID);
    } catch {
      creatorHasAta = false;
    }
    expect(creatorHasAta).to.equal(false);

    // metadata pointer authority nula e aponta pro proprio mint
    const ptr = getMetadataPointerState(mintInfo);
    expect(ptr.authority).to.equal(null);
    expect(ptr.metadataAddress.toBase58()).to.equal(mint.toBase58());

    // metadados: update authority None, nome/simbolo/uri corretos
    const md = await getTokenMetadata(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    expect(md.updateAuthority ?? null).to.equal(null);
    expect(md.name).to.equal(args.name);
    expect(md.symbol).to.equal(args.symbol);
    expect(md.uri).to.equal(args.uri);

    // estado do Pool
    const ps = await poolProgram.account.poolState.fetch(pool);
    expect(ps.totalSupplyLocked.toString()).to.equal(supply.toString());
    expect(ps.tokensReleased.toString()).to.equal((100n * 1_000_000n).toString());
    expect(ps.initialDeposit.toString()).to.equal("100000000");
    // cofre de lastro do pool recebeu o aporte
    const pqv = getAssociatedTokenAddressSync(usdc, pool, true, TOKEN_PROGRAM_ID);
    const pqvAcc = await getAccount(connection, pqv, "confirmed", TOKEN_PROGRAM_ID);
    expect(pqvAcc.amount).to.equal(100_000_000n);

    // evento emitido
    const tx = await connection.getTransaction(sig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    const parser = new anchor.EventParser(program.programId, program.coder);
    let found = false;
    for (const ev of parser.parseLogs(tx!.meta!.logMessages!)) {
      if (ev.name === "tokenMintedAndLockedEvent") {
        found = true;
        expect(ev.data.mint.toBase58()).to.equal(mint.toBase58());
        expect(ev.data.totalSupplyLocked.toString()).to.equal(supply.toString());
      }
    }
    expect(found).to.equal(true);
  });

  // ------------------------------------------------------------------
  // POS-CRIACAO: operacoes proibidas
  // ------------------------------------------------------------------
  it("pos-criacao: mintTo, setAuthority(MintTokens) e freezeAccount falham", async () => {
    const mintKp = Keypair.generate();
    await connection.confirmTransaction(
      await createTokenRpc(mintKp, makeArgs(), usdt, TOKEN_PROGRAM_ID),
      "confirmed"
    );
    const mint = mintKp.publicKey;
    const { pool } = pdas(mint);
    const vault = getAssociatedTokenAddressSync(mint, pool, true, TOKEN_2022_PROGRAM_ID);

    // mintTo deve falhar (mint authority = None)
    let mintToFailed = false;
    try {
      await mintTo(connection, payer, mint, vault, payer, 1n, [], undefined, TOKEN_2022_PROGRAM_ID);
    } catch {
      mintToFailed = true;
    }
    expect(mintToFailed).to.equal(true);

    // setAuthority(MintTokens) deve falhar
    let setAuthFailed = false;
    try {
      await setAuthority(connection, payer, mint, payer, AuthorityType.MintTokens, payer.publicKey, [], undefined, TOKEN_2022_PROGRAM_ID);
    } catch {
      setAuthFailed = true;
    }
    expect(setAuthFailed).to.equal(true);

    // freezeAccount deve falhar (sem freeze authority)
    let freezeFailed = false;
    try {
      await freezeAccount(connection, payer, vault, mint, payer, [], undefined, TOKEN_2022_PROGRAM_ID);
    } catch {
      freezeFailed = true;
    }
    expect(freezeFailed).to.equal(true);
  });

  // ------------------------------------------------------------------
  // 50M (9 casas) e 100M
  // ------------------------------------------------------------------
  it("cria token 50M (9 casas): 75.000 USDC a 0,01 = 7,5M liberados", async () => {
    const mintKp = Keypair.generate();
    const args = makeArgs({
      decimals: 9,
      totalSupply: new BN(50_000_000),
      initialPrice: new BN(10_000), // 0,01 USDC
      initialDeposit: new BN(75_000_000_000), // 75.000 USDC
      symbol: "CMT50",
    });
    await connection.confirmTransaction(
      await createTokenRpc(mintKp, args, usdc, TOKEN_PROGRAM_ID),
      "confirmed"
    );
    const mint = mintKp.publicKey;
    const { pool } = pdas(mint);
    const supply = 50_000_000n * 1_000_000_000n;
    const mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    expect(mintInfo.supply).to.equal(supply);
    const ps = await poolProgram.account.poolState.fetch(pool);
    expect(ps.tokensReleased.toString()).to.equal((7_500_000n * 1_000_000_000n).toString());
  });

  it("cria token 100M (6 casas)", async () => {
    const mintKp = Keypair.generate();
    const args = makeArgs({
      totalSupply: new BN(100_000_000),
      symbol: "CMT100",
    });
    await connection.confirmTransaction(
      await createTokenRpc(mintKp, args, usdt, TOKEN_PROGRAM_ID),
      "confirmed"
    );
    const mint = mintKp.publicKey;
    const mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    expect(mintInfo.supply).to.equal(100_000_000n * 1_000_000n);
  });

  // ------------------------------------------------------------------
  // ERROS CUSTOMIZADOS (um teste por erro acionavel pelo cliente)
  // ------------------------------------------------------------------
  it("erro ZeroTotalSupply", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ totalSupply: new BN(0) }), usdc, TOKEN_PROGRAM_ID),
      "ZeroTotalSupply"
    );
  });

  it("erro UnsupportedTotalSupply", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ totalSupply: new BN(30_000_000) }), usdc, TOKEN_PROGRAM_ID),
      "UnsupportedTotalSupply"
    );
  });

  it("erro ZeroInitialPrice", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ initialPrice: new BN(0) }), usdc, TOKEN_PROGRAM_ID),
      "ZeroInitialPrice"
    );
  });

  it("erro ZeroInitialDeposit", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ initialDeposit: new BN(0) }), usdc, TOKEN_PROGRAM_ID),
      "ZeroInitialDeposit"
    );
  });

  it("erro InvalidDecimals", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ decimals: 10 }), usdc, TOKEN_PROGRAM_ID),
      "InvalidDecimals"
    );
  });

  it("erro InvalidName", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ name: "a".repeat(33) }), usdc, TOKEN_PROGRAM_ID),
      "InvalidName"
    );
  });

  it("erro InvalidSymbol", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ symbol: "a".repeat(11) }), usdc, TOKEN_PROGRAM_ID),
      "InvalidSymbol"
    );
  });

  it("erro InvalidUri", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs({ uri: "a".repeat(201) }), usdc, TOKEN_PROGRAM_ID),
      "InvalidUri"
    );
  });

  it("erro ZeroTokensReleased", async () => {
    // preco maior que (deposito * 10^decimals) => 0 tokens
    await expectError(
      createTokenRpc(
        Keypair.generate(),
        makeArgs({ initialPrice: new BN(2_000_000_000), initialDeposit: new BN(1) }),
        usdc,
        TOKEN_PROGRAM_ID
      ),
      "ZeroTokensReleased"
    );
  });

  it("erro ReleasedExceedsSupply", async () => {
    // decimals 6, preco 1 => tokens = deposito*10^6 ; supply_base = 25M*10^6
    // deposito = 25M+1 (em unidades minimas) => tokens = (25M+1)*10^6 > supply_base
    await expectError(
      createTokenRpc(
        Keypair.generate(),
        makeArgs({ initialPrice: new BN(1), initialDeposit: new BN(25_000_001) }),
        usdc,
        TOKEN_PROGRAM_ID
      ),
      "ReleasedExceedsSupply"
    );
  });

  it("erro QuoteMintNotAllowed", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs(), rogue, TOKEN_PROGRAM_ID),
      "QuoteMintNotAllowed"
    );
  });

  it("erro InvalidPoolProgram", async () => {
    await expectError(
      createTokenRpc(Keypair.generate(), makeArgs(), usdc, TOKEN_PROGRAM_ID, {
        poolProgram: TOKEN_PROGRAM_ID, // programa diferente do registrado
      }),
      "InvalidPoolProgram"
    );
  });

  it("erro InvalidPoolQuoteVault", async () => {
    const mintKp = Keypair.generate();
    // endereco errado para o cofre de lastro do pool
    await expectError(
      createTokenRpc(mintKp, makeArgs(), usdc, TOKEN_PROGRAM_ID, {
        poolQuoteVault: getAssociatedTokenAddressSync(usdc, creator, false, TOKEN_PROGRAM_ID),
      }),
      "InvalidPoolQuoteVault"
    );
  });
});
