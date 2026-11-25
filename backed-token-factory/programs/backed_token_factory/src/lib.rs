//! backed_token_factory — Casa da Moeda Master Digital
//!
//! Cria e cunha com seguranca um token SPL Token-2022 de oferta fixa e lastro
//! garantido, trava 100% do supply no cofre do Pool e inicializa o Pool por CPI.
//! O programa NAO faz mais nada.

use anchor_lang::prelude::*;

pub mod compute;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz");

// Seeds das PDAs.
pub const CONFIG_SEED: &[u8] = b"config";
pub const FACTORY_SEED: &[u8] = b"factory";
pub const MINT_AUTHORITY_SEED: &[u8] = b"mint_authority";
pub const POOL_SEED: &[u8] = b"pool";

#[program]
pub mod backed_token_factory {
    use super::*;

    /// Inicializa a configuracao global. So o upgrade authority do programa.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        pool_program: Pubkey,
        quote_mints: [Pubkey; 2],
    ) -> Result<()> {
        instructions::config::initialize_config(ctx, pool_program, quote_mints)
    }

    /// Atualiza a configuracao. So o admin.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        pool_program: Option<Pubkey>,
        quote_mints: Option<[Pubkey; 2]>,
        new_admin: Option<Pubkey>,
    ) -> Result<()> {
        instructions::config::update_config(ctx, pool_program, quote_mints, new_admin)
    }

    /// Cria, cunha, trava e inicializa o Pool — tudo atomico.
    pub fn create_backed_token(
        ctx: Context<CreateBackedToken>,
        args: CreateBackedTokenArgs,
    ) -> Result<()> {
        instructions::create_backed_token::create_backed_token(ctx, args)
    }
}
