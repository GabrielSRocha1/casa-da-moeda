//! initialize_backing — registra o LASTRO do token customizavel.
//!
//! Guarda, on-chain, o preco inicial (em unidades-base da moeda de cotacao por
//! token inteiro) e transfere o APORTE do criador para um cofre de reserva (ATA
//! de uma PDA do programa). Independente do create_custom_token: cada token pode
//! opcionalmente ser lastreado uma unica vez.
//!
//! Isto NAO e um pool (sem compra/venda/resgate on-chain): e um registro de
//! lastro + reserva travada que a plataforma pode conferir contra a oferta.

use crate::custom::errors::CustomError;
use crate::custom::events::CustomBackingInitializedEvent;
use crate::custom::state::{TokenBacking, TokenInfo};
use crate::custom::{BACKING_SEED, INFO_SEED};

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

#[derive(Accounts)]
pub struct InitializeBacking<'info> {
    /// Criador do token e dono do aporte (USDC).
    #[account(mut)]
    pub creator: Signer<'info>,

    /// CHECK: o mint do token customizavel; validado contra token_info via seeds.
    pub mint: UncheckedAccount<'info>,

    /// Registro do token: garante que quem lastreia e o criador.
    #[account(
        seeds = [INFO_SEED, mint.key().as_ref()],
        bump = token_info.bump,
        has_one = creator @ CustomError::Unauthorized,
        constraint = token_info.mint == mint.key() @ CustomError::BackingMintMismatch,
    )]
    pub token_info: Account<'info, TokenInfo>,

    /// Mint da moeda de cotacao/lastro (ex.: USDC).
    pub quote_mint: InterfaceAccount<'info, Mint>,

    /// Registro do lastro (criado aqui, uma unica vez por mint).
    #[account(
        init,
        payer = creator,
        space = 8 + TokenBacking::INIT_SPACE,
        seeds = [BACKING_SEED, mint.key().as_ref()],
        bump,
    )]
    pub backing: Account<'info, TokenBacking>,

    /// Conta de origem do aporte (saldo em USDC do criador).
    #[account(
        mut,
        constraint = creator_quote_account.mint == quote_mint.key() @ CustomError::BackingMintMismatch,
        constraint = creator_quote_account.owner == creator.key() @ CustomError::Unauthorized,
    )]
    pub creator_quote_account: InterfaceAccount<'info, TokenAccount>,

    /// Cofre de reserva: ATA(backing, quote_mint), criado nesta instrucao.
    #[account(
        init,
        payer = creator,
        associated_token::mint = quote_mint,
        associated_token::authority = backing,
        associated_token::token_program = quote_token_program,
    )]
    pub reserve_vault: InterfaceAccount<'info, TokenAccount>,

    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_backing(
    ctx: Context<InitializeBacking>,
    initial_price: u64,
    deposit_amount: u64,
) -> Result<()> {
    require!(initial_price > 0, CustomError::ZeroPrice);
    require!(deposit_amount > 0, CustomError::ZeroDeposit);

    // Transfere o aporte do criador para o cofre de reserva.
    transfer_checked(
        CpiContext::new(
            ctx.accounts.quote_token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.creator_quote_account.to_account_info(),
                mint: ctx.accounts.quote_mint.to_account_info(),
                to: ctx.accounts.reserve_vault.to_account_info(),
                authority: ctx.accounts.creator.to_account_info(),
            },
        ),
        deposit_amount,
        ctx.accounts.quote_mint.decimals,
    )?;

    let b = &mut ctx.accounts.backing;
    b.mint = ctx.accounts.mint.key();
    b.creator = ctx.accounts.creator.key();
    b.quote_mint = ctx.accounts.quote_mint.key();
    b.initial_price = initial_price;
    b.reserve = deposit_amount;
    b.bump = ctx.bumps.backing;

    emit!(CustomBackingInitializedEvent {
        mint: b.mint,
        quote_mint: b.quote_mint,
        initial_price,
        deposit: deposit_amount,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
