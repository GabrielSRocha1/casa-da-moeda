use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"lp_config";
pub const POOL_SEED: &[u8] = b"lp_pool";
pub const RESERVE_VAULT_SEED: &[u8] = b"reserve_vault";
pub const FEE_VAULT_SEED: &[u8] = b"fee_vault";
pub const MAX_RESERVE_MINTS: usize = 8;

/// Configuracao global (PDA ["lp_config"]).
#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    /// Admin (pode atualizar a allowlist; no modo devnet, assina initialize_pool direto).
    pub admin: Pubkey,
    /// Programa emissor autorizado (a "Casa da Moeda" / backed_token_factory).
    /// So a PDA ["factory"] deste programa pode criar pools (fora do modo devnet).
    pub issuer_program: Pubkey,
    /// Lastros permitidos (USDC/USDT...). Preenchidos ate `reserve_mint_count`.
    pub reserve_mints: [Pubkey; MAX_RESERVE_MINTS],
    pub reserve_mint_count: u8,
    pub bump: u8,
}

impl GlobalConfig {
    pub fn reserve_allowed(&self, mint: &Pubkey) -> bool {
        self.reserve_mints
            .iter()
            .take(self.reserve_mint_count as usize)
            .any(|m| m == mint)
    }
}

/// Estado do pool (PDA ["lp_pool", token_mint, reserve_mint]).
///
/// Nenhum campo, instrucao ou autoridade retira lastro do `reserve_vault` exceto
/// `sell_tokens`. A pausa cobre apenas compra/injecao; a venda nunca e pausavel.
#[account]
#[derive(InitSpace)]
pub struct PoolState {
    pub token_mint: Pubkey,
    pub reserve_mint: Pubkey,
    pub locked_token_vault: Pubkey,
    pub reserve_vault: Pubkey,
    pub fee_vault: Pubkey,

    pub token_decimals: u8,
    pub reserve_decimals: u8,

    /// Supply total (imutavel). Invariante I4: locked_token_vault.amount + circulating == total.
    pub total_supply: u64,
    /// Tokens fora do cofre (em poder do publico).
    pub circulating_supply: u64,
    /// Contabilidade interna do lastro (I3: == reserve_vault.amount sem doacoes diretas).
    pub reserve_balance: u64,
    /// Contabilidade interna das taxas acumuladas (== fee_vault.amount).
    pub fee_balance: u64,
    /// Preco inicial: unidades minimas do lastro por 1 token inteiro (imutavel).
    pub initial_price: u64,
    /// Taxa de compra em bps, imutavel (<= 500).
    pub fee_bps: u16,

    /// Pausa de compra/injecao. A venda NUNCA e pausada.
    pub buy_paused: bool,

    pub pause_authority: Pubkey,
    pub fee_authority: Pubkey,
    pub pending_fee_authority: Pubkey,

    pub bump: u8,
    pub reserve_vault_bump: u8,
    pub fee_vault_bump: u8,
}
