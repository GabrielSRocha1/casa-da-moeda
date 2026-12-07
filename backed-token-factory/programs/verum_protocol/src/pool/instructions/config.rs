use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

use crate::pool::errors::PoolError;
use crate::pool::state::*;

/// Le o upgrade authority dos bytes crus da conta ProgramData.
/// Layout bincode: [0..4]=disc(3) [4..12]=slot [12]=tag(0/1) [13..45]=pubkey.
fn read_upgrade_authority(data: &[u8]) -> Option<Pubkey> {
    if data.len() < 45 || u32::from_le_bytes([data[0], data[1], data[2], data[3]]) != 3 {
        return None;
    }
    if data[12] == 1 {
        let mut k = [0u8; 32];
        k.copy_from_slice(&data[13..45]);
        Some(Pubkey::new_from_array(k))
    } else {
        None
    }
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, GlobalConfig>,
    /// CHECK: ProgramData deste programa; dela extraimos o upgrade authority.
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
    )]
    pub program_data: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn init_config(
    ctx: Context<InitConfig>,
    issuer_program: Pubkey,
    reserve_mints: Vec<Pubkey>,
) -> Result<()> {
    let data = ctx.accounts.program_data.try_borrow_data()?;
    require!(
        read_upgrade_authority(&data) == Some(ctx.accounts.authority.key()),
        PoolError::Unauthorized
    );
    drop(data);
    require!(
        reserve_mints.len() <= MAX_RESERVE_MINTS,
        PoolError::AllowlistFull
    );

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.authority.key();
    config.issuer_program = issuer_program;
    config.reserve_mints = [Pubkey::default(); MAX_RESERVE_MINTS];
    for (i, m) in reserve_mints.iter().enumerate() {
        config.reserve_mints[i] = *m;
    }
    config.reserve_mint_count = reserve_mints.len() as u8;
    config.bump = ctx.bumps.config;
    Ok(())
}

#[derive(Accounts)]
pub struct PoolUpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ PoolError::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,
}

pub fn set_reserve_mints(ctx: Context<PoolUpdateConfig>, reserve_mints: Vec<Pubkey>) -> Result<()> {
    require!(
        reserve_mints.len() <= MAX_RESERVE_MINTS,
        PoolError::AllowlistFull
    );
    let config = &mut ctx.accounts.config;
    config.reserve_mints = [Pubkey::default(); MAX_RESERVE_MINTS];
    for (i, m) in reserve_mints.iter().enumerate() {
        config.reserve_mints[i] = *m;
    }
    config.reserve_mint_count = reserve_mints.len() as u8;
    Ok(())
}

pub fn set_issuer_program(ctx: Context<PoolUpdateConfig>, issuer_program: Pubkey) -> Result<()> {
    ctx.accounts.config.issuer_program = issuer_program;
    Ok(())
}
