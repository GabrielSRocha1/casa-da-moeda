use anchor_lang::prelude::*;

/// Emitido quando um token customizavel e criado.
#[event]
pub struct CustomTokenCreatedEvent {
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub is_token_2022: bool,
    pub category: u8,
    pub decimals: u8,
    pub initial_supply: u64,
    pub transfer_fee_bps: u16,
    pub revoke_mint: bool,
    pub revoke_freeze: bool,
    pub revoke_update: bool,
    pub hook_enabled: bool,
    pub timestamp: i64,
}

/// Emitido quando a config administrativa (carteira da Casa) e inicializada.
#[event]
pub struct CustomConfigInitializedEvent {
    pub admin: Pubkey,
    pub casa_wallet: Pubkey,
}

/// Emitido quando a configuracao de taxa (carteiras do usuario) e inicializada.
#[event]
pub struct CustomFeeConfigInitializedEvent {
    pub mint: Pubkey,
    pub transfer_fee_bps: u16,
}

/// Emitido a cada distribuicao de taxa coletada.
#[event]
pub struct CustomFeesDistributedEvent {
    pub mint: Pubkey,
    pub collected: u64,
    pub to_casa: u64,
    pub to_recipients: u64,
}

/// Emitido quando o lastro de um token e inicializado.
#[event]
pub struct CustomBackingInitializedEvent {
    pub mint: Pubkey,
    pub quote_mint: Pubkey,
    pub initial_price: u64,
    pub deposit: u64,
    pub timestamp: i64,
}
