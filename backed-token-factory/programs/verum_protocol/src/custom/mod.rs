//! Modulo `custom` — fabrica de tokens CUSTOMIZAVEIS (SPL classico ou Token-2022).
//!
//! Portado de `custom_token_factory` para o crate unificado `verum_protocol`.
//! Implementa, on-chain:
//!   - criacao SPL / Token-2022 com metadados embutidos + categoria;
//!   - revogacao OPCIONAL de autoridades (mint / freeze / update);
//!   - taxa de transferencia nativa (Token-2022) com rateio por carteiras;
//!   - deflacao (queima de parte da taxa) e reflexao (distribuicao a holders);
//!   - integracao com o programa de Transfer Hook (anti-baleia/anti-bot/blacklist).

use anchor_lang::prelude::*;

pub mod compute;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

pub use instructions::*;

/// Programa de Transfer Hook associado (anti-baleia/anti-bot/blacklist).
/// No crate unificado, o hook e o PROPRIO programa: o mint customizavel aponta
/// a extensao TransferHook para `crate::ID`, e o Token-2022 reentra neste
/// programa via `fallback` -> `hook::execute_fallback` a cada transferencia.
pub const HOOK_PROGRAM_ID: Pubkey = crate::ID;

// Seeds das PDAs.
pub const INFO_SEED: &[u8] = b"info";
pub const FEECFG_SEED: &[u8] = b"feecfg";
pub const FEE_AUTH_SEED: &[u8] = b"fee_auth";
pub const BACKING_SEED: &[u8] = b"backing";
/// Config administrativa do modulo (carteira da Casa que recebe 1%).
pub const CUSTOM_CONFIG_SEED: &[u8] = b"custom_cfg";
