//! vault — modulo portado de `mastter_factory`.
//!
//! Cofre de Cunhagem Evolutiva (pool unico):
//! - O token nasce com teto de supply programado e supply 0.
//! - Fase 1: cada compra cunha tokens ao preco fixo (dinheiro entra, token sai).
//! - Ao cunhar o ultimo token, a autoridade de cunhagem e revogada para sempre
//!   e o preco passa a ser `USDC no cofre / tokens em circulacao`.
//! - USDC pode ser depositado a qualquer momento sem gerar tokens.
//! - USDC so sai do cofre por venda de tokens. Nao ha funcao de saque.
//!
//! Portado para o crate unificado `verum_protocol`: sem `declare_id!` e sem
//! `#[program]` — as instrucoes sao `pub fn` normais, expostas pelo lib.rs.
//! A instrucao `initialize_pool` e exposta como `vault_initialize_pool` para
//! evitar colisao com o modulo `pool`.

use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod math;
pub mod state;

pub use errors::*;
pub use events::*;
pub use instructions::*;
pub use math::*;
pub use state::*;
