use anchor_lang::prelude::*;

/// Numero maximo de carteiras recebedoras da parcela do usuario.
pub const MAX_FEE_RECIPIENTS: usize = 4;

/// Configuracao administrativa do modulo custom (PDA ["custom_cfg"]).
/// Guarda a carteira da Casa da Moeda que SEMPRE recebe 1% de toda taxa de
/// transferencia dos tokens Token-2022. Definida 1x pelo upgrade authority.
#[account]
#[derive(InitSpace)]
pub struct CustomConfig {
    pub admin: Pubkey,
    pub casa_wallet: Pubkey,
    pub bump: u8,
}

/// Registro on-chain de um token customizavel (PDA ["info", mint]).
/// Sempre criado em `create_custom_token`.
#[account]
#[derive(InitSpace)]
pub struct TokenInfo {
    pub mint: Pubkey,
    pub creator: Pubkey,
    /// 0 = cripto moeda, 1 = utility token.
    pub category: u8,
    pub is_token_2022: bool,
    pub decimals: u8,
    pub initial_supply: u64,
    pub revoke_mint: bool,
    pub revoke_freeze: bool,
    pub revoke_update: bool,
    /// Taxa TOTAL de transferencia (bps) = 100 (Casa) + parcela do usuario.
    pub transfer_fee_bps: u16,
    pub hook_enabled: bool,
    pub bump: u8,
}

/// Carteira recebedora da parcela do USUARIO (bps do montante do usuario, somam 10000).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace, PartialEq, Eq)]
pub struct FeeRecipient {
    pub wallet: Pubkey,
    pub bps: u16,
}

/// Configuracao de taxa (PDA ["feecfg", mint]). Criada por `initialize_fee_config`.
/// A Casa (1%) e cortada automaticamente no `distribute_fees` a partir da config
/// global; aqui so ficam as carteiras do usuario (parcela 0..9%).
#[account]
#[derive(InitSpace)]
pub struct TokenFeeConfig {
    pub mint: Pubkey,
    pub authority: Pubkey,
    /// Taxa TOTAL de transferencia (bps) = 100 (Casa) + parcela do usuario.
    pub transfer_fee_bps: u16,
    #[max_len(MAX_FEE_RECIPIENTS)]
    pub recipients: Vec<FeeRecipient>,
    pub bump: u8,
}

/// Registro de LASTRO do token (PDA ["backing", mint]).
/// Criado por `initialize_backing` — uma unica vez por mint.
#[account]
#[derive(InitSpace)]
pub struct TokenBacking {
    pub mint: Pubkey,
    pub creator: Pubkey,
    /// Mint da moeda de cotacao/lastro (ex.: USDC).
    pub quote_mint: Pubkey,
    /// Preco inicial em unidades-base da quote por TOKEN INTEIRO (ex.: 1_000_000 = US$1 em USDC de 6 casas).
    pub initial_price: u64,
    /// Reserva total aportada (unidades-base da quote) travada no cofre.
    pub reserve: u64,
    pub bump: u8,
}
