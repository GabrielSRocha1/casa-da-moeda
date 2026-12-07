//! Lastro bancario off-chain — liberacao de tokens ja cunhados e bloqueados
//! (PROMPT_MESTRE v6). Tudo aqui e ADITIVO: nao altera cunhagem, bloqueio no
//! pool, nem a liberacao por USDT/USDC (`buy_tokens`). Os contadores de pool e
//! de banco sao SEPARADOS e consumidos de forma independente (secao 5.2).
//!
//! A unica saida de lastro do `reserve_vault` continua sendo `sell_tokens`:
//! a liberacao por banco NUNCA toca em `reserve_balance`. Ela so move tokens
//! do `locked_token_vault` para um destino, aumentando `circulating_supply`,
//! porque a liquidez que a autoriza esta FORA da cadeia (conta em dolares).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::sysvar::instructions as ix_sysvar;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::pool::errors::PoolError;
use crate::pool::events::*;
use crate::pool::holder::AUTHORIZED_HOLDER_HASH;
use crate::pool::math::{recognized_reserve_usd, reserve_usd_to_token_units};
use crate::pool::state::*;

/// Relatorio assinado pelos operadores do oraculo (secao 9). A assinatura cobre
/// a serializacao Borsh EXATA desta struct; `program_id` e `cluster` impedem uso
/// em outro programa ou na devnet.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct BankAttestationReport {
    pub version: u16,
    pub program_id: Pubkey,
    pub cluster: u8,
    pub contract_id: Pubkey,
    pub account_fingerprint: [u8; 32],
    pub holder_document_hash: [u8; 32],
    pub credentials_version: u32,
    pub modo_moeda: u8,
    pub available_balance_micro: u64,
    pub min_balance_in_window_micro: u64,
    pub window_secs: u32,
    pub fx_rate_micro: u64,
    pub as_of_timestamp: i64,
    pub sequence: u64,
    pub provider_id: u32,
    pub raw_response_hash: [u8; 32],
    pub segregation_status: u8,
    pub expires_at: i64,
}

// =====================================================================
// init_bank_reserve_config
// =====================================================================
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct BankReserveConfigArgs {
    pub releaser: Pubkey,
    pub account_registrar: Pubkey,
    pub credential_manager: Pubkey,
    pub pauser: Pubkey,
    pub oracle_operators: Vec<Pubkey>,
    pub oracle_threshold: u8,
    pub cluster_id: u8,
    pub max_staleness_secs: i64,
    pub observation_window_secs: i64,
    pub credential_cooldown_secs: i64,
    pub haircut_base_bps: u16,
    pub haircut_fx_bps: u16,
    pub haircut_nao_segregada_bps: u16,
    pub breaker_variation_bps: u16,
    pub breaker_divergence_bps: u16,
    pub limit_per_release: u64,
    pub limit_daily: u64,
}

#[derive(Accounts)]
pub struct InitBankReserveConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// So o admin da config global do pool pode instalar o lastro bancario.
    #[account(seeds = [CONFIG_SEED], bump = global_config.bump, has_one = admin @ PoolError::Unauthorized)]
    pub global_config: Account<'info, GlobalConfig>,
    #[account(
        init,
        payer = admin,
        space = 8 + BankReserveConfig::INIT_SPACE,
        seeds = [BANK_CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, BankReserveConfig>,
    pub system_program: Program<'info, System>,
}

fn validate_oracle_set(operators: &[Pubkey], threshold: u8) -> Result<()> {
    require!(
        !operators.is_empty() && operators.len() <= MAX_ORACLE_OPERATORS,
        PoolError::InvalidBankConfig
    );
    require!(
        threshold as usize >= 1 && threshold as usize <= operators.len(),
        PoolError::InvalidBankConfig
    );
    // operadores distintos
    for (i, a) in operators.iter().enumerate() {
        require!(*a != Pubkey::default(), PoolError::InvalidBankConfig);
        for b in operators.iter().skip(i + 1) {
            require!(a != b, PoolError::InvalidBankConfig);
        }
    }
    Ok(())
}

fn store_oracle_set(config: &mut BankReserveConfig, operators: &[Pubkey], threshold: u8) {
    config.oracle_operators = [Pubkey::default(); MAX_ORACLE_OPERATORS];
    for (i, k) in operators.iter().enumerate() {
        config.oracle_operators[i] = *k;
    }
    config.oracle_count = operators.len() as u8;
    config.oracle_threshold = threshold;
}

pub fn init_bank_reserve_config(
    ctx: Context<InitBankReserveConfig>,
    args: BankReserveConfigArgs,
) -> Result<()> {
    validate_oracle_set(&args.oracle_operators, args.oracle_threshold)?;
    require!(args.cluster_id <= 1, PoolError::InvalidBankConfig);
    require!(
        args.max_staleness_secs > 0
            && args.observation_window_secs > 0
            && args.credential_cooldown_secs >= 0,
        PoolError::InvalidBankConfig
    );
    require!(
        args.limit_per_release > 0 && args.limit_daily >= args.limit_per_release,
        PoolError::InvalidBankConfig
    );

    let admin = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.admin = admin;
    cfg.pending_admin = Pubkey::default();
    cfg.releaser = args.releaser;
    cfg.account_registrar = args.account_registrar;
    cfg.credential_manager = args.credential_manager;
    cfg.pauser = args.pauser;
    store_oracle_set(cfg, &args.oracle_operators, args.oracle_threshold);
    cfg.cluster_id = args.cluster_id;
    cfg.max_staleness_secs = args.max_staleness_secs;
    cfg.observation_window_secs = args.observation_window_secs;
    cfg.credential_cooldown_secs = args.credential_cooldown_secs;
    cfg.haircut_base_bps = args.haircut_base_bps;
    cfg.haircut_fx_bps = args.haircut_fx_bps;
    cfg.haircut_nao_segregada_bps = args.haircut_nao_segregada_bps;
    cfg.breaker_variation_bps = args.breaker_variation_bps;
    cfg.breaker_divergence_bps = args.breaker_divergence_bps;
    cfg.limit_per_release = args.limit_per_release;
    cfg.limit_daily = args.limit_daily;
    cfg.credentials_version = 0;
    cfg.credentials_commitment = [0u8; 32];
    cfg.credentials_revoked = true; // sem credencial ativa ate o 1o set_credentials_ref
    cfg.last_credential_change_ts = Clock::get()?.unix_timestamp;
    cfg.paused = false;
    cfg.bump = ctx.bumps.config;

    emit!(BankReserveConfigInitialized {
        admin,
        oracle_count: cfg.oracle_count,
        oracle_threshold: cfg.oracle_threshold,
        cluster_id: cfg.cluster_id,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// Governanca: setters do admin + rotacao de admin em 2 etapas
// =====================================================================
#[derive(Accounts)]
pub struct AdminBankConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [BANK_CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ PoolError::Unauthorized,
    )]
    pub config: Account<'info, BankReserveConfig>,
}

fn log_change(cfg_key: Pubkey, param: &str, by: Pubkey) -> Result<()> {
    let _ = cfg_key;
    emit!(BankReserveConfigChanged {
        param: param.to_string(),
        by,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

pub fn set_oracle_set(
    ctx: Context<AdminBankConfig>,
    operators: Vec<Pubkey>,
    threshold: u8,
) -> Result<()> {
    validate_oracle_set(&operators, threshold)?;
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    store_oracle_set(cfg, &operators, threshold);
    log_change(cfg.key(), "oracle_set", by)
}

pub fn set_haircuts(
    ctx: Context<AdminBankConfig>,
    base_bps: u16,
    fx_bps: u16,
    nao_segregada_bps: u16,
) -> Result<()> {
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.haircut_base_bps = base_bps;
    cfg.haircut_fx_bps = fx_bps;
    cfg.haircut_nao_segregada_bps = nao_segregada_bps;
    log_change(cfg.key(), "haircuts", by)
}

pub fn set_limits(
    ctx: Context<AdminBankConfig>,
    limit_per_release: u64,
    limit_daily: u64,
) -> Result<()> {
    require!(
        limit_per_release > 0 && limit_daily >= limit_per_release,
        PoolError::InvalidBankConfig
    );
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.limit_per_release = limit_per_release;
    cfg.limit_daily = limit_daily;
    log_change(cfg.key(), "limits", by)
}

pub fn set_max_staleness(ctx: Context<AdminBankConfig>, secs: i64) -> Result<()> {
    require!(secs > 0, PoolError::InvalidBankConfig);
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.max_staleness_secs = secs;
    log_change(cfg.key(), "max_staleness", by)
}

pub fn set_breaker(
    ctx: Context<AdminBankConfig>,
    variation_bps: u16,
    divergence_bps: u16,
) -> Result<()> {
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.breaker_variation_bps = variation_bps;
    cfg.breaker_divergence_bps = divergence_bps;
    log_change(cfg.key(), "breaker", by)
}

pub fn propose_admin(ctx: Context<AdminBankConfig>, new_admin: Pubkey) -> Result<()> {
    let by = ctx.accounts.admin.key();
    let cfg = &mut ctx.accounts.config;
    cfg.pending_admin = new_admin;
    log_change(cfg.key(), "propose_admin", by)
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
}

pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let cfg = &mut ctx.accounts.config;
    require!(
        cfg.pending_admin == ctx.accounts.new_admin.key()
            && cfg.pending_admin != Pubkey::default(),
        PoolError::Unauthorized
    );
    cfg.admin = cfg.pending_admin;
    cfg.pending_admin = Pubkey::default();
    log_change(cfg.key(), "accept_admin", cfg.admin)
}

// =====================================================================
// Pausa global (PAUSER ou ADMIN). Despausar exige ADMIN (secao 8/10).
// =====================================================================
#[derive(Accounts)]
pub struct SetBankPaused<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
}

pub fn set_bank_paused(ctx: Context<SetBankPaused>, paused: bool) -> Result<()> {
    let who = ctx.accounts.authority.key();
    let cfg = &mut ctx.accounts.config;
    if paused {
        require!(
            who == cfg.pauser || who == cfg.admin,
            PoolError::Unauthorized
        );
    } else {
        require!(who == cfg.admin, PoolError::Unauthorized);
    }
    cfg.paused = paused;
    log_change(cfg.key(), "paused", who)
}

// =====================================================================
// Credenciais Pluggy: set_credentials_ref / revoke_credentials
// =====================================================================
#[derive(Accounts)]
pub struct ManageCredentials<'info> {
    pub credential_manager: Signer<'info>,
    #[account(
        mut,
        seeds = [BANK_CONFIG_SEED],
        bump = config.bump,
        constraint = (credential_manager.key() == config.credential_manager
            || credential_manager.key() == config.admin) @ PoolError::Unauthorized,
    )]
    pub config: Account<'info, BankReserveConfig>,
}

pub fn set_credentials_ref(
    ctx: Context<ManageCredentials>,
    version: u32,
    commitment: [u8; 32],
) -> Result<()> {
    let by = ctx.accounts.credential_manager.key();
    let cfg = &mut ctx.accounts.config;
    // versao estritamente crescente (secao 6.2); versoes antigas nunca voltam.
    require!(version > cfg.credentials_version, PoolError::CredentialsVersionMismatch);
    cfg.credentials_version = version;
    cfg.credentials_commitment = commitment;
    cfg.credentials_revoked = false;
    cfg.last_credential_change_ts = Clock::get()?.unix_timestamp;
    emit!(CredentialsRefSet {
        version,
        by,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

pub fn revoke_credentials(ctx: Context<ManageCredentials>) -> Result<()> {
    let by = ctx.accounts.credential_manager.key();
    let cfg = &mut ctx.accounts.config;
    cfg.credentials_revoked = true;
    cfg.last_credential_change_ts = Clock::get()?.unix_timestamp;
    emit!(CredentialsRevoked {
        version: cfg.credentials_version,
        by,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// register_bank_account: cria BankReserveAccount[pool] + AccountRegistry[fp]
// A ligacao 1:1 nos dois sentidos vem dos dois `init` (secao 8).
// =====================================================================
#[derive(Accounts)]
#[instruction(account_fingerprint: [u8; 32])]
pub struct RegisterBankAccount<'info> {
    pub registrar: Signer<'info>,
    #[account(
        seeds = [BANK_CONFIG_SEED],
        bump = config.bump,
        constraint = (registrar.key() == config.account_registrar
            || registrar.key() == config.admin) @ PoolError::Unauthorized,
    )]
    pub config: Account<'info, BankReserveConfig>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Pool (= contract_id). Validado pelas seeds do pool.
    #[account(
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    /// init => um pool nunca tem duas contas (ContractAlreadyHasAccount).
    #[account(
        init,
        payer = payer,
        space = 8 + BankReserveAccount::INIT_SPACE,
        seeds = [BANK_RESERVE_SEED, pool.key().as_ref()],
        bump,
    )]
    pub bank_account: Box<Account<'info, BankReserveAccount>>,
    /// init => a mesma conta bancaria nunca lastreia dois contratos
    /// (AccountAlreadyRegistered).
    #[account(
        init,
        payer = payer,
        space = 8 + AccountRegistry::INIT_SPACE,
        seeds = [ACCOUNT_REGISTRY_SEED, account_fingerprint.as_ref()],
        bump,
    )]
    pub registry: Box<Account<'info, AccountRegistry>>,
    pub system_program: Program<'info, System>,
}

pub fn register_bank_account(
    ctx: Context<RegisterBankAccount>,
    account_fingerprint: [u8; 32],
    currency_mode: CurrencyMode,
    segregation_status: SegregationStatus,
) -> Result<()> {
    require!(
        account_fingerprint != [0u8; 32],
        PoolError::InvalidBankConfig
    );

    let pool_key = ctx.accounts.pool.key();
    let ba = &mut ctx.accounts.bank_account;
    ba.pool = pool_key;
    ba.account_fingerprint = account_fingerprint;
    ba.currency_mode = currency_mode;
    ba.segregation_status = segregation_status;
    ba.status = ReserveStatus::Pendente;
    ba.paused = false;
    ba.last_recorded_reserve_usd = 0;
    ba.last_sequence = 0;
    ba.last_as_of_ts = 0;
    ba.raw_response_hash = [0u8; 32];
    ba.credentials_version = 0;
    ba.released_by_bank = 0;
    ba.released_in_window = 0;
    ba.window_start_ts = 0;
    ba.bump = ctx.bumps.bank_account;

    let reg = &mut ctx.accounts.registry;
    reg.account_fingerprint = account_fingerprint;
    reg.pool = pool_key;
    reg.bump = ctx.bumps.registry;

    emit!(BankAccountRegistered {
        pool: pool_key,
        account_fingerprint,
        currency_mode: currency_mode as u8,
        segregation_status: segregation_status as u8,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// pause_bank_account / unpause_bank_account (por contrato)
// =====================================================================
#[derive(Accounts)]
pub struct PauseBankAccount<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        mut,
        seeds = [BANK_RESERVE_SEED, bank_account.pool.as_ref()],
        bump = bank_account.bump,
    )]
    pub bank_account: Account<'info, BankReserveAccount>,
}

pub fn pause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
    let who = ctx.accounts.authority.key();
    let cfg = &ctx.accounts.config;
    require!(
        who == cfg.pauser || who == cfg.admin,
        PoolError::Unauthorized
    );
    ctx.accounts.bank_account.paused = true;
    emit!(BankAccountPausedChanged {
        pool: ctx.accounts.bank_account.pool,
        paused: true,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

pub fn unpause_bank_account(ctx: Context<PauseBankAccount>) -> Result<()> {
    // Despausar exige admin (secao 8).
    require!(
        ctx.accounts.authority.key() == ctx.accounts.config.admin,
        PoolError::Unauthorized
    );
    ctx.accounts.bank_account.paused = false;
    emit!(BankAccountPausedChanged {
        pool: ctx.accounts.bank_account.pool,
        paused: false,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// submit_attestation: verifica M assinaturas Ed25519 + todas as travas
// =====================================================================
#[derive(Accounts)]
pub struct SubmitAttestation<'info> {
    /// Qualquer um pode retransmitir; a confianca vem das assinaturas Ed25519.
    pub relayer: Signer<'info>,
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        mut,
        seeds = [BANK_RESERVE_SEED, bank_account.pool.as_ref()],
        bump = bank_account.bump,
    )]
    pub bank_account: Account<'info, BankReserveAccount>,
    /// CHECK: Instructions sysvar, validado pelo address.
    #[account(address = ix_sysvar::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

const ED25519_OFFSETS_START: usize = 2;
const ED25519_OFFSETS_SIZE: usize = 14;
const ED25519_PUBKEY_SIZE: usize = 32;

/// Extrai (pubkey, mensagem) de uma instrucao do programa Ed25519 nativo,
/// aceitando apenas dados embutidos NELA MESMA (indice proprio ou sentinela
/// 0xffff usado por @solana/web3.js). O programa nativo ja validou a assinatura
/// quando a instrucao executou; aqui so conferimos quem assinou e o que assinou.
fn extract_ed25519_signers(data: &[u8], this_index: u16, out: &mut Vec<(Pubkey, Vec<u8>)>) {
    if data.len() < ED25519_OFFSETS_START {
        return;
    }
    let n = data[0] as usize;
    for i in 0..n {
        let base = ED25519_OFFSETS_START + i * ED25519_OFFSETS_SIZE;
        if base + ED25519_OFFSETS_SIZE > data.len() {
            break;
        }
        let g = |o: usize| u16::from_le_bytes([data[o], data[o + 1]]);
        let pk_off = g(base + 4) as usize;
        let pk_ix = g(base + 6);
        let msg_off = g(base + 8) as usize;
        let msg_sz = g(base + 10) as usize;
        let msg_ix = g(base + 12);
        let sig_ix = g(base + 2);

        let same = |ix: u16| ix == this_index || ix == u16::MAX;
        if !(same(sig_ix) && same(pk_ix) && same(msg_ix)) {
            continue;
        }
        if pk_off + ED25519_PUBKEY_SIZE > data.len() || msg_off + msg_sz > data.len() {
            continue;
        }
        let mut pk = [0u8; 32];
        pk.copy_from_slice(&data[pk_off..pk_off + ED25519_PUBKEY_SIZE]);
        out.push((Pubkey::new_from_array(pk), data[msg_off..msg_off + msg_sz].to_vec()));
    }
}

pub fn submit_attestation(
    ctx: Context<SubmitAttestation>,
    report: BankAttestationReport,
) -> Result<()> {
    let cfg = &ctx.accounts.config;
    let ba = &ctx.accounts.bank_account;
    let now = Clock::get()?.unix_timestamp;

    // --- credencial ativa ---
    require!(!cfg.credentials_revoked, PoolError::CredentialsRevoked);

    // --- amarracao de contexto (impede uso cruzado) ---
    require!(report.version == ATTESTATION_VERSION, PoolError::ReserveInvalid);
    require!(report.program_id == crate::ID, PoolError::ReserveInvalid);
    require!(report.cluster == cfg.cluster_id, PoolError::ReserveInvalid);
    require!(report.contract_id == ba.pool, PoolError::ReserveInvalid);
    require!(
        report.account_fingerprint == ba.account_fingerprint,
        PoolError::ReserveInvalid
    );

    // --- trava do titular (secao 7) ---
    require!(
        report.holder_document_hash == AUTHORIZED_HOLDER_HASH,
        PoolError::HolderMismatch
    );

    // --- versao de credencial conferida on-chain (secao 6.2) ---
    require!(
        report.credentials_version == cfg.credentials_version,
        PoolError::CredentialsVersionMismatch
    );

    // --- modo de moeda e segregacao definidos por governanca, nao pelo oraculo ---
    require!(
        report.modo_moeda == ba.currency_mode as u8,
        PoolError::ReserveInvalid
    );
    require!(
        report.segregation_status == ba.segregation_status as u8,
        PoolError::ReserveInvalid
    );
    if ba.currency_mode == CurrencyMode::BrlConvertido {
        require!(report.fx_rate_micro > 0, PoolError::ReserveInvalid);
    }

    // --- anti-replay: sequence e timestamp estritamente crescentes ---
    require!(report.sequence > ba.last_sequence, PoolError::ReplayDetected);
    require!(report.as_of_timestamp > ba.last_as_of_ts, PoolError::ReplayDetected);

    // --- tempo: nao aceita futuro; respeita idade maxima e validade ---
    require!(report.as_of_timestamp <= now, PoolError::TimestampInFuture);
    require!(
        now - report.as_of_timestamp <= cfg.max_staleness_secs,
        PoolError::ReserveStale
    );
    require!(report.expires_at > now, PoolError::ReserveStale);

    // --- janela de observacao suficiente (secao 5.3) ---
    require!(
        (report.window_secs as i64) >= cfg.observation_window_secs,
        PoolError::ReserveInvalid
    );

    // --- circuit breaker: variacao temporal vs ultimo saldo (secao 9) ---
    if ba.last_sequence > 0 && ba.last_recorded_reserve_usd > 0 && cfg.breaker_variation_bps > 0 {
        let old = ba.last_recorded_reserve_usd as i128;
        let new = report.min_balance_in_window_micro as i128;
        let diff = (new - old).unsigned_abs();
        let limit = (old as u128)
            .checked_mul(cfg.breaker_variation_bps as u128)
            .ok_or(PoolError::MathOverflow)?
            / crate::pool::math::BPS as u128;
        require!(diff <= limit, PoolError::CircuitBreakerTripped);
    }

    // --- verificacao M-de-N Ed25519 via instructions sysvar ---
    let ix_ai = ctx.accounts.instructions_sysvar.to_account_info();
    let current_ix = ix_sysvar::load_current_index_checked(&ix_ai)? as usize;
    let msg = report.try_to_vec().map_err(|_| error!(PoolError::ReserveInvalid))?;

    let mut signers: Vec<(Pubkey, Vec<u8>)> = Vec::new();
    for i in 0..current_ix {
        let ix = ix_sysvar::load_instruction_at_checked(i, &ix_ai)?;
        if ix.program_id == ed25519_program::ID {
            extract_ed25519_signers(&ix.data, i as u16, &mut signers);
        }
    }

    // conta operadores DISTINTOS que assinaram EXATAMENTE este relatorio
    let mut counted: Vec<Pubkey> = Vec::new();
    for (pk, signed_msg) in signers.iter() {
        if signed_msg.as_slice() == msg.as_slice()
            && cfg.is_oracle(pk)
            && !counted.contains(pk)
        {
            counted.push(*pk);
        }
    }
    require!(!counted.is_empty(), PoolError::InvalidSignatureSet);
    require!(
        counted.len() as u8 >= cfg.oracle_threshold,
        PoolError::ThresholdNotMet
    );
    let signer_count = counted.len() as u8;

    // --- aceita: grava estado e marca VALIDO ---
    let ba = &mut ctx.accounts.bank_account;
    ba.last_recorded_reserve_usd = report.min_balance_in_window_micro;
    ba.last_sequence = report.sequence;
    ba.last_as_of_ts = report.as_of_timestamp;
    ba.raw_response_hash = report.raw_response_hash;
    ba.credentials_version = report.credentials_version;
    // se continuava pausado, a atestacao nao despausa; so sai de estados de dado.
    if !ba.paused {
        ba.status = ReserveStatus::Valido;
    }

    emit!(AttestationAccepted {
        pool: ba.pool,
        sequence: ba.last_sequence,
        as_of_ts: ba.last_as_of_ts,
        reserve_usd: ba.last_recorded_reserve_usd,
        signers: signer_count,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// refresh_status: permissionless. Marca VENCIDO / SUB_LASTREADO.
// =====================================================================
#[derive(Accounts)]
pub struct RefreshStatus<'info> {
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        mut,
        seeds = [BANK_RESERVE_SEED, bank_account.pool.as_ref()],
        bump = bank_account.bump,
    )]
    pub bank_account: Account<'info, BankReserveAccount>,
    #[account(
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
        constraint = pool.key() == bank_account.pool @ PoolError::ReserveInvalid,
    )]
    pub pool: Box<Account<'info, PoolState>>,
}

/// Reserva reconhecida (micro-USD) e sua capacidade em tokens, dadas config/conta/pool.
fn recognized(
    cfg: &BankReserveConfig,
    ba: &BankReserveAccount,
    pool: &PoolState,
) -> Result<(u64, u64)> {
    let haircut = cfg.total_haircut_bps(ba.currency_mode, ba.segregation_status);
    let usd = recognized_reserve_usd(ba.last_recorded_reserve_usd, haircut)
        .map_err(crate::pool::errors::merr)?;
    let tokens = reserve_usd_to_token_units(usd, pool.token_decimals, pool.initial_price)
        .map_err(crate::pool::errors::merr)?;
    Ok((usd, tokens))
}

pub fn refresh_status(ctx: Context<RefreshStatus>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let cfg = &ctx.accounts.config;
    let pool = ctx.accounts.pool.clone();
    let ba = &mut ctx.accounts.bank_account;

    // nunca mexe em conta pausada ou ainda sem atestacao
    if ba.paused || ba.last_sequence == 0 {
        emit!(ReserveStatusRefreshed {
            pool: ba.pool,
            status: ba.status as u8,
            slot: Clock::get()?.slot,
        });
        return Ok(());
    }

    let vencido = now - ba.last_as_of_ts > cfg.max_staleness_secs;
    let (_usd, cap_tokens) = recognized(cfg, ba, &pool)?;
    let sub = ba.released_by_bank > cap_tokens;

    ba.status = if vencido {
        ReserveStatus::Vencido
    } else if sub {
        ReserveStatus::SubLastreado
    } else {
        ReserveStatus::Valido
    };

    emit!(ReserveStatusRefreshed {
        pool: ba.pool,
        status: ba.status as u8,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// release_with_bank_reserve — A FUNCAO CENTRAL (secao 10).
// Confere TODA a condicao PODE_LIBERAR_PELO_BANCO e so entao move tokens
// bloqueados do pool. Fail-closed. NAO toca em reserve_balance.
// =====================================================================
#[derive(Accounts)]
pub struct ReleaseWithBankReserve<'info> {
    #[account(
        constraint = releaser.key() == config.releaser @ PoolError::Unauthorized,
    )]
    pub releaser: Signer<'info>,
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        mut,
        seeds = [BANK_RESERVE_SEED, pool.key().as_ref()],
        bump = bank_account.bump,
        constraint = bank_account.pool == pool.key() @ PoolError::ReserveInvalid,
    )]
    pub bank_account: Box<Account<'info, BankReserveAccount>>,
    #[account(
        mut,
        seeds = [POOL_SEED, token_mint.key().as_ref(), reserve_mint.key().as_ref()],
        bump = pool.bump,
        has_one = token_mint,
        has_one = reserve_mint,
        has_one = locked_token_vault,
    )]
    pub pool: Box<Account<'info, PoolState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// Lido apenas para derivar as seeds do pool; nada e movido dele aqui.
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub locked_token_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Destino dos tokens liberados (mesmo formato do fluxo existente).
    #[account(
        mut,
        token::mint = token_mint,
        token::token_program = token_program,
    )]
    pub recipient_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn release_with_bank_reserve(
    ctx: Context<ReleaseWithBankReserve>,
    amount: u64,
) -> Result<()> {
    require!(amount > 0, PoolError::ZeroAmount);
    let now = Clock::get()?.unix_timestamp;
    let cfg = &ctx.accounts.config;
    let pool = ctx.accounts.pool.clone();
    let ba = &ctx.accounts.bank_account;

    // --- pausas e credencial (fail-closed) ---
    require!(!cfg.paused, PoolError::Paused);
    require!(!ba.paused, PoolError::Paused);
    require!(!cfg.credentials_revoked, PoolError::CredentialsRevoked);
    if ba.status != ReserveStatus::Valido {
        return Err(match ba.status {
            ReserveStatus::Pendente => error!(PoolError::ReservePending),
            ReserveStatus::Vencido => error!(PoolError::ReserveStale),
            ReserveStatus::SubLastreado => error!(PoolError::SubCollateralized),
            _ => error!(PoolError::ReserveInvalid),
        });
    }

    // --- versao de credencial e carencia apos troca (secao 6.2) ---
    require!(
        ba.credentials_version == cfg.credentials_version,
        PoolError::CredentialsVersionMismatch
    );
    // a 1a liberacao apos troca/revogacao exige atestacao NOVA (as_of posterior).
    require!(
        ba.last_as_of_ts >= cfg.last_credential_change_ts,
        PoolError::CredentialCooldownActive
    );

    // --- relatorio dentro do prazo (reforca o fail-closed; nao confia so no status) ---
    require!(ba.last_sequence > 0, PoolError::ReservePending);
    require!(
        now - ba.last_as_of_ts <= cfg.max_staleness_secs,
        PoolError::ReserveStale
    );

    // --- reserva reconhecida em tokens ---
    let (_usd, cap_tokens) = recognized(cfg, ba, &pool)?;
    let novo_liberado = ba
        .released_by_bank
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    require!(novo_liberado <= cap_tokens, PoolError::InsufficientBankReserve);

    // --- limite por liberacao ---
    require!(amount <= cfg.limit_per_release, PoolError::PerReleaseLimitExceeded);

    // --- janela diaria 24h ---
    let (window_start, released_in_window) =
        if ba.window_start_ts == 0 || now - ba.window_start_ts >= WINDOW_SECS_DAILY {
            (now, 0u64)
        } else {
            (ba.window_start_ts, ba.released_in_window)
        };
    let novo_na_janela = released_in_window
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    require!(novo_na_janela <= cfg.limit_daily, PoolError::DailyLimitExceeded);

    // --- tokens ainda bloqueados no cofre ---
    let inventory = pool
        .total_supply
        .checked_sub(pool.circulating_supply)
        .ok_or(PoolError::MathOverflow)?;
    require!(amount <= inventory, PoolError::NotEnoughLockedTokens);

    // --- move tokens do cofre -> destino (assinado pela PDA do pool) ---
    let token_dec = pool.token_decimals;
    let tmk = pool.token_mint;
    let rmk = pool.reserve_mint;
    let bump = pool.bump;
    let signer: &[&[&[u8]]] = &[&[POOL_SEED, tmk.as_ref(), rmk.as_ref(), &[bump]]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.locked_token_vault.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.recipient_token_account.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer,
        ),
        amount,
        token_dec,
    )?;

    // --- atualiza contadores: circulante do pool e contador de BANCO (separado) ---
    let pool_mut = &mut ctx.accounts.pool;
    pool_mut.circulating_supply = pool_mut
        .circulating_supply
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    // reserve_balance NAO muda: a liquidez que lastreia isso esta no banco.

    let ba = &mut ctx.accounts.bank_account;
    ba.released_by_bank = novo_liberado;
    ba.window_start_ts = window_start;
    ba.released_in_window = novo_na_janela;

    emit!(ReleasedWithBankReserve {
        pool: ba.pool,
        releaser: ctx.accounts.releaser.key(),
        recipient: ctx.accounts.recipient_token_account.key(),
        amount,
        released_by_bank: ba.released_by_bank,
        released_in_window: ba.released_in_window,
        circulating_supply: ctx.accounts.pool.circulating_supply,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// on_return_to_pool: reconcilia resgates atribuiveis ao lastro bancario,
// reduzindo released_by_bank para nao travar liberacoes futuras (secao 10).
// So RELEASER/ADMIN; ajuste contabil, nao move tokens (a devolucao fisica ja
// ocorre em `sell_tokens`).
// =====================================================================
#[derive(Accounts)]
pub struct OnReturnToPool<'info> {
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        mut,
        seeds = [BANK_RESERVE_SEED, bank_account.pool.as_ref()],
        bump = bank_account.bump,
    )]
    pub bank_account: Account<'info, BankReserveAccount>,
    #[account(
        constraint = (authority.key() == config.releaser || authority.key() == config.admin)
            @ PoolError::Unauthorized,
    )]
    pub authority: Signer<'info>,
}

pub fn on_return_to_pool(ctx: Context<OnReturnToPool>, amount: u64) -> Result<()> {
    require!(amount > 0, PoolError::ZeroAmount);
    let ba = &mut ctx.accounts.bank_account;
    ba.released_by_bank = ba.released_by_bank.saturating_sub(amount);
    ba.released_in_window = ba.released_in_window.saturating_sub(amount);
    emit!(ReturnedToPool {
        pool: ba.pool,
        amount,
        released_by_bank: ba.released_by_bank,
        slot: Clock::get()?.slot,
    });
    Ok(())
}

// =====================================================================
// get_liquidity_view: pool, banco e total SEPARADOS (secao 10).
// =====================================================================
#[derive(Accounts)]
pub struct GetLiquidityView<'info> {
    #[account(seeds = [BANK_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, BankReserveConfig>,
    #[account(
        seeds = [BANK_RESERVE_SEED, pool.key().as_ref()],
        bump = bank_account.bump,
        constraint = bank_account.pool == pool.key() @ PoolError::ReserveInvalid,
    )]
    pub bank_account: Box<Account<'info, BankReserveAccount>>,
    #[account(
        seeds = [POOL_SEED, pool.token_mint.as_ref(), pool.reserve_mint.as_ref()],
        bump = pool.bump,
    )]
    pub pool: Box<Account<'info, PoolState>>,
}

pub fn get_liquidity_view(ctx: Context<GetLiquidityView>) -> Result<LiquidityView> {
    let cfg = &ctx.accounts.config;
    let ba = &ctx.accounts.bank_account;
    let pool = &ctx.accounts.pool;

    let haircut = cfg.total_haircut_bps(ba.currency_mode, ba.segregation_status);
    let reserva_bancaria = recognized_reserve_usd(ba.last_recorded_reserve_usd, haircut)
        .map_err(crate::pool::errors::merr)?;
    let liquidez_pool = pool.reserve_balance;
    let liquidez_total = liquidez_pool
        .checked_add(reserva_bancaria)
        .ok_or(PoolError::MathOverflow)?;

    Ok(LiquidityView {
        liquidez_pool,
        reserva_bancaria,
        liquidez_total,
    })
}
