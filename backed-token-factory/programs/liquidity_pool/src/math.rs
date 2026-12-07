//! Matematica PURA do pool (sem dependencia de Solana) — testavel isoladamente.
//!
//! Modelo: preco = reserve_balance / circulating_supply (por token inteiro),
//! escalado em u128 por `PRICE_SCALE`. Compra e venda NAO alteram o preco
//! (arredondamento sempre a favor do pool); so a injecao de lastro o eleva.
//! Taxa cobrada APENAS na compra, retida no fee_vault (separado do reserve).

pub const BPS: u64 = 10_000;
pub const MAX_FEE_BPS: u16 = 500; // 5%
pub const PRICE_SCALE: u128 = 1_000_000_000; // 1e9
pub const MAX_TOKEN_DECIMALS: u8 = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    DivByZero,
    ZeroAmount,
    ZeroOutput,
}

#[inline]
fn pow10(dec: u8) -> Result<u128, MathError> {
    10u128.checked_pow(dec as u32).ok_or(MathError::Overflow)
}
#[inline]
fn to_u64(v: u128) -> Result<u64, MathError> {
    u64::try_from(v).map_err(|_| MathError::Overflow)
}
#[inline]
fn mul_div_floor(a: u128, b: u128, d: u128) -> Result<u128, MathError> {
    if d == 0 {
        return Err(MathError::DivByZero);
    }
    Ok(a.checked_mul(b).ok_or(MathError::Overflow)? / d)
}

/// Taxa (floor) sobre o valor de entrada da compra.
pub fn fee(amount_in: u64, fee_bps: u16) -> Result<u64, MathError> {
    to_u64(mul_div_floor(
        amount_in as u128,
        fee_bps as u128,
        BPS as u128,
    )?)
}

/// Tokens recebidos na compra (floor, a favor do pool): net * circulating / reserve.
pub fn tokens_out(net: u64, circulating: u64, reserve: u64) -> Result<u64, MathError> {
    if reserve == 0 {
        return Err(MathError::DivByZero);
    }
    to_u64(mul_div_floor(
        net as u128,
        circulating as u128,
        reserve as u128,
    )?)
}

/// Lastro pago na venda (floor, a favor do pool): token_amount * reserve / circulating.
pub fn amount_out(token_amount: u64, reserve: u64, circulating: u64) -> Result<u64, MathError> {
    if circulating == 0 {
        return Err(MathError::DivByZero);
    }
    to_u64(mul_div_floor(
        token_amount as u128,
        reserve as u128,
        circulating as u128,
    )?)
}

/// Circulante inicial a partir do deposito e do preco inicial, normalizando decimais:
/// initial_deposit * 10^token_dec / initial_price. (initial_price = unidades minimas
/// do lastro por 1 token inteiro.)
pub fn initial_circulating(
    initial_deposit: u64,
    token_dec: u8,
    initial_price: u64,
) -> Result<u64, MathError> {
    if initial_price == 0 {
        return Err(MathError::DivByZero);
    }
    let scaled = (initial_deposit as u128)
        .checked_mul(pow10(token_dec)?)
        .ok_or(MathError::Overflow)?;
    to_u64(scaled / initial_price as u128)
}

/// Bootstrap da compra quando circulating == 0: net * 10^token_dec / initial_price.
pub fn tokens_out_bootstrap(net: u64, token_dec: u8, initial_price: u64) -> Result<u64, MathError> {
    initial_circulating(net, token_dec, initial_price)
}

/// Preco atual escalado: unidades minimas de lastro por 1 token inteiro × PRICE_SCALE.
/// Se circulating == 0, usa o preco inicial.
pub fn current_price_scaled(
    reserve: u64,
    circulating: u64,
    token_dec: u8,
    initial_price: u64,
) -> Result<u128, MathError> {
    if circulating == 0 {
        return (initial_price as u128)
            .checked_mul(PRICE_SCALE)
            .ok_or(MathError::Overflow);
    }
    let num = (reserve as u128)
        .checked_mul(pow10(token_dec)?)
        .ok_or(MathError::Overflow)?
        .checked_mul(PRICE_SCALE)
        .ok_or(MathError::Overflow)?;
    Ok(num / circulating as u128)
}

// ===================== Lastro bancario (PROMPT_MESTRE v6) =====================

/// Reserva bancaria reconhecida (micro-USD) = saldo_considerado × (10000 − haircut)/10000,
/// com floor. haircut >= 10000 (100%) zera a reserva (secao 5.2).
pub fn recognized_reserve_usd(considered_usd: u64, haircut_total_bps: u64) -> Result<u64, MathError> {
    if haircut_total_bps >= BPS {
        return Ok(0);
    }
    let keep = BPS - haircut_total_bps;
    to_u64(mul_div_floor(considered_usd as u128, keep as u128, BPS as u128)?)
}

/// Converte uma reserva reconhecida em micro-USD para a quantidade MAXIMA de
/// tokens que ela lastreia, usando o preco inicial do pool (unidades minimas de
/// lastro por 1 token inteiro): usd_micro × 10^token_dec / initial_price (floor).
/// Identico, em formula, a `initial_circulating`.
pub fn reserve_usd_to_token_units(
    usd_micro: u64,
    token_dec: u8,
    initial_price: u64,
) -> Result<u64, MathError> {
    initial_circulating(usd_micro, token_dec, initial_price)
}

#[cfg(test)]
mod tests {
    use super::*;

    const U: u64 = 1_000_000; // 6 casas (token e lastro no Vetor A)

    #[test]
    fn haircut_zera_e_aplica() {
        // sem haircut: reconhece integral
        assert_eq!(recognized_reserve_usd(1_000 * U, 0).unwrap(), 1_000 * U);
        // haircut 2% sobre 1000 => 980
        assert_eq!(recognized_reserve_usd(1_000 * U, 200).unwrap(), 980 * U);
        // haircut 100% => 0
        assert_eq!(recognized_reserve_usd(1_000 * U, 10_000).unwrap(), 0);
        // haircut acima de 100% => 0 (clamp logico)
        assert_eq!(recognized_reserve_usd(1_000 * U, 12_000).unwrap(), 0);
    }

    #[test]
    fn reserva_usd_para_tokens() {
        // 100 USD reconhecidos, preco 1,00/token, 6 casas => 100 tokens
        assert_eq!(
            reserve_usd_to_token_units(100 * U, 6, U).unwrap(),
            100 * U
        );
        // preco 2,00/token => metade dos tokens
        assert_eq!(
            reserve_usd_to_token_units(100 * U, 6, 2 * U).unwrap(),
            50 * U
        );
    }

    #[test]
    fn vetor_a_fluxo_completo() {
        let dec = 6u8;
        let price0 = U; // 1,00 lastro por token inteiro
                        // init: deposito 100 → circulante 100
        let dep = 100 * U;
        let circ0 = initial_circulating(dep, dec, price0).unwrap();
        assert_eq!(circ0, 100 * U);
        let (mut reserve, mut circ) = (dep, circ0);
        assert_eq!(
            current_price_scaled(reserve, circ, dec, price0).unwrap(),
            (price0 as u128) * PRICE_SCALE
        );

        // inject +30 → preço 1,30
        reserve += 30 * U;
        assert_eq!(
            current_price_scaled(reserve, circ, dec, price0).unwrap(),
            1_300_000u128 * PRICE_SCALE
        );

        // buy bruto 65, fee 1% → net 64,35 → 49,5 tokens; reserve 194,35; fee 0,65
        let gross = 65 * U;
        let f = fee(gross, 100).unwrap();
        assert_eq!(f, 650_000);
        let net = gross - f;
        assert_eq!(net, 64_350_000);
        let out = tokens_out(net, circ, reserve).unwrap();
        assert_eq!(out, 49_500_000); // 49,5 tokens
        reserve += net;
        circ += out;
        assert_eq!(reserve, 194_350_000);
        assert_eq!(circ, 149_500_000);
        assert_eq!(
            current_price_scaled(reserve, circ, dec, price0).unwrap(),
            1_300_000u128 * PRICE_SCALE
        );

        // sell 49,5 → recebe 64,35 (sem taxa na venda); reserve 130; circ 100
        let sell_tokens = 49_500_000;
        let pay = amount_out(sell_tokens, reserve, circ).unwrap();
        assert_eq!(pay, 64_350_000);
        reserve -= pay;
        circ -= sell_tokens;
        assert_eq!(reserve, 130 * U);
        assert_eq!(circ, 100 * U);
    }

    #[test]
    fn vetor_a_variante_inject_300_preco_4() {
        let dec = 6u8;
        let price0 = U;
        let dep = 100 * U;
        let circ = initial_circulating(dep, dec, price0).unwrap();
        let reserve = dep + 300 * U; // 400 total
        assert_eq!(
            current_price_scaled(reserve, circ, dec, price0).unwrap(),
            4_000_000u128 * PRICE_SCALE
        );
    }

    #[test]
    fn preco_nao_muda_com_compra() {
        let dec = 6u8;
        let (reserve, circ) = (130 * U, 100 * U);
        let p0 = current_price_scaled(reserve, circ, dec, U).unwrap();
        let net = 10 * U;
        let out = tokens_out(net, circ, reserve).unwrap();
        let p1 = current_price_scaled(reserve + net, circ + out, dec, U).unwrap();
        assert!(p1 >= p0, "preço caiu na compra");
    }

    #[test]
    fn zeros_e_divzero() {
        assert_eq!(tokens_out(100, 100, 0), Err(MathError::DivByZero));
        assert_eq!(amount_out(100, 100, 0), Err(MathError::DivByZero));
        assert_eq!(initial_circulating(100, 6, 0), Err(MathError::DivByZero));
    }

    #[test]
    fn bootstrap_circulante_zero() {
        // circulante 0 → compra usa preço inicial
        let out = tokens_out_bootstrap(100 * U, 6, U).unwrap();
        assert_eq!(out, 100 * U);
    }

    // Simulacao de sequencias aleatorias (>= 1000) verificando I4, I5 e solvencia
    // a cada operacao. Modelo puro do pool (locked = total - circulating).
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        fn range(&mut self, n: u64) -> u64 {
            self.next() % n.max(1)
        }
    }

    #[test]
    fn sequencias_invariantes_i4_i5_solvencia() {
        let dec = 6u8;
        let p0 = 1_000_000u64;
        let mut rng = Rng(0xDEAD_BEEF_1234_5678);
        let mut com_venda = 0u32;
        for seq in 0..1200u32 {
            let total = (1_000 + rng.range(10_000_000)) * 1_000_000;
            let fee_bps = [0u16, 30, 100, 500][(seq % 4) as usize];
            // estado inicial: parte liberada, lastro coerente
            let released = 1 + rng.range(total / 2);
            let mut circ = released;
            let mut reserve = 1 + rng.range(10_000_000_000);
            let mut usdc_in = reserve as u128;
            let mut usdc_out = 0u128;
            let mut holder: u64 = circ;
            for _ in 0..200 {
                let locked = total - circ;
                let price_before = current_price_scaled(reserve, circ, dec, p0).unwrap();
                let (rb, cb) = (reserve, circ);
                match rng.range(10) {
                    0..=4 => {
                        // compra
                        let amt = 1 + rng.range(50_000_000);
                        let f = fee(amt, fee_bps).unwrap();
                        let net = amt - f;
                        let tk = if circ == 0 {
                            tokens_out_bootstrap(net, dec, p0).unwrap()
                        } else {
                            tokens_out(net, circ, reserve).unwrap_or(0)
                        };
                        if tk > 0 && tk <= locked {
                            reserve += net;
                            circ += tk;
                            holder += tk;
                            usdc_in += net as u128; // taxa vai pro fee_vault, fora do lastro
                        }
                    }
                    5..=8 => {
                        // venda
                        let tk = rng.range(holder + 1);
                        if tk > 0 && circ > 0 && tk <= circ {
                            if let Ok(pay) = amount_out(tk, reserve, circ) {
                                if pay > 0 && pay <= reserve {
                                    reserve -= pay;
                                    circ -= tk;
                                    holder -= tk;
                                    usdc_out += pay as u128;
                                }
                            }
                        }
                    }
                    _ => {
                        // injecao (so com circulante)
                        if circ > 0 {
                            let amt = 1 + rng.range(5_000_000);
                            reserve += amt;
                            usdc_in += amt as u128;
                        }
                    }
                }
                // I4: locked + circulating == total
                assert!(circ <= total, "I4 violado");
                // solvencia: lastro pago nunca excede o que entrou
                assert!(usdc_out <= usdc_in, "solvencia");
                // I5: preco nao cai por compra/venda (cross-multiplicado, evita div)
                if cb > 0 && circ > 0 {
                    let lhs = reserve as u128 * cb as u128;
                    let rhs = rb as u128 * circ as u128;
                    // injecao pode elevar; compra/venda mantem; nunca cai
                    assert!(lhs >= rhs, "I5: preco caiu");
                }
                let _ = price_before;
            }
            if holder > 0 {
                com_venda += 1;
            }
        }
        assert!(com_venda > 0);
    }

    proptest::proptest! {
        #![proptest_config(proptest::prelude::ProptestConfig::with_cases(1200))]
        // I5: preço nunca cai por compra ou venda (floor a favor do pool).
        #[test]
        fn prop_preco_nao_cai(
            reserve in 1u64..1_000_000_000_000u64,
            circ in 1u64..1_000_000_000_000u64,
            amt in 1u64..1_000_000_000u64,
        ) {
            let dec = 6u8; let p0 = 1_000_000u64;
            let before = current_price_scaled(reserve, circ, dec, p0).unwrap();
            // compra
            if let Ok(out) = tokens_out(amt, circ, reserve) {
                if out > 0 {
                    let after = current_price_scaled(reserve + amt, circ + out, dec, p0).unwrap();
                    proptest::prop_assert!(after >= before);
                }
            }
            // venda (vende amt tokens se houver circulante suficiente)
            if amt <= circ {
                if let Ok(pay) = amount_out(amt, reserve, circ) {
                    if pay > 0 && pay <= reserve && amt < circ {
                        let after = current_price_scaled(reserve - pay, circ - amt, dec, p0).unwrap();
                        proptest::prop_assert!(after >= before);
                    }
                }
            }
        }

        // injeção sempre eleva (ou mantém) o preço
        #[test]
        fn prop_injecao_eleva(
            reserve in 1u64..1_000_000_000_000u64,
            circ in 1u64..1_000_000_000_000u64,
            inj in 1u64..1_000_000_000u64,
        ) {
            let dec = 6u8; let p0 = 1_000_000u64;
            let before = current_price_scaled(reserve, circ, dec, p0).unwrap();
            if let Some(r2) = reserve.checked_add(inj) {
                let after = current_price_scaled(r2, circ, dec, p0).unwrap();
                proptest::prop_assert!(after >= before);
            }
        }
    }
}
