//! pool_stub — DUBLE DE TESTE do "Contrato do Criador de Pool".
//!
//! ATENCAO: ESTE CRATE E UM DUBLE DE TESTE. Nao usar em producao.
//! Ele existe para exercer, de ponta a ponta, a CPI `initialize_pool` emitida
//! pela fabrica `backed_token_factory`. Tem a MESMA assinatura de
//! `initialize_pool` que o Pool real deve expor, e documenta — via asserts —
//! exatamente o que o Pool real precisa verificar ao ser criado por CPI.
//!
//! Unico ponto de acoplamento da fabrica: `pool_stub = { path, features=["cpi"] }`.
//! Para ir a producao, troque este crate pelo Pool real (mesma assinatura).

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

declare_id!("4XqzcpByjz6fbrSpebyqeDudabo3F3NRu7Paa3kyDwg2");

/// ID da fabrica autorizada. DEVE ser igual ao declare_id! da backed_token_factory.
/// So a PDA ["factory"] desta fabrica pode criar pools.
pub const FACTORY_PROGRAM_ID: Pubkey = pubkey!("2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz");

pub const FACTORY_SEED: &[u8] = b"factory";
pub const POOL_SEED: &[u8] = b"pool";

#[program]
pub mod pool_stub {
    use super::*;

    /// Mesma assinatura esperada do Pool real. Criado SOMENTE por CPI da fabrica.
    pub fn initialize_pool(
        ctx: Context<InitializePool>,
        initial_deposit: u64,
        initial_price: u64,
        tokens_released: u64,
        total_supply_locked: u64,
    ) -> Result<()> {
        // --- O Pool real DEVE verificar tudo isto ao ser criado por CPI: ---

        // 1) mint authority queimada (None)
        require!(
            ctx.accounts.mint.mint_authority.is_none(),
            PoolStubError::MintAuthorityPresent
        );
        // 2) sem freeze authority
        require!(
            ctx.accounts.mint.freeze_authority.is_none(),
            PoolStubError::FreezeAuthorityPresent
        );
        // 3) supply cunhado == total travado esperado
        require!(
            ctx.accounts.mint.supply == total_supply_locked,
            PoolStubError::SupplyMismatch
        );
        // 4) cofre travado pertence ao Pool e contem 100% do supply
        require!(
            ctx.accounts.locked_token_vault.owner == ctx.accounts.pool.key(),
            PoolStubError::VaultOwnerMismatch
        );
        require!(
            ctx.accounts.locked_token_vault.mint == ctx.accounts.mint.key(),
            PoolStubError::VaultMintMismatch
        );
        require!(
            ctx.accounts.locked_token_vault.amount == total_supply_locked,
            PoolStubError::VaultNotFullyFunded
        );
        // 5) coerencia dos montantes liberados
        require!(
            tokens_released > 0 && tokens_released <= total_supply_locked,
            PoolStubError::InvalidReleased
        );

        // Transfere o lastro do criador para o cofre USDC do Pool.
        transfer_checked(
            CpiContext::new(
                ctx.accounts.quote_token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.creator_quote_ata.to_account_info(),
                    mint: ctx.accounts.quote_mint.to_account_info(),
                    to: ctx.accounts.pool_quote_vault.to_account_info(),
                    authority: ctx.accounts.payer.to_account_info(),
                },
            ),
            initial_deposit,
            ctx.accounts.quote_mint.decimals,
        )?;

        // Persiste o estado do Pool.
        let pool = &mut ctx.accounts.pool;
        pool.mint = ctx.accounts.mint.key();
        pool.quote_mint = ctx.accounts.quote_mint.key();
        pool.locked_token_vault = ctx.accounts.locked_token_vault.key();
        pool.pool_quote_vault = ctx.accounts.pool_quote_vault.key();
        pool.creator = ctx.accounts.payer.key();
        pool.initial_price = initial_price;
        pool.tokens_released = tokens_released;
        pool.total_supply_locked = total_supply_locked;
        pool.initial_deposit = initial_deposit;
        pool.bump = ctx.bumps.pool;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializePool<'info> {
    /// PDA ["factory"] da fabrica autorizada; deve assinar (via CPI) e casar o endereco.
    #[account(
        seeds = [FACTORY_SEED],
        bump,
        seeds::program = FACTORY_PROGRAM_ID,
    )]
    pub factory_authority: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = 8 + PoolState::INIT_SPACE,
        seeds = [POOL_SEED, mint.key().as_ref()],
        bump,
    )]
    pub pool: Account<'info, PoolState>,

    /// Paga o aluguel (pool + cofre de lastro) e aporta o lastro. E o criador.
    #[account(mut)]
    pub payer: Signer<'info>,

    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        token::mint = mint,
        token::authority = pool,
        token::token_program = token_program,
    )]
    pub locked_token_vault: InterfaceAccount<'info, TokenAccount>,

    pub quote_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = payer,
        associated_token::mint = quote_mint,
        associated_token::authority = pool,
        associated_token::token_program = quote_token_program,
    )]
    pub pool_quote_vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = quote_mint,
        token::authority = payer,
        token::token_program = quote_token_program,
    )]
    pub creator_quote_ata: InterfaceAccount<'info, TokenAccount>,

    /// Programa de token do MINT (Token-2022). Mantido por paridade de assinatura.
    pub token_program: Interface<'info, TokenInterface>,
    /// Programa de token do LASTRO (classico ou Token-2022).
    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct PoolState {
    pub mint: Pubkey,
    pub quote_mint: Pubkey,
    pub locked_token_vault: Pubkey,
    pub pool_quote_vault: Pubkey,
    pub creator: Pubkey,
    pub initial_price: u64,
    pub tokens_released: u64,
    pub total_supply_locked: u64,
    pub initial_deposit: u64,
    pub bump: u8,
}

#[error_code]
pub enum PoolStubError {
    #[msg("[pool_stub] mint ainda possui mint authority.")]
    MintAuthorityPresent,
    #[msg("[pool_stub] mint possui freeze authority.")]
    FreezeAuthorityPresent,
    #[msg("[pool_stub] supply diferente do total travado esperado.")]
    SupplyMismatch,
    #[msg("[pool_stub] cofre travado nao pertence ao Pool.")]
    VaultOwnerMismatch,
    #[msg("[pool_stub] cofre travado tem mint diferente.")]
    VaultMintMismatch,
    #[msg("[pool_stub] cofre travado nao recebeu 100% do supply.")]
    VaultNotFullyFunded,
    #[msg("[pool_stub] tokens liberados invalidos.")]
    InvalidReleased,
}
