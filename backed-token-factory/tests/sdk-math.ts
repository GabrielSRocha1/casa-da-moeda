import { expect } from "chai";
import * as M from "../sdk/src/math";

// SDK == on-chain: os mesmos vetores do math.rs / dos testes de integração.
describe("sdk math (bigint, idêntico ao on-chain)", () => {
  const U = 1_000_000n; // 6 casas

  it("Vetor A: init 100 USDC a 1,00 → 100 tokens", () => {
    expect(M.initialCirculating(100n * U, 6, U).toString()).to.equal((100n * U).toString());
  });

  it("Vetor A: inject +30 → preço 1,30 (×PRICE_SCALE)", () => {
    expect(M.currentPriceScaled(130n * U, 100n * U, 6, U).toString()).to.equal((1_300_000n * M.PRICE_SCALE).toString());
  });

  it("Vetor A: buy bruto 65, fee 1% → fee 0,65; net 64,35; 49,5 tokens", () => {
    const q = M.quoteBuy(65n * U, 100n * U, 130n * U, 6, U, 100);
    expect(q.feeAmt.toString()).to.equal("650000");
    expect(q.net.toString()).to.equal("64350000");
    expect(q.tokensOut.toString()).to.equal("49500000");
  });

  it("Vetor A: sell 49,5 → recebe 64,35 (sem taxa)", () => {
    const q = M.quoteSell(49_500_000n, 194_350_000n, 149_500_000n);
    expect(q.amountOut.toString()).to.equal("64350000");
  });

  it("Variante: inject +300 → preço 4,00", () => {
    expect(M.currentPriceScaled(400n * U, 100n * U, 6, U).toString()).to.equal((4_000_000n * M.PRICE_SCALE).toString());
  });

  it("bootstrap circulante 0 → usa preço inicial", () => {
    expect(M.tokensOutBootstrap(100n * U, 6, U).toString()).to.equal((100n * U).toString());
  });

  it("slippage 0,5% reduz o mínimo aceito", () => {
    expect(M.applySlippage(1_000_000n, 50).toString()).to.equal("995000");
  });

  it("divisão por zero lança MathError", () => {
    expect(() => M.tokensOut(1n, 1n, 0n)).to.throw("DivByZero");
  });
});
