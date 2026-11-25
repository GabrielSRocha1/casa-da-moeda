import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { LiquidityPool } from "../target/types/liquidity_pool";
import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint, getOrCreateAssociatedTokenAccount, mintTo, setAuthority, AuthorityType,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { expect } from "chai";
import request from "supertest";
import { createApp } from "../pool-api/src/server";
import { PoolSdk, poolPda, lockedVault } from "../sdk/src";

describe("pool-api + @verum/pool-sdk (não-custodial)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.liquidityPool as Program<LiquidityPool>;
  const conn = provider.connection;
  const wallet = provider.wallet as anchor.Wallet;
  const payer = wallet.payer;
  const me = wallet.publicKey;
  const U = 1_000_000n;

  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const BPF = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const [programDataPda] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF);

  let usdc: PublicKey, myUsdc: PublicKey, token: PublicKey, pool: PublicKey;
  let sdk: PoolSdk;
  let app: any;

  before(async () => {
    sdk = new PoolSdk(conn, program.idl as anchor.Idl);
    app = createApp({ rpcUrl: (conn as any).rpcEndpoint, cluster: "localnet", corsOrigins: [] }, program.idl as anchor.Idl);

    usdc = await createMint(conn, payer, me, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
    const a = await getOrCreateAssociatedTokenAccount(conn, payer, usdc, me, false, undefined, undefined, TOKEN_PROGRAM_ID);
    myUsdc = a.address;
    await mintTo(conn, payer, usdc, myUsdc, me, 10_000_000n * U, [], undefined, TOKEN_PROGRAM_ID);
    // init_config (idempotente: ignora se já existe)
    try {
      await program.methods.initConfig(program.programId, [usdc]).accountsPartial({
        authority: me, config: configPda, programData: programDataPda, systemProgram: SystemProgram.programId,
      }).rpc();
    } catch (_) {
      await program.methods.setReserveMints([usdc]).accountsPartial({ admin: me, config: configPda }).rpc();
    }

    // cria um pool (token 100% no cofre, authorities queimadas)
    const total = 1_000_000n * U;
    const mintKp = Keypair.generate();
    token = mintKp.publicKey;
    await createMint(conn, payer, me, null, 6, mintKp, undefined, TOKEN_2022_PROGRAM_ID);
    pool = poolPda(program.programId, token, usdc);
    await getOrCreateAssociatedTokenAccount(conn, payer, token, pool, true, undefined, undefined, TOKEN_2022_PROGRAM_ID);
    const locked = lockedVault(token, pool);
    await mintTo(conn, payer, token, locked, me, total, [], undefined, TOKEN_2022_PROGRAM_ID);
    await setAuthority(conn, payer, token, me, AuthorityType.MintTokens, null, [], undefined, TOKEN_2022_PROGRAM_ID);
    const rec = (await getOrCreateAssociatedTokenAccount(conn, payer, token, me, false, undefined, undefined, TOKEN_2022_PROGRAM_ID)).address;
    const [reserveVault] = PublicKey.findProgramAddressSync([Buffer.from("reserve_vault"), pool.toBuffer()], program.programId);
    const [feeVault] = PublicKey.findProgramAddressSync([Buffer.from("fee_vault"), pool.toBuffer()], program.programId);
    const sig = await program.methods.initializePool({
      initialDeposit: new BN((100n * U).toString()), initialPrice: new BN(U.toString()),
      tokensReleased: new BN((100n * U).toString()), totalSupply: new BN(total.toString()), feeBps: 100,
    }).accountsPartial({
      issuerAuthority: me, config: configPda, payer: me, pool, tokenMint: token, reserveMint: usdc,
      lockedTokenVault: locked, reserveVault, feeVault, payerReserveAccount: myUsdc, initialRecipientTokenAccount: rec,
      tokenProgram: TOKEN_2022_PROGRAM_ID, reserveTokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    // garante visibilidade para a Connection separada da API (evita corrida de commitment)
    await conn.confirmTransaction(sig, "finalized");
  });

  it("GET /health", async () => {
    const r = await request(app).get("/health").expect(200);
    expect(r.body.ok).to.equal(true);
    expect(r.body.programId).to.equal(program.programId.toBase58());
  });

  it("GET /api/v1/pool/:mint devolve valores reais (strings)", async () => {
    const r = await request(app).get(`/api/v1/pool/${token.toBase58()}?reserve=${usdc.toBase58()}`).expect(200);
    expect(r.body.circulatingSupply).to.equal((100n * U).toString());
    expect(r.body.reserveBalance).to.equal((100n * U).toString());
    expect(r.body.feeBps).to.equal(100);
    expect(r.body.buyPaused).to.equal(false);
    // price_vs_initial ~ 1,00 => 10000 bps
    expect(r.body.priceVsInitial).to.equal("10000");
  });

  it("GET /quote buy bate com o SDK", async () => {
    const r = await request(app).get(`/api/v1/pool/${token.toBase58()}/quote?side=buy&amount=${(65n * U).toString()}&slippageBps=50&reserve=${usdc.toBase58()}`).expect(200);
    const direct: any = await sdk.quote("buy", token, usdc, 65n * U, 50);
    expect(r.body.tokensOut).to.equal(direct.tokensOut);
    expect(r.body.fee).to.equal("650000");
  });

  it("POST /build-tx buy → assina localmente → envia → SDK == on-chain", async () => {
    // injeta +30 para o preço 1,30 (como no Vetor A)
    const [reserveVault] = PublicKey.findProgramAddressSync([Buffer.from("reserve_vault"), pool.toBuffer()], program.programId);
    await program.methods.injectLiquidity(new BN((30n * U).toString())).accountsPartial({
      depositor: me, pool, tokenMint: token, reserveMint: usdc, reserveVault, depositorReserveAccount: myUsdc, reserveTokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();

    const before: any = await sdk.getPool(token, usdc);
    const quoted: any = await sdk.quote("buy", token, usdc, 65n * U, 50);

    const r = await request(app).post(`/api/v1/pool/${token.toBase58()}/build-tx?reserve=${usdc.toBase58()}`)
      .send({ action: "buy", user: me.toBase58(), amount: (65n * U).toString(), slippageBps: 50 }).expect(200);
    expect(r.body.simulation.ok).to.equal(true);
    expect(r.body.feePayer).to.equal(me.toBase58());

    // assina localmente (nunca no servidor) e envia
    const tx = VersionedTransaction.deserialize(Buffer.from(r.body.tx, "base64"));
    tx.sign([payer]);
    const sig = await conn.sendRawTransaction(tx.serialize());
    await conn.confirmTransaction({ signature: sig, blockhash: r.body.blockhash, lastValidBlockHeight: r.body.lastValidBlockHeight }, "confirmed");

    const after: any = await sdk.getPool(token, usdc);
    const delta = BigInt(after.circulatingSupply) - BigInt(before.circulatingSupply);
    expect(delta.toString()).to.equal(quoted.tokensOut); // SDK previu exatamente o que ocorreu on-chain
    expect(quoted.tokensOut).to.equal("49500000"); // 49,5 tokens (Vetor A)
  });

  it("GET /holders e /history retornam dados on-chain (sem mock)", async () => {
    const h = await request(app).get(`/api/v1/pool/${token.toBase58()}/holders?reserve=${usdc.toBase58()}`).expect(200);
    expect(h.body.holders).to.be.an("array");
    const hist = await request(app).get(`/api/v1/pool/${token.toBase58()}/history?reserve=${usdc.toBase58()}`).expect(200);
    expect(hist.body.events.some((e: any) => e.kind === "tokensBought" || e.kind === "poolInitialized")).to.equal(true);
  });
});
