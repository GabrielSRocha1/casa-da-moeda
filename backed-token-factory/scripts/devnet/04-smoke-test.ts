/**
 * 04-smoke-test.ts — Vetor A na DEVNET real, usando o SDK (mesma matemática e o
 * mesmo build-tx que a API expõe): para cada passo monta a transação NÃO assinada,
 * assina com o keypair local (simulando a Verum Wallet), envia, confirma, e compara
 * o resultado on-chain com a cotação do SDK e as invariantes I3/I4.
 * Sai com código != 0 se algo divergir.
 */
import * as anchor from "@coral-xyz/anchor";
import { PublicKey, VersionedTransaction, Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAccount } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { PoolSdk } from "../../sdk/src";
import poolIdl from "../../idl/liquidity_pool.json";

const STATE = path.join(__dirname, ".state.json");
const U = 1_000_000n;
const EXP = "?cluster=devnet";

let failures = 0;
const rows: string[] = [];
function check(name: string, got: string, want: string) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`   ${ok ? "✓" : "✗"} ${name}: ${got}${ok ? "" : " (esperado " + want + ")"}`);
}

(async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer as Keypair;
  const me = payer.publicKey;
  const s = JSON.parse(fs.readFileSync(STATE, "utf8"));
  const token = new PublicKey(s.token), usdc = new PublicKey(s.usdc);
  const reserveVault = new PublicKey(s.reserveVault), feeVault = new PublicKey(s.feeVault), locked = new PublicKey(s.lockedVault);
  const total = BigInt(s.totalSupply);

  const sdk = new PoolSdk(conn, poolIdl as anchor.Idl);
  const vBal = async (a: PublicKey, p = TOKEN_PROGRAM_ID) => (await getAccount(conn, a, "confirmed", p)).amount;

  // assina localmente (nunca no servidor) e envia a tx base64 do build-tx
  async function signSend(b64: string, blockhash: string, lastValidBlockHeight: number): Promise<string> {
    const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
    tx.sign([payer]);
    const sig = await conn.sendRawTransaction(tx.serialize());
    await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    return sig;
  }
  async function invariants(label: string) {
    const v: any = await sdk.getPool(token, usdc);
    const rv = await vBal(reserveVault), fv = await vBal(feeVault), lv = await vBal(locked, TOKEN_2022_PROGRAM_ID);
    check(`I3 ${label} (reserve_vault==reserve_balance)`, rv.toString(), v.reserveBalance);
    check(`I3b ${label} (fee_vault==fee_balance)`, fv.toString(), v.feeBalance);
    check(`I4 ${label} (locked+circ==total)`, (lv + BigInt(v.circulatingSupply)).toString(), total.toString());
    return v;
  }

  console.log("== SMOKE TEST — Vetor A (devnet) ==");
  console.log("Pool:", s.pool, "\n");

  // estado inicial (após 03-init-pool): reserve 100, circ 100
  let v: any = await invariants("init");
  check("init reserve", v.reserveBalance, (100n * U).toString());
  check("init circulante", v.circulatingSupply, (100n * U).toString());

  // 1) inject +30 -> reserve 130
  {
    const b = await sdk.buildTx("inject", me, token, usdc, 30n * U, 0);
    if (!b.simulation.ok) { console.error("sim inject:", (b.simulation as any).error); failures++; }
    const sig = await signSend(b.tx, b.blockhash, b.lastValidBlockHeight);
    rows.push(`inject +30 | ${sig}`);
    v = await invariants("pós-inject");
    check("inject reserve", v.reserveBalance, (130n * U).toString());
    console.log("   tx:", "https://explorer.solana.com/tx/" + sig + EXP);
  }

  // 2) buy bruto 65 -> 49,5 tokens; fee 0,65; reserve 194,35
  {
    const q: any = await sdk.quote("buy", token, usdc, 65n * U, 50);
    const before = BigInt((await sdk.getPool(token, usdc)).circulatingSupply);
    const b = await sdk.buildTx("buy", me, token, usdc, 65n * U, 50);
    if (!b.simulation.ok) { console.error("sim buy:", (b.simulation as any).error); failures++; }
    const sig = await signSend(b.tx, b.blockhash, b.lastValidBlockHeight);
    rows.push(`buy 65 | ${sig}`);
    v = await invariants("pós-buy");
    const delta = BigInt(v.circulatingSupply) - before;
    check("buy tokens (SDK==on-chain)", delta.toString(), q.tokensOut);
    check("buy tokens == 49,5", q.tokensOut, (49_500_000n).toString());
    check("buy reserve == 194,35", v.reserveBalance, (194_350_000n).toString());
    check("buy fee_vault == 0,65", v.feeBalance, (650_000n).toString());
    console.log("   tx:", "https://explorer.solana.com/tx/" + sig + EXP);
  }

  // 3) sell 49,5 -> recebe 64,35; reserve 130; circ 100
  {
    const q: any = await sdk.quote("sell", token, usdc, 49_500_000n, 50);
    const b = await sdk.buildTx("sell", me, token, usdc, 49_500_000n, 50);
    if (!b.simulation.ok) { console.error("sim sell:", (b.simulation as any).error); failures++; }
    const sig = await signSend(b.tx, b.blockhash, b.lastValidBlockHeight);
    rows.push(`sell 49,5 | ${sig}`);
    v = await invariants("pós-sell");
    check("sell amount_out (SDK==on-chain) == 64,35", q.amountOut, (64_350_000n).toString());
    check("sell reserve == 130", v.reserveBalance, (130n * U).toString());
    check("sell circulante == 100", v.circulatingSupply, (100n * U).toString());
    console.log("   tx:", "https://explorer.solana.com/tx/" + sig + EXP);
  }

  console.log("\n== TRANSAÇÕES ==");
  rows.forEach((r) => console.log("  " + r));
  console.log(`\nResultado: ${failures === 0 ? "TODAS as verificações passaram ✅" : failures + " FALHA(S) ❌"}`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
