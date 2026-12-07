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

// =====================================================================
// LASTRO BANCARIO OFF-CHAIN (PROMPT_MESTRE v6). Tudo abaixo e ADITIVO:
// contas, seeds e enums NOVOS, separados dos existentes. Nenhum campo de
// `GlobalConfig` ou `PoolState` muda de formato ou posicao.
// =====================================================================

pub const BANK_CONFIG_SEED: &[u8] = b"bank_reserve_config";
pub const BANK_RESERVE_SEED: &[u8] = b"bank_reserve";
pub const ACCOUNT_REGISTRY_SEED: &[u8] = b"account_registry";

/// Quantidade maxima de operadores do oraculo (conjunto M-de-N).
pub const MAX_ORACLE_OPERATORS: usize = 8;

/// Versao do formato do relatorio assinado (`BankAttestationReport`).
pub const ATTESTATION_VERSION: u16 = 1;

/// Janela diaria do limite de liberacao, em segundos (24h).
pub const WINDOW_SECS_DAILY: i64 = 86_400;

/// Modo de moeda da conta (secao 5.4). Definido por governanca no registro;
/// o oraculo nunca o altera.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum CurrencyMode {
    /// Conta em dolar, sem conversao (padrao).
    UsdNativo,
    /// Conta em reais convertida para dolar (exige cambio e haircut extra).
    BrlConvertido,
}

/// Status de segregacao (secao 5.1). Definido por governanca; o contrato apenas
/// registra, nao consegue provar a segregacao operacional/juridica.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum SegregationStatus {
    /// Conta exclusiva e segregada do caixa operacional.
    Segregada,
    /// Nao comprovadamente segregada: haircut maior, limite menor, status publico.
    NaoSegregada,
}

/// Status da reserva bancaria de um contrato (secao 8).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum ReserveStatus {
    /// Registrada, ainda sem atestacao valida.
    Pendente,
    /// Atestacao valida e dentro do prazo: pode liberar.
    Valido,
    /// Relatorio venceu (`max_staleness`/`expires_at`): liberacao travada.
    Vencido,
    /// Relatorio invalido (campos ausentes/ambiguos): liberacao travada.
    Invalido,
    /// Reserva caiu abaixo do ja liberado: novas liberacoes travadas.
    SubLastreado,
}

/// Configuracao global do lastro bancario (PDA ["bank_reserve_config"]).
/// Singleton do programa. **Nao tem campo de titular**: o titular e a constante
/// `AUTHORIZED_HOLDER_HASH` do codigo (secao 3).
#[account]
#[derive(InitSpace)]
pub struct BankReserveConfig {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    /// Quem aciona a liberacao (`RELEASER`). Nunca acumula com `ORACLE_SET`.
    pub releaser: Pubkey,
    /// Quem registra contas (`ACCOUNT_REGISTRAR`).
    pub account_registrar: Pubkey,
    /// Quem gere credenciais do Pluggy (`CREDENTIAL_MANAGER`). Nunca acumula com `ORACLE_SET`.
    pub credential_manager: Pubkey,
    /// Quem pausa (`PAUSER`).
    pub pauser: Pubkey,

    /// Operadores do oraculo (`ORACLE_SET`), preenchidos ate `oracle_count`.
    pub oracle_operators: [Pubkey; MAX_ORACLE_OPERATORS],
    pub oracle_count: u8,
    /// M assinaturas distintas exigidas (2-de-3 minimo em mainnet; 1 so em dev).
    pub oracle_threshold: u8,

    /// 0 = devnet, 1 = mainnet-beta. Entra na assinatura do relatorio.
    pub cluster_id: u8,

    /// Idade maxima aceita do relatorio, em segundos.
    pub max_staleness_secs: i64,
    /// Janela de observacao minima exigida do relatorio (secao 5.3), em segundos.
    pub observation_window_secs: i64,
    /// Carencia apos troca de credencial: a 1a liberacao exige atestacao nova.
    pub credential_cooldown_secs: i64,

    /// Haircut base (bps) aplicado sempre.
    pub haircut_base_bps: u16,
    /// Haircut extra de cambio (bps), somado so no modo BRL_CONVERTIDO.
    pub haircut_fx_bps: u16,
    /// Haircut extra (bps), somado so quando a conta e NAO_SEGREGADA.
    pub haircut_nao_segregada_bps: u16,

    /// Circuit breaker: variacao maxima aceita entre relatorios (bps).
    pub breaker_variation_bps: u16,
    /// Circuit breaker: divergencia maxima entre operadores (bps, uso off-chain).
    pub breaker_divergence_bps: u16,

    /// Limite por liberacao, em unidades base do token.
    pub limit_per_release: u64,
    /// Limite diario (janela 24h), em unidades base do token.
    pub limit_daily: u64,

    /// Versao da credencial Pluggy ativa (monotonica).
    pub credentials_version: u32,
    /// Compromisso criptografico HMAC-SHA256(chave KMS, client_id || versao).
    pub credentials_commitment: [u8; 32],
    /// Credencial revogada: trava a liberacao por banco de TODOS os contratos.
    pub credentials_revoked: bool,
    /// Momento da ultima troca/revogacao de credencial (para a carencia).
    pub last_credential_change_ts: i64,

    /// Pausa global do lastro bancario.
    pub paused: bool,
    pub bump: u8,
}

impl BankReserveConfig {
    pub fn is_oracle(&self, key: &Pubkey) -> bool {
        self.oracle_operators
            .iter()
            .take(self.oracle_count as usize)
            .any(|k| k == key)
    }

    /// Haircut total (bps) para uma conta, somando base + fx + nao-segregada,
    /// com teto de 100% (10000 bps).
    pub fn total_haircut_bps(&self, mode: CurrencyMode, seg: SegregationStatus) -> u64 {
        let mut h = self.haircut_base_bps as u64;
        if mode == CurrencyMode::BrlConvertido {
            h = h.saturating_add(self.haircut_fx_bps as u64);
        }
        if seg == SegregationStatus::NaoSegregada {
            h = h.saturating_add(self.haircut_nao_segregada_bps as u64);
        }
        h.min(crate::pool::math::BPS)
    }
}

/// Conta bancaria exclusiva de um contrato (PDA ["bank_reserve", pool]).
/// Como e criada com `init`, um pool nunca tem duas contas (secao 8).
#[account]
#[derive(InitSpace)]
pub struct BankReserveAccount {
    /// Pool (= contract_id) que esta conta lastreia.
    pub pool: Pubkey,
    /// Impressao digital da conta: nenhum dado bancario em claro on-chain (LGPD).
    pub account_fingerprint: [u8; 32],
    pub currency_mode: CurrencyMode,
    pub segregation_status: SegregationStatus,
    pub status: ReserveStatus,
    /// Pausa por contrato (independente da pausa global).
    pub paused: bool,

    /// Saldo considerado = minimo na janela, em micro-USD (ja validado).
    pub last_recorded_reserve_usd: u64,
    /// Ultimo `sequence` aceito (anti-replay).
    pub last_sequence: u64,
    /// `as_of` do ultimo relatorio aceito.
    pub last_as_of_ts: i64,
    /// Hash da resposta bruta do provedor (trilha de auditoria).
    pub raw_response_hash: [u8; 32],
    /// Versao da credencial com que a ultima atestacao foi gerada.
    pub credentials_version: u32,

    /// Tokens ja liberados COM BASE NO BANCO (separado do contador de pool).
    pub released_by_bank: u64,
    /// Tokens liberados na janela 24h corrente.
    pub released_in_window: u64,
    /// Inicio da janela 24h corrente.
    pub window_start_ts: i64,

    pub bump: u8,
}

/// Registro global por fingerprint (PDA ["account_registry", fingerprint]).
/// `init` falha se o fingerprint ja existir: a mesma conta bancaria nao pode
/// lastrear dois contratos. Ligacao 1:1 nos dois sentidos (secao 8).
#[account]
#[derive(InitSpace)]
pub struct AccountRegistry {
    pub account_fingerprint: [u8; 32],
    pub pool: Pubkey,
    pub bump: u8,
}

/// Visao de liquidez (secao 10, `get_liquidity_view`): pool, banco e total
/// SEPARADOS, todos em unidades minimas do lastro (micro-USD quando USDC/USDT).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct LiquidityView {
    pub liquidez_pool: u64,
    pub reserva_bancaria: u64,
    pub liquidez_total: u64,
}
