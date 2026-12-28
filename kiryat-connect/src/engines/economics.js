// Contas do contrato, refeitas fora da rede com os mesmos inteiros e o mesmo arredondamento (sempre para baixo).
// Puro e sem float. Origem das regras (não alterar sem conferir o contrato):
//   cofre           verum_protocol/src/vault/math.rs   current_price, quote_sell   taxa de 2% na compra e na venda
//   emissor + pool  verum_protocol/src/pool/math.rs    current_price_scaled, amount_out   taxa só na compra
import { VAULT_FEE_BPS } from '../solana/layouts.js';

export const PRICE_SCALE = 1_000_000_000n;
const BPS = 10_000n;

/**
 * @param {{ path: 'vault'|'issuer_pool', tokenDecimals: number, initialPrice: bigint, mintingCompleted?: boolean,
 *           supply: bigint, locked: bigint, reserve: bigint, circulatingAccounted?: bigint, reserveAccounted?: bigint }} i
 *   `reserve` é o saldo real da conta de reserva. No caminho emissor + pool o contrato usa a própria contabilidade
 *   (`reserveAccounted`, `circulatingAccounted`) para o preço; o saldo real entra só na cobertura.
 * Preços saem em unidades mínimas da reserva por 1 token inteiro × 1e9 (`priceScaled`).
 */
export function economics(i) {
  const unit = 10n ** BigInt(i.tokenDecimals);
  let circulating, priceScaled, sellFeeBps, priceBasis;
  if (i.path === 'vault') {
    if (i.locked > i.supply) throw Object.assign(new Error('estoque maior que o supply'), { code: 'INCONSISTENT_STATE' });
    circulating = i.supply - i.locked;
    sellFeeBps = BigInt(VAULT_FEE_BPS);
    const fixed = !i.mintingCompleted || circulating === 0n || i.reserve === 0n;
    priceScaled = fixed ? i.initialPrice : (i.reserve * unit * PRICE_SCALE) / circulating;
    priceBasis = fixed ? 'fixed_issuance_price' : 'reserve_over_circulating';
  } else {
    circulating = i.circulatingAccounted;
    sellFeeBps = 0n;
    priceScaled = circulating === 0n ? i.initialPrice * PRICE_SCALE : (i.reserveAccounted * unit * PRICE_SCALE) / circulating;
    priceBasis = circulating === 0n ? 'fixed_issuance_price' : 'reserve_over_circulating';
  }
  // reserva necessária para recomprar TODO o circulante ao preço atual (valor bruto, antes da taxa de venda)
  const required = (circulating * priceScaled) / (unit * PRICE_SCALE);
  return {
    circulating, priceScaled, priceBasis, sellFeeBps: Number(sellFeeBps),
    netRedemptionScaled: (priceScaled * (BPS - sellFeeBps)) / BPS,
    requiredReserve: required,
    // cobertura em centésimos de ponto percentual (10000 = 100,00%); null sem circulante
    coverageBps: required > 0n ? (i.reserve * BPS) / required : null,
    // quantos tokens a reserva consegue recomprar hoje (limitado ao circulante)
    buybackCapacity: priceScaled > 0n ? min((i.reserve * unit * PRICE_SCALE) / priceScaled, circulating) : 0n,
  };
}
const min = (a, b) => (a < b ? a : b);

/** 10000 → "100.00" */
export const percent = (bps) => (bps == null ? null : `${bps / 100n}.${String(bps % 100n).padStart(2, '0')}`);
