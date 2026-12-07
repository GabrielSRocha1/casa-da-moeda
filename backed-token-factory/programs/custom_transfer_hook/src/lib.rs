//! custom_transfer_hook — Transfer Hook do Token-2022 para a Casa da Moeda.
//!
//! Aplica, a CADA transferencia do token customizavel:
//!   - Anti-baleia: limita valor por transacao e saldo maximo por carteira;
//!   - Anti-bot: trava transferencias de terceiros durante a janela pos-lancamento.
//!
//! ANTI LISTA NEGRA: este programa NAO possui mecanismo de bloqueio por endereco
//! (sem blacklist, sem allowlist). Nenhuma carteira pode ser bloqueada, limitada por
//! lista ou ter compras canceladas. Os unicos limites sao de QUANTIDADE/TEMPO
//! (anti-baleia/anti-bot), aplicados igualmente a todos (fora os isentos do anti-baleia).
//!
//! A politica vive na PDA ["policy", mint], gerida pelo criador (authority).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program_error::ProgramError;
use anchor_lang::system_program::{create_account, CreateAccount};
use anchor_spl::token_interface::{Mint, TokenAccount};
use spl_tlv_account_resolution::{account::ExtraAccountMeta, seeds::Seed, state::ExtraAccountMetaList};
use spl_transfer_hook_interface::instruction::{ExecuteInstruction, TransferHookInstruction};

declare_id!("6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN");

pub const POLICY_SEED: &[u8] = b"policy";
pub const META_LIST_SEED: &[u8] = b"extra-account-metas";
/// Carteiras isentas do anti-baleia (podem ultrapassar os limites). Máx. 3.
pub const MAX_EXEMPT: usize = 3;

#[program]
pub mod custom_transfer_hook {
    use super::*;

    /// Cria a politica do token. So pode ser chamada uma vez (init). authority = quem assina.
    pub fn initialize_policy(ctx: Context<InitializePolicy>, args: PolicyArgs) -> Result<()> {
        let p = &mut ctx.accounts.policy;
        p.mint = ctx.accounts.mint.key();
        p.authority = ctx.accounts.authority.key();
        p.anti_whale = args.anti_whale;
        p.max_wallet = args.max_wallet;
        p.max_tx = args.max_tx;
        p.anti_bot = args.anti_bot;
        p.launch_slot = Clock::get()?.slot;
        p.anti_bot_window_slots = args.anti_bot_window_slots;
        p.exempt_wallets = Vec::new();
        p.bump = ctx.bumps.policy;
        Ok(())
    }

    /// Define a lista de carteiras isentas do anti-baleia (substitui a lista). Máx. 32. Só a authority.
    pub fn set_exempt_wallets(ctx: Context<ManagePolicy>, wallets: Vec<Pubkey>) -> Result<()> {
        require!(wallets.len() <= MAX_EXEMPT, HookError::ExemptListFull);
        ctx.accounts.policy.exempt_wallets = wallets;
        Ok(())
    }

    /// Cria a lista de contas extras exigidas pelo Token-2022 no `execute`.
    pub fn initialize_extra_account_meta_list(
        ctx: Context<InitializeExtraAccountMetaList>,
    ) -> Result<()> {
        // Uma unica conta extra: a PDA ["policy", mint]. Seed index 1 = mint no `execute`.
        let account_metas = vec![ExtraAccountMeta::new_with_seeds(
            &[
                Seed::Literal {
                    bytes: POLICY_SEED.to_vec(),
                },
                Seed::AccountKey { index: 1 },
            ],
            false, // is_signer
            false, // is_writable
        )?];

        let account_size = ExtraAccountMetaList::size_of(account_metas.len())? as u64;
        let lamports = Rent::get()?.minimum_balance(account_size as usize);
        let mint_key = ctx.accounts.mint.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            META_LIST_SEED,
            mint_key.as_ref(),
            &[ctx.bumps.extra_account_meta_list],
        ]];

        create_account(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                CreateAccount {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.extra_account_meta_list.to_account_info(),
                },
            )
            .with_signer(signer_seeds),
            lamports,
            account_size,
            ctx.program_id,
        )?;

        ExtraAccountMetaList::init::<ExecuteInstruction>(
            &mut ctx.accounts.extra_account_meta_list.try_borrow_mut_data()?,
            &account_metas,
        )?;
        Ok(())
    }

    /// Atualiza limites/flags da politica. So a authority.
    pub fn update_policy(ctx: Context<ManagePolicy>, args: PolicyArgs) -> Result<()> {
        let p = &mut ctx.accounts.policy;
        p.anti_whale = args.anti_whale;
        p.max_wallet = args.max_wallet;
        p.max_tx = args.max_tx;
        p.anti_bot = args.anti_bot;
        p.anti_bot_window_slots = args.anti_bot_window_slots;
        Ok(())
    }

    /// Handler do Transfer Hook (chamado pelo Token-2022 via `execute`).
    pub fn transfer_hook(ctx: Context<TransferHook>, amount: u64) -> Result<()> {
        let p = &ctx.accounts.policy;
        let src_owner = ctx.accounts.owner.key();
        let dst_owner = ctx.accounts.destination_token.owner;

        // ANTI LISTA NEGRA: nao ha verificacao de bloqueio por endereco (sem blacklist/allowlist).

        // Anti-bot: durante a janela, so o criador (authority) pode transacionar.
        if p.anti_bot {
            let slot = Clock::get()?.slot;
            if slot < p.launch_slot.saturating_add(p.anti_bot_window_slots) {
                require!(
                    src_owner == p.authority || dst_owner == p.authority,
                    HookError::AntiBotActive
                );
            }
        }

        // 3) Anti-baleia. Isentos: o criador (authority) + as carteiras listadas (máx. 32).
        //    SÓ essas carteiras podem ultrapassar os limites.
        if p.anti_whale {
            let src_exempt = src_owner == p.authority || p.exempt_wallets.contains(&src_owner);
            let dst_exempt = dst_owner == p.authority || p.exempt_wallets.contains(&dst_owner);
            if p.max_tx > 0 && !src_exempt {
                require!(amount <= p.max_tx, HookError::MaxTxExceeded);
            }
            if p.max_wallet > 0 && !dst_exempt {
                // No hook, o saldo do destino JA inclui o valor recebido.
                require!(
                    ctx.accounts.destination_token.amount <= p.max_wallet,
                    HookError::MaxWalletExceeded
                );
            }
        }
        Ok(())
    }

    /// Roteia a instrucao `execute` da interface Transfer Hook para `transfer_hook`.
    pub fn fallback<'info>(
        program_id: &Pubkey,
        accounts: &'info [AccountInfo<'info>],
        data: &[u8],
    ) -> Result<()> {
        let instruction = TransferHookInstruction::unpack(data)?;
        match instruction {
            TransferHookInstruction::Execute { amount } => {
                let amount_bytes = amount.to_le_bytes();
                __private::__global::transfer_hook(program_id, accounts, &amount_bytes)
            }
            _ => Err(ProgramError::InvalidInstructionData.into()),
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct PolicyArgs {
    pub anti_whale: bool,
    pub max_wallet: u64,
    pub max_tx: u64,
    pub anti_bot: bool,
    pub anti_bot_window_slots: u64,
}

#[account]
#[derive(InitSpace)]
pub struct TokenPolicy {
    pub mint: Pubkey,
    pub authority: Pubkey,
    pub anti_whale: bool,
    pub max_wallet: u64,
    pub max_tx: u64,
    pub anti_bot: bool,
    pub launch_slot: u64,
    pub anti_bot_window_slots: u64,
    /// Carteiras isentas do anti-baleia (podem exceder max_wallet/max_tx). Máx. 32.
    #[max_len(MAX_EXEMPT)]
    pub exempt_wallets: Vec<Pubkey>,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitializePolicy<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        init,
        payer = authority,
        space = 8 + TokenPolicy::INIT_SPACE,
        seeds = [POLICY_SEED, mint.key().as_ref()],
        bump,
    )]
    pub policy: Account<'info, TokenPolicy>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ManagePolicy<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [POLICY_SEED, mint.key().as_ref()],
        bump = policy.bump,
        has_one = authority @ HookError::Unauthorized,
        has_one = mint @ HookError::PolicyMintMismatch,
    )]
    pub policy: Account<'info, TokenPolicy>,
    pub mint: InterfaceAccount<'info, Mint>,
}

#[derive(Accounts)]
pub struct InitializeExtraAccountMetaList<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: PDA ["extra-account-metas", mint], criada e escrita neste handler.
    #[account(
        mut,
        seeds = [META_LIST_SEED, mint.key().as_ref()],
        bump,
    )]
    pub extra_account_meta_list: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TransferHook<'info> {
    #[account(token::mint = mint, token::authority = owner)]
    pub source_token: InterfaceAccount<'info, TokenAccount>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(token::mint = mint)]
    pub destination_token: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: dono (authority) da conta de origem.
    pub owner: UncheckedAccount<'info>,
    /// CHECK: lista de contas extras (validada pelas seeds).
    #[account(seeds = [META_LIST_SEED, mint.key().as_ref()], bump)]
    pub extra_account_meta_list: UncheckedAccount<'info>,
    #[account(
        seeds = [POLICY_SEED, mint.key().as_ref()],
        bump = policy.bump,
    )]
    pub policy: Account<'info, TokenPolicy>,
}

#[error_code]
pub enum HookError {
    #[msg("Transferencia bloqueada: janela anti-bot ativa.")]
    AntiBotActive,
    #[msg("Valor por transacao acima do limite (anti-baleia).")]
    MaxTxExceeded,
    #[msg("Saldo da carteira destino acima do limite (anti-baleia).")]
    MaxWalletExceeded,
    #[msg("Operacao nao autorizada.")]
    Unauthorized,
    #[msg("Politica nao corresponde ao mint.")]
    PolicyMintMismatch,
    #[msg("Lista de isentos do anti-baleia cheia (max 3).")]
    ExemptListFull,
}
