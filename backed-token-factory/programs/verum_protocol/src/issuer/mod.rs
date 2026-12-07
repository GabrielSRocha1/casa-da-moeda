//! issuer — modulo portado de `backed_token_factory`.
//!
//! Cria e cunha com seguranca um token SPL Token-2022 de oferta fixa e lastro
//! garantido, trava 100% do supply no cofre do Pool e inicializa o Pool por CPI.
//!
//! Portado para o crate unificado `verum_protocol`: sem `declare_id!` e sem
//! `#[program]` — as instrucoes sao `pub fn` normais, expostas pelo lib.rs.

use anchor_lang::prelude::*;

pub mod compute;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

pub use compute::*;
pub use errors::*;
pub use events::*;
pub use instructions::*;
pub use state::*;

// Seeds das PDAs.
// SEED RENAME: a antiga `b"config"` passou a valer `b"btf_config"` para nao
// colidir com as configs dos outros modulos do crate unificado.
pub const CONFIG_SEED: &[u8] = b"btf_config";
pub const FACTORY_SEED: &[u8] = b"factory";
pub const MINT_AUTHORITY_SEED: &[u8] = b"mint_authority";
pub const POOL_SEED: &[u8] = b"pool";
