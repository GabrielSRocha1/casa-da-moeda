use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::vault::errors::{math_err, VaultError};
use crate::vault::events::{VaultCasaFeeCollected, VaultMintingCompleted, VaultTokensBought};
use crate::vault::instructions::snapshot;
use crate::vault::math::{current_price, fee_of, quote_buy, CASA_FIXED_BPS};
use crate::vault::state::*;

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,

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

    #[account(mut)]
    pub token_mint: Box<Account<'info, Mint>>,
    pub quote_mint: Box<Account<'info, Mint>>,

    #[account(mut)]
    pub token_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = quote_mint,
        token::authority = buyer,
    )]
    pub buyer_quote_account: Box<Account<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = buyer,
        associated_token::mint = token_mint,
        associated_token::authority = buyer,
        associated_token::token_program = token_program,
    )]
    pub buyer_token_account: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da Casa da Moeda que recebe 1%. Dono validado contra
    /// `pool.casa_recipient` dentro da instrução.
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub casa_quote_account: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da carteira de taxa 1 (obrigatória). Dono validado contra
    /// `pool.fee_recipient_1`.
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub fee_account_1: Box<Account<'info, TokenAccount>>,

    /// Conta de USDC da carteira de taxa 2 (opcional; obrigatória se `fee_bps_2 > 0`).
    #[account(mut, token::mint = quote_mint, token::token_program = token_program)]
    pub fee_account_2: Option<Box<Account<'info, TokenAccount>>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Dinheiro entra, token sai (do estoque pré-cunhado). Taxa total 2%.
pub fn handle_buy(ctx: Context<Buy>, quote_in: u64, min_tokens_out: u64) -> Result<()> {
    require!(!ctx.accounts.pool.paused, VaultError::Paused);

    // As contas de taxa têm de pertencer às carteiras imutáveis do cofre.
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

    let q = quote_buy(&snap, quote_in).map_err(math_err)?;
    require!(q.tokens_out >= min_tokens_out, VaultError::SlippageExceeded);

    // Quebra da taxa de 2% sobre o valor cobrado: 1% Casa + 1% carteiras.
    let casa_fee = fee_of(q.quote_charged, CASA_FIXED_BPS).map_err(math_err)?;
    let fee_1 = fee_of(q.quote_charged, ctx.accounts.pool.fee_bps_1).map_err(math_err)?;
    let fee_2 = fee_of(q.quote_charged, ctx.accounts.pool.fee_bps_2).map_err(math_err)?;

    let token_mint_key = ctx.accounts.token_mint.key();
    let bump = ctx.accounts.pool.bump;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, token_mint_key.as_ref(), &[bump]]];

    // ---- efeitos ----
    {
        let pool = &mut ctx.accounts.pool;
        pool.total_quote_from_buys = pool
            .total_quote_from_buys
            .checked_add(q.quote_charged)
            .ok_or(VaultError::MathOverflow)?;
        pool.total_tokens_bought = pool
            .total_tokens_bought
            .checked_add(q.tokens_out)
            .ok_or(VaultError::MathOverflow)?;
        if q.completes_minting {
            pool.minting_completed = true;
            pool.minting_completed_at = Clock::get()?.unix_timestamp;
        }
    }

    // ---- interações ----
    // 1. USDC do comprador → cofre (valor cheio)
    token::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.buyer_quote_account.to_account_info(),
                mint: ctx.accounts.quote_mint.to_account_info(),
                to: ctx.accounts.quote_vault.to_account_info(),
                authority: ctx.accounts.buyer.to_account_info(),
            },
        ),
        q.quote_charged,
        ctx.accounts.quote_mint.decimals,
    )?;

    // 2. Taxas do cofre → carteiras (Casa 1% + extras 1%). O comprador é o único pagador.
    //    Transfere `amount` do quote_vault (assinado pelo PDA) para a conta `to`.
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
                    on_buy: true,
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

    // 3. Estoque do cofre → comprador
    if q.from_inventory > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.token_vault.to_account_info(),
                    mint: ctx.accounts.token_mint.to_account_info(),
                    to: ctx.accounts.buyer_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            q.from_inventory,
            ctx.accounts.token_mint.decimals,
        )?;
    }

    ctx.accounts.token_mint.reload()?;
    ctx.accounts.token_vault.reload()?;
    ctx.accounts.quote_vault.reload()?;
    let after = snapshot(
        &ctx.accounts.pool,
        &ctx.accounts.token_mint,
        &ctx.accounts.token_vault,
        &ctx.accounts.quote_vault,
    )?;

    if q.completes_minting {
        emit!(VaultMintingCompleted {
            pool: ctx.accounts.pool.key(),
            token_mint: token_mint_key,
            max_supply: ctx.accounts.pool.max_supply,
            quote_reserve: after.quote_reserve,
            timestamp: ctx.accounts.pool.minting_completed_at,
        });
    }
    emit!(VaultTokensBought {
        pool: ctx.accounts.pool.key(),
        buyer: ctx.accounts.buyer.key(),
        quote_charged: q.quote_charged,
        fee: q.fee,
        tokens_out: q.tokens_out,
        from_inventory: q.from_inventory,
        minted: q.to_mint,
        minted_total: ctx.accounts.pool.minted_total,
        price_after: current_price(&after).map_err(math_err)?,
    });
    Ok(())
}
