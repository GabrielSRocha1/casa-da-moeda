import * as anchor from "@coral-xyz/anchor";
import { Program, AnchorError, BN } from "@coral-xyz/anchor";
import { LiquidityPool } from "../target/types/liquidity_pool";
import {
  Keypair,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  createAssociatedTokenAccountIdempotent,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  setAuthority,
  AuthorityType,
  getAssociatedTokenAddressSync,
  getAccount,
  createInitializeTransferFeeConfigInstruction,
  createInitializeMintInstruction,
  getMintLen,
  ExtensionType,
} from "@solana/spl-token";
import { assert, expect } from "chai";

describe("liquidity_pool", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.liquidityPool as Program<LiquidityPool>;
  const conn = provider.connection;
  const wallet = provider.wallet as anchor.Wallet;
  const payer = wallet.payer;
  const me = wallet.publicKey;

  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const BPF = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const [programDataPda] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF);

  let usdc: PublicKey; // lastro permitido (classic, 6 dec)
  let rogue: PublicKey; // lastro NÃO permitido
  let myUsdc: PublicKey; // ATA de lastro do payer

  const U = 1_000_000n; // 6 casas
  const DEC = 6;

  // ---- helpers ----
  function poolPdas(mint: PublicKey, reserve: PublicKey) {
    const [pool] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), mint.toBuffer(), reserve.toBuffer()],
      program.programId
    );
    const [reserveVault] = PublicKey.findProgramAddressSync([Buffer.from("reserve_vault"), pool.toBuffer()], program.programId);
    const [feeVault] = PublicKey.findProgramAddressSync([Buffer.from("fee_vault"), pool.toBuffer()], program.programId);
    const lockedVault = getAssociatedTokenAddressSync(mint, pool, true, TOKEN_2022_PROGRAM_ID);
    return { pool, reserveVault, feeVault, lockedVault };
  }

  // cria token-2022 com supply 100% no cofre do pool e authorities queimadas
  async function makeBackedToken(totalSupply: bigint, reserve: PublicKey, decimals = DEC) {
    const mintKp = Keypair.generate();
    const mint = mintKp.publicKey;
    await createMint(conn, payer, me, null, decimals, mintKp, undefined, TOKEN_2022_PROGRAM_ID);
    const { pool, lockedVault } = poolPdas(mint, reserve);
    // ATA do cofre (dono = PDA do pool, off-curve)
    await getOrCreateAssociatedTokenAccount(conn, payer, mint, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, payer, mint, lockedVault, me, totalSupply, [], undefined, TOKEN_2022_PROGRAM_ID);
    // queima mint authority
    await setAuthority(conn, payer, mint, me, AuthorityType.MintTokens, null, [], undefined, TOKEN_2022_PROGRAM_ID);
    return { mint, pool, lockedVault };
  }

  async function recipientAta(mint: PublicKey) {
    return await createAssociatedTokenAccountIdempotent(conn, payer, mint, me, {}, TOKEN_2022_PROGRAM_ID);
  }

  function initArgs(deposit: bigint, price: bigint, released: bigint, total: bigint, feeBps = 100) {
    return { initialDeposit: new BN(deposit.toString()), initialPrice: new BN(price.toString()), tokensReleased: new BN(released.toString()), totalSupply: new BN(total.toString()), feeBps };
  }

  async function initPool(mint: PublicKey, reserve: PublicKey, reserveProg: PublicKey, args: any, recipient: PublicKey, payerReserve: PublicKey) {
    const { pool, reserveVault, feeVault, lockedVault } = poolPdas(mint, reserve);
    return program.methods.initializePool(args).accountsPartial({
      issuerAuthority: me, config: configPda, payer: me, pool,
      tokenMint: mint, reserveMint: reserve, lockedTokenVault: lockedVault,
      reserveVault, feeVault, payerReserveAccount: payerReserve, initialRecipientTokenAccount: recipient,
      tokenProgram: TOKEN_2022_PROGRAM_ID, reserveTokenProgram: reserveProg, systemProgram: SystemProgram.programId,
    }).rpc();
  }

  async function expectErr(p: Promise<any>, code: string) {
    try { await p; assert.fail("esperava " + code); }
    catch (e) { if (e instanceof AnchorError) expect(e.error.errorCode.code).to.equal(code); else throw e; }
  }

  const poolState = (pool: PublicKey) => program.account.poolState.fetch(pool);
  async function bal(acc: PublicKey, prog = TOKEN_PROGRAM_ID) { return (await getAccount(conn, acc, "confirmed", prog)).amount; }

  before(async () => {
    usdc = await createMint(conn, payer, me, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
    rogue = await createMint(conn, payer, me, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
    const ata = await getOrCreateAssociatedTokenAccount(conn, payer, usdc, me, false, undefined, undefined, TOKEN_PROGRAM_ID);
    myUsdc = ata.address;
    await mintTo(conn, payer, usdc, myUsdc, me, 10_000_000n * U, [], undefined, TOKEN_PROGRAM_ID);
    const rata = await getOrCreateAssociatedTokenAccount(conn, payer, rogue, me, false, undefined, undefined, TOKEN_PROGRAM_ID);
    await mintTo(conn, payer, rogue, rata.address, me, 1000n * U, [], undefined, TOKEN_PROGRAM_ID);
    // init_config (upgrade authority = wallet)
    await program.methods.initConfig(program.programId, [usdc]).accountsPartial({
      authority: me, config: configPda, programData: programDataPda, systemProgram: SystemProgram.programId,
    }).rpc();
  });

  it("init_config registrou o lastro USDC", async () => {
    const cfg: any = await program.account.globalConfig.fetch(configPda);
    expect(cfg.reserveMintCount).to.equal(1);
    expect(cfg.reserveMints[0].toBase58()).to.equal(usdc.toBase58());
  });

  it("Vetor A: init 100 (preço 1,00) → inject +30 (1,30) → buy 65 (49,5) → sell 49,5 (64,35)", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    const released = 100n * U; // initial_circulating(100 USDC, 6, 1,00) = 100 tokens
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, released, total), rec, myUsdc);

    let ps: any = await poolState(pool);
    expect(ps.circulatingSupply.toString()).to.equal((100n * U).toString());
    expect(ps.reserveBalance.toString()).to.equal((100n * U).toString());
    // I4: locked + circulating == total
    expect((BigInt((await poolState(pool)).circulatingSupply.toString()) + await bal(lockedVault, TOKEN_2022_PROGRAM_ID)).toString()).to.equal(total.toString());
    // recipient recebeu os 100 tokens iniciais
    expect(await bal(rec, TOKEN_2022_PROGRAM_ID)).to.equal(100n * U);

    // inject +30 → preço 1,30
    await program.methods.injectLiquidity(new BN((30n * U).toString())).accountsPartial({
      depositor: me, pool, tokenMint: mint, reserveMint: usdc, reserveVault: poolPdas(mint, usdc).reserveVault,
      depositorReserveAccount: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    ps = await poolState(pool);
    expect(ps.reserveBalance.toString()).to.equal((130n * U).toString());

    // buy bruto 65 → 49,5 tokens; fee 0,65; reserve 194,35
    const { reserveVault, feeVault } = poolPdas(mint, usdc);
    const buyerTokenAta = getAssociatedTokenAddressSync(mint, me, false, TOKEN_2022_PROGRAM_ID);
    await program.methods.buyTokens(new BN((65n * U).toString()), new BN(0)).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    ps = await poolState(pool);
    expect(ps.reserveBalance.toString()).to.equal((194_350_000n).toString());
    expect(ps.feeBalance.toString()).to.equal((650_000n).toString());
    expect(ps.circulatingSupply.toString()).to.equal((149_500_000n).toString());
    const fv = await bal(feeVault), rv = await bal(reserveVault);
    expect(fv, "fee_vault (I7); rv=" + rv).to.equal(650_000n); // I7: taxa no fee_vault
    expect(rv).to.equal(194_350_000n); // I3: reserve_vault.amount == reserve_balance

    // sell 49,5 → recebe 64,35; reserve 130; circ 100
    await program.methods.sellTokens(new BN((49_500_000n).toString()), new BN(0)).accountsPartial({
      seller: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault,
      sellerTokenAccount: buyerTokenAta, sellerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    ps = await poolState(pool);
    expect(ps.reserveBalance.toString()).to.equal((130n * U).toString());
    expect(ps.circulatingSupply.toString()).to.equal((100n * U).toString());
    expect(await bal(reserveVault)).to.equal(130n * U);
  });

  it("Vetor A variante: inject +300 → preço 4,00 (reserve 400 / circ 100)", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc);
    await program.methods.injectLiquidity(new BN((300n * U).toString())).accountsPartial({
      depositor: me, pool, tokenMint: mint, reserveMint: usdc, reserveVault: poolPdas(mint, usdc).reserveVault,
      depositorReserveAccount: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    const ps: any = await poolState(pool);
    expect(ps.reserveBalance.toString()).to.equal((400n * U).toString());
    // preço = 400/100 = 4,00 (×PRICE_SCALE), em BigInt (sem perda de precisão)
    const priceScaled = (BigInt(ps.reserveBalance.toString()) * 1_000_000n * 1_000_000_000n) / BigInt(ps.circulatingSupply.toString());
    expect(priceScaled).to.equal(4_000_000n * 1_000_000_000n);
  });

  it("Vetor B: vender 100% → circulante 0 → inject reverte NoCirculatingSupply → buy faz bootstrap", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc);
    const { reserveVault, feeVault } = poolPdas(mint, usdc);
    // o recipient vende os 100 tokens que recebeu
    await program.methods.sellTokens(new BN((100n * U).toString()), new BN(0)).accountsPartial({
      seller: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault,
      sellerTokenAccount: rec, sellerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    let ps: any = await poolState(pool);
    expect(ps.circulatingSupply.toString()).to.equal("0");
    // inject reverte
    await expectErr(program.methods.injectLiquidity(new BN((10n * U).toString())).accountsPartial({
      depositor: me, pool, tokenMint: mint, reserveMint: usdc, reserveVault, depositorReserveAccount: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc(), "NoCirculatingSupply");
    // buy bootstrap ao preço inicial (1,00): 10 USDC → ~9,9 tokens (fee 1%)
    const buyerTokenAta = getAssociatedTokenAddressSync(mint, me, false, TOKEN_2022_PROGRAM_ID);
    await program.methods.buyTokens(new BN((10n * U).toString()), new BN(0)).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    ps = await poolState(pool);
    expect(ps.circulatingSupply.toString()).to.equal((9_900_000n).toString()); // 9,9 tokens
  });

  it("Vetor C (doação): compra minúscula reverte ZeroOutput; slippage reverte", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc);
    const { reserveVault, feeVault } = poolPdas(mint, usdc);
    // infla a reserva com injeção grande sem mexer no circulante
    await program.methods.injectLiquidity(new BN((1_000_000n * U).toString())).accountsPartial({
      depositor: me, pool, tokenMint: mint, reserveMint: usdc, reserveVault, depositorReserveAccount: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    const buyerTokenAta = getAssociatedTokenAddressSync(mint, me, false, TOKEN_2022_PROGRAM_ID);
    // 1 unidade de lastro → tokens_out = 0 → ZeroOutput
    await expectErr(program.methods.buyTokens(new BN(1), new BN(0)).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(), "ZeroOutput");
    // slippage: compra boa mas min_tokens_out alto demais
    await expectErr(program.methods.buyTokens(new BN((100n * U).toString()), new BN("999999999999")).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(), "SlippageExceeded");
  });

  it("pausa: compra reverte BuyPaused mas a VENDA continua funcionando (I2)", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc);
    const { reserveVault, feeVault } = poolPdas(mint, usdc);
    await program.methods.setBuyPaused(true).accountsPartial({ pauseAuthority: me, pool }).rpc();
    const buyerTokenAta = getAssociatedTokenAddressSync(mint, me, false, TOKEN_2022_PROGRAM_ID);
    await expectErr(program.methods.buyTokens(new BN((10n * U).toString()), new BN(0)).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc(), "BuyPaused");
    // venda funciona mesmo pausado
    await program.methods.sellTokens(new BN((10n * U).toString()), new BN(0)).accountsPartial({
      seller: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault,
      sellerTokenAccount: rec, sellerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    const ps: any = await poolState(pool);
    expect(ps.circulatingSupply.toString()).to.equal((90n * U).toString());
  });

  it("negativo: lastro fora da allowlist reverte ReserveMintNotAllowed", async () => {
    const total = 1_000_000n * U;
    const { mint } = await makeBackedToken(total, rogue);
    const rec = await recipientAta(mint);
    const rogueAta = getAssociatedTokenAddressSync(rogue, me, false, TOKEN_PROGRAM_ID);
    await expectErr(initPool(mint, rogue, TOKEN_PROGRAM_ID, initArgs(10n * U, 1n * U, 10n * U, total), rec, rogueAta), "ReserveMintNotAllowed");
  });

  it("negativo: fee_bps > 500 reverte InvalidFeeBps", async () => {
    const total = 1_000_000n * U;
    const { mint } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await expectErr(initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total, 501), rec, myUsdc), "InvalidFeeBps");
  });

  it("negativo: supply != cofre reverte SupplyMismatch", async () => {
    const total = 1_000_000n * U;
    const { mint } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    // passa total errado (total+1) → supply do mint != arg
    await expectErr(initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total + 1n), rec, myUsdc), "SupplyMismatch");
  });

  it("negativo: mint com mint authority ativa reverte MintAuthorityNotBurned", async () => {
    const mintKp = Keypair.generate();
    const mint = mintKp.publicKey;
    await createMint(conn, payer, me, null, DEC, mintKp, undefined, TOKEN_2022_PROGRAM_ID);
    const total = 1_000_000n * U;
    const { pool, lockedVault } = poolPdas(mint, usdc);
    await getOrCreateAssociatedTokenAccount(conn, payer, mint, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, payer, mint, lockedVault, me, total, [], undefined, TOKEN_2022_PROGRAM_ID);
    // NÃO queima a authority
    const rec = await recipientAta(mint);
    await expectErr(initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc), "MintAuthorityNotBurned");
  });

  it("negativo: extensão Token-2022 proibida (TransferFee) reverte ForbiddenTokenExtension", async () => {
    const mintKp = Keypair.generate();
    const mint = mintKp.publicKey;
    const extLen = getMintLen([ExtensionType.TransferFeeConfig]);
    const lamports = await conn.getMinimumBalanceForRentExemption(extLen);
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: mint, space: extLen, lamports, programId: TOKEN_2022_PROGRAM_ID }),
      createInitializeTransferFeeConfigInstruction(mint, me, me, 100, 1_000_000n, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mint, DEC, me, null, TOKEN_2022_PROGRAM_ID),
    );
    await provider.sendAndConfirm(tx, [mintKp]);
    const total = 1_000_000n * U;
    const { pool, lockedVault } = poolPdas(mint, usdc);
    await getOrCreateAssociatedTokenAccount(conn, payer, mint, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, payer, mint, lockedVault, me, total, [], undefined, TOKEN_2022_PROGRAM_ID);
    await setAuthority(conn, payer, mint, me, AuthorityType.MintTokens, null, [], undefined, TOKEN_2022_PROGRAM_ID);
    const rec = await recipientAta(mint);
    await expectErr(initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc), "ForbiddenTokenExtension");
  });

  it("negativo: withdraw_fees por não-autoridade reverte; rotação de fee_authority funciona", async () => {
    const total = 1_000_000n * U;
    const { mint, pool, lockedVault } = await makeBackedToken(total, usdc);
    const rec = await recipientAta(mint);
    await initPool(mint, usdc, TOKEN_PROGRAM_ID, initArgs(100n * U, 1n * U, 100n * U, total), rec, myUsdc);
    const { reserveVault, feeVault } = poolPdas(mint, usdc);
    const buyerTokenAta = getAssociatedTokenAddressSync(mint, me, false, TOKEN_2022_PROGRAM_ID);
    await program.methods.buyTokens(new BN((100n * U).toString()), new BN(0)).accountsPartial({
      buyer: me, pool, tokenMint: mint, reserveMint: usdc, lockedTokenVault: lockedVault, reserveVault, feeVault,
      buyerTokenAccount: buyerTokenAta, buyerReserveAccount: myUsdc, tokenProgram: TOKEN_2022_PROGRAM_ID,
      reserveTokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    const intruso = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(intruso.publicKey, anchor.web3.LAMPORTS_PER_SOL));
    await expectErr(program.methods.withdrawFees(new BN(1)).accountsPartial({
      feeAuthority: intruso.publicKey, pool, tokenMint: mint, reserveMint: usdc, feeVault, recipient: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).signers([intruso]).rpc(), "Unauthorized");
    // autoridade legítima saca
    const before = await bal(myUsdc);
    await program.methods.withdrawFees(new BN((1_000_000n).toString())).accountsPartial({
      feeAuthority: me, pool, tokenMint: mint, reserveMint: usdc, feeVault, recipient: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    expect(await bal(myUsdc)).to.equal(before + 1_000_000n);
    // rotação 2 etapas
    const novo = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(novo.publicKey, anchor.web3.LAMPORTS_PER_SOL));
    await program.methods.proposeFeeAuthority(novo.publicKey).accountsPartial({ feeAuthority: me, pool }).rpc();
    await program.methods.acceptFeeAuthority().accountsPartial({ newAuthority: novo.publicKey, pool }).signers([novo]).rpc();
    const ps: any = await poolState(pool);
    expect(ps.feeAuthority.toBase58()).to.equal(novo.publicKey.toBase58());
  });
});
