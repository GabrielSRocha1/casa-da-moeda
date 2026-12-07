//! Modulo `pool` — Pool de Liquidez & Swap Interno (ex-crate `liquidity_pool`).
//!
//! Preco = reserve_balance / circulating_supply. Compra e venda nao alteram o
//! preco; so a injecao de lastro o eleva. A unica saida de lastro do
//! `reserve_vault` e `sell_tokens` (I1). A venda nunca e pausavel (I2). Taxa so
//! na compra, retida no `fee_vault` separado (I7).
//!
//! Portado para o crate unificado `verum_protocol`: sem `declare_id!` nem
//! `#[program]` (as instrucoes sao expostas pelo lib.rs do crate). Seeds
//! renomeadas: "config" -> "lp_config", "pool" -> "lp_pool".

pub mod errors;
pub mod events;
pub mod holder;
pub mod instructions;
pub mod math;
pub mod state;

pub use errors::*;
pub use events::*;
pub use instructions::*;
pub use state::*;
