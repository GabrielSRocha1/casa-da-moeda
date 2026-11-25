/**
 * Matemática do pool em BigInt — espelho EXATO de programs/liquidity_pool/src/math.rs.
 * Deve produzir resultados idênticos ao on-chain (cross-check nos testes e no smoke).
 */
export const BPS = 10_000n;
export const MAX_FEE_BPS = 500n;
export const PRICE_SCALE = 1_000_000_000n; // 1e9
export const MAX_TOKEN_DECIMALS = 9;

export class MathError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

function pow10(dec: number): bigint {
  let r = 1n;
  for (let i = 0; i < dec; i++) r *= 10n;
  return r;
}
function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new MathError("DivByZero");
  return (a * b) / d;
}

/** Taxa (floor) sobre o valor de entrada da compra. */
export function fee(amountIn: bigint, feeBps: number | bigint): bigint {
  return mulDivFloor(amountIn, BigInt(feeBps), BPS);
}

/** Tokens recebidos na compra (floor): net * circulating / reserve. */
export function tokensOut(net: bigint, circulating: bigint, reserve: bigint): bigint {
  if (reserve === 0n) throw new MathError("DivByZero");
  return mulDivFloor(net, circulating, reserve);
}

/** Lastro pago na venda (floor): tokenAmount * reserve / circulating. */
export function amountOut(tokenAmount: bigint, reserve: bigint, circulating: bigint): bigint {
  if (circulating === 0n) throw new MathError("DivByZero");
  return mulDivFloor(tokenAmount, reserve, circulating);
}

/** Circulante inicial: initialDeposit * 10^tokenDec / initialPrice. */
export function initialCirculating(initialDeposit: bigint, tokenDec: number, initialPrice: bigint): bigint {
  if (initialPrice === 0n) throw new MathError("DivByZero");
  return (initialDeposit * pow10(tokenDec)) / initialPrice;
}

/** Bootstrap quando circulating == 0. */
export function tokensOutBootstrap(net: bigint, tokenDec: number, initialPrice: bigint): bigint {
  return initialCirculating(net, tokenDec, initialPrice);
}

/** Preço atual escalado (×PRICE_SCALE). Se circulating == 0, usa o preço inicial. */
export function currentPriceScaled(reserve: bigint, circulating: bigint, tokenDec: number, initialPrice: bigint): bigint {
  if (circulating === 0n) return initialPrice * PRICE_SCALE;
  return (reserve * pow10(tokenDec) * PRICE_SCALE) / circulating;
}

/** Cotação de compra: tokens de saída + taxa + líquido. */
export function quoteBuy(
  amountIn: bigint,
  circulating: bigint,
  reserve: bigint,
  tokenDec: number,
  initialPrice: bigint,
  feeBps: number
): { feeAmt: bigint; net: bigint; tokensOut: bigint } {
  const feeAmt = fee(amountIn, feeBps);
  const net = amountIn - feeAmt;
  const out = circulating === 0n ? tokensOutBootstrap(net, tokenDec, initialPrice) : tokensOut(net, circulating, reserve);
  return { feeAmt, net, tokensOut: out };
}

/** Cotação de venda: lastro de saída (sem taxa na venda). */
export function quoteSell(tokenAmount: bigint, reserve: bigint, circulating: bigint): { amountOut: bigint } {
  return { amountOut: amountOut(tokenAmount, reserve, circulating) };
}

/** Mínimo aceitável aplicando slippage (bps) para baixo. */
export function applySlippage(out: bigint, slippageBps: number): bigint {
  return (out * (BPS - BigInt(slippageBps))) / BPS;
}
