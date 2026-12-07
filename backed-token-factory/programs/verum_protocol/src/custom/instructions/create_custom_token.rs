//! create_custom_token — cria um token SPL classico OU Token-2022 configuravel:
//! metadados + categoria, revogacao OPCIONAL de autoridades (mint/freeze/update),
//! taxa de transferencia nativa (Token-2022) e extensao de Transfer Hook.
//!
//! Diferente do backed_token_factory, aqui NADA e obrigatorio: cada protecao e
//! opcional e controlada por flags — sem quebrar o programa lastreado existente.

use crate::custom::compute::validate_create;
use crate::custom::events::CustomTokenCreatedEvent;
use crate::custom::state::TokenInfo;
use crate::custom::{FEE_AUTH_SEED, HOOK_PROGRAM_ID, INFO_SEED};

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, transfer, CreateAccount, Transfer};
use anchor_spl::associated_token::{
    create_idempotent, get_associated_token_address_with_program_id, AssociatedToken, Create,
};
use anchor_lang::solana_program::program_pack::Pack;
use anchor_spl::token_2022::spl_token_2022::{
    extension::ExtensionType, instruction::AuthorityType, state::Mint as SplMint,
};
use anchor_spl::token_2022::{
    initialize_mint2, mint_to, set_authority, InitializeMint2, MintTo, SetAuthority,
};
use anchor_spl::token_2022_extensions::spl_pod::optional_keys::OptionalNonZeroPubkey;
use anchor_spl::token_2022_extensions::transfer_fee::{
    transfer_fee_initialize, TransferFeeInitialize,
};
use anchor_spl::token_2022_extensions::transfer_hook::{
    transfer_hook_initialize, TransferHookInitialize,
};
use anchor_spl::token_2022_extensions::{
    metadata_pointer_initialize, token_metadata_initialize, token_metadata_update_authority,
    token_metadata_update_field, MetadataPointerInitialize, TokenMetadataInitialize,
    TokenMetadataUpdateAuthority, TokenMetadataUpdateField,
};
use anchor_spl::token_interface::TokenInterface;

use anchor_spl::token_2022_extensions::spl_token_metadata_interface::state::Field;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateCustomTokenArgs {
    pub name: String,
    pub symbol: String,
    pub uri: String,
    pub decimals: u8,
    /// 0 = cripto moeda, 1 = utility token.
    pub category: u8,
    /// true = Token-2022 (Token Extensions); false = SPL Token classico.
    pub is_token_2022: bool,
    /// Supply inicial em UNIDADES MINIMAS (ja multiplicado por 10^decimals).
    pub initial_supply: u64,
    /// Revogacoes OPCIONAIS.
    pub revoke_mint: bool,
    pub revoke_freeze: bool,
    pub revoke_update: bool,
    /// PARCELA DO USUARIO da taxa de transferencia (bps, 0..=900 = 0..9%). Exige
    /// Token-2022. A Casa (1% = 100 bps) e somada automaticamente pelo contrato,
    /// logo a taxa total do Token-2022 e sempre `100 + user_fee_bps`.
    pub user_fee_bps: u16,
    /// Habilita a extensao Transfer Hook (anti-baleia/anti-bot/blacklist). Exige Token-2022.
    pub hook_enabled: bool,
}

#[derive(Accounts)]
pub struct CreateCustomToken<'info> {
    /// Criador: paga o aluguel e e a autoridade inicial do mint.
    #[account(mut)]
    pub creator: Signer<'info>,

    /// Novo mint (Keypair) criado dentro desta instrucao.
    #[account(mut)]
    pub mint: Signer<'info>,

    /// CHECK: ATA(creator, mint) criada no handler; endereco validado como a ATA canonica.
    #[account(
        mut,
        address = get_associated_token_address_with_program_id(
            &creator.key(),
            &mint.key(),
            &token_program.key(),
        ),
    )]
    pub creator_token_account: UncheckedAccount<'info>,

    /// Registro on-chain do token (categoria, flags, etc.).
    #[account(
        init,
        payer = creator,
        space = 8 + TokenInfo::INIT_SPACE,
        seeds = [INFO_SEED, mint.key().as_ref()],
        bump,
    )]
    pub token_info: Account<'info, TokenInfo>,

    /// SPL Token classico OU Token-2022 — o cliente escolhe passando o programa certo.
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn create_custom_token(
    ctx: Context<CreateCustomToken>,
    args: CreateCustomTokenArgs,
) -> Result<()> {
    // 1) VALIDACOES PURAS
    validate_create(
        &args.name,
        &args.symbol,
        &args.uri,
        args.decimals,
        args.category,
        args.initial_supply,
        args.is_token_2022,
        args.user_fee_bps,
    )
    .map_err(Error::from)?;

    // Taxa TOTAL do Token-2022 = Casa (1%) + parcela do usuario. SPL = 0.
    let total_fee_bps: u16 = if args.is_token_2022 {
        crate::custom::compute::CASA_FIXED_BPS + args.user_fee_bps
    } else {
        0
    };

    let creator_key = ctx.accounts.creator.key();
    let mint_key = ctx.accounts.mint.key();
    let token_program_key = ctx.accounts.token_program.key();
    let rent = Rent::get()?;

    // autoridade de saque de taxas (PDA deste programa)
    let (fee_auth, _fee_auth_bump) =
        Pubkey::find_program_address(&[FEE_AUTH_SEED, mint_key.as_ref()], &crate::ID);

    // 2) CRIAR O MINT (ramo Token-2022 x SPL classico)
    if args.is_token_2022 {
        // extensoes fixas que ocupam espaco no cabecalho do mint.
        // Token-2022 SEMPRE tem taxa de transferencia (Casa 1% + usuario).
        let mut ext_list = vec![
            ExtensionType::MetadataPointer,
            ExtensionType::TransferFeeConfig,
        ];
        if args.hook_enabled {
            ext_list.push(ExtensionType::TransferHook);
        }
        let space = ExtensionType::try_calculate_account_len::<SplMint>(&ext_list)?;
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
            &token_program_key,
        )?;

        // Metadata pointer -> o proprio mint; authority = criador.
        metadata_pointer_initialize(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                MetadataPointerInitialize {
                    token_program_id: ctx.accounts.token_program.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            Some(creator_key),
            Some(mint_key),
        )?;

        // Taxa de transferencia SEMPRE presente em Token-2022 (Casa 1% + usuario).
        // transfer_fee_config_authority = None → taxa IMUTAVEL (nem o criador muda).
        // withdraw_withheld_authority = PDA do programa (saque das taxas retidas).
        transfer_fee_initialize(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferFeeInitialize {
                    token_program_id: ctx.accounts.token_program.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            None,            // transfer_fee_config_authority = None (imutavel)
            Some(&fee_auth), // withdraw_withheld_authority (PDA)
            total_fee_bps,
            u64::MAX, // maximum_fee: sem teto absoluto (so o bps vale)
        )?;

        // Transfer hook (opcional) -> aponta para o programa de hook.
        if args.hook_enabled {
            transfer_hook_initialize(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    TransferHookInitialize {
                        token_program_id: ctx.accounts.token_program.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                    },
                ),
                Some(creator_key),
                Some(HOOK_PROGRAM_ID),
            )?;
        }

        // InitializeMint2: authority = criador; freeze = criador (ou None se revogado).
        let freeze_auth: Option<&Pubkey> = if args.revoke_freeze {
            None
        } else {
            Some(&creator_key)
        };
        initialize_mint2(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                InitializeMint2 {
                    mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            args.decimals,
            &creator_key,
            freeze_auth,
        )?;

        // Cobre o aluguel extra dos metadados embutidos + campo "category".
        let extra = metadata_extra_len(&args.name, &args.symbol, &args.uri, &args.category);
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

        // Metadados embutidos (name/symbol/uri). O criador e a update authority.
        token_metadata_initialize(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataInitialize {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    metadata: ctx.accounts.mint.to_account_info(),
                    update_authority: ctx.accounts.creator.to_account_info(),
                    mint_authority: ctx.accounts.creator.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            args.name.clone(),
            args.symbol.clone(),
            args.uri.clone(),
        )?;

        // Campo adicional "category" (0/1) nos metadados.
        token_metadata_update_field(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataUpdateField {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    metadata: ctx.accounts.mint.to_account_info(),
                    update_authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            Field::Key("category".to_string()),
            category_label(args.category).to_string(),
        )?;
    } else {
        // --- SPL Token classico: mint base, sem metadados/taxa/hook ---
        let space = SplMint::LEN;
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
            &token_program_key,
        )?;
        let freeze_auth: Option<&Pubkey> = if args.revoke_freeze {
            None
        } else {
            Some(&creator_key)
        };
        initialize_mint2(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                InitializeMint2 {
                    mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            args.decimals,
            &creator_key,
            freeze_auth,
        )?;
    }

    // 3) ATA do criador + cunhagem do supply inicial
    create_idempotent(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        Create {
            payer: ctx.accounts.creator.to_account_info(),
            associated_token: ctx.accounts.creator_token_account.to_account_info(),
            authority: ctx.accounts.creator.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))?;

    mint_to(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.creator_token_account.to_account_info(),
                authority: ctx.accounts.creator.to_account_info(),
            },
        ),
        args.initial_supply,
    )?;

    // 4) REVOGACOES OPCIONAIS (apos a cunhagem)
    if args.revoke_mint {
        set_authority(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                SetAuthority {
                    current_authority: ctx.accounts.creator.to_account_info(),
                    account_or_mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            AuthorityType::MintTokens,
            None,
        )?;
    }
    if args.is_token_2022 && args.revoke_update {
        // Zera a update authority dos metadados e do metadata pointer.
        token_metadata_update_authority(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataUpdateAuthority {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    metadata: ctx.accounts.mint.to_account_info(),
                    current_authority: ctx.accounts.creator.to_account_info(),
                    new_authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            OptionalNonZeroPubkey::default(),
        )?;
        set_authority(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                SetAuthority {
                    current_authority: ctx.accounts.creator.to_account_info(),
                    account_or_mint: ctx.accounts.mint.to_account_info(),
                },
            ),
            AuthorityType::MetadataPointer,
            None,
        )?;
    }

    // 5) REGISTRO ON-CHAIN
    let info = &mut ctx.accounts.token_info;
    info.mint = mint_key;
    info.creator = creator_key;
    info.category = args.category;
    info.is_token_2022 = args.is_token_2022;
    info.decimals = args.decimals;
    info.initial_supply = args.initial_supply;
    info.revoke_mint = args.revoke_mint;
    info.revoke_freeze = args.revoke_freeze;
    info.revoke_update = args.revoke_update;
    info.transfer_fee_bps = total_fee_bps;
    info.hook_enabled = args.hook_enabled;
    info.bump = ctx.bumps.token_info;

    emit!(CustomTokenCreatedEvent {
        mint: mint_key,
        creator: creator_key,
        is_token_2022: args.is_token_2022,
        category: args.category,
        decimals: args.decimals,
        initial_supply: args.initial_supply,
        transfer_fee_bps: total_fee_bps,
        revoke_mint: args.revoke_mint,
        revoke_freeze: args.revoke_freeze,
        revoke_update: args.revoke_update,
        hook_enabled: args.hook_enabled,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

fn category_label(cat: u8) -> &'static str {
    match cat {
        0 => "crypto_currency",
        _ => "utility_token",
    }
}

/// Aluguel extra dos metadados embutidos (TLV) + campo adicional "category".
fn metadata_extra_len(name: &str, symbol: &str, uri: &str, category: &u8) -> usize {
    // TokenMetadata base: header(4) + update_authority(32) + mint(32) +
    //   3x prefixo String(4) + Vec additional(4) + conteudos.
    let base = 4 + 32 + 32 + 12 + 4 + name.as_bytes().len() + symbol.as_bytes().len() + uri.as_bytes().len();
    // campo adicional ("category", valor): 2x prefixo String(4) + len("category") + len(valor)
    let value_len = category_label(*category).as_bytes().len();
    base + 8 + "category".len() + value_len
}
