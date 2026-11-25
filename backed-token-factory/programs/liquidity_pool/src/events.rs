use anchor_lang::prelude::*;

#[event]
pub struct PoolInitialized {
    pub pool: Pubkey,
    pub token_mint: Pubkey,
    pub reserve_mint: Pubkey,
    pub total_supply: u64,
    pub circulating_supply: u64,
    pub reserve_balance: u64,
    pub initial_price: u64,
    pub fee_bps: u16,
    pub price_after: u128,
    pub user: Pubkey,
    pub slot: u64,
}

#[event]
pub struct TokensBought {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount_in: u64,
    pub fee: u64,
    pub tokens_out: u64,
    pub reserve_balance: u64,
    pub circulating_supply: u64,
    pub price_after: u128,
    pub slot: u64,
}

#[event]
pub struct TokensSold {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub tokens_in: u64,
    pub amount_out: u64,
    pub reserve_balance: u64,
    pub circulating_supply: u64,
    pub price_after: u128,
    pub slot: u64,
}

#[event]
pub struct LiquidityInjected {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount_in: u64,
    pub reserve_balance: u64,
    pub circulating_supply: u64,
    pub price_after: u128,
    pub slot: u64,
}

#[event]
pub struct FeesWithdrawn {
    pub pool: Pubkey,
    pub fee_authority: Pubkey,
    pub amount: u64,
    pub slot: u64,
}

#[event]
pub struct BuyPausedChanged {
    pub pool: Pubkey,
    pub paused: bool,
    pub slot: u64,
}
