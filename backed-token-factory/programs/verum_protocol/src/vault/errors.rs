use anchor_lang::prelude::*;

use crate::vault::math::MathError;

#[error_code]
pub enum VaultError {
    #[msg("Valor deve ser maior que zero")]
    ZeroAmount,
    #[msg("Operação resultaria em zero")]
    ZeroOutput,
    #[msg("Estouro aritmético")]
    MathOverflow,
    #[msg("Decimais do token inválidos (máximo 9)")]
    InvalidDecimals,
    #[msg("Supply máximo inválido")]
    InvalidMaxSupply,
    #[msg("Preço inicial inválido")]
    InvalidPrice,
    #[msg("Taxa acima do limite (máximo 10%)")]
    InvalidFee,
    #[msg("Token e moeda de cotação não podem ser iguais")]
    SameMint,
    #[msg("Compras e injeções pausadas")]
    Paused,
    #[msg("Slippage excedido")]
    SlippageExceeded,
    #[msg("Estoque de tokens do cofre insuficiente")]
    InsufficientInventory,
    #[msg("Reserva de USDC insuficiente")]
    InsufficientReserve,
    #[msg("Todos os tokens já foram cunhados e estão em circulação")]
    SoldOut,
    #[msg("Não há transferência de administração pendente para esta conta")]
    NotPendingAuthority,
    #[msg("Endereço inválido")]
    InvalidAddress,
    #[msg("Carteira da Casa da Moeda obrigatória")]
    CasaRecipientRequired,
    #[msg("Carteira de taxa obrigatória")]
    FeeRecipientRequired,
    #[msg("As fatias das carteiras de taxa devem somar 1% (100 bps)")]
    InvalidFeeSplit,
    #[msg("Conta de taxa ausente para a carteira configurada")]
    MissingFeeAccount,
    #[msg("O cofre só aceita tokens SPL clássicos (Token-2022 não é suportado)")]
    OnlySplClassic,
}

impl From<MathError> for VaultError {
    fn from(e: MathError) -> Self {
        match e {
            MathError::Overflow => VaultError::MathOverflow,
            MathError::ZeroAmount => VaultError::ZeroAmount,
            MathError::ZeroOutput => VaultError::ZeroOutput,
            MathError::InsufficientInventory => VaultError::InsufficientInventory,
            MathError::InsufficientReserve => VaultError::InsufficientReserve,
            MathError::SoldOut => VaultError::SoldOut,
        }
    }
}

pub fn math_err(e: MathError) -> anchor_lang::error::Error {
    VaultError::from(e).into()
}
