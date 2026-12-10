use crate::pool::math::MathError;
use anchor_lang::prelude::*;

#[error_code]
pub enum PoolError {
    #[msg("Valor deve ser maior que zero.")]
    ZeroAmount,
    #[msg("Operacao resultaria em zero.")]
    ZeroOutput,
    #[msg("Estouro aritmetico.")]
    MathOverflow,
    #[msg("Divisao por zero.")]
    DivByZero,
    #[msg("Operacao nao autorizada.")]
    Unauthorized,
    #[msg("Taxa acima do limite (maximo 5%).")]
    InvalidFeeBps,
    #[msg("Decimais do token invalidos (maximo 9).")]
    InvalidDecimals,
    #[msg("Preco inicial invalido.")]
    InvalidPrice,
    #[msg("Deposito inicial invalido.")]
    InvalidDeposit,
    #[msg("Token e lastro nao podem ser o mesmo mint.")]
    SameMint,
    #[msg("Moeda de lastro nao esta na allowlist.")]
    ReserveMintNotAllowed,
    #[msg("Lista de lastros permitidos cheia (maximo 8).")]
    AllowlistFull,
    #[msg("Emissor (issuer) invalido: assinatura da Casa da Moeda ausente.")]
    InvalidIssuer,
    #[msg("A mint authority do token nao foi queimada.")]
    MintAuthorityNotBurned,
    #[msg("O token possui freeze authority.")]
    FreezeAuthorityPresent,
    #[msg("Supply cunhado difere do cofre travado (100% deve estar no cofre).")]
    SupplyMismatch,
    #[msg("Tokens liberados invalidos (0 < liberados <= supply).")]
    InvalidReleased,
    #[msg("Extensao Token-2022 proibida (so MetadataPointer/TokenMetadata sao permitidas).")]
    ForbiddenTokenExtension,
    #[msg("Slippage excedido.")]
    SlippageExceeded,
    #[msg("Compras e injecoes estao pausadas.")]
    BuyPaused,
    #[msg("Sem circulante: injecao bloqueada para evitar fundos orfaos.")]
    NoCirculatingSupply,
    #[msg("Reserva de lastro insuficiente.")]
    InsufficientReserve,
    #[msg("Estoque de tokens no cofre insuficiente.")]
    InsufficientInventory,
    #[msg("Nao ha rotacao de fee_authority pendente para esta conta.")]
    NotPendingFeeAuthority,
    #[msg("Contabilidade interna divergente do saldo do cofre.")]
    AccountingMismatch,
}

impl From<MathError> for PoolError {
    fn from(e: MathError) -> Self {
        match e {
            MathError::Overflow => PoolError::MathOverflow,
            MathError::DivByZero => PoolError::DivByZero,
            MathError::ZeroAmount => PoolError::ZeroAmount,
            MathError::ZeroOutput => PoolError::ZeroOutput,
        }
    }
}

pub fn merr(e: MathError) -> anchor_lang::error::Error {
    PoolError::from(e).into()
}
