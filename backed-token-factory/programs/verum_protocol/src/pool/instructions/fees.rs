use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::pool::errors::PoolError;
use crate::pool::events::{PoolBuyPausedChanged, PoolFeesWithdrawn};
use crate::pool::state::*;

// ===================== withdraw_fees =====================
#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    pub fee_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = reserve_mint,
        has_one = fee_vault,
        has_one = fee_authority @ PoolError::Unauthorized,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    /// So o fee_vault e a origem — NUNCA o reserve_vault.
    #[account(mut)]
    pub fee_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = reserve_mint,
        token::token_program = reserve_token_program,
    )]
    pub recipient: Box<InterfaceAccount<'info, TokenAccount>>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
}

pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
    require!(amount > 0, PoolError::ZeroAmount);
    require!(
        amount <= ctx.accounts.pool.fee_balance,
        PoolError::InsufficientReserve
    );

    let tmk = ctx.accounts.pool.token_mint;
    let rmk = ctx.accounts.pool.reserve_mint;
    let bump = ctx.accounts.pool.bump;
    let signer: &[&[&[u8]]] = &[&[POOL_SEED, tmk.as_ref(), rmk.as_ref(), &[bump]]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.reserve_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.fee_vault.to_account_info(),
                mint: ctx.accounts.reserve_mint.to_account_info(),
                to: ctx.accounts.recipient.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer,
        ),
        amount,
        ctx.accounts.reserve_mint.decimals,
    )?;

    let pool = &mut ctx.accounts.pool;
    pool.fee_balance = pool
        .fee_balance
        .checked_sub(amount)
        .ok_or(PoolError::MathOverflow)?;

    emit!(PoolFeesWithdrawn {
        pool: ctx.accounts.pool.key(),
        fee_authority: ctx.accounts.fee_authority.key(),
        amount,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// ===================== set_buy_paused =====================
#[derive(Accounts)]
pub struct SetBuyPaused<'info> {
    pub pause_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
        has_one = pause_authority @ PoolError::Unauthorized,
    )]
    pub pool: Box<Account<'info, PoolState>>,
}

pub fn set_buy_paused(ctx: Context<SetBuyPaused>, paused: bool) -> Result<()> {
    ctx.accounts.pool.buy_paused = paused;
    emit!(PoolBuyPausedChanged {
        pool: ctx.accounts.pool.key(),
        paused,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// ===================== rotacao de fee_authority (2 etapas) =====================
#[derive(Accounts)]
pub struct ProposeFeeAuthority<'info> {
    pub fee_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
        has_one = fee_authority @ PoolError::Unauthorized,
    )]
    pub pool: Box<Account<'info, PoolState>>,
}

pub fn propose_fee_authority(
    ctx: Context<ProposeFeeAuthority>,
    new_authority: Pubkey,
) -> Result<()> {
    ctx.accounts.pool.pending_fee_authority = new_authority;
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptFeeAuthority<'info> {
    pub new_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
    )]
    pub pool: Box<Account<'info, PoolState>>,
}

pub fn accept_fee_authority(ctx: Context<AcceptFeeAuthority>) -> Result<()> {
    let pool = &mut ctx.accounts.pool;
    require!(
        pool.pending_fee_authority == ctx.accounts.new_authority.key()
            && pool.pending_fee_authority != Pubkey::default(),
        PoolError::NotPendingFeeAuthority
    );
    pool.fee_authority = pool.pending_fee_authority;
    pool.pending_fee_authority = Pubkey::default();
    Ok(())
}
