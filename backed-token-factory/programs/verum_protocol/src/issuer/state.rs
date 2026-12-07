use anchor_lang::prelude::*;

/// Configuracao global da fabrica (PDA unica, seeds ["btf_config"]).
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Admin que pode atualizar a configuracao (via update_config).
    pub admin: Pubkey,
    /// Programa do Pool registrado; unico autorizado a receber a CPI initialize_pool.
    pub pool_program: Pubkey,
    /// Moedas de lastro permitidas. Convencao: [0] = USDC, [1] = USDT.
    pub quote_mints: [Pubkey; 2],
    /// Bump da PDA de config.
    pub bump: u8,
}

impl Config {
    /// true se `mint` esta na lista de moedas de lastro permitidas.
    pub fn quote_allowed(&self, mint: &Pubkey) -> bool {
        self.quote_mints.iter().any(|m| m == mint)
    }
}
