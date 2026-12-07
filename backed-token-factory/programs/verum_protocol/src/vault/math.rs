//! Matemática pura do cofre (sem dependência de Solana) — testável isoladamente.
//!
//! Modelo econômico (supply fixo pré-cunhado):
//! - FASE 1 (venda do estoque a preço fixo): 100% do `max_supply` é cunhado na
//!   criação e travado no estoque do cofre; a autoridade de cunhagem é queimada no
//!   ato. O preço é `initial_price` fixo. Cada compra entrega tokens APENAS do
//!   estoque (nunca cunha). Vendas devolvem ao estoque pelo mesmo preço fixo.
//! - FASE 2 (capitalização): quando o estoque inicial se esgota (tudo vendido), o
//!   preço passa a ser `reserva_usdc / tokens_em_circulação`. Compras/vendas
//!   preservam esse preço; injeções de USDC sem token elevam o preço.
//!
//! Taxa: TOTAL fixa de 2% na compra E na venda = 1% da Casa + 1% rateado entre até
//! duas carteiras configuradas na criação. As taxas SAEM do cofre para as carteiras;
//! o líquido do comprador/vendedor é calculado sobre `quote - 2%`.
//!
//! Garantia central: USDC só sai do cofre em troca de tokens (venda) ou como taxa
//! das próprias operações. Não há saque arbitrário.

pub const BPS: u64 = 10_000;
/// Escala do preço: `initial_price` = unidades atômicas de quote por 1 token inteiro × 1e9.
pub const PRICE_SCALE: u128 = 1_000_000_000;
pub const MAX_FEE_BPS: u16 = 1_000; // 10% — teto de sanidade
pub const MAX_TOKEN_DECIMALS: u8 = 9;

// ---- Taxas do cofre (IMUTÁVEIS: constantes de código, sem setter) ----
pub const CASA_FIXED_BPS: u16 = 100; // 1% — SEMPRE da Casa da Moeda (compra e venda)
pub const EXTRA_FEE_BPS: u16 = 100; // 1% — rateado entre até 2 carteiras (soma = 100)
/// Taxa TOTAL fixa (compra e venda): 2%.
pub const TOTAL_FEE_BPS: u16 = CASA_FIXED_BPS + EXTRA_FEE_BPS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    ZeroAmount,
    ZeroOutput,
    InsufficientInventory,
    InsufficientReserve,
    SoldOut,
}

/// Fotografia do estado on-chain usada nos cálculos.
#[derive(Debug, Clone, Copy)]
pub struct Snapshot {
    /// false = FASE 1 (estoque a preço fixo) · true = FASE 2 (reserva/circulação).
    /// Lacra (one-way) quando o estoque inicial se esgota.
    pub minting_completed: bool,
    pub initial_price: u64,
    pub token_decimals: u8,
    pub max_supply: u64,
    /// Total cunhado (no modelo pré-cunhado = max_supply desde a criação).
    pub minted_total: u64,
    /// Tokens parados no cofre de tokens (saldo real da conta).
    pub inventory: u64,
    /// supply do mint − estoque do cofre.
    pub circulating: u64,
    /// Saldo real de USDC no cofre.
    pub quote_reserve: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuyQuote {
    /// Quanto efetivamente sai da carteira do comprador (≤ quote_in).
    pub quote_charged: u64,
    /// Taxa total (2%) — sai do cofre para as carteiras (Casa + extras).
    pub fee: u64,
    pub net_quote: u64,
    pub tokens_out: u64,
    pub from_inventory: u64,
    /// Sempre 0 no modelo de supply fixo (mantido por compatibilidade de evento).
    pub to_mint: u64,
    /// true quando esta compra esgota o estoque inicial (transição para a Fase 2).
    pub completes_minting: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SellQuote {
    pub gross_quote: u64,
    /// Taxa total (2%) — sai do cofre para as carteiras.
    pub fee: u64,
    /// Quanto o vendedor recebe.
    pub net_quote: u64,
}

fn unit(decimals: u8) -> Result<u128, MathError> {
    10u128.checked_pow(decimals as u32).ok_or(MathError::Overflow)
}

fn to_u64(v: u128) -> Result<u64, MathError> {
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

fn mul_div_floor(a: u128, b: u128, d: u128) -> Result<u128, MathError> {
    if d == 0 {
        return Err(MathError::Overflow);
    }
    a.checked_mul(b).ok_or(MathError::Overflow).map(|x| x / d)
}

fn mul_div_ceil(a: u128, b: u128, d: u128) -> Result<u128, MathError> {
    if d == 0 {
        return Err(MathError::Overflow);
    }
    let p = a.checked_mul(b).ok_or(MathError::Overflow)?;
    Ok(p / d + u128::from(p % d != 0))
}

pub fn fee_of(amount: u64, bps: u16) -> Result<u64, MathError> {
    to_u64(mul_div_floor(amount as u128, bps as u128, BPS as u128)?)
}

/// Tokens (atômicos) comprados com `quote` ao preço fixo — arredonda para baixo.
pub fn tokens_at_fixed_price(quote: u64, price: u64, decimals: u8) -> Result<u64, MathError> {
    let num = unit(decimals)?.checked_mul(PRICE_SCALE).ok_or(MathError::Overflow)?;
    to_u64(mul_div_floor(quote as u128, num, price as u128)?)
}

/// Quote (atômico) equivalente a `tokens` ao preço fixo — arredonda para baixo.
pub fn quote_at_fixed_price_floor(tokens: u64, price: u64, decimals: u8) -> Result<u64, MathError> {
    let den = unit(decimals)?.checked_mul(PRICE_SCALE).ok_or(MathError::Overflow)?;
    to_u64(mul_div_floor(tokens as u128, price as u128, den)?)
}

/// Quote (atômico) equivalente a `tokens` ao preço fixo — arredonda para cima.
pub fn quote_at_fixed_price_ceil(tokens: u64, price: u64, decimals: u8) -> Result<u64, MathError> {
    let den = unit(decimals)?.checked_mul(PRICE_SCALE).ok_or(MathError::Overflow)?;
    to_u64(mul_div_ceil(tokens as u128, price as u128, den)?)
}

/// Preço atual em unidades atômicas de quote por 1 token inteiro × PRICE_SCALE.
pub fn current_price(s: &Snapshot) -> Result<u64, MathError> {
    if !s.minting_completed || s.circulating == 0 || s.quote_reserve == 0 {
        return Ok(s.initial_price);
    }
    let num = (s.quote_reserve as u128)
        .checked_mul(unit(s.token_decimals)?)
        .ok_or(MathError::Overflow)?
        .checked_mul(PRICE_SCALE)
        .ok_or(MathError::Overflow)?;
    to_u64(num / s.circulating as u128)
}

pub fn quote_buy(s: &Snapshot, quote_in: u64) -> Result<BuyQuote, MathError> {
    if quote_in == 0 {
        return Err(MathError::ZeroAmount);
    }
    let fee = fee_of(quote_in, TOTAL_FEE_BPS)?;
    let net = quote_in.checked_sub(fee).ok_or(MathError::Overflow)?;

    if !s.minting_completed {
        // -------- FASE 1: preço fixo, entrega SÓ do estoque (supply pré-cunhado) --------
        let available = s.inventory;
        if available == 0 {
            return Err(MathError::SoldOut);
        }
        let wanted = tokens_at_fixed_price(net, s.initial_price, s.token_decimals)?;
        if wanted == 0 {
            return Err(MathError::ZeroOutput);
        }

        let (tokens, charged, fee, net) = if wanted <= available {
            (wanted, quote_in, fee, net)
        } else {
            // Execução parcial: compra só o que resta e cobra apenas o necessário.
            let tokens = available;
            let net_needed = quote_at_fixed_price_ceil(tokens, s.initial_price, s.token_decimals)?;
            let fee_den = BPS - TOTAL_FEE_BPS as u64;
            let charged = to_u64(mul_div_ceil(net_needed as u128, BPS as u128, fee_den as u128)?)?
                .min(quote_in);
            let fee = fee_of(charged, TOTAL_FEE_BPS)?;
            let net = charged - fee;
            (tokens, charged, fee, net)
        };

        return Ok(BuyQuote {
            quote_charged: charged,
            fee,
            net_quote: net,
            tokens_out: tokens,
            from_inventory: tokens,
            to_mint: 0,
            // Estoque esgotou (tokens == todo o estoque disponível) → Fase 2.
            completes_minting: tokens == available,
        });
    }

    // ---------------- FASE 2: preço = reserva / circulação ----------------
    let tokens = if s.circulating > 0 && s.quote_reserve > 0 {
        to_u64(mul_div_floor(net as u128, s.circulating as u128, s.quote_reserve as u128)?)?
    } else {
        // Caso-limite (ninguém em circulação): usa o MAIOR entre preço inicial e
        // reserva/max_supply, para não entregar a reserva barata ao primeiro comprador.
        let by_initial = tokens_at_fixed_price(net, s.initial_price, s.token_decimals)?;
        if s.quote_reserve > 0 {
            let by_reserve =
                to_u64(mul_div_floor(net as u128, s.max_supply as u128, s.quote_reserve as u128)?)?;
            by_initial.min(by_reserve)
        } else {
            by_initial
        }
    };
    if tokens == 0 {
        return Err(MathError::ZeroOutput);
    }
    if tokens > s.inventory {
        return Err(MathError::InsufficientInventory);
    }
    Ok(BuyQuote {
        quote_charged: quote_in,
        fee,
        net_quote: net,
        tokens_out: tokens,
        from_inventory: tokens,
        to_mint: 0,
        completes_minting: false,
    })
}

pub fn quote_sell(s: &Snapshot, tokens_in: u64) -> Result<SellQuote, MathError> {
    if tokens_in == 0 {
        return Err(MathError::ZeroAmount);
    }
    let gross = if !s.minting_completed {
        quote_at_fixed_price_floor(tokens_in, s.initial_price, s.token_decimals)?
    } else {
        if s.circulating == 0 || tokens_in > s.circulating {
            return Err(MathError::InsufficientReserve);
        }
        to_u64(mul_div_floor(tokens_in as u128, s.quote_reserve as u128, s.circulating as u128)?)?
    };
    let fee = fee_of(gross, TOTAL_FEE_BPS)?;
    let net = gross - fee;
    if net == 0 {
        return Err(MathError::ZeroOutput);
    }
    // O líquido do vendedor e as taxas (Casa + extras) saem do cofre: ele precisa
    // cobrir o bruto inteiro.
    if gross > s.quote_reserve {
        return Err(MathError::InsufficientReserve);
    }
    Ok(SellQuote { gross_quote: gross, fee, net_quote: net })
}

#[cfg(test)]
mod tests {
    use super::*;

    const USDC: u64 = 1_000_000; // 6 casas
    const TK: u64 = 1_000_000_000; // 9 casas
    // US$ 0,001 por token = 1.000 unidades atômicas de USDC × 1e9
    const P0: u64 = 1_000 * 1_000_000_000;
    const SUPPLY: u64 = 1_000_000 * TK;

    /// Cofre recém-criado: 100% pré-cunhado e travado no estoque, Fase 1 ativa.
    fn snap() -> Snapshot {
        Snapshot {
            minting_completed: false,
            initial_price: P0,
            token_decimals: 9,
            max_supply: SUPPLY,
            minted_total: SUPPLY,
            inventory: SUPPLY,
            circulating: 0,
            quote_reserve: 0,
        }
    }

    #[test]
    fn taxa_total_e_de_2pct() {
        assert_eq!(TOTAL_FEE_BPS, 200);
        assert_eq!(CASA_FIXED_BPS + EXTRA_FEE_BPS, 200);
    }

    #[test]
    fn fase1_preco_fixo_e_taxa_2pct() {
        let q = quote_buy(&snap(), 100 * USDC).unwrap();
        assert_eq!(q.fee, 2 * USDC); // 2% de US$100
        assert_eq!(q.net_quote, 98 * USDC);
        assert_eq!(q.tokens_out, 98_000 * TK); // 98 / 0,001
        assert_eq!(q.from_inventory, 98_000 * TK);
        assert_eq!(q.to_mint, 0); // nunca cunha
        assert!(!q.completes_minting);
    }

    #[test]
    fn fase1_entrega_sempre_do_estoque() {
        let mut s = snap();
        s.inventory = 500_000 * TK;
        s.circulating = 500_000 * TK;
        let q = quote_buy(&s, 10 * USDC).unwrap(); // net 9,8 → 9.800 tokens
        assert_eq!(q.from_inventory, 9_800 * TK);
        assert_eq!(q.to_mint, 0);
        assert!(!q.completes_minting);
    }

    #[test]
    fn fase1_execucao_parcial_esgota_estoque() {
        let mut s = snap();
        s.inventory = 1_000 * TK; // só restam 1.000 tokens
        s.circulating = SUPPLY - s.inventory;
        let q = quote_buy(&s, 50 * USDC).unwrap();
        assert_eq!(q.tokens_out, 1_000 * TK);
        assert_eq!(q.from_inventory, 1_000 * TK);
        assert_eq!(q.to_mint, 0);
        assert!(q.completes_minting); // esgotou → Fase 2
        assert_eq!(q.net_quote + q.fee, q.quote_charged);
        assert!(q.quote_charged <= 50 * USDC);
    }

    #[test]
    fn fase1_esgotado() {
        let mut s = snap();
        s.inventory = 0;
        s.circulating = SUPPLY;
        assert_eq!(quote_buy(&s, USDC), Err(MathError::SoldOut));
    }

    #[test]
    fn fase1_venda_preco_fixo_2pct() {
        let mut s = snap();
        s.inventory = SUPPLY - 1_000 * TK;
        s.circulating = 1_000 * TK;
        s.quote_reserve = USDC; // US$1 cobre o bruto
        let q = quote_sell(&s, 1_000 * TK).unwrap();
        assert_eq!(q.gross_quote, USDC); // 1.000 × 0,001
        assert_eq!(q.fee, 20_000); // 2% de US$1
        assert_eq!(q.net_quote, 980_000);
    }

    #[test]
    fn fase2_preco_reserva_sobre_circulacao() {
        let mut s = snap();
        s.minting_completed = true;
        s.circulating = 500_000 * TK;
        s.inventory = SUPPLY - s.circulating;
        s.quote_reserve = 2_000 * USDC; // US$ 0,004 por token
        assert_eq!(current_price(&s).unwrap(), 4_000 * 1_000_000_000);

        // compra: net = 101 × 0,98 = 98,98 USDC; tokens = net × circ / reserva
        let q = quote_buy(&s, 101 * USDC).unwrap();
        assert_eq!(q.fee, 2_020_000);
        assert_eq!(q.tokens_out, 24_745_000_000_000);
        assert_eq!(q.to_mint, 0);

        // venda phase 2: gross = 1.000 × reserva/circ = US$4
        let v = quote_sell(&s, 1_000 * TK).unwrap();
        assert_eq!(v.gross_quote, 4 * USDC);
        assert_eq!(v.fee, 80_000); // 2% de US$4
        assert_eq!(v.net_quote, 3_920_000);
    }

    #[test]
    fn fase2_estoque_insuficiente() {
        let mut s = snap();
        s.minting_completed = true;
        s.circulating = SUPPLY;
        s.inventory = 0;
        s.quote_reserve = 1_000 * USDC;
        assert_eq!(quote_buy(&s, USDC), Err(MathError::InsufficientInventory));
    }

    #[test]
    fn zeros_rejeitados() {
        assert_eq!(quote_buy(&snap(), 0), Err(MathError::ZeroAmount));
        assert_eq!(quote_sell(&snap(), 0), Err(MathError::ZeroAmount));
        let mut caro = snap();
        caro.initial_price = u64::MAX; // 1 unidade atômica de USDC não compra nada
        assert_eq!(quote_buy(&caro, 1), Err(MathError::ZeroOutput));
    }

    // ------------------------------------------------------------------------
    // Simulação aleatória: milhares de sequências de compra / venda / injeção.
    // Invariantes:
    //  1. USDC só sai por venda (líquido + taxas) ou taxa de compra;
    //  2. supply é fixo (pré-cunhado) e o estoque nunca fica negativo;
    //  3. fase 1: reserva ≥ circulação × preço fixo (todos podem vender);
    //  4. fase 2: preço nunca cai com compras/vendas;
    //  5. ao final, todos os detentores conseguem vender tudo (solvência).
    // ------------------------------------------------------------------------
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

    #[derive(Clone)]
    struct Sim {
        s: Snapshot,
        supply: u64,
        holders: Vec<u64>,
        usdc_in: u128,
        usdc_out: u128,
    }

    impl Sim {
        fn new(max_supply: u64) -> Self {
            let mut s = snap();
            s.max_supply = max_supply;
            s.minted_total = max_supply;
            s.inventory = max_supply; // 100% pré-cunhado no estoque
            s.circulating = 0;
            Sim { s, supply: max_supply, holders: vec![0; 5], usdc_in: 0, usdc_out: 0 }
        }
        fn sync(&mut self) {
            self.s.circulating = self.supply - self.s.inventory;
        }
        fn buy(&mut self, h: usize, amt: u64) {
            if let Ok(q) = quote_buy(&self.s, amt) {
                assert!(q.quote_charged <= amt);
                assert_eq!(q.to_mint, 0, "nunca cunha no modelo de supply fixo");
                assert_eq!(q.from_inventory, q.tokens_out);
                // Só o líquido fica no cofre; os 2% (Casa + extras) saem.
                self.s.quote_reserve += q.net_quote;
                self.usdc_in += q.quote_charged as u128;
                self.usdc_out += q.fee as u128;
                self.s.inventory -= q.from_inventory;
                if q.completes_minting {
                    self.s.minting_completed = true;
                }
                self.holders[h] += q.tokens_out;
                self.sync();
            }
        }
        fn sell(&mut self, h: usize, amt: u64) {
            let amt = amt.min(self.holders[h]);
            if amt == 0 {
                return;
            }
            if let Ok(q) = quote_sell(&self.s, amt) {
                // Reserva paga o bruto: líquido ao vendedor + taxas às carteiras.
                assert!(q.gross_quote <= self.s.quote_reserve);
                self.s.quote_reserve -= q.gross_quote;
                self.usdc_out += q.gross_quote as u128;
                self.holders[h] -= amt;
                self.s.inventory += amt;
                self.sync();
            }
        }
        fn inject(&mut self, amt: u64) {
            self.s.quote_reserve += amt;
            self.usdc_in += amt as u128;
        }
        fn check(&self) {
            assert_eq!(self.holders.iter().sum::<u64>(), self.s.circulating);
            assert!(self.usdc_out <= self.usdc_in);
            assert_eq!(self.usdc_in - self.usdc_out, self.s.quote_reserve as u128);
            if !self.s.minting_completed {
                let owed = quote_at_fixed_price_floor(self.s.circulating, P0, 9).unwrap();
                assert!(self.s.quote_reserve >= owed, "fase 1 insolvente");
            }
        }
    }

    #[test]
    fn simulacao_invariantes() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut rodadas_fase2 = 0;
        for round in 0..400 {
            let max_supply =
                (1_000 + rng.range(if round % 2 == 0 { 50_000 } else { 5_000_000 })) * TK;
            let mut sim = Sim::new(max_supply);
            for _ in 0..300 {
                let h = rng.range(5) as usize;
                let completed_before = sim.s.minting_completed;
                let (reserve_b, circ_b) = (sim.s.quote_reserve, sim.s.circulating);
                match rng.range(10) {
                    0..=4 => sim.buy(h, 1 + rng.range(30 * USDC)),
                    5..=8 => sim.sell(h, rng.range(sim.holders[h] + 1)),
                    _ => sim.inject(rng.range(5 * USDC)),
                }
                sim.check();
                // preço da fase 2 nunca cai por negociação (compara r/c cruzado)
                if completed_before && circ_b > 0 && sim.s.circulating > 0 {
                    let lhs = sim.s.quote_reserve as u128 * circ_b as u128;
                    let rhs = reserve_b as u128 * sim.s.circulating as u128;
                    assert!(lhs >= rhs, "preço caiu na fase 2");
                }
            }
            if sim.s.minting_completed {
                rodadas_fase2 += 1;
            }
            // solvência final: todos vendem tudo (repete até não haver progresso)
            loop {
                let before: u64 = sim.holders.iter().sum();
                for h in 0..5 {
                    let amt = sim.holders[h];
                    sim.sell(h, amt);
                    sim.check();
                }
                if sim.holders.iter().sum::<u64>() == before {
                    break;
                }
            }
            // sobra apenas poeira que não rende USDC líquido
            for &x in &sim.holders {
                if x > 0 {
                    match quote_sell(&sim.s, x) {
                        Err(_) => {}
                        Ok(q) => assert_eq!(q.net_quote, 0, "ainda havia valor vendável"),
                    }
                }
            }
        }
        // garante que a simulação realmente exercitou as duas fases
        assert!(rodadas_fase2 > 20, "fase2={rodadas_fase2}");
    }

    #[test]
    fn injecao_eleva_preco_fase2() {
        let mut s = snap();
        s.minting_completed = true;
        s.circulating = 100_000 * TK;
        s.inventory = s.max_supply - s.circulating;
        s.quote_reserve = 100 * USDC;
        let p1 = current_price(&s).unwrap();
        s.quote_reserve += 100 * USDC; // injeção sem token
        let p2 = current_price(&s).unwrap();
        assert_eq!(p2, p1 * 2);
    }

    #[test]
    fn injecao_na_fase1_nao_muda_preco() {
        let mut s = snap();
        let p1 = current_price(&s).unwrap();
        s.quote_reserve += 1_000 * USDC;
        assert_eq!(current_price(&s).unwrap(), p1);
    }
}
