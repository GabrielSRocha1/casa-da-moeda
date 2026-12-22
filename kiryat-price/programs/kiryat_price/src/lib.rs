//! Kiryat Global Price — fonte on-chain de supply, travado, circulante, reserva e cobertura.
//!
//! Uma conta `PriceFeed` por mint (PDA ["feed", mint]). Os numeros NAO sao enviados por ninguem:
//! a instrucao `update` le o mint e as contas do cofre do verum_protocol, valida cada uma e grava
//! o resultado. Por isso `update` pode ser chamada por qualquer carteira (ela so paga a taxa da
//! transacao) — a menos que a autoridade feche essa porta em `open_updates`.
//!
//! So a autoridade (a multisig da Kiryat) registra mints, define os dolares oficiais e a idade
//! maxima do dado. Este programa nao guarda nem movimenta ativos.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

pub mod compute;
use compute::*;

declare_id!("4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc");

pub const CONFIG_SEED: &[u8] = b"config";
pub const FEED_SEED: &[u8] = b"feed";
pub const MAX_USD_MINTS: usize = 4;
/// ~400 ms por slot: de 10 segundos a 1 dia.
pub const MIN_MAX_AGE_SLOTS: u64 = 25;
pub const MAX_MAX_AGE_SLOTS: u64 = 216_000;

#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Autoridade administrativa (multisig da Kiryat).
    pub authority: Pubkey,
    /// Troca de autoridade em duas etapas (Pubkey::default() = nenhuma pendente).
    pub pending_authority: Pubkey,
    /// Programa da plataforma dono dos cofres (verum_protocol desta rede).
    pub vault_program: Pubkey,
    /// USDC/USDT oficiais aceitos como reserva.
    pub usd_mints: [Pubkey; MAX_USD_MINTS],
    pub usd_mint_count: u8,
    /// Idade maxima do dado, em slots. Passou disso, quem le trata como STALE.
    pub max_age_slots: u64,
    /// true = qualquer carteira pode chamar `update` (os numeros vem das contas, nao de quem chama).
    pub open_updates: bool,
    pub feed_count: u64,
    pub bump: u8,
    pub reserved: [u8; 32],
}

#[account]
#[derive(InitSpace)]
pub struct PriceFeed {
    pub mint: Pubkey,
    pub pool: Pubkey,
    pub token_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub reserve_mint: Pubkey,
    pub token_decimals: u8,
    pub reserve_decimals: u8,
    /// compute::Status
    pub status: u8,
    /// compute::Reason
    pub status_reason: u8,
    pub active: bool,
    pub has_coverage: bool,
    pub total_supply: u64,
    pub locked_in_pool: u64,
    pub available_for_sale: u64,
    pub circulating: u64,
    /// Unidades atomicas do dolar de reserva.
    pub reserve_usd: u64,
    /// Centesimos de ponto percentual, arredondado para baixo. Valido se has_coverage.
    pub coverage_bps: u64,
    /// Micro-dolares; 0 = valor nao publicado.
    pub redemption_value_usd: u64,
    pub slot: u64,
    pub updated_at: i64,
    pub registered_at: i64,
    pub update_count: u64,
    /// Copia da idade maxima vigente na ultima atualizacao: basta ler esta conta para saber se venceu.
    pub max_age_slots: u64,
    pub bump: u8,
    pub reserved: [u8; 32],
}

#[event]
pub struct ConfigChanged {
    pub authority: Pubkey,
    pub vault_program: Pubkey,
    pub usd_mints: Vec<Pubkey>,
    pub max_age_slots: u64,
    pub open_updates: bool,
    pub slot: u64,
}
#[event]
pub struct AuthorityProposed {
    pub current: Pubkey,
    pub proposed: Pubkey,
    pub slot: u64,
}
#[event]
pub struct AuthorityChanged {
    pub previous: Pubkey,
    pub current: Pubkey,
    pub slot: u64,
}
#[event]
pub struct FeedRegistered {
    pub mint: Pubkey,
    pub pool: Pubkey,
    pub authority: Pubkey,
    pub slot: u64,
}
#[event]
pub struct FeedActiveChanged {
    pub mint: Pubkey,
    pub active: bool,
    pub authority: Pubkey,
    pub slot: u64,
}
#[event]
pub struct FeedUpdated {
    pub mint: Pubkey,
    pub previous_status: u8,
    pub status: u8,
    pub status_reason: u8,
    pub total_supply: u64,
    pub locked_in_pool: u64,
    pub circulating: u64,
    pub reserve_usd: u64,
    pub coverage_bps: u64,
    pub has_coverage: bool,
    pub redemption_value_usd: u64,
    pub slot: u64,
}

fn read_upgrade_authority(data: &[u8]) -> Option<Pubkey> {
    // UpgradeableLoaderState::ProgramData: u32 = 3, u64 slot, Option<Pubkey>
    if data.len() < 45 || u32::from_le_bytes([data[0], data[1], data[2], data[3]]) != 3 || data[12] != 1 {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&data[13..45]);
    Some(Pubkey::new_from_array(key))
}

fn validate_settings(usd_mints: &[Pubkey], max_age_slots: u64) -> Result<()> {
    require!(!usd_mints.is_empty() && usd_mints.len() <= MAX_USD_MINTS, PriceError::InvalidUsdMints);
    for (i, m) in usd_mints.iter().enumerate() {
        require!(*m != Pubkey::default() && !usd_mints[..i].contains(m), PriceError::InvalidUsdMints);
    }
    require!((MIN_MAX_AGE_SLOTS..=MAX_MAX_AGE_SLOTS).contains(&max_age_slots), PriceError::InvalidMaxAge);
    Ok(())
}

/// Le as contas, valida e grava o resultado no feed. Unico caminho de escrita dos numeros.
fn refresh<'info>(
    config: &Config,
    feed: &mut PriceFeed,
    mint: &AccountInfo<'info>,
    pool: &AccountInfo<'info>,
    token_vault: &AccountInfo<'info>,
    quote_vault: &AccountInfo<'info>,
) -> Result<()> {
    let (m, p, t, q) = (mint.try_borrow_data()?, pool.try_borrow_data()?, token_vault.try_borrow_data()?, quote_vault.try_borrow_data()?);
    let s = evaluate(&Inputs {
        vault_program: config.vault_program,
        mint: Raw { key: mint.key(), owner: *mint.owner, data: &m },
        pool: Raw { key: pool.key(), owner: *pool.owner, data: &p },
        token_vault: Raw { key: token_vault.key(), owner: *token_vault.owner, data: &t },
        quote_vault: Raw { key: quote_vault.key(), owner: *quote_vault.owner, data: &q },
        usd_mints: &config.usd_mints[..config.usd_mint_count as usize],
        sell_fee_bps: VAULT_SELL_FEE_BPS,
    })
    .map_err(|e| error!(e))?;
    let clock = Clock::get()?;
    let previous_status = feed.status;
    feed.pool = pool.key();
    feed.token_vault = token_vault.key();
    feed.quote_vault = quote_vault.key();
    feed.reserve_mint = s.reserve_mint;
    feed.token_decimals = s.token_decimals;
    feed.reserve_decimals = s.reserve_decimals;
    feed.status = s.status as u8;
    feed.status_reason = s.reason as u8;
    feed.has_coverage = s.has_coverage;
    feed.total_supply = s.total_supply;
    feed.locked_in_pool = s.locked_in_pool;
    feed.available_for_sale = s.available_for_sale;
    feed.circulating = s.circulating;
    feed.reserve_usd = s.reserve_usd;
    feed.coverage_bps = s.coverage_bps;
    feed.redemption_value_usd = s.redemption_value_usd;
    feed.slot = clock.slot;
    feed.updated_at = clock.unix_timestamp;
    feed.update_count = feed.update_count.saturating_add(1);
    feed.max_age_slots = config.max_age_slots;
    emit!(FeedUpdated {
        mint: feed.mint,
        previous_status,
        status: feed.status,
        status_reason: feed.status_reason,
        total_supply: feed.total_supply,
        locked_in_pool: feed.locked_in_pool,
        circulating: feed.circulating,
        reserve_usd: feed.reserve_usd,
        coverage_bps: feed.coverage_bps,
        has_coverage: feed.has_coverage,
        redemption_value_usd: feed.redemption_value_usd,
        slot: clock.slot,
    });
    Ok(())
}

#[program]
pub mod kiryat_price {
    use super::*;

    /// Cria a configuracao. So quem pode atualizar o programa (upgrade authority) consegue chamar,
    /// para ninguem se antecipar; a autoridade administrativa passa a ser `authority` (a multisig).
    pub fn initialize_config(ctx: Context<InitializeConfig>, authority: Pubkey, vault_program: Pubkey, usd_mints: Vec<Pubkey>, max_age_slots: u64) -> Result<()> {
        let data = ctx.accounts.program_data.try_borrow_data()?;
        require!(read_upgrade_authority(&data) == Some(ctx.accounts.payer.key()), PriceError::Unauthorized);
        drop(data);
        require!(authority != Pubkey::default() && vault_program != Pubkey::default(), PriceError::Unauthorized);
        validate_settings(&usd_mints, max_age_slots)?;
        let c = &mut ctx.accounts.config;
        c.authority = authority;
        c.pending_authority = Pubkey::default();
        c.vault_program = vault_program;
        c.usd_mints = [Pubkey::default(); MAX_USD_MINTS];
        c.usd_mints[..usd_mints.len()].copy_from_slice(&usd_mints);
        c.usd_mint_count = usd_mints.len() as u8;
        c.max_age_slots = max_age_slots;
        c.open_updates = true;
        c.feed_count = 0;
        c.bump = ctx.bumps.config;
        c.reserved = [0; 32];
        emit!(ConfigChanged { authority, vault_program, usd_mints, max_age_slots, open_updates: true, slot: Clock::get()?.slot });
        Ok(())
    }

    /// Autoridade: troca os dolares oficiais, a idade maxima e quem pode atualizar.
    pub fn update_config(ctx: Context<AdminConfig>, usd_mints: Vec<Pubkey>, max_age_slots: u64, open_updates: bool) -> Result<()> {
        validate_settings(&usd_mints, max_age_slots)?;
        let c = &mut ctx.accounts.config;
        c.usd_mints = [Pubkey::default(); MAX_USD_MINTS];
        c.usd_mints[..usd_mints.len()].copy_from_slice(&usd_mints);
        c.usd_mint_count = usd_mints.len() as u8;
        c.max_age_slots = max_age_slots;
        c.open_updates = open_updates;
        emit!(ConfigChanged { authority: c.authority, vault_program: c.vault_program, usd_mints, max_age_slots, open_updates, slot: Clock::get()?.slot });
        Ok(())
    }

    /// Autoridade: propoe a nova autoridade (Pubkey::default() cancela). So vale depois do aceite.
    pub fn propose_authority(ctx: Context<AdminConfig>, new_authority: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.pending_authority = new_authority;
        emit!(AuthorityProposed { current: c.authority, proposed: new_authority, slot: Clock::get()?.slot });
        Ok(())
    }

    /// A nova autoridade aceita, provando que controla a chave.
    pub fn accept_authority(ctx: Context<AcceptAuthority>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(c.pending_authority != Pubkey::default() && c.pending_authority == ctx.accounts.new_authority.key(), PriceError::NoPendingAuthority);
        let previous = c.authority;
        c.authority = c.pending_authority;
        c.pending_authority = Pubkey::default();
        emit!(AuthorityChanged { previous, current: c.authority, slot: Clock::get()?.slot });
        Ok(())
    }

    /// Autoridade: registra um mint. As contas do cofre sao conferidas (dono, layout, endereco derivado)
    /// e o primeiro calculo ja e gravado.
    pub fn register_mint(ctx: Context<RegisterMint>) -> Result<()> {
        let clock = Clock::get()?;
        let feed = &mut ctx.accounts.feed;
        feed.mint = ctx.accounts.mint.key();
        feed.active = true;
        feed.registered_at = clock.unix_timestamp;
        feed.update_count = 0;
        feed.bump = ctx.bumps.feed;
        feed.reserved = [0; 32];
        refresh(&ctx.accounts.config, feed, &ctx.accounts.mint, &ctx.accounts.pool, &ctx.accounts.token_vault, &ctx.accounts.quote_vault)?;
        let c = &mut ctx.accounts.config;
        c.feed_count = c.feed_count.saturating_add(1);
        emit!(FeedRegistered { mint: feed.mint, pool: feed.pool, authority: c.authority, slot: clock.slot });
        Ok(())
    }

    /// Autoridade: desativa (status UNAVAILABLE, sem valores) ou reativa um feed.
    pub fn set_feed_active(ctx: Context<SetFeedActive>, active: bool) -> Result<()> {
        let clock = Clock::get()?;
        let feed = &mut ctx.accounts.feed;
        feed.active = active;
        if !active {
            feed.status = Status::Unavailable as u8;
            feed.status_reason = Reason::FeedInactive as u8;
            feed.has_coverage = false;
            feed.coverage_bps = 0;
            feed.redemption_value_usd = 0;
            feed.slot = clock.slot;
            feed.updated_at = clock.unix_timestamp;
        }
        emit!(FeedActiveChanged { mint: feed.mint, active, authority: ctx.accounts.config.authority, slot: clock.slot });
        Ok(())
    }

    /// Recalcula o feed a partir das contas. Quem chama nao informa nenhum numero.
    pub fn update(ctx: Context<Update>) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(config.open_updates || ctx.accounts.payer.key() == config.authority, PriceError::Unauthorized);
        let feed = &mut ctx.accounts.feed;
        require!(feed.active, PriceError::FeedInactive);
        require!(
            ctx.accounts.pool.key() == feed.pool && ctx.accounts.token_vault.key() == feed.token_vault && ctx.accounts.quote_vault.key() == feed.quote_vault,
            PriceError::AccountMismatch
        );
        refresh(config, feed, &ctx.accounts.mint, &ctx.accounts.pool, &ctx.accounts.token_vault, &ctx.accounts.quote_vault)
    }
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: ProgramData deste programa (PDA [program_id] do BPF Loader Upgradeable); dela sai o upgrade authority.
    #[account(seeds = [crate::ID.as_ref()], bump, seeds::program = bpf_loader_upgradeable::ID)]
    pub program_data: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = authority @ PriceError::Unauthorized)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct AcceptAuthority<'info> {
    pub new_authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct RegisterMint<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = authority @ PriceError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(init, payer = authority, space = 8 + PriceFeed::INIT_SPACE, seeds = [FEED_SEED, mint.key().as_ref()], bump)]
    pub feed: Account<'info, PriceFeed>,
    /// CHECK: validado em compute::evaluate (programa de token, inicializado).
    pub mint: UncheckedAccount<'info>,
    /// CHECK: validado em compute::evaluate (dono = programa da plataforma, layout, PDA do mint).
    pub pool: UncheckedAccount<'info>,
    /// CHECK: validado em compute::evaluate (PDA do cofre, mint e controle).
    pub token_vault: UncheckedAccount<'info>,
    /// CHECK: validado em compute::evaluate (PDA do cofre, mint de reserva e controle).
    pub quote_vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetFeedActive<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = authority @ PriceError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [FEED_SEED, feed.mint.as_ref()], bump = feed.bump)]
    pub feed: Account<'info, PriceFeed>,
}

#[derive(Accounts)]
pub struct Update<'info> {
    /// Quem paga a taxa da transacao. Nao recebe nenhum poder por isso.
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [FEED_SEED, mint.key().as_ref()], bump = feed.bump)]
    pub feed: Account<'info, PriceFeed>,
    /// CHECK: validado em compute::evaluate.
    pub mint: UncheckedAccount<'info>,
    /// CHECK: precisa ser a conta registrada no feed; revalidada em compute::evaluate.
    pub pool: UncheckedAccount<'info>,
    /// CHECK: idem.
    pub token_vault: UncheckedAccount<'info>,
    /// CHECK: idem.
    pub quote_vault: UncheckedAccount<'info>,
}
