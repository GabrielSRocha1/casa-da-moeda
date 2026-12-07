import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { CustomTokenFactory } from "../target/types/custom_token_factory";
import { CustomTransferHook } from "../target/types/custom_transfer_hook";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  getMint,
  getAccount,
  getTokenMetadata,
  getOrCreateAssociatedTokenAccount,
  createAssociatedTokenAccountInstruction,
  createTransferCheckedWithTransferHookInstruction,
} from "@solana/spl-token";
import { assert, expect } from "chai";

describe("custom_token_factory + custom_transfer_hook", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const factory = anchor.workspace.customTokenFactory as Program<CustomTokenFactory>;
  const hook = anchor.workspace.customTransferHook as Program<CustomTransferHook>;
  const connection = provider.connection;
  const wallet = provider.wallet as anchor.Wallet;
  const creator = wallet.publicKey;

  const info = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("info"), mint.toBuffer()], factory.programId)[0];
  const policy = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("policy"), mint.toBuffer()], hook.programId)[0];
  const metas = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("extra-account-metas"), mint.toBuffer()],
      hook.programId
    )[0];

  function baseArgs(over: Partial<any> = {}) {
    return {
      name: "Casa Token",
      symbol: "CASA",
      uri: "https://exemplo.org/meta.json",
      decimals: 6,
      category: 1, // utility_token
      isToken2022: true,
      initialSupply: new BN(1_000_000_000_000), // 1.000.000 * 10^6
      revokeMint: false,
      revokeFreeze: false,
      revokeUpdate: false,
      transferFeeBps: 0,
      hookEnabled: false,
      deflationEnabled: false,
      reflectionEnabled: false,
      ...over,
    };
  }

  async function createToken(mintKp: Keypair, args: any, tokenProgram: PublicKey) {
    const ata = getAssociatedTokenAddressSync(mintKp.publicKey, creator, false, tokenProgram);
    await factory.methods
      .createCustomToken(args as any)
      .accountsPartial({
        creator,
        mint: mintKp.publicKey,
        creatorTokenAccount: ata,
        tokenInfo: info(mintKp.publicKey),
        tokenProgram,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([mintKp])
      .rpc();
    return ata;
  }

  it("cria SPL classico com revoke mint + revoke freeze", async () => {
    const mintKp = Keypair.generate();
    const ata = await createToken(
      mintKp,
      baseArgs({ isToken2022: false, revokeMint: true, revokeFreeze: true }),
      TOKEN_PROGRAM_ID
    );
    const mint = await getMint(connection, mintKp.publicKey, undefined, TOKEN_PROGRAM_ID);
    assert.isNull(mint.mintAuthority, "mint authority deve ser None");
    assert.isNull(mint.freezeAuthority, "freeze authority deve ser None");
    const acc = await getAccount(connection, ata, undefined, TOKEN_PROGRAM_ID);
    assert.equal(acc.amount.toString(), "1000000000000");
    const rec = await factory.account.tokenInfo.fetch(info(mintKp.publicKey));
    assert.equal(rec.category, 1);
    assert.equal(rec.isToken2022, false);
  });

  it("cria Token-2022 com metadados, categoria e taxa de 1%", async () => {
    const mintKp = Keypair.generate();
    await createToken(
      mintKp,
      baseArgs({ isToken2022: true, transferFeeBps: 100, symbol: "T22" }),
      TOKEN_2022_PROGRAM_ID
    );
    const md = await getTokenMetadata(connection, mintKp.publicKey);
    assert.equal(md?.symbol, "T22");
    const cat = md?.additionalMetadata.find(([k]) => k === "category");
    assert.equal(cat?.[1], "utility_token");
    const rec = await factory.account.tokenInfo.fetch(info(mintKp.publicKey));
    assert.equal(rec.transferFeeBps, 100);
  });

  it("taxa em SPL classico falha (exige Token-2022)", async () => {
    const mintKp = Keypair.generate();
    let failed = false;
    try {
      await createToken(
        mintKp,
        baseArgs({ isToken2022: false, transferFeeBps: 100 }),
        TOKEN_PROGRAM_ID
      );
    } catch {
      failed = true;
    }
    assert.isTrue(failed, "deveria falhar: taxa exige Token-2022");
  });

  it("registra fee config (rateio + deflacao + reflexao)", async () => {
    const mintKp = Keypair.generate();
    await createToken(
      mintKp,
      baseArgs({ transferFeeBps: 200, symbol: "FEE" }),
      TOKEN_2022_PROGRAM_ID
    );
    const [feeCfg] = PublicKey.findProgramAddressSync(
      [Buffer.from("feecfg"), mintKp.publicKey.toBuffer()],
      factory.programId
    );
    await factory.methods
      .initializeFeeConfig(2500, 2500, new BN(0), [{ wallet: creator, bps: 10000 }])
      .accountsPartial({
        creator,
        mint: mintKp.publicKey,
        tokenInfo: info(mintKp.publicKey),
        feeConfig: feeCfg,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const cfg = await factory.account.tokenFeeConfig.fetch(feeCfg);
    assert.equal(cfg.deflationBurnBps, 2500);
    assert.equal(cfg.reflectionBps, 2500);
    assert.equal(cfg.recipients.length, 1);
  });

  it("hook: anti-baleia bloqueia transferencia acima do max_tx", async () => {
    // cria token 2022 com hook habilitado
    const mintKp = Keypair.generate();
    const creatorAta = await createToken(
      mintKp,
      baseArgs({ hookEnabled: true, symbol: "HOOK" }),
      TOKEN_2022_PROGRAM_ID
    );
    const mint = mintKp.publicKey;

    // inicializa a politica: max_tx = 1000 (base units), isenta a authority (creator)
    await hook.methods
      .initializePolicy({
        antiWhale: true,
        maxWallet: new BN(0),
        maxTx: new BN(1000),
        antiBot: false,
        antiBotWindowSlots: new BN(0),
        blacklistEnabled: false,
      } as any)
      .accountsPartial({
        authority: creator,
        mint,
        policy: policy(mint),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    await hook.methods
      .initializeExtraAccountMetaList()
      .accountsPartial({
        payer: creator,
        extraAccountMetaList: metas(mint),
        mint,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    // beneficiario
    const bob = Keypair.generate();
    const bobAta = getAssociatedTokenAddressSync(mint, bob.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const ix = createAssociatedTokenAccountInstruction(
      creator,
      bobAta,
      bob.publicKey,
      mint,
      TOKEN_2022_PROGRAM_ID
    );
    await provider.sendAndConfirm(new anchor.web3.Transaction().add(ix));

    // transferencia de creator (authority) -> bob e isenta do max_tx; use bob -> carol para testar o limite.
    // Primeiro manda 5000 para bob (creator isento), depois bob tenta mandar 2000 (> max_tx) para carol.
    const sendToBob = await createTransferCheckedWithTransferHookInstruction(
      connection, creatorAta, mint, bobAta, creator, BigInt(5000), 6, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    await provider.sendAndConfirm(new anchor.web3.Transaction().add(sendToBob));

    const carol = Keypair.generate();
    const carolAta = getAssociatedTokenAddressSync(mint, carol.publicKey, false, TOKEN_2022_PROGRAM_ID);
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        createAssociatedTokenAccountInstruction(creator, carolAta, carol.publicKey, mint, TOKEN_2022_PROGRAM_ID)
      )
    );
    // airdrop p/ bob pagar taxa de tx
    await connection.confirmTransaction(await connection.requestAirdrop(bob.publicKey, 1e9));

    const over = await createTransferCheckedWithTransferHookInstruction(
      connection, bobAta, mint, carolAta, bob.publicKey, BigInt(2000), 6, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    let blocked = false;
    try {
      const tx = new anchor.web3.Transaction().add(over);
      await provider.sendAndConfirm(tx, [bob]);
    } catch {
      blocked = true;
    }
    assert.isTrue(blocked, "max_tx deveria bloquear 2000 > 1000");

    // dentro do limite (800) passa
    const ok = await createTransferCheckedWithTransferHookInstruction(
      connection, bobAta, mint, carolAta, bob.publicKey, BigInt(800), 6, [], "confirmed", TOKEN_2022_PROGRAM_ID
    );
    await provider.sendAndConfirm(new anchor.web3.Transaction().add(ok), [bob]);
    const carolAcc = await getAccount(connection, carolAta, undefined, TOKEN_2022_PROGRAM_ID);
    expect(Number(carolAcc.amount)).to.be.greaterThan(0);
  });
});
