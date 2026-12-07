//! # verum_protocol — programa unificado da Casa da Moeda Master Digital
//!
//! Funde, num ÚNICO programa Solana (um só `declare_id!`), os cinco programas
//! que antes eram separados, cada um agora um submódulo autocontido:
//!
//! | módulo  | origem                 | papel                                             |
//! |---------|------------------------|---------------------------------------------------|
//! | issuer  | backed_token_factory   | emissor de token lastreado (Modelo C)             |
//! | custom  | custom_token_factory   | fábrica de token customizável (aba "Cunhagem")    |
//! | hook    | custom_transfer_hook   | Transfer Hook (anti-baleia/anti-bot)              |
//! | pool    | liquidity_pool         | pool de liquidez / swap não-custodial             |
//! | vault   | mastter_factory        | cofre de cunhagem evolutiva                        |
//!
//! Regras da fusão:
//! - Instruções colidentes renomeadas: `initialize_pool` do pool  → `pool_initialize`;
//!   `initialize_pool` do cofre → `vault_initialize_pool`.
//! - Structs de Accounts colidentes renomeados para ident único (o macro #[program]
//!   exige ident simples em Context<...>): `pool::InitializePool` mantido;
//!   `vault::InitializePool` → `VaultInitializePool`; `issuer::UpdateConfig` mantido;
//!   `pool::UpdateConfig` → `PoolUpdateConfig`.
//! - Seeds de PDA colidentes prefixados por domínio: `btf_config` (issuer),
//!   `lp_config`/`lp_pool` (pool), `mf_pool` (vault).
//! - CPIs cross-program viram self-CPI internas (ver `issuer::create_backed_token`).
//! - O Transfer Hook é servido pelo próprio programa via `fallback`.

use anchor_lang::prelude::*;

pub mod custom;
pub mod hook;
pub mod issuer;
pub mod pool;
pub mod vault;

// Traz os structs de Accounts (e os módulos `__client_accounts_*` que o
// `#[derive(Accounts)]` gera ao lado deles) para a RAIZ do crate. O macro
// `#[program]` exige ident SIMPLES em `Context<...>` e resolve o módulo client
// na raiz do crate — caminho qualificado (`crate::x::T`) quebra com E0432.
// Consts de seed homônimas entre módulos (CONFIG_SEED, POOL_SEED, ...) ficam
// ambíguas sob glob, mas só causam erro se usadas SEM qualificar (não usamos
// nenhuma na raiz). Os dois Accounts que colidiam foram renomeados.
// `use` (não `pub use`): basta trazer os idents ao escopo da raiz para o
// `#[program]` resolvê-los; re-exportar (`pub use`) colidiria com as funções
// homônimas que o próprio macro gera (warnings "ambiguous glob re-exports").
use crate::custom::*;
use crate::hook::*;
use crate::issuer::*;
use crate::pool::*;
use crate::vault::*;

// ID do keypair gerado pelo anchor build (target/deploy/verum_protocol-keypair.json).
// Este é o endereço real para o deploy em devnet (fase 6).
declare_id!("2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG");

#[program]
pub mod verum_protocol {
    use super::*;

    // ============================================================
    // Módulo HOOK — Transfer Hook (Token-2022)
    // ============================================================

    pub fn initialize_policy(ctx: Context<InitializePolicy>, args: crate::hook::PolicyArgs) -> Result<()> {
        crate::hook::instructions::initialize_policy(ctx, args)
    }

    pub fn set_exempt_wallets(ctx: Context<ManagePolicy>, wallets: Vec<Pubkey>) -> Result<()> {
        crate::hook::instructions::set_exempt_wallets(ctx, wallets)
    }

    pub fn initialize_extra_account_meta_list(
        ctx: Context<InitializeExtraAccountMetaList>,
    ) -> Result<()> {
        crate::hook::instructions::initialize_extra_account_meta_list(ctx)
    }

    pub fn update_policy(ctx: Context<ManagePolicy>, args: crate::hook::PolicyArgs) -> Result<()> {
        crate::hook::instructions::update_policy(ctx, args)
    }

    /// Handler do `Execute` da interface SPL Transfer Hook.
    /// DEVE existir aqui (não só como lógica no módulo) porque o `fallback`
    /// depende do símbolo `crate::__private::__global::transfer_hook` que o
    /// macro `#[program]` gera a partir desta instrução.
    pub fn transfer_hook(ctx: Context<TransferHook>, amount: u64) -> Result<()> {
        crate::hook::instructions::transfer_hook(ctx, amount)
    }

    // ============================================================
    // Módulo ISSUER — emissor de token lastreado (Modelo C)
    // (wrappers prefixados `issuer_` para não colidir com nomes de outros módulos)
    // ============================================================

    pub fn issuer_initialize_config(
        ctx: Context<InitializeConfig>,
        pool_program: Pubkey,
        quote_mints: [Pubkey; 2],
    ) -> Result<()> {
        crate::issuer::instructions::config::initialize_config(ctx, pool_program, quote_mints)
    }

    pub fn issuer_update_config(
        ctx: Context<UpdateConfig>,
        pool_program: Option<Pubkey>,
        quote_mints: Option<[Pubkey; 2]>,
        new_admin: Option<Pubkey>,
    ) -> Result<()> {
        crate::issuer::instructions::config::update_config(ctx, pool_program, quote_mints, new_admin)
    }

    pub fn issuer_create_backed_token(
        ctx: Context<CreateBackedToken>,
        args: crate::issuer::CreateBackedTokenArgs,
    ) -> Result<()> {
        crate::issuer::instructions::create_backed_token::create_backed_token(ctx, args)
    }

    // ============================================================
    // Módulo CUSTOM — fábrica de token customizável (aba "Cunhagem")
    // ============================================================

    pub fn create_custom_token(
        ctx: Context<CreateCustomToken>,
        args: crate::custom::CreateCustomTokenArgs,
    ) -> Result<()> {
        crate::custom::create_custom_token::create_custom_token(ctx, args)
    }

    pub fn initialize_backing(
        ctx: Context<InitializeBacking>,
        initial_price: u64,
        deposit_amount: u64,
    ) -> Result<()> {
        crate::custom::backing::initialize_backing(ctx, initial_price, deposit_amount)
    }

    pub fn custom_initialize_config(
        ctx: Context<CustomInitializeConfig>,
        casa_wallet: Pubkey,
    ) -> Result<()> {
        crate::custom::config::custom_initialize_config(ctx, casa_wallet)
    }

    pub fn custom_update_config(
        ctx: Context<CustomUpdateConfig>,
        new_casa: Option<Pubkey>,
        new_admin: Option<Pubkey>,
    ) -> Result<()> {
        crate::custom::config::custom_update_config(ctx, new_casa, new_admin)
    }

    pub fn initialize_fee_config(
        ctx: Context<InitializeFeeConfig>,
        recipients: Vec<crate::custom::state::FeeRecipient>,
    ) -> Result<()> {
        crate::custom::fees::initialize_fee_config(ctx, recipients)
    }

    pub fn harvest_fees<'info>(
        ctx: Context<'_, '_, 'info, 'info, HarvestFees<'info>>,
    ) -> Result<()> {
        crate::custom::fees::harvest_fees(ctx)
    }

    pub fn distribute_fees<'info>(
        ctx: Context<'_, '_, 'info, 'info, DistributeFees<'info>>,
    ) -> Result<()> {
        crate::custom::fees::distribute_fees(ctx)
    }

    // ============================================================
    // Módulo POOL — pool de liquidez / swap não-custodial
    // (`initialize_pool` interna renomeada para `pool_initialize`;
    //  `UpdateConfig` renomeada para `PoolUpdateConfig`)
    // ============================================================

    pub fn init_config(
        ctx: Context<InitConfig>,
        issuer_program: Pubkey,
        reserve_mints: Vec<Pubkey>,
    ) -> Result<()> {
        crate::pool::init_config(ctx, issuer_program, reserve_mints)
    }

    pub fn set_reserve_mints(
        ctx: Context<PoolUpdateConfig>,
        reserve_mints: Vec<Pubkey>,
    ) -> Result<()> {
        crate::pool::set_reserve_mints(ctx, reserve_mints)
    }

    pub fn set_issuer_program(
        ctx: Context<PoolUpdateConfig>,
        issuer_program: Pubkey,
    ) -> Result<()> {
        crate::pool::set_issuer_program(ctx, issuer_program)
    }

    pub fn pool_initialize(
        ctx: Context<InitializePool>,
        args: crate::pool::InitializePoolArgs,
    ) -> Result<()> {
        crate::pool::pool_initialize(ctx, args)
    }

    pub fn buy_tokens(
        ctx: Context<BuyTokens>,
        amount_in: u64,
        min_tokens_out: u64,
    ) -> Result<()> {
        crate::pool::buy_tokens(ctx, amount_in, min_tokens_out)
    }

    pub fn sell_tokens(
        ctx: Context<SellTokens>,
        token_amount: u64,
        min_amount_out: u64,
    ) -> Result<()> {
        crate::pool::sell_tokens(ctx, token_amount, min_amount_out)
    }

    pub fn inject_liquidity(ctx: Context<InjectLiquidity>, amount_in: u64) -> Result<()> {
        crate::pool::inject_liquidity(ctx, amount_in)
    }

    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
        crate::pool::withdraw_fees(ctx, amount)
    }

    pub fn set_buy_paused(ctx: Context<SetBuyPaused>, paused: bool) -> Result<()> {
        crate::pool::set_buy_paused(ctx, paused)
    }

    pub fn propose_fee_authority(
        ctx: Context<ProposeFeeAuthority>,
        new_authority: Pubkey,
    ) -> Result<()> {
        crate::pool::propose_fee_authority(ctx, new_authority)
    }

    pub fn accept_fee_authority(ctx: Context<AcceptFeeAuthority>) -> Result<()> {
        crate::pool::accept_fee_authority(ctx)
    }

    // ============================================================
    // Módulo POOL — Lastro bancário off-chain (PROMPT_MESTRE v6)
    // Aditivo: não altera cunhagem, bloqueio no pool nem a liberação
    // por USDT/USDC. O titular é a constante `pool::holder::AUTHORIZED_HOLDER_HASH`.
    // ============================================================

    pub fn init_bank_reserve_config(
        ctx: Context<InitBankReserveConfig>,
        args: crate::pool::BankReserveConfigArgs,
    ) -> Result<()> {
        crate::pool::init_bank_reserve_config(ctx, args)
    }

    pub fn set_oracle_set(
        ctx: Context<AdminBankConfig>,
        operators: Vec<Pubkey>,
        threshold: u8,
    ) -> Result<()> {
        crate::pool::set_oracle_set(ctx, operators, threshold)
    }

    pub fn set_haircuts(
        ctx: Context<AdminBankConfig>,
        base_bps: u16,
        fx_bps: u16,
        nao_segregada_bps: u16,
    ) -> Result<()> {
        crate::pool::set_haircuts(ctx, base_bps, fx_bps, nao_segregada_bps)
    }

    pub fn set_limits(
        ctx: Context<AdminBankConfig>,
        limit_per_release: u64,
        limit_daily: u64,
    ) -> Result<()> {
        crate::pool::set_limits(ctx, limit_per_release, limit_daily)
    }

    pub fn set_max_staleness(ctx: Context<AdminBankConfig>, secs: i64) -> Result<()> {
        crate::pool::set_max_staleness(ctx, secs)
    }

    pub fn set_breaker(
        ctx: Context<AdminBankConfig>,
        variation_bps: u16,
        divergence_bps: u16,
    ) -> Result<()> {
        crate::pool::set_breaker(ctx, variation_bps, divergence_bps)
    }

    pub fn propose_admin(ctx: Context<AdminBankConfig>, new_admin: Pubkey) -> Result<()> {
        crate::pool::propose_admin(ctx, new_admin)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        crate::pool::accept_admin(ctx)
    }

    pub fn set_bank_paused(ctx: Context<SetBankPaused>, paused: bool) -> Result<()> {
        crate::pool::set_bank_paused(ctx, paused)
    }

    pub fn set_credentials_ref(
        ctx: Context<ManageCredentials>,
        version: u32,
        commitment: [u8; 32],
    ) -> Result<()> {
        crate::pool::set_credentials_ref(ctx, version, commitment)
    }

    pub fn revoke_credentials(ctx: Context<ManageCredentials>) -> Result<()> {
        crate::pool::revoke_credentials(ctx)
    }

    pub fn register_bank_account(
        ctx: Context<RegisterBankAccount>,
        account_fingerprint: [u8; 32],
        currency_mode: crate::pool::CurrencyMode,
        segregation_status: crate::pool::SegregationStatus,
    ) -> Result<()> {
        crate::pool::register_bank_account(ctx, account_fingerprint, currency_mode, segregation_status)
    }

    pub fn pause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
        crate::pool::pause_bank_account(ctx)
    }

    pub fn unpause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
        crate::pool::unpause_bank_account(ctx)
    }

    pub fn submit_attestation(
        ctx: Context<SubmitAttestation>,
        report: crate::pool::BankAttestationReport,
    ) -> Result<()> {
        crate::pool::submit_attestation(ctx, report)
    }

    pub fn refresh_status(ctx: Context<RefreshStatus>) -> Result<()> {
        crate::pool::refresh_status(ctx)
    }

    pub fn release_with_bank_reserve(
        ctx: Context<ReleaseWithBankReserve>,
        amount: u64,
    ) -> Result<()> {
        crate::pool::release_with_bank_reserve(ctx, amount)
    }

    pub fn on_return_to_pool(ctx: Context<OnReturnToPool>, amount: u64) -> Result<()> {
        crate::pool::on_return_to_pool(ctx, amount)
    }

    pub fn get_liquidity_view(
        ctx: Context<GetLiquidityView>,
    ) -> Result<crate::pool::LiquidityView> {
        crate::pool::get_liquidity_view(ctx)
    }

    // ============================================================
    // Módulo VAULT — cofre de cunhagem evolutiva
    // (`initialize_pool` interna renomeada para `vault_initialize_pool`;
    //  struct de contas renomeada para `VaultInitializePool`)
    // ============================================================

    pub fn vault_initialize_pool(
        ctx: Context<VaultInitializePool>,
        params: crate::vault::InitializePoolParams,
    ) -> Result<()> {
        crate::vault::instructions::initialize_pool::vault_initialize_pool(ctx, params)
    }

    pub fn buy(ctx: Context<Buy>, quote_in: u64, min_tokens_out: u64) -> Result<()> {
        crate::vault::instructions::buy::handle_buy(ctx, quote_in, min_tokens_out)
    }

    pub fn sell(ctx: Context<Sell>, tokens_in: u64, min_quote_out: u64) -> Result<()> {
        crate::vault::instructions::sell::handle_sell(ctx, tokens_in, min_quote_out)
    }

    pub fn inject_quote(
        ctx: Context<InjectQuote>,
        amount: u64,
        reference: [u8; 32],
    ) -> Result<()> {
        crate::vault::instructions::inject_quote::handle_inject_quote(ctx, amount, reference)
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        crate::vault::instructions::admin::handle_set_paused(ctx, paused)
    }

    pub fn propose_authority(ctx: Context<AdminOnly>, new_authority: Pubkey) -> Result<()> {
        crate::vault::instructions::admin::handle_propose_authority(ctx, new_authority)
    }

    pub fn accept_authority(ctx: Context<AcceptAuthority>) -> Result<()> {
        crate::vault::instructions::admin::handle_accept_authority(ctx)
    }

    // ============================================================
    // FALLBACK — roteia o `Execute` da interface SPL Transfer Hook.
    // O Token-2022 invoca este programa com o discriminator SPL
    // "spl-transfer-hook-interface:execute" (não-Anchor), que o dispatch
    // Anchor não reconhece e encaminha para cá.
    // ============================================================

    pub fn fallback<'info>(
        program_id: &Pubkey,
        accounts: &'info [AccountInfo<'info>],
        data: &[u8],
    ) -> Result<()> {
        crate::hook::execute_fallback(program_id, accounts, data)
    }
}
