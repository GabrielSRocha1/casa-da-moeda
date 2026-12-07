//! Logica PURA e deterministica do create_backed_token.
//!
//! Fica isolada de qualquer efeito (sem contas, sem CPI) para poder ser
//! testada em `cargo test` no host. A instrucao on-chain chama exatamente
//! estas funcoes antes de produzir qualquer efeito colateral.

use crate::issuer::errors::IssuerError;

/// Os tres unicos hard caps aceitos (em tokens INTEIROS).
pub const HARD_CAPS: [u64; 3] = [25_000_000, 50_000_000, 100_000_000];

/// Teto de casas decimais do token emitido.
pub const MAX_DECIMALS: u8 = 9;

/// Resultado de `compute_amounts`, ja em unidades minimas (base units).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ComputeAmounts {
    /// Supply total convertido para unidades minimas (`total_supply * 10^decimals`).
    pub total_supply_base: u64,
    /// Tokens efetivamente liberados para compra no Pool, em unidades minimas.
    pub tokens_released_base: u64,
}

/// 10^decimals como u128 (decimals ja validado como <= MAX_DECIMALS).
fn pow10(decimals: u8) -> u128 {
    10u128.pow(decimals as u32)
}

/// Valida argumentos e calcula os montantes. NAO produz efeitos.
///
/// - `total_supply`: tokens INTEIROS, deve ser um dos HARD_CAPS.
/// - `decimals`: casas do token, <= 9.
/// - `initial_price`: unidades minimas do lastro por 1 token INTEIRO (> 0).
/// - `initial_deposit`: unidades minimas do lastro aportadas (> 0).
///
/// `tokens_liberados = initial_deposit * 10^decimals / initial_price`
pub fn compute_amounts(
    total_supply: u64,
    decimals: u8,
    initial_price: u64,
    initial_deposit: u64,
) -> Result<ComputeAmounts, IssuerError> {
    // --- validacoes de dominio ---
    if total_supply == 0 {
        return Err(IssuerError::ZeroTotalSupply);
    }
    if !HARD_CAPS.contains(&total_supply) {
        return Err(IssuerError::UnsupportedTotalSupply);
    }
    if decimals > MAX_DECIMALS {
        return Err(IssuerError::InvalidDecimals);
    }
    if initial_price == 0 {
        return Err(IssuerError::ZeroInitialPrice);
    }
    if initial_deposit == 0 {
        return Err(IssuerError::ZeroInitialDeposit);
    }

    let scale = pow10(decimals);

    // total_supply_base = total_supply * 10^decimals (checked, cabe em u64)
    let total_supply_base_u128 = (total_supply as u128)
        .checked_mul(scale)
        .ok_or(IssuerError::MathOverflow)?;
    let total_supply_base =
        u64::try_from(total_supply_base_u128).map_err(|_| IssuerError::MathOverflow)?;

    // tokens_liberados = initial_deposit * 10^decimals / initial_price (u128, checked)
    let numerator = (initial_deposit as u128)
        .checked_mul(scale)
        .ok_or(IssuerError::MathOverflow)?;
    let tokens_released_u128 = numerator
        .checked_div(initial_price as u128)
        .ok_or(IssuerError::MathOverflow)?;

    if tokens_released_u128 == 0 {
        return Err(IssuerError::ZeroTokensReleased);
    }
    if tokens_released_u128 > total_supply_base_u128 {
        return Err(IssuerError::ReleasedExceedsSupply);
    }
    let tokens_released_base =
        u64::try_from(tokens_released_u128).map_err(|_| IssuerError::MathOverflow)?;

    Ok(ComputeAmounts {
        total_supply_base,
        tokens_released_base,
    })
}

/// Valida nome/simbolo/uri pelos limites de bytes UTF-8 do padrao.
pub fn validate_metadata(name: &str, symbol: &str, uri: &str) -> Result<(), IssuerError> {
    if name.as_bytes().len() > 32 {
        return Err(IssuerError::InvalidName);
    }
    if symbol.as_bytes().len() > 10 {
        return Err(IssuerError::InvalidSymbol);
    }
    if uri.as_bytes().len() > 200 {
        return Err(IssuerError::InvalidUri);
    }
    Ok(())
}

/// Bytes extras de aluguel para os metadados embutidos (TLV) no mint Token-2022.
///
/// Header TLV (type+length = 4) + TokenMetadata empacotado:
/// update_authority(32) + mint(32) + 3x prefixo de String(4 cada = 12) +
/// Vec additional_metadata vazio(4) + len(name)+len(symbol)+len(uri).
pub fn metadata_extra_len(name: &str, symbol: &str, uri: &str) -> usize {
    4 + 32 + 32 + 12 + 4 + name.as_bytes().len() + symbol.as_bytes().len() + uri.as_bytes().len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exemplo_100_usdc_a_1_00_da_100_tokens() {
        // 100 USDC (6 casas) = 100_000_000 ; preco 1,00 USDC = 1_000_000 ; token 6 casas
        let r = compute_amounts(25_000_000, 6, 1_000_000, 100_000_000).unwrap();
        assert_eq!(r.tokens_released_base, 100_000_000); // 100 tokens * 10^6
        assert_eq!(r.total_supply_base, 25_000_000 * 1_000_000);
    }

    #[test]
    fn exemplo_50m_75000_usdc_a_0_01_da_7_5m_tokens() {
        // 75.000 USDC = 75_000_000_000 ; preco 0,01 USDC = 10_000 ; token 9 casas
        let r = compute_amounts(50_000_000, 9, 10_000, 75_000_000_000).unwrap();
        assert_eq!(r.tokens_released_base, 7_500_000u64 * 1_000_000_000u64);
        assert_eq!(r.total_supply_base, 50_000_000u64 * 1_000_000_000u64);
    }

    #[test]
    fn aceita_apenas_os_tres_hard_caps() {
        for cap in HARD_CAPS {
            assert!(compute_amounts(cap, 6, 1_000_000, 1_000_000).is_ok());
        }
        // valores fora da lista sao rejeitados
        for bad in [1u64, 10_000_000, 24_999_999, 30_000_000, 75_000_000, 200_000_000] {
            assert_eq!(
                compute_amounts(bad, 6, 1_000_000, 1_000_000),
                Err(IssuerError::UnsupportedTotalSupply)
            );
        }
    }

    #[test]
    fn rejeita_supply_zero() {
        assert_eq!(
            compute_amounts(0, 6, 1_000_000, 1_000_000),
            Err(IssuerError::ZeroTotalSupply)
        );
    }

    #[test]
    fn rejeita_preco_zero() {
        assert_eq!(
            compute_amounts(25_000_000, 6, 0, 1_000_000),
            Err(IssuerError::ZeroInitialPrice)
        );
    }

    #[test]
    fn rejeita_deposito_zero() {
        assert_eq!(
            compute_amounts(25_000_000, 6, 1_000_000, 0),
            Err(IssuerError::ZeroInitialDeposit)
        );
    }

    #[test]
    fn rejeita_decimais_acima_de_9() {
        assert_eq!(
            compute_amounts(25_000_000, 10, 1_000_000, 1_000_000),
            Err(IssuerError::InvalidDecimals)
        );
    }

    #[test]
    fn rejeita_liberacao_zero() {
        // deposito menor que o preco de 1 token inteiro => 0 tokens liberados
        // preco 1_000_000 por token (6 casas), deposito 1 => 1*10^6/10^6? nao:
        // 1 * 10^6 / 2_000_000 = 0
        assert_eq!(
            compute_amounts(25_000_000, 6, 2_000_000, 1),
            Err(IssuerError::ZeroTokensReleased)
        );
    }

    #[test]
    fn rejeita_liberacao_acima_do_supply() {
        // deposito gigante => tokens liberados > supply
        // supply_base = 25M*10^6 = 2.5e13 ; preco 1 ; deposito 25M*10^6+1 (decimals 0)
        assert_eq!(
            compute_amounts(25_000_000, 0, 1, 25_000_001),
            Err(IssuerError::ReleasedExceedsSupply)
        );
    }

    #[test]
    fn libera_exatamente_o_supply_e_ok() {
        // decimals 0, preco 1, deposito = supply => tokens liberados == supply
        let r = compute_amounts(25_000_000, 0, 1, 25_000_000).unwrap();
        assert_eq!(r.tokens_released_base, 25_000_000);
        assert_eq!(r.total_supply_base, 25_000_000);
    }

    #[test]
    fn validate_metadata_limites() {
        assert!(validate_metadata("ok", "OK", "https://x/y.json").is_ok());
        assert!(validate_metadata(&"a".repeat(32), &"b".repeat(10), &"c".repeat(200)).is_ok());
        assert_eq!(
            validate_metadata(&"a".repeat(33), "S", "u"),
            Err(IssuerError::InvalidName)
        );
        assert_eq!(
            validate_metadata("n", &"b".repeat(11), "u"),
            Err(IssuerError::InvalidSymbol)
        );
        assert_eq!(
            validate_metadata("n", "S", &"c".repeat(201)),
            Err(IssuerError::InvalidUri)
        );
    }

    #[test]
    fn validate_metadata_conta_bytes_utf8_nao_chars() {
        // "é" = 2 bytes em UTF-8; 16 desses = 32 bytes (ok), 17 = 34 bytes (falha)
        assert!(validate_metadata(&"é".repeat(16), "S", "u").is_ok());
        assert_eq!(
            validate_metadata(&"é".repeat(17), "S", "u"),
            Err(IssuerError::InvalidName)
        );
    }
}
