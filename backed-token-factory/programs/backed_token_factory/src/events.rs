use anchor_lang::prelude::*;

/// Emitido ao final de um `create_backed_token` bem-sucedido.
#[event]
pub struct TokenMintedAndLockedEvent {
    pub mint: Pubkey,
    pub pool: Pubkey,
    pub locked_token_vault: Pubkey,
    pub creator: Pubkey,
    pub total_supply_locked: u64,
    pub tokens_released: u64,
    pub initial_price: u64,
    pub initial_deposit: u64,
    pub timestamp: i64,
}
