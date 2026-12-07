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
pub mod holder;
pub mod instructions;
pub mod math;
pub mod state;

use instructions::*;
use state::{CurrencyMode, LiquidityView, SegregationStatus};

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

    // ===================== Lastro bancario off-chain (PROMPT_MESTRE v6) =====================
    // Tudo aditivo: nao altera cunhagem, bloqueio no pool nem a liberacao por
    // USDT/USDC. O titular e a constante `holder::AUTHORIZED_HOLDER_HASH`.

    pub fn init_bank_reserve_config(
        ctx: Context<InitBankReserveConfig>,
        args: BankReserveConfigArgs,
    ) -> Result<()> {
        instructions::bank_reserve::init_bank_reserve_config(ctx, args)
    }

    pub fn set_oracle_set(
        ctx: Context<AdminBankConfig>,
        operators: Vec<Pubkey>,
        threshold: u8,
    ) -> Result<()> {
        instructions::bank_reserve::set_oracle_set(ctx, operators, threshold)
    }

    pub fn set_haircuts(
        ctx: Context<AdminBankConfig>,
        base_bps: u16,
        fx_bps: u16,
        nao_segregada_bps: u16,
    ) -> Result<()> {
        instructions::bank_reserve::set_haircuts(ctx, base_bps, fx_bps, nao_segregada_bps)
    }

    pub fn set_limits(
        ctx: Context<AdminBankConfig>,
        limit_per_release: u64,
        limit_daily: u64,
    ) -> Result<()> {
        instructions::bank_reserve::set_limits(ctx, limit_per_release, limit_daily)
    }

    pub fn set_max_staleness(ctx: Context<AdminBankConfig>, secs: i64) -> Result<()> {
        instructions::bank_reserve::set_max_staleness(ctx, secs)
    }

    pub fn set_breaker(
        ctx: Context<AdminBankConfig>,
        variation_bps: u16,
        divergence_bps: u16,
    ) -> Result<()> {
        instructions::bank_reserve::set_breaker(ctx, variation_bps, divergence_bps)
    }

    pub fn propose_admin(ctx: Context<AdminBankConfig>, new_admin: Pubkey) -> Result<()> {
        instructions::bank_reserve::propose_admin(ctx, new_admin)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::bank_reserve::accept_admin(ctx)
    }

    pub fn set_bank_paused(ctx: Context<SetBankPaused>, paused: bool) -> Result<()> {
        instructions::bank_reserve::set_bank_paused(ctx, paused)
    }

    pub fn set_credentials_ref(
        ctx: Context<ManageCredentials>,
        version: u32,
        commitment: [u8; 32],
    ) -> Result<()> {
        instructions::bank_reserve::set_credentials_ref(ctx, version, commitment)
    }

    pub fn revoke_credentials(ctx: Context<ManageCredentials>) -> Result<()> {
        instructions::bank_reserve::revoke_credentials(ctx)
    }

    pub fn register_bank_account(
        ctx: Context<RegisterBankAccount>,
        account_fingerprint: [u8; 32],
        currency_mode: CurrencyMode,
        segregation_status: SegregationStatus,
    ) -> Result<()> {
        instructions::bank_reserve::register_bank_account(
            ctx,
            account_fingerprint,
            currency_mode,
            segregation_status,
        )
    }

    pub fn pause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
        instructions::bank_reserve::pause_bank_account(ctx)
    }

    pub fn unpause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
        instructions::bank_reserve::unpause_bank_account(ctx)
    }

    pub fn submit_attestation(
        ctx: Context<SubmitAttestation>,
        report: BankAttestationReport,
    ) -> Result<()> {
        instructions::bank_reserve::submit_attestation(ctx, report)
    }

    pub fn refresh_status(ctx: Context<RefreshStatus>) -> Result<()> {
        instructions::bank_reserve::refresh_status(ctx)
    }

    pub fn release_with_bank_reserve(
        ctx: Context<ReleaseWithBankReserve>,
        amount: u64,
    ) -> Result<()> {
        instructions::bank_reserve::release_with_bank_reserve(ctx, amount)
    }

    pub fn on_return_to_pool(ctx: Context<OnReturnToPool>, amount: u64) -> Result<()> {
        instructions::bank_reserve::on_return_to_pool(ctx, amount)
    }

    pub fn get_liquidity_view(ctx: Context<GetLiquidityView>) -> Result<LiquidityView> {
        instructions::bank_reserve::get_liquidity_view(ctx)
    }
}
