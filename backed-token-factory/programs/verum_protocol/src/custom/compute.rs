//! Logica PURA e deterministica do token customizavel (sem contas, sem CPI),
//! espelhando a validacao do backend (token-config.service.ts) e do frontend
//! (mint-logic.js). Testavel com `cargo test` no host.

use crate::custom::errors::CustomError;
use crate::custom::state::FeeRecipient;

pub const MAX_DECIMALS: u8 = 9;
pub const MAX_TRANSFER_FEE_BPS: u16 = 1000; // 10% (teto total)
pub const MAX_FEE_RECIPIENTS: usize = 4;
/// Corte fixo e obrigatorio da Casa da Moeda (1%) em todo token Token-2022.
pub const CASA_FIXED_BPS: u16 = 100;
/// Parcela maxima do usuario (9%). total = 100 (Casa) + user (0..=900) <= 1000.
pub const MAX_USER_FEE_BPS: u16 = 900;

/// Valida nome/simbolo/uri pelos limites de bytes UTF-8.
pub fn validate_metadata(name: &str, symbol: &str, uri: &str) -> Result<(), CustomError> {
    if name.is_empty() || name.as_bytes().len() > 32 {
        return Err(CustomError::InvalidName);
    }
    if symbol.is_empty() || symbol.as_bytes().len() > 10 {
        return Err(CustomError::InvalidSymbol);
    }
    if uri.as_bytes().len() > 200 {
        return Err(CustomError::InvalidUri);
    }
    Ok(())
}

/// Valida os parametros estruturais da criacao.
/// `user_fee_bps` = parcela do usuario (0..=900). A Casa (100) e somada no handler.
pub fn validate_create(
    name: &str,
    symbol: &str,
    uri: &str,
    decimals: u8,
    category: u8,
    initial_supply: u64,
    is_token_2022: bool,
    user_fee_bps: u16,
) -> Result<(), CustomError> {
    validate_metadata(name, symbol, uri)?;
    if decimals > MAX_DECIMALS {
        return Err(CustomError::InvalidDecimals);
    }
    if initial_supply == 0 {
        return Err(CustomError::ZeroSupply);
    }
    if category > 1 {
        return Err(CustomError::InvalidCategory);
    }
    if user_fee_bps > MAX_USER_FEE_BPS {
        return Err(CustomError::UserFeeTooHigh);
    }
    // Taxa de transferencia so existe em Token-2022. Em SPL, user_fee_bps deve ser 0
    // (a taxa de SPL vem do cofre/pool, nao do token).
    if user_fee_bps > 0 && !is_token_2022 {
        return Err(CustomError::RequiresToken2022);
    }
    Ok(())
}

/// Valida o rateio das carteiras do USUARIO sobre a taxa TOTAL.
/// `total_fee_bps` = 100 (Casa) + parcela do usuario. Se a parcela do usuario for 0,
/// nao pode haver carteiras; senao, 1..=4 carteiras somando 10000 (100% da parcela).
pub fn validate_fee_config(
    total_fee_bps: u16,
    recipients: &[FeeRecipient],
) -> Result<(), CustomError> {
    if total_fee_bps < CASA_FIXED_BPS || total_fee_bps > MAX_TRANSFER_FEE_BPS {
        return Err(CustomError::InvalidTransferFee);
    }
    let user_portion = total_fee_bps - CASA_FIXED_BPS;
    if user_portion == 0 {
        // Apenas a Casa recebe; nao deve haver carteiras do usuario.
        if !recipients.is_empty() {
            return Err(CustomError::FeeSplitNot100);
        }
        return Ok(());
    }
    if recipients.is_empty() {
        return Err(CustomError::FeeRecipientsRequired);
    }
    if recipients.len() > MAX_FEE_RECIPIENTS {
        return Err(CustomError::TooManyFeeRecipients);
    }
    let mut sum: u32 = 0;
    for r in recipients {
        sum = sum.checked_add(r.bps as u32).ok_or(CustomError::MathOverflow)?;
    }
    if sum != 10_000 {
        return Err(CustomError::FeeSplitNot100);
    }
    Ok(())
}

/// Fracao de `amount` correspondente a `bps` (floor), em u64 via u128 checado.
pub fn bps_of(amount: u64, bps: u16) -> Result<u64, CustomError> {
    let r = (amount as u128)
        .checked_mul(bps as u128)
        .ok_or(CustomError::MathOverflow)?
        .checked_div(10_000)
        .ok_or(CustomError::MathOverflow)?;
    u64::try_from(r).map_err(|_| CustomError::MathOverflow)
}

/// Parcela da Casa (1 ponto percentual do transfer) sobre `collected` (floor):
/// `collected * CASA_FIXED_BPS / total_fee_bps`.
pub fn casa_carve(collected: u64, total_fee_bps: u16) -> Result<u64, CustomError> {
    if total_fee_bps == 0 {
        return Err(CustomError::MathOverflow);
    }
    let r = (collected as u128)
        .checked_mul(CASA_FIXED_BPS as u128)
        .ok_or(CustomError::MathOverflow)?
        .checked_div(total_fee_bps as u128)
        .ok_or(CustomError::MathOverflow)?;
    u64::try_from(r).map_err(|_| CustomError::MathOverflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(bps: u16) -> FeeRecipient {
        FeeRecipient { wallet: anchor_lang::prelude::Pubkey::new_unique(), bps }
    }

    #[test]
    fn metadata_limites() {
        assert!(validate_metadata("ok", "OK", "https://x/y.json").is_ok());
        assert_eq!(validate_metadata("", "S", "u"), Err(CustomError::InvalidName));
        assert_eq!(validate_metadata(&"a".repeat(33), "S", "u"), Err(CustomError::InvalidName));
        assert_eq!(validate_metadata("n", &"b".repeat(11), "u"), Err(CustomError::InvalidSymbol));
        assert_eq!(validate_metadata("n", "S", &"c".repeat(201)), Err(CustomError::InvalidUri));
    }

    #[test]
    fn spl_nao_aceita_taxa_de_token() {
        // SPL com parcela do usuario > 0 → erro (SPL usa o cofre, nao taxa de token).
        assert_eq!(
            validate_create("n", "S", "u", 6, 1, 1_000, false, 100),
            Err(CustomError::RequiresToken2022)
        );
        // SPL sem taxa → ok.
        assert!(validate_create("n", "S", "u", 9, 0, 1_000, false, 0).is_ok());
        // Token-2022 ate 9% → ok; acima → erro.
        assert!(validate_create("n", "S", "u", 6, 1, 1_000, true, 900).is_ok());
        assert_eq!(
            validate_create("n", "S", "u", 6, 1, 1_000, true, 901),
            Err(CustomError::UserFeeTooHigh)
        );
    }

    #[test]
    fn categoria_invalida() {
        assert_eq!(
            validate_create("n", "S", "u", 6, 2, 1_000, true, 0),
            Err(CustomError::InvalidCategory)
        );
    }

    #[test]
    fn fee_config_rateio_do_usuario() {
        // total 300 = Casa 100 + usuario 200: carteiras somam 10000.
        assert!(validate_fee_config(300, &[rec(6000), rec(4000)]).is_ok());
        assert_eq!(validate_fee_config(300, &[rec(5000)]), Err(CustomError::FeeSplitNot100));
        // Parcela do usuario = 0 (so Casa): vazio ok, nao-vazio falha.
        assert!(validate_fee_config(100, &[]).is_ok());
        assert_eq!(validate_fee_config(100, &[rec(10000)]), Err(CustomError::FeeSplitNot100));
        // Totais fora da faixa [100, 1000].
        assert_eq!(validate_fee_config(50, &[]), Err(CustomError::InvalidTransferFee));
        assert_eq!(validate_fee_config(1001, &[rec(10000)]), Err(CustomError::InvalidTransferFee));
        // Mais de 4 carteiras.
        assert_eq!(
            validate_fee_config(1000, &[rec(2000), rec(2000), rec(2000), rec(2000), rec(2000)]),
            Err(CustomError::TooManyFeeRecipients)
        );
    }

    #[test]
    fn bps_of_calcula_floor() {
        assert_eq!(bps_of(1_000, 100).unwrap(), 10); // 1%
        assert_eq!(bps_of(10_001, 100).unwrap(), 100); // floor
        assert_eq!(bps_of(u64::MAX, 10_000).unwrap(), u64::MAX);
    }

    #[test]
    fn casa_carve_floor() {
        // total 300, collected 900 → Casa = 900*100/300 = 300.
        assert_eq!(casa_carve(900, 300).unwrap(), 300);
        // total 100 (so Casa) → leva tudo.
        assert_eq!(casa_carve(777, 100).unwrap(), 777);
        // floor: total 300, collected 100 → 100*100/300 = 33.
        assert_eq!(casa_carve(100, 300).unwrap(), 33);
    }
}
