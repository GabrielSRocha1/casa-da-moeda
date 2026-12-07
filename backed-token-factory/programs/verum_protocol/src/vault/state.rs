use anchor_lang::prelude::*;

// SEED RENAME: a antiga `b"pool"` passou a valer `b"mf_pool"` para nao colidir
// com o modulo `pool` do crate unificado. As demais seeds sao mantidas.
pub const POOL_SEED: &[u8] = b"mf_pool";
pub const TOKEN_VAULT_SEED: &[u8] = b"token_vault";
pub const QUOTE_VAULT_SEED: &[u8] = b"quote_vault";
pub const DEPOSIT_SEED: &[u8] = b"deposit";

/// Estado do cofre de um token. PDA: ["mf_pool", token_mint].
///
/// Nao existe nenhum campo, instrucao ou autoridade capaz de retirar USDC do
/// `quote_vault` — a unica saida e `sell`, que exige entrega de tokens.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    /// Administracao: so pode pausar compras/injecoes e transferir a propria funcao.
    pub authority: Pubkey,
    /// Transferencia de administracao em duas etapas (Pubkey::default() = nenhuma).
    pub pending_authority: Pubkey,

    pub token_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub token_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub token_decimals: u8,
    pub quote_decimals: u8,

    /// Teto de emissao, fixado na criacao e imutavel. 100% e pre-cunhado no init.
    pub max_supply: u64,
    /// Total ja cunhado. No modelo de supply fixo = max_supply desde a criacao.
    pub minted_total: u64,
    /// Preco da fase 1: unidades atomicas de quote por 1 token inteiro × 1e9. Imutavel.
    pub initial_price: u64,

    // ---- Taxa do cofre: TOTAL 2% fixo (compra e venda), IMUTAVEL ----
    // 1% da Casa (constante CASA_FIXED_BPS) + 1% rateado entre ate 2 carteiras.
    /// Carteira da Casa da Moeda que recebe o 1% (compra e venda). Imutavel.
    pub casa_recipient: Pubkey,
    /// Carteira de taxa 1 (obrigatoria) e sua fatia em bps do 1% extra.
    pub fee_recipient_1: Pubkey,
    pub fee_bps_1: u16,
    /// Carteira de taxa 2 (opcional: Pubkey::default() = nenhuma) e sua fatia.
    /// Invariante: fee_bps_1 + fee_bps_2 == EXTRA_FEE_BPS (100).
    pub fee_recipient_2: Pubkey,
    pub fee_bps_2: u16,

    pub minting_completed: bool,
    pub minting_completed_at: i64,
    /// Pausa bloqueia compras e injecoes. Vendas NUNCA sao pausaveis.
    pub paused: bool,

    // Contabilidade de auditoria
    pub total_quote_from_buys: u64,
    pub total_quote_injected: u64,
    pub total_quote_paid_on_sells: u64,
    pub total_tokens_bought: u64,
    pub total_tokens_sold: u64,
    pub deposit_count: u64,

    pub bump: u8,
    pub token_vault_bump: u8,
    pub quote_vault_bump: u8,
}

/// Registro individual de cada injecao de capital sem token.
/// PDA: ["deposit", pool, reference] — a mesma referencia nao pode ser usada duas vezes.
#[account]
#[derive(InitSpace)]
pub struct DepositRecord {
    pub pool: Pubkey,
    pub depositor: Pubkey,
    /// Identificador externo (ex.: hash do comprovante Pix/TxID de origem).
    pub reference: [u8; 32],
    pub amount: u64,
    pub index: u64,
    pub slot: u64,
    pub timestamp: i64,
    /// Fase no momento do deposito (false = cunhagem, true = capitalizacao).
    pub during_capitalization: bool,
    pub bump: u8,
}
