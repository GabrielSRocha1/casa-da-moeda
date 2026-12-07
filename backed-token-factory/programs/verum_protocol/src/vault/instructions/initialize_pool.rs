use anchor_lang::prelude::*;
use anchor_spl::metadata::{
    create_metadata_accounts_v3, mpl_token_metadata::types::DataV2, CreateMetadataAccountsV3, Metadata,
};
use anchor_spl::token::spl_token::instruction::AuthorityType;
use anchor_spl::token::{self, Mint, MintTo, SetAuthority, Token, TokenAccount};

use crate::vault::errors::VaultError;
use crate::vault::events::VaultPoolInitialized;
use crate::vault::math::{EXTRA_FEE_BPS, MAX_TOKEN_DECIMALS};
use crate::vault::state::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializePoolParams {
    /// Identidade on-chain (Metaplex Token Metadata): nome, símbolo e URI do JSON.
    pub name: String,
    pub symbol: String,
    pub uri: String,
    pub token_decimals: u8,
    /// Teto de emissão em unidades atômicas. 100% é cunhado no estoque na criação.
    pub max_supply: u64,
    /// Unidades atômicas de quote por 1 token inteiro × 1e9.
    /// Ex.: US$ 0,001 com USDC (6 casas) = 1_000 × 1e9.
    pub initial_price: u64,
    /// Carteira da Casa da Moeda que recebe o 1% (imutável).
    pub casa_recipient: Pubkey,
    /// Carteira de taxa 1 (obrigatória) + fatia em bps do 1% extra.
    pub fee_recipient_1: Pubkey,
    pub fee_bps_1: u16,
    /// Carteira de taxa 2 (opcional: Pubkey::default() = nenhuma) + fatia.
    /// Invariante: fee_bps_1 + fee_bps_2 == 100 (= EXTRA_FEE_BPS).
    pub fee_recipient_2: Pubkey,
    pub fee_bps_2: u16,
}

/// Cria o token do projeto, CUNHA 100% do supply no estoque do cofre e QUEIMA a
/// autoridade de cunhagem no ato (supply fixo e imutável). Sem autoridade de
/// congelamento. Cria também os dois cofres (tokens e USDC).
#[derive(Accounts)]
#[instruction(params: InitializePoolParams)]
pub struct VaultInitializePool<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, token_mint.key().as_ref()],
        bump
    )]
    pub pool: Box<Account<'info, Pool>>,

    /// Novo keypair: o token nasce com autoridade de cunhagem = PDA do cofre;
    /// ela é usada para cunhar 100% e em seguida queimada nesta mesma instrução.
    #[account(
        init,
        payer = authority,
        mint::decimals = params.token_decimals,
        mint::authority = pool,
        mint::token_program = token_program,
    )]
    pub token_mint: Box<Account<'info, Mint>>,

    /// Moeda de cotação (USDC). Programa SPL Token clássico: sem taxa de
    /// transferência nem hooks que quebrariam a contabilidade.
    #[account(mint::token_program = token_program)]
    pub quote_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = authority,
        seeds = [TOKEN_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = pool,
        token::token_program = token_program,
    )]
    pub token_vault: Box<Account<'info, TokenAccount>>,

    #[account(
        init,
        payer = authority,
        seeds = [QUOTE_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = quote_mint,
        token::authority = pool,
        token::token_program = token_program,
    )]
    pub quote_vault: Box<Account<'info, TokenAccount>>,

    /// Conta de metadados (PDA do Metaplex). Criada por CPI nesta instrução.
    /// CHECK: o endereço (PDA) é validado pelo próprio Metaplex no CPI.
    #[account(mut)]
    pub metadata: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub token_metadata_program: Program<'info, Metadata>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

/// RENAME DE INSTRUÇÃO: a antiga `initialize_pool` virou `vault_initialize_pool`
/// para não colidir com o módulo `pool` do crate unificado.
pub fn vault_initialize_pool(ctx: Context<VaultInitializePool>, params: InitializePoolParams) -> Result<()> {
    require!(params.token_decimals <= MAX_TOKEN_DECIMALS, VaultError::InvalidDecimals);
    require!(params.max_supply > 0, VaultError::InvalidMaxSupply);
    require!(params.initial_price > 0, VaultError::InvalidPrice);
    // O cofre é EXCLUSIVO de SPL clássico. O tipo `Program<Token>` já rejeita
    // Token-2022, mas deixamos a verificação explícita (defensiva) e com erro claro.
    require_keys_eq!(ctx.accounts.token_program.key(), anchor_spl::token::ID, VaultError::OnlySplClassic);
    require_keys_neq!(ctx.accounts.token_mint.key(), ctx.accounts.quote_mint.key(), VaultError::SameMint);
    require_keys_neq!(params.casa_recipient, Pubkey::default(), VaultError::CasaRecipientRequired);

    // Rateio do 1% extra entre até 2 carteiras: a soma tem de fechar exatamente 1%.
    require_keys_neq!(params.fee_recipient_1, Pubkey::default(), VaultError::FeeRecipientRequired);
    require!(
        params.fee_bps_1 as u32 + params.fee_bps_2 as u32 == EXTRA_FEE_BPS as u32,
        VaultError::InvalidFeeSplit
    );
    // Carteira 2 é opcional: ou existe com fatia > 0, ou é ausente com fatia 0.
    if params.fee_recipient_2 == Pubkey::default() {
        require!(params.fee_bps_2 == 0, VaultError::InvalidFeeSplit);
    } else {
        require!(params.fee_bps_2 > 0, VaultError::InvalidFeeSplit);
    }

    let pool = &mut ctx.accounts.pool;
    pool.authority = ctx.accounts.authority.key();
    pool.pending_authority = Pubkey::default();
    pool.token_mint = ctx.accounts.token_mint.key();
    pool.quote_mint = ctx.accounts.quote_mint.key();
    pool.token_vault = ctx.accounts.token_vault.key();
    pool.quote_vault = ctx.accounts.quote_vault.key();
    pool.token_decimals = params.token_decimals;
    pool.quote_decimals = ctx.accounts.quote_mint.decimals;
    pool.max_supply = params.max_supply;
    pool.minted_total = params.max_supply; // 100% cunhado já no init
    pool.initial_price = params.initial_price;
    pool.casa_recipient = params.casa_recipient;
    pool.fee_recipient_1 = params.fee_recipient_1;
    pool.fee_bps_1 = params.fee_bps_1;
    pool.fee_recipient_2 = params.fee_recipient_2;
    pool.fee_bps_2 = params.fee_bps_2;
    pool.minting_completed = false; // estoque cheio → Fase 1 ativa
    pool.minting_completed_at = 0;
    pool.paused = false;
    pool.total_quote_from_buys = 0;
    pool.total_quote_injected = 0;
    pool.total_quote_paid_on_sells = 0;
    pool.total_tokens_bought = 0;
    pool.total_tokens_sold = 0;
    pool.deposit_count = 0;
    pool.bump = ctx.bumps.pool;
    pool.token_vault_bump = ctx.bumps.token_vault;
    pool.quote_vault_bump = ctx.bumps.quote_vault;

    // ---- Cunhagem única: 100% do supply → estoque do cofre; depois queima a autoridade. ----
    let token_mint_key = ctx.accounts.token_mint.key();
    let pool_bump = ctx.bumps.pool;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, token_mint_key.as_ref(), &[pool_bump]]];

    token::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.token_vault.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer_seeds,
        ),
        params.max_supply,
    )?;

    // ---- Identidade on-chain (Metaplex): grava nome/símbolo/URI ANTES de queimar a
    // autoridade de cunhagem (o Metaplex exige a assinatura da mint authority = pool). ----
    create_metadata_accounts_v3(
        CpiContext::new_with_signer(
            ctx.accounts.token_metadata_program.to_account_info(),
            CreateMetadataAccountsV3 {
                metadata: ctx.accounts.metadata.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                mint_authority: ctx.accounts.pool.to_account_info(),
                payer: ctx.accounts.authority.to_account_info(),
                update_authority: ctx.accounts.pool.to_account_info(),
                system_program: ctx.accounts.system_program.to_account_info(),
                rent: ctx.accounts.rent.to_account_info(),
            },
            signer_seeds,
        ),
        DataV2 {
            name: params.name.clone(),
            symbol: params.symbol.clone(),
            uri: params.uri.clone(),
            seller_fee_basis_points: 0,
            creators: None,
            collection: None,
            uses: None,
        },
        true, // is_mutable
        true, // update_authority é signatário (o pool, via seeds)
        None, // collection_details
    )?;

    token::set_authority(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            SetAuthority {
                current_authority: ctx.accounts.pool.to_account_info(),
                account_or_mint: ctx.accounts.token_mint.to_account_info(),
            },
            signer_seeds,
        ),
        AuthorityType::MintTokens,
        None,
    )?;

    emit!(VaultPoolInitialized {
        pool: ctx.accounts.pool.key(),
        authority: ctx.accounts.pool.authority,
        token_mint: ctx.accounts.pool.token_mint,
        quote_mint: ctx.accounts.pool.quote_mint,
        max_supply: ctx.accounts.pool.max_supply,
        initial_price: ctx.accounts.pool.initial_price,
        casa_recipient: ctx.accounts.pool.casa_recipient,
        fee_recipient_1: ctx.accounts.pool.fee_recipient_1,
        fee_bps_1: ctx.accounts.pool.fee_bps_1,
        fee_recipient_2: ctx.accounts.pool.fee_recipient_2,
        fee_bps_2: ctx.accounts.pool.fee_bps_2,
    });
    Ok(())
}
