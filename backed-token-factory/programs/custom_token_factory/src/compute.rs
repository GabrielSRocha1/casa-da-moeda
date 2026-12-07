//! Logica PURA e deterministica do token customizavel (sem contas, sem CPI),
//! espelhando a validacao do backend (token-config.service.ts) e do frontend
//! (mint-logic.js). Testavel com `cargo test` no host.

use crate::errors::ErrorCode;
use crate::state::FeeRecipient;

pub const MAX_DECIMALS: u8 = 9;
pub const MAX_TRANSFER_FEE_BPS: u16 = 1000; // 10% (teto total)
pub const MAX_FEE_RECIPIENTS: usize = 4;
/// Corte fixo e obrigatorio da Casa da Moeda (1%) em todo token Token-2022.
pub const CASA_FIXED_BPS: u16 = 100;
/// Parcela maxima do usuario (9%). total = 100 (Casa) + user (0..=900) <= 1000.
pub const MAX_USER_FEE_BPS: u16 = 900;

/// Valida nome/simbolo/uri pelos limites de bytes UTF-8.
pub fn validate_metadata(name: &str, symbol: &str, uri: &str) -> Result<(), ErrorCode> {
    if name.is_empty() || name.as_bytes().len() > 32 {
        return Err(ErrorCode::InvalidName);
    }
    if symbol.is_empty() || symbol.as_bytes().len() > 10 {
        return Err(ErrorCode::InvalidSymbol);
    }
    if uri.as_bytes().len() > 200 {
        return Err(ErrorCode::InvalidUri);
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
) -> Result<(), ErrorCode> {
    validate_metadata(name, symbol, uri)?;
    if decimals > MAX_DECIMALS {
        return Err(ErrorCode::InvalidDecimals);
    }
    if initial_supply == 0 {
        return Err(ErrorCode::ZeroSupply);
    }
    if category > 1 {
        return Err(ErrorCode::InvalidCategory);
    }
    if user_fee_bps > MAX_USER_FEE_BPS {
        return Err(ErrorCode::UserFeeTooHigh);
    }
    // Taxa de transferencia so existe em Token-2022. Em SPL, user_fee_bps deve ser 0.
    if user_fee_bps > 0 && !is_token_2022 {
        return Err(ErrorCode::RequiresToken2022);
    }
    Ok(())
}

/// Valida o rateio das carteiras do USUARIO sobre a taxa TOTAL.
/// `total_fee_bps` = 100 (Casa) + parcela do usuario.
pub fn validate_fee_config(
    total_fee_bps: u16,
    recipients: &[FeeRecipient],
) -> Result<(), ErrorCode> {
    if total_fee_bps < CASA_FIXED_BPS || total_fee_bps > MAX_TRANSFER_FEE_BPS {
        return Err(ErrorCode::InvalidTransferFee);
    }
    let user_portion = total_fee_bps - CASA_FIXED_BPS;
    if user_portion == 0 {
        if !recipients.is_empty() {
            return Err(ErrorCode::FeeSplitNot100);
        }
        return Ok(());
    }
    if recipients.is_empty() {
        return Err(ErrorCode::FeeRecipientsRequired);
    }
    if recipients.len() > MAX_FEE_RECIPIENTS {
        return Err(ErrorCode::TooManyFeeRecipients);
    }
    let mut sum: u32 = 0;
    for r in recipients {
        sum = sum.checked_add(r.bps as u32).ok_or(ErrorCode::MathOverflow)?;
    }
    if sum != 10_000 {
        return Err(ErrorCode::FeeSplitNot100);
    }
    Ok(())
}

/// Fracao de `amount` correspondente a `bps` (floor), em u64 via u128 checado.
pub fn bps_of(amount: u64, bps: u16) -> Result<u64, ErrorCode> {
    let r = (amount as u128)
        .checked_mul(bps as u128)
        .ok_or(ErrorCode::MathOverflow)?
        .checked_div(10_000)
        .ok_or(ErrorCode::MathOverflow)?;
    u64::try_from(r).map_err(|_| ErrorCode::MathOverflow)
}

/// Parcela da Casa (1 ponto percentual do transfer) sobre `collected` (floor).
pub fn casa_carve(collected: u64, total_fee_bps: u16) -> Result<u64, ErrorCode> {
    if total_fee_bps == 0 {
        return Err(ErrorCode::MathOverflow);
    }
    let r = (collected as u128)
        .checked_mul(CASA_FIXED_BPS as u128)
        .ok_or(ErrorCode::MathOverflow)?
        .checked_div(total_fee_bps as u128)
        .ok_or(ErrorCode::MathOverflow)?;
    u64::try_from(r).map_err(|_| ErrorCode::MathOverflow)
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
        assert_eq!(validate_metadata("", "S", "u"), Err(ErrorCode::InvalidName));
    }

    #[test]
    fn spl_nao_aceita_taxa_de_token() {
        assert_eq!(validate_create("n", "S", "u", 6, 1, 1_000, false, 100), Err(ErrorCode::RequiresToken2022));
        assert!(validate_create("n", "S", "u", 9, 0, 1_000, false, 0).is_ok());
        assert!(validate_create("n", "S", "u", 6, 1, 1_000, true, 900).is_ok());
        assert_eq!(validate_create("n", "S", "u", 6, 1, 1_000, true, 901), Err(ErrorCode::UserFeeTooHigh));
    }

    #[test]
    fn fee_config_rateio_do_usuario() {
        assert!(validate_fee_config(300, &[rec(6000), rec(4000)]).is_ok());
        assert_eq!(validate_fee_config(300, &[rec(5000)]), Err(ErrorCode::FeeSplitNot100));
        assert!(validate_fee_config(100, &[]).is_ok());
        assert_eq!(validate_fee_config(100, &[rec(10000)]), Err(ErrorCode::FeeSplitNot100));
        assert_eq!(validate_fee_config(50, &[]), Err(ErrorCode::InvalidTransferFee));
    }

    #[test]
    fn casa_carve_floor() {
        assert_eq!(casa_carve(900, 300).unwrap(), 300);
        assert_eq!(casa_carve(777, 100).unwrap(), 777);
        assert_eq!(casa_carve(100, 300).unwrap(), 33);
    }

    #[test]
    fn bps_of_calcula_floor() {
        assert_eq!(bps_of(1_000, 100).unwrap(), 10);
        assert_eq!(bps_of(10_001, 100).unwrap(), 100);
    }
}
