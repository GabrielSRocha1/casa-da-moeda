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
pub struct PoolTokensBought {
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
pub struct PoolTokensSold {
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
pub struct PoolLiquidityInjected {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount_in: u64,
    pub reserve_balance: u64,
    pub circulating_supply: u64,
    pub price_after: u128,
    pub slot: u64,
}

#[event]
pub struct PoolFeesWithdrawn {
    pub pool: Pubkey,
    pub fee_authority: Pubkey,
    pub amount: u64,
    pub slot: u64,
}

#[event]
pub struct PoolBuyPausedChanged {
    pub pool: Pubkey,
    pub paused: bool,
    pub slot: u64,
}

// ===================== Lastro bancario off-chain (v6) =====================

#[event]
pub struct BankReserveConfigInitialized {
    pub admin: Pubkey,
    pub oracle_count: u8,
    pub oracle_threshold: u8,
    pub cluster_id: u8,
    pub slot: u64,
}

#[event]
pub struct BankReserveConfigChanged {
    /// Nome do parametro alterado (ex.: "haircuts", "limits", "oracle_set").
    pub param: String,
    pub by: Pubkey,
    pub slot: u64,
}

#[event]
pub struct CredentialsRefSet {
    pub version: u32,
    pub by: Pubkey,
    pub slot: u64,
}

#[event]
pub struct CredentialsRevoked {
    pub version: u32,
    pub by: Pubkey,
    pub slot: u64,
}

#[event]
pub struct BankAccountRegistered {
    pub pool: Pubkey,
    pub account_fingerprint: [u8; 32],
    pub currency_mode: u8,
    pub segregation_status: u8,
    pub slot: u64,
}

#[event]
pub struct BankAccountPausedChanged {
    pub pool: Pubkey,
    pub paused: bool,
    pub slot: u64,
}

#[event]
pub struct AttestationAccepted {
    pub pool: Pubkey,
    pub sequence: u64,
    pub as_of_ts: i64,
    pub reserve_usd: u64,
    pub signers: u8,
    pub slot: u64,
}

#[event]
pub struct ReserveStatusRefreshed {
    pub pool: Pubkey,
    pub status: u8,
    pub slot: u64,
}

#[event]
pub struct ReleasedWithBankReserve {
    pub pool: Pubkey,
    pub releaser: Pubkey,
    pub recipient: Pubkey,
    pub amount: u64,
    pub released_by_bank: u64,
    pub released_in_window: u64,
    pub circulating_supply: u64,
    pub slot: u64,
}

#[event]
pub struct ReturnedToPool {
    pub pool: Pubkey,
    pub amount: u64,
    pub released_by_bank: u64,
    pub slot: u64,
}
