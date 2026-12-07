//! custom_initialize_config / custom_update_config — administracao da PDA de
//! configuracao do modulo custom. Guarda a carteira da Casa da Moeda que SEMPRE
//! recebe 1% de toda taxa de transferencia dos tokens Token-2022.
//!
//! Gate de autorizacao identico ao issuer: so o UPGRADE AUTHORITY do programa
//! pode inicializar (lido da conta ProgramData do BPF Loader Upgradeable).

use crate::custom::errors::CustomError;
use crate::custom::events::CustomConfigInitializedEvent;
use crate::custom::state::CustomConfig;
use crate::custom::CUSTOM_CONFIG_SEED;
use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

/// Le o upgrade authority dos bytes crus de uma conta `ProgramData`.
/// Layout: [0..4] disc=3 | [4..12] slot | [12] tag Option | [13..45] Pubkey.
fn read_upgrade_authority(data: &[u8]) -> Option<Pubkey> {
    if data.len() < 45 {
        return None;
    }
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
pub struct CustomInitializeConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + CustomConfig::INIT_SPACE,
        seeds = [CUSTOM_CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, CustomConfig>,

    /// CHECK: ProgramData deste programa, sob o BPF Loader Upgradeable; dela
    /// extraimos o upgrade authority.
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
    )]
    pub program_data: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn custom_initialize_config(
    ctx: Context<CustomInitializeConfig>,
    casa_wallet: Pubkey,
) -> Result<()> {
    let data = ctx.accounts.program_data.try_borrow_data()?;
    let upgrade_authority = read_upgrade_authority(&data);
    require!(
        upgrade_authority == Some(ctx.accounts.authority.key()),
        CustomError::Unauthorized
    );
    drop(data);
    require_keys_neq!(casa_wallet, Pubkey::default(), CustomError::CasaRecipientMismatch);

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.authority.key();
    config.casa_wallet = casa_wallet;
    config.bump = ctx.bumps.config;

    emit!(CustomConfigInitializedEvent {
        admin: config.admin,
        casa_wallet,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CustomUpdateConfig<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [CUSTOM_CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ CustomError::Unauthorized,
    )]
    pub config: Account<'info, CustomConfig>,
}

pub fn custom_update_config(
    ctx: Context<CustomUpdateConfig>,
    new_casa: Option<Pubkey>,
    new_admin: Option<Pubkey>,
) -> Result<()> {
    let config = &mut ctx.accounts.config;
    if let Some(c) = new_casa {
        require_keys_neq!(c, Pubkey::default(), CustomError::CasaRecipientMismatch);
        config.casa_wallet = c;
    }
    if let Some(a) = new_admin {
        config.admin = a;
    }
    Ok(())
}
