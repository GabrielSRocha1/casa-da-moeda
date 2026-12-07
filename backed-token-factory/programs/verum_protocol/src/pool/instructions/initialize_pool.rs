use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::pool::errors::PoolError;
use crate::pool::events::PoolInitialized;
use crate::pool::instructions::validate_token_extensions;
use crate::pool::math::{current_price_scaled, MAX_FEE_BPS, MAX_TOKEN_DECIMALS};
use crate::pool::state::*;

pub const FACTORY_SEED: &[u8] = b"factory";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct InitializePoolArgs {
    pub initial_deposit: u64,
    pub initial_price: u64,
    pub tokens_released: u64,
    pub total_supply: u64,
    pub fee_bps: u16,
}

#[derive(Accounts)]
pub struct InitializePool<'info> {
    /// Autorizador: PDA ["factory"] do programa emissor (via CPI) ou, sob a
    /// feature `devnet`, o admin da config. Validado no handler.
    pub issuer_authority: Signer<'info>,

    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, GlobalConfig>,

    /// Paga o aluguel e fornece o deposito inicial de lastro.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = 8 + PoolState::INIT_SPACE,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump
    )]
    pub pool: Box<Account<'info, PoolState>>,

    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(constraint = config.reserve_allowed(&reserve_mint.key()) @ PoolError::ReserveMintNotAllowed)]
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,

    /// Cofre travado (estoque): ATA(token_mint, pool), ja contendo 100% do supply.
    #[account(
        mut,
        token::mint = token_mint,
        token::authority = pool,
        token::token_program = token_program,
    )]
    pub locked_token_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init,
        payer = payer,
        seeds = [RESERVE_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = reserve_mint,
        token::authority = pool,
        token::token_program = reserve_token_program,
    )]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init,
        payer = payer,
        seeds = [FEE_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = reserve_mint,
        token::authority = pool,
        token::token_program = reserve_token_program,
    )]
    pub fee_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = reserve_mint,
        token::authority = payer,
        token::token_program = reserve_token_program,
    )]
    pub payer_reserve_account: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Recebe os `tokens_released` iniciais (pode vender de volta — resgate 1:1
    /// proporcional, nao e rug-pull).
    #[account(
        mut,
        token::mint = token_mint,
        token::token_program = token_program,
    )]
    pub initial_recipient_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// NOTA: esta fn era `initialize_pool` no crate original; renomeada para
/// `pool_initialize` ao fundir no `verum_protocol` para evitar colisao com o
/// `initialize_pool` do cofre de cunhagem. Conteudo identico ao original.
pub fn pool_initialize(ctx: Context<InitializePool>, args: InitializePoolArgs) -> Result<()> {
    // --- autorizacao do emissor ---
    let expected_issuer =
        Pubkey::find_program_address(&[FACTORY_SEED], &ctx.accounts.config.issuer_program).0;
    #[allow(unused_mut)]
    let mut authorized = ctx.accounts.issuer_authority.key() == expected_issuer;
    #[cfg(feature = "devnet")]
    {
        authorized = authorized || ctx.accounts.issuer_authority.key() == ctx.accounts.config.admin;
    }
    require!(authorized, PoolError::InvalidIssuer);

    // --- validacoes de argumentos ---
    require!(args.fee_bps <= MAX_FEE_BPS, PoolError::InvalidFeeBps);
    require!(args.initial_price > 0, PoolError::InvalidPrice);
    require!(args.initial_deposit > 0, PoolError::InvalidDeposit);
    require!(args.total_supply > 0, PoolError::SupplyMismatch);
    require!(
        args.tokens_released > 0 && args.tokens_released <= args.total_supply,
        PoolError::InvalidReleased
    );
    let token_dec = ctx.accounts.token_mint.decimals;
    require!(token_dec <= MAX_TOKEN_DECIMALS, PoolError::InvalidDecimals);
    require_keys_neq!(
        ctx.accounts.token_mint.key(),
        ctx.accounts.reserve_mint.key(),
        PoolError::SameMint
    );

    // --- validacao do token: authorities queimadas, supply 100% no cofre ---
    require!(
        ctx.accounts.token_mint.mint_authority.is_none(),
        PoolError::MintAuthorityNotBurned
    );
    require!(
        ctx.accounts.token_mint.freeze_authority.is_none(),
        PoolError::FreezeAuthorityPresent
    );
    require!(
        ctx.accounts.token_mint.supply == args.total_supply,
        PoolError::SupplyMismatch
    );
    require!(
        ctx.accounts.locked_token_vault.amount == args.total_supply,
        PoolError::SupplyMismatch
    );
    validate_token_extensions(&ctx.accounts.token_mint.to_account_info())?;

    // --- transfere o deposito inicial de lastro para o reserve_vault ---
    transfer_checked(
        CpiContext::new(
            ctx.accounts.reserve_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.payer_reserve_account.to_account_info(),
                mint: ctx.accounts.reserve_mint.to_account_info(),
                to: ctx.accounts.reserve_vault.to_account_info(),
                authority: ctx.accounts.payer.to_account_info(),
            },
        ),
        args.initial_deposit,
        ctx.accounts.reserve_mint.decimals,
    )?;

    // --- libera os tokens iniciais ao destinatario (assinado pela PDA do pool) ---
    let token_mint_key = ctx.accounts.token_mint.key();
    let reserve_mint_key = ctx.accounts.reserve_mint.key();
    let bump = ctx.bumps.pool;
    let signer: &[&[&[u8]]] = &[&[
        POOL_SEED,
        token_mint_key.as_ref(),
        reserve_mint_key.as_ref(),
        &[bump],
    ]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.locked_token_vault.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx
                    .accounts
                    .initial_recipient_token_account
                    .to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer,
        ),
        args.tokens_released,
        token_dec,
    )?;

    // --- grava o estado ---
    let admin = ctx.accounts.config.admin;
    let pool = &mut ctx.accounts.pool;
    pool.token_mint = token_mint_key;
    pool.reserve_mint = reserve_mint_key;
    pool.locked_token_vault = ctx.accounts.locked_token_vault.key();
    pool.reserve_vault = ctx.accounts.reserve_vault.key();
    pool.fee_vault = ctx.accounts.fee_vault.key();
    pool.token_decimals = token_dec;
    pool.reserve_decimals = ctx.accounts.reserve_mint.decimals;
    pool.total_supply = args.total_supply;
    pool.circulating_supply = args.tokens_released;
    pool.reserve_balance = args.initial_deposit;
    pool.fee_balance = 0;
    pool.initial_price = args.initial_price;
    pool.fee_bps = args.fee_bps;
    pool.buy_paused = false;
    pool.pause_authority = admin;
    pool.fee_authority = admin;
    pool.pending_fee_authority = Pubkey::default();
    pool.bump = bump;
    pool.reserve_vault_bump = ctx.bumps.reserve_vault;
    pool.fee_vault_bump = ctx.bumps.fee_vault;

    let price_after = current_price_scaled(
        pool.reserve_balance,
        pool.circulating_supply,
        token_dec,
        pool.initial_price,
    )
    .map_err(crate::pool::errors::merr)?;

    emit!(PoolInitialized {
        pool: pool.key(),
        token_mint: pool.token_mint,
        reserve_mint: pool.reserve_mint,
        total_supply: pool.total_supply,
        circulating_supply: pool.circulating_supply,
        reserve_balance: pool.reserve_balance,
        initial_price: pool.initial_price,
        fee_bps: pool.fee_bps,
        price_after,
        user: ctx.accounts.payer.key(),
        slot: Clock::get()?.slot,
    });
    Ok(())
}
