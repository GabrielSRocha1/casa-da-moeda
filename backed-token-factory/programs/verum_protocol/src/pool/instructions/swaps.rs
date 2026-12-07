use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::pool::errors::{merr, PoolError};
use crate::pool::events::{PoolLiquidityInjected, PoolTokensBought, PoolTokensSold};
use crate::pool::math::{amount_out, current_price_scaled, fee, tokens_out, tokens_out_bootstrap};
use crate::pool::state::*;

fn price_of(pool: &PoolState) -> Result<u128> {
    current_price_scaled(
        pool.reserve_balance,
        pool.circulating_supply,
        pool.token_decimals,
        pool.initial_price,
    )
    .map_err(merr)
}

// ============================= BUY =============================
#[derive(Accounts)]
pub struct BuyTokens<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = reserve_mint,
        has_one = locked_token_vault,
        has_one = reserve_vault,
        has_one = fee_vault,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub locked_token_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = buyer,
        associated_token::mint = token_mint,
        associated_token::authority = buyer,
        associated_token::token_program = token_program,
    )]
    pub buyer_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = reserve_mint,
        token::authority = buyer,
        token::token_program = reserve_token_program,
    )]
    pub buyer_reserve_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn buy_tokens(ctx: Context<BuyTokens>, amount_in: u64, min_tokens_out: u64) -> Result<()> {
    require!(!ctx.accounts.pool.buy_paused, PoolError::BuyPaused);
    require!(amount_in > 0, PoolError::ZeroAmount);
    let pool = &ctx.accounts.pool;

    let fee_amt = fee(amount_in, pool.fee_bps).map_err(merr)?;
    let net = amount_in
        .checked_sub(fee_amt)
        .ok_or(PoolError::MathOverflow)?;

    let tokens = if pool.circulating_supply == 0 {
        tokens_out_bootstrap(net, pool.token_decimals, pool.initial_price)
    } else {
        tokens_out(net, pool.circulating_supply, pool.reserve_balance)
    }
    .map_err(merr)?;
    require!(tokens > 0, PoolError::ZeroOutput);

    let inventory = pool
        .total_supply
        .checked_sub(pool.circulating_supply)
        .ok_or(PoolError::MathOverflow)?;
    require!(tokens <= inventory, PoolError::InsufficientInventory);
    require!(tokens >= min_tokens_out, PoolError::SlippageExceeded);

    let reserve_dec = ctx.accounts.reserve_mint.decimals;
    let token_dec = pool.token_decimals;

    // lastro liquido -> reserve_vault; taxa -> fee_vault (separado)
    transfer_checked(
        CpiContext::new(
            ctx.accounts.reserve_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.buyer_reserve_account.to_account_info(),
                mint: ctx.accounts.reserve_mint.to_account_info(),
                to: ctx.accounts.reserve_vault.to_account_info(),
                authority: ctx.accounts.buyer.to_account_info(),
            },
        ),
        net,
        reserve_dec,
    )?;
    if fee_amt > 0 {
        transfer_checked(
            CpiContext::new(
                ctx.accounts.reserve_token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.buyer_reserve_account.to_account_info(),
                    mint: ctx.accounts.reserve_mint.to_account_info(),
                    to: ctx.accounts.fee_vault.to_account_info(),
                    authority: ctx.accounts.buyer.to_account_info(),
                },
            ),
            fee_amt,
            reserve_dec,
        )?;
    }

    // tokens do cofre -> comprador (assinado pela PDA do pool)
    let tmk = pool.token_mint;
    let rmk = pool.reserve_mint;
    let bump = pool.bump;
    let signer: &[&[&[u8]]] = &[&[POOL_SEED, tmk.as_ref(), rmk.as_ref(), &[bump]]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.locked_token_vault.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.buyer_token_account.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer,
        ),
        tokens,
        token_dec,
    )?;

    let pool = &mut ctx.accounts.pool;
    pool.reserve_balance = pool
        .reserve_balance
        .checked_add(net)
        .ok_or(PoolError::MathOverflow)?;
    pool.fee_balance = pool
        .fee_balance
        .checked_add(fee_amt)
        .ok_or(PoolError::MathOverflow)?;
    pool.circulating_supply = pool
        .circulating_supply
        .checked_add(tokens)
        .ok_or(PoolError::MathOverflow)?;

    let price_after = price_of(&ctx.accounts.pool)?;
    emit!(PoolTokensBought {
        pool: ctx.accounts.pool.key(),
        user: ctx.accounts.buyer.key(),
        amount_in,
        fee: fee_amt,
        tokens_out: tokens,
        reserve_balance: ctx.accounts.pool.reserve_balance,
        circulating_supply: ctx.accounts.pool.circulating_supply,
        price_after,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// ============================= SELL =============================
#[derive(Accounts)]
pub struct SellTokens<'info> {
    #[account(mut)]
    pub seller: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = reserve_mint,
        has_one = locked_token_vault,
        has_one = reserve_vault,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub locked_token_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = token_mint,
        token::authority = seller,
        token::token_program = token_program,
    )]
    pub seller_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = seller,
        associated_token::mint = reserve_mint,
        associated_token::authority = seller,
        associated_token::token_program = reserve_token_program,
    )]
    pub seller_reserve_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// A venda NUNCA e pausavel (I2): nao ha checagem de pausa aqui.
pub fn sell_tokens(ctx: Context<SellTokens>, token_amount: u64, min_amount_out: u64) -> Result<()> {
    require!(token_amount > 0, PoolError::ZeroAmount);
    let pool = &ctx.accounts.pool;
    require!(pool.circulating_supply > 0, PoolError::ZeroOutput);
    require!(
        token_amount <= pool.circulating_supply,
        PoolError::InsufficientReserve
    );

    let amount =
        amount_out(token_amount, pool.reserve_balance, pool.circulating_supply).map_err(merr)?;
    require!(amount > 0, PoolError::ZeroOutput);
    require!(
        amount <= pool.reserve_balance,
        PoolError::InsufficientReserve
    );
    require!(amount >= min_amount_out, PoolError::SlippageExceeded);

    let reserve_dec = ctx.accounts.reserve_mint.decimals;
    let token_dec = pool.token_decimals;

    // tokens do vendedor -> cofre travado
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.seller_token_account.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.locked_token_vault.to_account_info(),
                authority: ctx.accounts.seller.to_account_info(),
            },
        ),
        token_amount,
        token_dec,
    )?;

    // lastro -> vendedor (UNICA saida do reserve_vault; assinado pela PDA do pool)
    let tmk = pool.token_mint;
    let rmk = pool.reserve_mint;
    let bump = pool.bump;
    let signer: &[&[&[u8]]] = &[&[POOL_SEED, tmk.as_ref(), rmk.as_ref(), &[bump]]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.reserve_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.reserve_vault.to_account_info(),
                mint: ctx.accounts.reserve_mint.to_account_info(),
                to: ctx.accounts.seller_reserve_account.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer,
        ),
        amount,
        reserve_dec,
    )?;

    let pool = &mut ctx.accounts.pool;
    pool.reserve_balance = pool
        .reserve_balance
        .checked_sub(amount)
        .ok_or(PoolError::MathOverflow)?;
    pool.circulating_supply = pool
        .circulating_supply
        .checked_sub(token_amount)
        .ok_or(PoolError::MathOverflow)?;

    let price_after = price_of(&ctx.accounts.pool)?;
    emit!(PoolTokensSold {
        pool: ctx.accounts.pool.key(),
        user: ctx.accounts.seller.key(),
        tokens_in: token_amount,
        amount_out: amount,
        reserve_balance: ctx.accounts.pool.reserve_balance,
        circulating_supply: ctx.accounts.pool.circulating_supply,
        price_after,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// ============================= INJECT =============================
#[derive(Accounts)]
pub struct InjectLiquidity<'info> {
    #[account(mut)]
    pub depositor: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = reserve_mint,
        has_one = reserve_vault,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = reserve_mint,
        token::authority = depositor,
        token::token_program = reserve_token_program,
    )]
    pub depositor_reserve_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
}

pub fn inject_liquidity(ctx: Context<InjectLiquidity>, amount_in: u64) -> Result<()> {
    require!(!ctx.accounts.pool.buy_paused, PoolError::BuyPaused);
    require!(amount_in > 0, PoolError::ZeroAmount);
    // Sem circulante, a injecao ficaria orfa (ninguem pode resgatar) -> reverte.
    require!(
        ctx.accounts.pool.circulating_supply > 0,
        PoolError::NoCirculatingSupply
    );

    transfer_checked(
        CpiContext::new(
            ctx.accounts.reserve_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.depositor_reserve_account.to_account_info(),
                mint: ctx.accounts.reserve_mint.to_account_info(),
                to: ctx.accounts.reserve_vault.to_account_info(),
                authority: ctx.accounts.depositor.to_account_info(),
            },
        ),
        amount_in,
        ctx.accounts.reserve_mint.decimals,
    )?;

    let pool = &mut ctx.accounts.pool;
    pool.reserve_balance = pool
        .reserve_balance
        .checked_add(amount_in)
        .ok_or(PoolError::MathOverflow)?;

    let price_after = price_of(&ctx.accounts.pool)?;
    emit!(PoolLiquidityInjected {
        pool: ctx.accounts.pool.key(),
        user: ctx.accounts.depositor.key(),
        amount_in,
        reserve_balance: ctx.accounts.pool.reserve_balance,
        circulating_supply: ctx.accounts.pool.circulating_supply,
        price_after,
        slot: Clock::get()?.slot,
    });
    Ok(())
}
