//! liquidity_pool — Casa da Moeda Master Digital
//!
//! Pool de Liquidez & Swap Interno. Preco = reserve_balance / circulating_supply.
//! Compra e venda nao alteram o preco; so a injecao de lastro o eleva. A unica
//! saida de lastro do `reserve_vault` e `sell_tokens` (I1). A venda nunca e
//! pausavel (I2). Taxa so na compra, retida no `fee_vault` separado (I7).

// anchor 0.31 + solana 2.3 geram avisos de deprecacao (realloc/bpf_loader_upgradeable)
// a partir das macros; silenciados no crate para manter clippy -D warnings limpo.
#![allow(deprecated)]

use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod math;
pub mod state;

use instructions::*;

declare_id!("8s6tidxYJf21N2MNeupmyGEoQpNSMKKimfnTtsX9SQcN");

#[program]
pub mod liquidity_pool {
    use super::*;

    pub fn init_config(
        ctx: Context<InitConfig>,
        issuer_program: Pubkey,
        reserve_mints: Vec<Pubkey>,
    ) -> Result<()> {
        instructions::config::init_config(ctx, issuer_program, reserve_mints)
    }

    pub fn set_reserve_mints(ctx: Context<UpdateConfig>, reserve_mints: Vec<Pubkey>) -> Result<()> {
        instructions::config::set_reserve_mints(ctx, reserve_mints)
    }

    pub fn set_issuer_program(ctx: Context<UpdateConfig>, issuer_program: Pubkey) -> Result<()> {
        instructions::config::set_issuer_program(ctx, issuer_program)
    }

    pub fn initialize_pool(ctx: Context<InitializePool>, args: InitializePoolArgs) -> Result<()> {
        instructions::initialize_pool::initialize_pool(ctx, args)
    }

    pub fn buy_tokens(ctx: Context<BuyTokens>, amount_in: u64, min_tokens_out: u64) -> Result<()> {
        instructions::swaps::buy_tokens(ctx, amount_in, min_tokens_out)
    }

    pub fn sell_tokens(
        ctx: Context<SellTokens>,
        token_amount: u64,
        min_amount_out: u64,
    ) -> Result<()> {
        instructions::swaps::sell_tokens(ctx, token_amount, min_amount_out)
    }

    pub fn inject_liquidity(ctx: Context<InjectLiquidity>, amount_in: u64) -> Result<()> {
        instructions::swaps::inject_liquidity(ctx, amount_in)
    }

    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
        instructions::fees::withdraw_fees(ctx, amount)
    }

    pub fn set_buy_paused(ctx: Context<SetBuyPaused>, paused: bool) -> Result<()> {
        instructions::fees::set_buy_paused(ctx, paused)
    }

    pub fn propose_fee_authority(
        ctx: Context<ProposeFeeAuthority>,
        new_authority: Pubkey,
    ) -> Result<()> {
        instructions::fees::propose_fee_authority(ctx, new_authority)
    }

    pub fn accept_fee_authority(ctx: Context<AcceptFeeAuthority>) -> Result<()> {
        instructions::fees::accept_fee_authority(ctx)
    }
}
