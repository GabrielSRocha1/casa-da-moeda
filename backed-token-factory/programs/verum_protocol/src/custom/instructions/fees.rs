//! Coleta e distribuicao das taxas de transferencia (Token-2022).
//!
//! Modelo: a taxa TOTAL = 1% da Casa (fixo) + parcela do usuario (0..9%).
//! Fluxo:
//!   harvest_fees          — leva as taxas retidas das contas de holders para o mint (permissionless).
//!   initialize_fee_config — registra as carteiras do usuario (so o criador).
//!   distribute_fees       — saca do mint para o cofre, corta o 1% da Casa (para a
//!                           carteira da config on-chain) e divide o restante entre
//!                           as carteiras do usuario.

use crate::custom::compute::{bps_of, casa_carve, validate_fee_config, CASA_FIXED_BPS};
use crate::custom::errors::CustomError;
use crate::custom::events::{CustomFeeConfigInitializedEvent, CustomFeesDistributedEvent};
use crate::custom::state::{CustomConfig, FeeRecipient, TokenFeeConfig, TokenInfo};
use crate::custom::{CUSTOM_CONFIG_SEED, FEECFG_SEED, FEE_AUTH_SEED, INFO_SEED};

use anchor_lang::prelude::*;
use anchor_spl::associated_token::{create_idempotent, AssociatedToken, Create};
use anchor_spl::token_2022::spl_token_2022::{
    extension::StateWithExtensions, state::Account as SplAccount,
};
use anchor_spl::token_2022_extensions::transfer_fee::{
    harvest_withheld_tokens_to_mint, withdraw_withheld_tokens_from_mint, HarvestWithheldTokensToMint,
    WithdrawWithheldTokensFromMint,
};
use anchor_spl::token_interface::{transfer_checked, Mint, TokenInterface, TransferChecked};

// ---------------------------------------------------------------- initialize_fee_config
#[derive(Accounts)]
pub struct InitializeFeeConfig<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        seeds = [INFO_SEED, mint.key().as_ref()],
        bump = token_info.bump,
        has_one = creator @ CustomError::Unauthorized,
        has_one = mint @ CustomError::FeeConfigMismatch,
    )]
    pub token_info: Account<'info, TokenInfo>,

    #[account(
        init,
        payer = creator,
        space = 8 + TokenFeeConfig::INIT_SPACE,
        seeds = [FEECFG_SEED, mint.key().as_ref()],
        bump,
    )]
    pub fee_config: Account<'info, TokenFeeConfig>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_fee_config(
    ctx: Context<InitializeFeeConfig>,
    recipients: Vec<FeeRecipient>,
) -> Result<()> {
    let fee_bps = ctx.accounts.token_info.transfer_fee_bps;
    validate_fee_config(fee_bps, &recipients).map_err(Error::from)?;

    let cfg = &mut ctx.accounts.fee_config;
    cfg.mint = ctx.accounts.mint.key();
    cfg.authority = ctx.accounts.creator.key();
    cfg.transfer_fee_bps = fee_bps;
    cfg.recipients = recipients;
    cfg.bump = ctx.bumps.fee_config;

    emit!(CustomFeeConfigInitializedEvent {
        mint: cfg.mint,
        transfer_fee_bps: fee_bps,
    });
    Ok(())
}

// ---------------------------------------------------------------- harvest_fees
#[derive(Accounts)]
pub struct HarvestFees<'info> {
    #[account(mut, mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
    // remaining_accounts: contas de token (holders) com taxa retida, a recolher.
}

pub fn harvest_fees<'info>(ctx: Context<'_, '_, 'info, 'info, HarvestFees<'info>>) -> Result<()> {
    let sources: Vec<AccountInfo<'info>> = ctx.remaining_accounts.to_vec();
    if sources.is_empty() {
        return Ok(());
    }
    harvest_withheld_tokens_to_mint(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            HarvestWithheldTokensToMint {
                token_program_id: ctx.accounts.token_program.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
            },
        ),
        sources,
    )?;
    Ok(())
}

// ---------------------------------------------------------------- distribute_fees
#[derive(Accounts)]
pub struct DistributeFees<'info> {
    /// Qualquer um pode acionar a distribuicao (paga o aluguel das ATAs, se faltarem).
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(mut, mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        seeds = [FEECFG_SEED, mint.key().as_ref()],
        bump = fee_config.bump,
        has_one = mint @ CustomError::FeeConfigMismatch,
    )]
    pub fee_config: Account<'info, TokenFeeConfig>,

    /// Config global do modulo custom — fornece a carteira imutavel da Casa (1%).
    #[account(seeds = [CUSTOM_CONFIG_SEED], bump = custom_config.bump)]
    pub custom_config: Account<'info, CustomConfig>,

    /// CHECK: PDA autoridade de saque das taxas.
    #[account(seeds = [FEE_AUTH_SEED, mint.key().as_ref()], bump)]
    pub fee_auth: UncheckedAccount<'info>,

    /// CHECK: cofre transitorio = ATA(fee_auth, mint). Criada se faltar.
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,

    /// CHECK: carteira da Casa (dona da ATA de recebimento). Validada contra `custom_config.casa_wallet`.
    #[account(address = custom_config.casa_wallet @ CustomError::CasaRecipientMismatch)]
    pub casa_wallet: UncheckedAccount<'info>,

    /// CHECK: ATA(casa_wallet, mint). Criada se faltar; owner/mint validados no handler.
    #[account(mut)]
    pub casa_treasury: UncheckedAccount<'info>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    // remaining_accounts: ATAs das carteiras do usuario, na MESMA ordem de fee_config.recipients.
}

pub fn distribute_fees<'info>(
    ctx: Context<'_, '_, 'info, 'info, DistributeFees<'info>>,
) -> Result<()> {
    let mint_key = ctx.accounts.mint.key();
    let decimals = ctx.accounts.mint.decimals;
    let fee_auth_bump = ctx.bumps.fee_auth;
    let fee_auth_seeds: &[&[u8]] = &[FEE_AUTH_SEED, mint_key.as_ref(), &[fee_auth_bump]];

    // Garante o cofre transitorio (ATA do fee_auth) e a ATA da Casa.
    create_idempotent(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        Create {
            payer: ctx.accounts.caller.to_account_info(),
            associated_token: ctx.accounts.treasury.to_account_info(),
            authority: ctx.accounts.fee_auth.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))?;
    create_idempotent(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        Create {
            payer: ctx.accounts.caller.to_account_info(),
            associated_token: ctx.accounts.casa_treasury.to_account_info(),
            authority: ctx.accounts.casa_wallet.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))?;

    // Saca TODA a taxa retida no mint para o cofre transitorio.
    withdraw_withheld_tokens_from_mint(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            WithdrawWithheldTokensFromMint {
                token_program_id: ctx.accounts.token_program.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                destination: ctx.accounts.treasury.to_account_info(),
                authority: ctx.accounts.fee_auth.to_account_info(),
            },
            &[fee_auth_seeds],
        ),
    )?;

    let collected = read_token_amount(&ctx.accounts.treasury)?;
    if collected == 0 {
        return Err(CustomError::NothingToDistribute.into());
    }

    let total_bps = ctx.accounts.fee_config.transfer_fee_bps;
    require!(total_bps >= CASA_FIXED_BPS, CustomError::MathOverflow);

    // 1) Corte da Casa (1 ponto percentual do transfer).
    let casa_amt = casa_carve(collected, total_bps).map_err(Error::from)?;
    let to_user = collected.checked_sub(casa_amt).ok_or(CustomError::MathOverflow)?;

    if casa_amt > 0 {
        let (owner, dest_mint) = read_token_owner_mint(&ctx.accounts.casa_treasury.to_account_info())?;
        require_keys_eq!(dest_mint, mint_key, CustomError::FeeConfigMismatch);
        require_keys_eq!(owner, ctx.accounts.custom_config.casa_wallet, CustomError::CasaRecipientMismatch);
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.treasury.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.casa_treasury.to_account_info(),
                    authority: ctx.accounts.fee_auth.to_account_info(),
                },
                &[fee_auth_seeds],
            ),
            casa_amt,
            decimals,
        )?;
    }

    // 2) Parcela do usuario → carteiras (remaining_accounts na ordem de recipients).
    let recipients = ctx.accounts.fee_config.recipients.clone();
    require!(
        ctx.remaining_accounts.len() >= recipients.len(),
        CustomError::FeeConfigMismatch
    );
    for (i, r) in recipients.iter().enumerate() {
        let dest = &ctx.remaining_accounts[i];
        let (owner, dest_mint) = read_token_owner_mint(dest)?;
        require_keys_eq!(dest_mint, mint_key, CustomError::FeeConfigMismatch);
        require_keys_eq!(owner, r.wallet, CustomError::FeeConfigMismatch);

        let amt = bps_of(to_user, r.bps).map_err(Error::from)?;
        if amt == 0 {
            continue;
        }
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.treasury.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: dest.clone(),
                    authority: ctx.accounts.fee_auth.to_account_info(),
                },
                &[fee_auth_seeds],
            ),
            amt,
            decimals,
        )?;
    }

    emit!(CustomFeesDistributedEvent {
        mint: mint_key,
        collected,
        to_casa: casa_amt,
        to_recipients: to_user,
    });
    Ok(())
}

/// Le o `amount` de uma conta de token (classica ou Token-2022) a partir dos bytes.
fn read_token_amount(acc: &UncheckedAccount) -> Result<u64> {
    let data = acc.try_borrow_data()?;
    let state = StateWithExtensions::<SplAccount>::unpack(&data).map_err(|_| CustomError::FeeConfigMismatch)?;
    Ok(state.base.amount)
}

/// Le (owner, mint) de uma conta de token.
fn read_token_owner_mint(acc: &AccountInfo) -> Result<(Pubkey, Pubkey)> {
    let data = acc.try_borrow_data()?;
    let state = StateWithExtensions::<SplAccount>::unpack(&data).map_err(|_| CustomError::FeeConfigMismatch)?;
    Ok((state.base.owner, state.base.mint))
}
