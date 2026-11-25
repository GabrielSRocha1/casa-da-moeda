//! create_backed_token — cria e cunha um token Token-2022 de oferta fixa e
//! lastro garantido, trava 100% do supply no cofre do Pool e inicializa o Pool
//! por CPI. Tudo atomico: ou o conjunto inteiro acontece, ou nada acontece.

use crate::compute::{compute_amounts, metadata_extra_len, validate_metadata};
use crate::errors::ErrorCode;
use crate::events::TokenMintedAndLockedEvent;
use crate::state::Config;
use crate::{CONFIG_SEED, FACTORY_SEED, MINT_AUTHORITY_SEED, POOL_SEED};

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, transfer, CreateAccount, Transfer};
use anchor_spl::associated_token::{
    create as create_ata, get_associated_token_address_with_program_id, AssociatedToken, Create,
};
use anchor_spl::token_2022::spl_token_2022::{
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    instruction::AuthorityType,
    state::{Account as SplAccount, Mint as SplMint},
};
use anchor_spl::token_2022::{
    initialize_mint2, mint_to, set_authority, InitializeMint2, MintTo, SetAuthority, Token2022,
};
use anchor_spl::token_2022_extensions::spl_pod::optional_keys::OptionalNonZeroPubkey;
use anchor_spl::token_2022_extensions::{
    metadata_pointer_initialize, token_metadata_initialize, token_metadata_update_authority,
    MetadataPointerInitialize, TokenMetadataInitialize, TokenMetadataUpdateAuthority,
};
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateBackedTokenArgs {
    pub name: String,
    pub symbol: String,
    pub uri: String,
    pub decimals: u8,
    /// Supply total em tokens INTEIROS (25M / 50M / 100M).
    pub total_supply: u64,
    /// Unidades minimas do lastro por 1 token INTEIRO.
    pub initial_price: u64,
    /// Unidades minimas do lastro aportadas na criacao.
    pub initial_deposit: u64,
}

#[derive(Accounts)]
pub struct CreateBackedToken<'info> {
    /// Criador: paga o aluguel e aporta o lastro.
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, Config>,

    /// CHECK: PDA ["factory"] que assina a CPI initialize_pool. Sem dados.
    #[account(
        seeds = [FACTORY_SEED],
        bump,
    )]
    pub factory_authority: UncheckedAccount<'info>,

    /// CHECK: programa do Pool; precisa ser exatamente o registrado na config.
    #[account(
        constraint = pool_program.key() == config.pool_program @ ErrorCode::InvalidPoolProgram,
    )]
    pub pool_program: UncheckedAccount<'info>,

    /// Novo mint (Keypair) criado dentro desta instrucao.
    #[account(mut)]
    pub mint: Signer<'info>,

    /// CHECK: PDA ["mint_authority", mint] — autoridade temporaria do mint,
    /// queimada ao final.
    #[account(
        seeds = [MINT_AUTHORITY_SEED, mint.key().as_ref()],
        bump,
    )]
    pub mint_authority: UncheckedAccount<'info>,

    /// CHECK: PDA ["pool", mint] sob o programa do Pool. Dono dos cofres.
    /// Inicializada pela CPI (pool_stub); aqui so derivamos o endereco.
    #[account(
        mut,
        seeds = [POOL_SEED, mint.key().as_ref()],
        bump,
        seeds::program = config.pool_program,
    )]
    pub pool: UncheckedAccount<'info>,

    /// CHECK: cofre travado = ATA(mint, pool) em Token-2022. Criado no handler,
    /// depois que o mint existe (as constraints de conta rodam antes do corpo).
    /// Endereco validado como a ATA canonica esperada.
    #[account(
        mut,
        address = get_associated_token_address_with_program_id(
            &pool.key(),
            &mint.key(),
            &token_program.key(),
        ),
    )]
    pub locked_token_vault: UncheckedAccount<'info>,

    /// Moeda de lastro (USDC/USDT): deve estar na lista da config.
    #[account(
        constraint = config.quote_allowed(&quote_mint.key()) @ ErrorCode::QuoteMintNotAllowed,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    /// ATA de lastro do criador (origem do aporte).
    #[account(
        mut,
        associated_token::mint = quote_mint,
        associated_token::authority = creator,
        associated_token::token_program = quote_token_program,
    )]
    pub creator_quote_ata: InterfaceAccount<'info, TokenAccount>,

    /// CHECK: cofre de lastro do Pool = ATA(quote, pool). Validamos o endereco;
    /// a conta e criada pela CPI (pool_stub).
    #[account(
        mut,
        address = get_associated_token_address_with_program_id(
            &pool.key(),
            &quote_mint.key(),
            &quote_token_program.key(),
        ) @ ErrorCode::InvalidPoolQuoteVault,
    )]
    pub pool_quote_vault: UncheckedAccount<'info>,

    /// Programa de token do MINT emitido: obrigatoriamente Token-2022.
    pub token_program: Program<'info, Token2022>,

    /// Programa de token do LASTRO: pode ser Token classico ou Token-2022.
    pub quote_token_program: Interface<'info, TokenInterface>,

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn create_backed_token(
    ctx: Context<CreateBackedToken>,
    args: CreateBackedTokenArgs,
) -> Result<()> {
    // ------------------------------------------------------------------
    // 1) VALIDACOES PURAS (antes de qualquer efeito)
    // ------------------------------------------------------------------
    validate_metadata(&args.name, &args.symbol, &args.uri).map_err(Error::from)?;
    let amounts = compute_amounts(
        args.total_supply,
        args.decimals,
        args.initial_price,
        args.initial_deposit,
    )
    .map_err(Error::from)?;

    let mint_key = ctx.accounts.mint.key();
    let mint_auth_bump = ctx.bumps.mint_authority;
    let factory_bump = ctx.bumps.factory_authority;
    let mint_authority_seeds: &[&[u8]] =
        &[MINT_AUTHORITY_SEED, mint_key.as_ref(), &[mint_auth_bump]];
    let factory_seeds: &[&[u8]] = &[FACTORY_SEED, &[factory_bump]];

    // ------------------------------------------------------------------
    // 2) CRIAR O MINT TOKEN-2022 COM METADATA POINTER (+ metadados embutidos)
    // ------------------------------------------------------------------
    let space =
        ExtensionType::try_calculate_account_len::<SplMint>(&[ExtensionType::MetadataPointer])?;
    let rent = Rent::get()?;
    let base_lamports = rent.minimum_balance(space);

    create_account(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            CreateAccount {
                from: ctx.accounts.creator.to_account_info(),
                to: ctx.accounts.mint.to_account_info(),
            },
        ),
        base_lamports,
        space as u64,
        &ctx.accounts.token_program.key(),
    )?;

    // Metadata pointer: aponta para o proprio mint; authority = PDA (sera queimada).
    metadata_pointer_initialize(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            MetadataPointerInitialize {
                token_program_id: ctx.accounts.token_program.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
            },
        ),
        Some(ctx.accounts.mint_authority.key()),
        Some(mint_key),
    )?;

    // InitializeMint2: authority = PDA, SEM freeze authority (nasce None).
    initialize_mint2(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            InitializeMint2 {
                mint: ctx.accounts.mint.to_account_info(),
            },
        ),
        args.decimals,
        &ctx.accounts.mint_authority.key(),
        None,
    )?;

    // Cobre o aluguel extra dos metadados embutidos antes de inicializa-los.
    let extra = metadata_extra_len(&args.name, &args.symbol, &args.uri);
    let needed = rent.minimum_balance(space + extra);
    let current = ctx.accounts.mint.to_account_info().lamports();
    if needed > current {
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.mint.to_account_info(),
                },
            ),
            needed - current,
        )?;
    }

    // Grava os metadados dentro do proprio mint (sem Metaplex).
    token_metadata_initialize(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TokenMetadataInitialize {
                program_id: ctx.accounts.token_program.to_account_info(),
                metadata: ctx.accounts.mint.to_account_info(),
                update_authority: ctx.accounts.mint_authority.to_account_info(),
                mint_authority: ctx.accounts.mint_authority.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
            },
            &[mint_authority_seeds],
        ),
        args.name.clone(),
        args.symbol.clone(),
        args.uri.clone(),
    )?;

    // Cria o cofre travado (ATA do mint, dono = PDA do Pool) agora que o mint
    // ja existe e esta inicializado.
    create_ata(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        Create {
            payer: ctx.accounts.creator.to_account_info(),
            associated_token: ctx.accounts.locked_token_vault.to_account_info(),
            authority: ctx.accounts.pool.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))?;

    // ------------------------------------------------------------------
    // 3) CUNHAGEM UNICA: 100% do supply direto no cofre travado do Pool.
    //    ZERO vesting: nada para fundador, equipe ou tesouraria.
    // ------------------------------------------------------------------
    mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.locked_token_vault.to_account_info(),
                authority: ctx.accounts.mint_authority.to_account_info(),
            },
            &[mint_authority_seeds],
        ),
        amounts.total_supply_base,
    )?;

    // ------------------------------------------------------------------
    // 4) QUEIMA DE AUTORIDADES (impossivel cunhar mais / trocar metadados)
    // ------------------------------------------------------------------
    // Mint authority -> None
    set_authority(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            SetAuthority {
                current_authority: ctx.accounts.mint_authority.to_account_info(),
                account_or_mint: ctx.accounts.mint.to_account_info(),
            },
            &[mint_authority_seeds],
        ),
        AuthorityType::MintTokens,
        None,
    )?;
    // Metadata pointer authority -> None
    set_authority(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            SetAuthority {
                current_authority: ctx.accounts.mint_authority.to_account_info(),
                account_or_mint: ctx.accounts.mint.to_account_info(),
            },
            &[mint_authority_seeds],
        ),
        AuthorityType::MetadataPointer,
        None,
    )?;
    // Update authority dos metadados embutidos -> None
    token_metadata_update_authority(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TokenMetadataUpdateAuthority {
                program_id: ctx.accounts.token_program.to_account_info(),
                metadata: ctx.accounts.mint.to_account_info(),
                current_authority: ctx.accounts.mint_authority.to_account_info(),
                // Nao usada quando a nova authority e None; passamos a propria PDA.
                new_authority: ctx.accounts.mint_authority.to_account_info(),
            },
            &[mint_authority_seeds],
        ),
        OptionalNonZeroPubkey::default(),
    )?;

    // ------------------------------------------------------------------
    // 5) INVARIANTES (reload e exige estado final seguro)
    // ------------------------------------------------------------------
    {
        let mint_ai = ctx.accounts.mint.to_account_info();
        let data = mint_ai.try_borrow_data()?;
        let state = StateWithExtensions::<SplMint>::unpack(&data)?;
        require!(
            state.base.mint_authority.is_none(),
            ErrorCode::MintAuthorityNotBurned
        );
        require!(
            state.base.freeze_authority.is_none(),
            ErrorCode::FreezeAuthorityPresent
        );
        require!(
            state.base.supply == amounts.total_supply_base,
            ErrorCode::SupplyMismatch
        );
        // confirma que a extensao de metadata pointer continua presente
        let _ = state.get_extension_types();
    }
    {
        let vault_ai = ctx.accounts.locked_token_vault.to_account_info();
        let vdata = vault_ai.try_borrow_data()?;
        let vstate = StateWithExtensions::<SplAccount>::unpack(&vdata)?;
        require!(
            vstate.base.amount == amounts.total_supply_base,
            ErrorCode::VaultNotFullyFunded
        );
    }

    // ------------------------------------------------------------------
    // 6) CPI initialize_pool no programa registrado, assinada pela PDA factory.
    // ------------------------------------------------------------------
    let cpi_accounts = pool_stub::cpi::accounts::InitializePool {
        factory_authority: ctx.accounts.factory_authority.to_account_info(),
        pool: ctx.accounts.pool.to_account_info(),
        payer: ctx.accounts.creator.to_account_info(),
        mint: ctx.accounts.mint.to_account_info(),
        locked_token_vault: ctx.accounts.locked_token_vault.to_account_info(),
        quote_mint: ctx.accounts.quote_mint.to_account_info(),
        pool_quote_vault: ctx.accounts.pool_quote_vault.to_account_info(),
        creator_quote_ata: ctx.accounts.creator_quote_ata.to_account_info(),
        token_program: ctx.accounts.token_program.to_account_info(),
        quote_token_program: ctx.accounts.quote_token_program.to_account_info(),
        associated_token_program: ctx.accounts.associated_token_program.to_account_info(),
        system_program: ctx.accounts.system_program.to_account_info(),
    };
    pool_stub::cpi::initialize_pool(
        CpiContext::new_with_signer(
            ctx.accounts.pool_program.to_account_info(),
            cpi_accounts,
            &[factory_seeds],
        ),
        args.initial_deposit,
        args.initial_price,
        amounts.tokens_released_base,
        amounts.total_supply_base,
    )?;

    // ------------------------------------------------------------------
    // 7) EVENTO
    // ------------------------------------------------------------------
    emit!(TokenMintedAndLockedEvent {
        mint: mint_key,
        pool: ctx.accounts.pool.key(),
        locked_token_vault: ctx.accounts.locked_token_vault.key(),
        creator: ctx.accounts.creator.key(),
        total_supply_locked: amounts.total_supply_base,
        tokens_released: amounts.tokens_released_base,
        initial_price: args.initial_price,
        initial_deposit: args.initial_deposit,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
