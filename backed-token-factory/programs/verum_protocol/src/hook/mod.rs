//! Modulo `hook` — Transfer Hook do Token-2022 para a Casa da Moeda.
//!
//! Portado do programa `custom_transfer_hook` para o crate unificado `verum_protocol`.
//!
//! Aplica, a CADA transferencia do token customizavel:
//!   - Anti-baleia: limita valor por transacao e saldo maximo por carteira;
//!   - Anti-bot: trava transferencias de terceiros durante a janela pos-lancamento.
//!
//! ANTI LISTA NEGRA: este modulo NAO possui mecanismo de bloqueio por endereco
//! (sem blacklist, sem allowlist). Os unicos limites sao de QUANTIDADE/TEMPO
//! (anti-baleia/anti-bot), aplicados igualmente a todos (fora os isentos do anti-baleia).
//!
//! A politica vive na PDA ["policy", mint], gerida pelo criador (authority).

pub mod instructions;
pub mod state;

pub use instructions::*;
pub use state::*;

pub const POLICY_SEED: &[u8] = b"policy";
pub const META_LIST_SEED: &[u8] = b"extra-account-metas";
/// Carteiras isentas do anti-baleia (podem ultrapassar os limites). Max. 3.
pub const MAX_EXEMPT: usize = 3;
