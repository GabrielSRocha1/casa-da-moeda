use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::vault::errors::{math_err, VaultError};
use crate::vault::events::{VaultCasaFeeCollected, VaultTokensSold};
use crate::vault::instructions::snapshot;
use crate::vault::math::{current_price, fee_of, quote_sell, CASA_FIXED_BPS};
use crate::vault::state::*;

#[derive(Accounts)]
pub struct Sell<'info> {
    pub seller: Signer<'info>,

    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = quote_mint,
        has_one = token_vault,
        has_one = quote_vault,
    )]
    pub pool: Box<Account<'info, Pool>>,

    pub token_mint: Box<Account<'info, Mint>>,
    pub quote_mint: Box<Account<'info, Mint>>,

    #[account(mut)]
    pub token_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = token_mint,
        token::authority = seller,
    )]
    pub seller_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = quote_mint,
        token::authority = seller,
    )]
    pub seller_quote_account: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da Casa da Moeda que recebe 1% da venda. Dono validado contra
    /// `pool.casa_recipient`.
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub casa_quote_account: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da carteira de taxa 1 (obrigatória). Dono = `pool.fee_recipient_1`.
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub fee_account_1: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da carteira de taxa 2 (opcional; obrigatória se `fee_bps_2 > 0`).
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub fee_account_2: Option<Box<Account<'info, TokenAccount>>>,

    pub token_program: Program<'info, Token>,
}

/// ÚNICA forma de USDC sair do cofre em troca de tokens. Não é afetada por pausa —
/// o detentor sempre consegue sair. Taxa total 2% (1% Casa + 1% carteiras).
pub fn handle_sell(ctx: Context<Sell>, tokens_in: u64, min_quote_out: u64) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.casa_quote_account.owner,
        ctx.accounts.pool.casa_recipient,
        VaultError::InvalidAddress
    );
    require_keys_eq!(
        ctx.accounts.fee_account_1.owner,
        ctx.accounts.pool.fee_recipient_1,
        VaultError::InvalidAddress
    );

    let snap = snapshot(
        &ctx.accounts.pool,
        &ctx.accounts.token_mint,
        &ctx.accounts.token_vault,
        &ctx.accounts.quote_vault,
    )?;

    let q = quote_sell(&snap, tokens_in).map_err(math_err)?;
    require!(q.net_quote >= min_quote_out, VaultError::SlippageExceeded);

    // Quebra da taxa de 2% sobre o bruto: 1% Casa + 1% carteiras.
    let casa_fee = fee_of(q.gross_quote, CASA_FIXED_BPS).map_err(math_err)?;
    let fee_1 = fee_of(q.gross_quote, ctx.accounts.pool.fee_bps_1).map_err(math_err)?;
    let fee_2 = fee_of(q.gross_quote, ctx.accounts.pool.fee_bps_2).map_err(math_err)?;

    let token_mint_key = ctx.accounts.token_mint.key();
    let bump = ctx.accounts.pool.bump;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, token_mint_key.as_ref(), &[bump]]];

    {
        let pool = &mut ctx.accounts.pool;
        pool.total_quote_paid_on_sells = pool
            .total_quote_paid_on_sells
            .checked_add(q.net_quote)
            .ok_or(VaultError::MathOverflow)?;
        pool.total_tokens_sold = pool
            .total_tokens_sold
            .checked_add(tokens_in)
            .ok_or(VaultError::MathOverflow)?;
    }

    // 1. Tokens do vendedor → cofre (primeiro o token entra)
    token::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.seller_token_account.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.token_vault.to_account_info(),
                authority: ctx.accounts.seller.to_account_info(),
            },
        ),
        tokens_in,
        ctx.accounts.token_mint.decimals,
    )?;

    // 2. USDC do cofre → vendedor (líquido)
    token::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.quote_vault.to_account_info(),
                mint: ctx.accounts.quote_mint.to_account_info(),
                to: ctx.accounts.seller_quote_account.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer_seeds,
        ),
        q.net_quote,
        ctx.accounts.quote_mint.decimals,
    )?;

    // 3. Taxas do cofre → carteiras (Casa 1% + extras 1%). O vendedor é o único pagador.
    macro_rules! pay_fee {
        ($to:expr, $amount:expr) => {{
            let amount: u64 = $amount;
            if amount > 0 {
                token::transfer_checked(
                    CpiContext::new_with_signer(
                        ctx.accounts.token_program.to_account_info(),
                        TransferChecked {
                            from: ctx.accounts.quote_vault.to_account_info(),
                            mint: ctx.accounts.quote_mint.to_account_info(),
                            to: $to.to_account_info(),
                            authority: ctx.accounts.pool.to_account_info(),
                        },
                        signer_seeds,
                    ),
                    amount,
                    ctx.accounts.quote_mint.decimals,
                )?;
                emit!(VaultCasaFeeCollected {
                    pool: ctx.accounts.pool.key(),
                    amount,
                    to: $to.key(),
                    on_buy: false,
                });
            }
        }};
    }

    pay_fee!(ctx.accounts.casa_quote_account, casa_fee);
    pay_fee!(ctx.accounts.fee_account_1, fee_1);
    if fee_2 > 0 {
        let acc2 = ctx
            .accounts
            .fee_account_2
            .as_ref()
            .ok_or(VaultError::MissingFeeAccount)?;
        require_keys_eq!(acc2.owner, ctx.accounts.pool.fee_recipient_2, VaultError::InvalidAddress);
        pay_fee!(acc2, fee_2);
    }

    ctx.accounts.token_vault.reload()?;
    ctx.accounts.quote_vault.reload()?;
    let after = snapshot(
        &ctx.accounts.pool,
        &ctx.accounts.token_mint,
        &ctx.accounts.token_vault,
        &ctx.accounts.quote_vault,
    )?;

    emit!(VaultTokensSold {
        pool: ctx.accounts.pool.key(),
        seller: ctx.accounts.seller.key(),
        tokens_in,
        gross_quote: q.gross_quote,
        fee: q.fee,
        net_quote: q.net_quote,
        price_after: current_price(&after).map_err(math_err)?,
    });
    Ok(())
}
