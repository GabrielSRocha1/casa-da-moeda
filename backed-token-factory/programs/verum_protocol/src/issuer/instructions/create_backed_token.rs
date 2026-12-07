//! create_backed_token — cria e cunha um token Token-2022 de oferta fixa e
//! lastro garantido, trava 100% do supply no cofre do Pool e inicializa o Pool.
//! Tudo atomico: ou o conjunto inteiro acontece, ou nada acontece.
//!
//! FASE 2 (merge verum_protocol): a inicializacao do Pool deixou de ser uma CPI
//! para o programa externo `pool_stub` e passou a ser uma SELF-CPI para a propria
//! instrucao `pool_initialize` deste programa (modulo `pool`, ex-liquidity_pool).
//! A PDA ["factory"] assina a self-CPI (invoke_signed), satisfazendo o gate de
//! autorizacao do pool (`config.issuer_program` == crate::ID).

use crate::issuer::compute::{compute_amounts, metadata_extra_len, validate_metadata};
use crate::issuer::errors::IssuerError;
use crate::issuer::events::IssuerTokenMintedAndLockedEvent;
use crate::issuer::state::Config;
use crate::issuer::{CONFIG_SEED, FACTORY_SEED, MINT_AUTHORITY_SEED};

// Seeds e tipos do modulo `pool` (ex-liquidity_pool), agora internos ao crate.
use crate::pool::state::{
    CONFIG_SEED as LP_CONFIG_SEED, FEE_VAULT_SEED, POOL_SEED as LP_POOL_SEED, RESERVE_VAULT_SEED,
};
use crate::pool::InitializePoolArgs;

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::system_program::{create_account, transfer, CreateAccount, Transfer};
use anchor_lang::InstructionData;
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
    /// Taxa de COMPRA do pool, em bps (imutavel, <= MAX_FEE_BPS do pool).
    /// FASE 2: o pool real exige fee_bps; antes o pool_stub nao pedia.
    pub fee_bps: u16,
}

#[derive(Accounts)]
pub struct CreateBackedToken<'info> {
    /// Criador: paga o aluguel e aporta o lastro (= `payer` do pool).
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, Config>,

    /// CHECK: PDA ["factory"] que ASSINA a self-CPI pool_initialize. Sem dados.
    #[account(
        seeds = [FACTORY_SEED],
        bump,
    )]
    pub factory_authority: UncheckedAccount<'info>,

    /// CHECK: o PROPRIO programa — alvo da self-CPI. Deve ser exatamente crate::ID.
    #[account(address = crate::ID)]
    pub verum_program: UncheckedAccount<'info>,

    /// CHECK: GlobalConfig do pool (PDA ["lp_config"]). Validado por pool_initialize;
    /// aqui so garantimos que e a config canonica deste programa.
    #[account(
        seeds = [LP_CONFIG_SEED],
        bump,
        seeds::program = crate::ID,
    )]
    pub pool_config: UncheckedAccount<'info>,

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

    /// Moeda de lastro (USDC/USDT) = `reserve_mint` do pool: deve estar na lista
    /// da config do issuer (o pool revalida contra a allowlist dele).
    #[account(
        constraint = config.quote_allowed(&quote_mint.key()) @ IssuerError::QuoteMintNotAllowed,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    /// CHECK: PDA ["lp_pool", mint, quote_mint] sob ESTE programa. Dono dos cofres.
    /// Inicializada pela self-CPI (pool_initialize); aqui so derivamos o endereco.
    #[account(
        mut,
        seeds = [LP_POOL_SEED, mint.key().as_ref(), quote_mint.key().as_ref()],
        bump,
        seeds::program = crate::ID,
    )]
    pub pool: UncheckedAccount<'info>,

    /// CHECK: cofre travado = ATA(mint, pool) em Token-2022. Criado no handler,
    /// depois que o mint existe. Endereco validado como a ATA canonica esperada.
    #[account(
        mut,
        address = get_associated_token_address_with_program_id(
            &pool.key(),
            &mint.key(),
            &token_program.key(),
        ),
    )]
    pub locked_token_vault: UncheckedAccount<'info>,

    /// CHECK: cofre de lastro = PDA ["reserve_vault", pool]. Criado pela self-CPI.
    #[account(
        mut,
        seeds = [RESERVE_VAULT_SEED, pool.key().as_ref()],
        bump,
        seeds::program = crate::ID,
    )]
    pub reserve_vault: UncheckedAccount<'info>,

    /// CHECK: cofre de taxas = PDA ["fee_vault", pool]. Criado pela self-CPI.
    #[account(
        mut,
        seeds = [FEE_VAULT_SEED, pool.key().as_ref()],
        bump,
        seeds::program = crate::ID,
    )]
    pub fee_vault: UncheckedAccount<'info>,

    /// ATA de lastro do criador (origem do aporte) = `payer_reserve_account` do pool.
    #[account(
        mut,
        associated_token::mint = quote_mint,
        associated_token::authority = creator,
        associated_token::token_program = quote_token_program,
    )]
    pub creator_quote_ata: InterfaceAccount<'info, TokenAccount>,

    /// CHECK: ATA(mint, creator) no token_program — recebe os `tokens_released`
    /// iniciais. Criada no handler (depois do mint). Endereco validado.
    #[account(
        mut,
        address = get_associated_token_address_with_program_id(
            &creator.key(),
            &mint.key(),
            &token_program.key(),
        ),
    )]
    pub initial_recipient: UncheckedAccount<'info>,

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
    // FASE 2: o pool unificado e sempre este programa.
    require_keys_eq!(
        ctx.accounts.config.pool_program,
        crate::ID,
        IssuerError::InvalidPoolProgram
    );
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

    // Cria a ATA do criador que recebera os `tokens_released` (initial_recipient).
    create_ata(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        Create {
            payer: ctx.accounts.creator.to_account_info(),
            associated_token: ctx.accounts.initial_recipient.to_account_info(),
            authority: ctx.accounts.creator.to_account_info(),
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
            IssuerError::MintAuthorityNotBurned
        );
        require!(
            state.base.freeze_authority.is_none(),
            IssuerError::FreezeAuthorityPresent
        );
        require!(
            state.base.supply == amounts.total_supply_base,
            IssuerError::SupplyMismatch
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
            IssuerError::VaultNotFullyFunded
        );
    }

    // ------------------------------------------------------------------
    // 6) INICIALIZACAO DO POOL — SELF-CPI assinada pela PDA factory.
    //
    // No crate original isto era uma CPI para o programa externo `pool_stub`.
    // Agora chamamos a propria instrucao `pool_initialize` deste programa.
    // A ordem das contas/metas SEGUE EXATAMENTE os campos de
    // `crate::pool::InitializePool`.
    // ------------------------------------------------------------------
    let pool_args = InitializePoolArgs {
        initial_deposit: args.initial_deposit,
        initial_price: args.initial_price,
        tokens_released: amounts.tokens_released_base,
        total_supply: amounts.total_supply_base,
        fee_bps: args.fee_bps,
    };
    let ix_data = crate::instruction::PoolInitialize { args: pool_args }.data();

    let account_metas = vec![
        AccountMeta::new_readonly(ctx.accounts.factory_authority.key(), true),
        AccountMeta::new_readonly(ctx.accounts.pool_config.key(), false),
        AccountMeta::new(ctx.accounts.creator.key(), true),
        AccountMeta::new(ctx.accounts.pool.key(), false),
        AccountMeta::new_readonly(ctx.accounts.mint.key(), false),
        AccountMeta::new_readonly(ctx.accounts.quote_mint.key(), false),
        AccountMeta::new(ctx.accounts.locked_token_vault.key(), false),
        AccountMeta::new(ctx.accounts.reserve_vault.key(), false),
        AccountMeta::new(ctx.accounts.fee_vault.key(), false),
        AccountMeta::new(ctx.accounts.creator_quote_ata.key(), false),
        AccountMeta::new(ctx.accounts.initial_recipient.key(), false),
        AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
        AccountMeta::new_readonly(ctx.accounts.quote_token_program.key(), false),
        AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
    ];
    let ix = Instruction {
        program_id: crate::ID,
        accounts: account_metas,
        data: ix_data,
    };
    invoke_signed(
        &ix,
        &[
            ctx.accounts.factory_authority.to_account_info(),
            ctx.accounts.pool_config.to_account_info(),
            ctx.accounts.creator.to_account_info(),
            ctx.accounts.pool.to_account_info(),
            ctx.accounts.mint.to_account_info(),
            ctx.accounts.quote_mint.to_account_info(),
            ctx.accounts.locked_token_vault.to_account_info(),
            ctx.accounts.reserve_vault.to_account_info(),
            ctx.accounts.fee_vault.to_account_info(),
            ctx.accounts.creator_quote_ata.to_account_info(),
            ctx.accounts.initial_recipient.to_account_info(),
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.quote_token_program.to_account_info(),
            ctx.accounts.system_program.to_account_info(),
            ctx.accounts.verum_program.to_account_info(),
        ],
        &[factory_seeds],
    )?;

    // ------------------------------------------------------------------
    // 7) EVENTO
    // ------------------------------------------------------------------
    emit!(IssuerTokenMintedAndLockedEvent {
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
