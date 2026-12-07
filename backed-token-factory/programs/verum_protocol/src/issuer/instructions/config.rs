//! initialize_config / update_config — administracao da PDA de configuracao.

use crate::issuer::errors::IssuerError;
use crate::issuer::state::Config;
use crate::issuer::CONFIG_SEED;
use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

/// Le o upgrade authority a partir dos bytes crus de uma conta ProgramData do
/// BPF Loader Upgradeable.
///
/// Layout (bincode) do `UpgradeableLoaderState::ProgramData`:
///   [0..4]   u32  discriminante = 3
///   [4..12]  u64  slot
///   [12]     u8   tag do Option (0 = None, 1 = Some)
///   [13..45] Pubkey (valido somente se tag == 1)
fn read_upgrade_authority(data: &[u8]) -> Option<Pubkey> {
    if data.len() < 45 {
        return None;
    }
    // confirma o discriminante de ProgramData (3)
    let disc = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    if disc != 3 {
        return None;
    }
    match data[12] {
        1 => {
            let mut key = [0u8; 32];
            key.copy_from_slice(&data[13..45]);
            Some(Pubkey::new_from_array(key))
        }
        _ => None,
    }
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + Config::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,

    /// CHECK: ProgramData desta fabrica. A PDA e derivada de [program_id] sob o
    /// BPF Loader Upgradeable; dela extraimos o upgrade authority.
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
    )]
    pub program_data: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn initialize_config(
    ctx: Context<InitializeConfig>,
    pool_program: Pubkey,
    quote_mints: [Pubkey; 2],
) -> Result<()> {
    // Apenas o upgrade authority do programa pode inicializar a configuracao.
    let data = ctx.accounts.program_data.try_borrow_data()?;
    let upgrade_authority = read_upgrade_authority(&data);
    require!(
        upgrade_authority == Some(ctx.accounts.authority.key()),
        IssuerError::Unauthorized
    );
    drop(data);

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.authority.key();
    config.pool_program = pool_program;
    config.quote_mints = quote_mints;
    config.bump = ctx.bumps.config;
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ IssuerError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
}

pub fn update_config(
    ctx: Context<UpdateConfig>,
    pool_program: Option<Pubkey>,
    quote_mints: Option<[Pubkey; 2]>,
    new_admin: Option<Pubkey>,
) -> Result<()> {
    let config = &mut ctx.accounts.config;
    if let Some(p) = pool_program {
        config.pool_program = p;
    }
    if let Some(q) = quote_mints {
        config.quote_mints = q;
    }
    if let Some(a) = new_admin {
        config.admin = a;
    }
    Ok(())
}
