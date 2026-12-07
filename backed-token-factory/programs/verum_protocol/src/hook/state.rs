//! Estado e tipos do modulo `hook`.

use anchor_lang::prelude::*;

use crate::hook::MAX_EXEMPT;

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
    /// Carteiras isentas do anti-baleia (podem exceder max_wallet/max_tx). Max. 3.
    #[max_len(MAX_EXEMPT)]
    pub exempt_wallets: Vec<Pubkey>,
    pub bump: u8,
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
