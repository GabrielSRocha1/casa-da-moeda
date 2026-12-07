pub mod bank_reserve;
pub mod config;
pub mod fees;
pub mod initialize_pool;
pub mod swaps;

pub use bank_reserve::*;
pub use config::*;
pub use fees::*;
pub use initialize_pool::*;
pub use swaps::*;

use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    state::Mint as SplMint,
};

use crate::pool::errors::PoolError;

/// Extensoes Token-2022 permitidas no TOKEN do pool. Qualquer outra e rejeitada
/// (TransferFee, TransferHook, PermanentDelegate, DefaultAccountState,
/// ConfidentialTransfer, Pausable, MintCloseAuthority, NonTransferable, etc.),
/// pois quebrariam a contabilidade do cofre.
pub fn validate_token_extensions(mint_ai: &AccountInfo) -> Result<()> {
    let data = mint_ai.try_borrow_data()?;
    let state = StateWithExtensions::<SplMint>::unpack(&data)?;
    for ext in state.get_extension_types()? {
        match ext {
            ExtensionType::MetadataPointer | ExtensionType::TokenMetadata => {}
            _ => return err!(PoolError::ForbiddenTokenExtension),
        }
    }
    Ok(())
}
