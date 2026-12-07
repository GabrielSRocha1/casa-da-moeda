//! custom_token_factory — Casa da Moeda Master Digital
//!
//! Fabrica de tokens CUSTOMIZAVEIS (SPL classico ou Token-2022). Independente do
//! backed_token_factory: nada aqui altera aquele programa. Implementa, on-chain:
//!   - criacao SPL / Token-2022 com metadados embutidos + categoria;
//!   - revogacao OPCIONAL de autoridades (mint / freeze / update);
//!   - taxa de transferencia nativa (Token-2022) com rateio por carteiras;
//!   - deflacao (queima de parte da taxa) e reflexao (distribuicao a holders);
//!   - integracao com o programa de Transfer Hook (anti-baleia/anti-bot/blacklist).

use anchor_lang::prelude::*;

pub mod compute;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;
use state::FeeRecipient;

declare_id!("9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix");

/// Programa de Transfer Hook associado (anti-baleia/anti-bot/blacklist).
pub const HOOK_PROGRAM_ID: Pubkey = pubkey!("6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN");

// Seeds das PDAs.
pub const INFO_SEED: &[u8] = b"info";
pub const FEECFG_SEED: &[u8] = b"feecfg";
pub const FEE_AUTH_SEED: &[u8] = b"fee_auth";
pub const BACKING_SEED: &[u8] = b"backing";
/// Config administrativa do programa (carteira da Casa que recebe 1%).
pub const CUSTOM_CONFIG_SEED: &[u8] = b"custom_cfg";

#[program]
pub mod custom_token_factory {
    use super::*;

    /// Cria um token SPL classico ou Token-2022 conforme as flags.
    pub fn create_custom_token(
        ctx: Context<CreateCustomToken>,
        args: CreateCustomTokenArgs,
    ) -> Result<()> {
        instructions::create_custom_token::create_custom_token(ctx, args)
    }

    /// Registra o LASTRO do token: preco inicial + aporte (reserva travada em USDC).
    /// So o criador do token; uma unica vez por mint.
    pub fn initialize_backing(
        ctx: Context<InitializeBacking>,
        initial_price: u64,
        deposit_amount: u64,
    ) -> Result<()> {
        instructions::backing::initialize_backing(ctx, initial_price, deposit_amount)
    }

    /// Define/atualiza a carteira da Casa (1%). So o upgrade authority do programa.
    pub fn custom_initialize_config(
        ctx: Context<CustomInitializeConfig>,
        casa_wallet: Pubkey,
    ) -> Result<()> {
        instructions::config::custom_initialize_config(ctx, casa_wallet)
    }

    pub fn custom_update_config(
        ctx: Context<CustomUpdateConfig>,
        new_casa: Option<Pubkey>,
        new_admin: Option<Pubkey>,
    ) -> Result<()> {
        instructions::config::custom_update_config(ctx, new_casa, new_admin)
    }

    /// Registra as carteiras do usuario (parcela 0..9% da taxa). So o criador.
    pub fn initialize_fee_config(
        ctx: Context<InitializeFeeConfig>,
        recipients: Vec<FeeRecipient>,
    ) -> Result<()> {
        instructions::fees::initialize_fee_config(ctx, recipients)
    }

    /// Recolhe as taxas retidas das contas de holders para o mint (permissionless).
    pub fn harvest_fees<'info>(
        ctx: Context<'_, '_, 'info, 'info, HarvestFees<'info>>,
    ) -> Result<()> {
        instructions::fees::harvest_fees(ctx)
    }

    /// Saca e distribui a taxa coletada: corte da Casa + carteiras do usuario.
    pub fn distribute_fees<'info>(
        ctx: Context<'_, '_, 'info, 'info, DistributeFees<'info>>,
    ) -> Result<()> {
        instructions::fees::distribute_fees(ctx)
    }
}
