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

    // ---- Lastro bancario off-chain (PROMPT_MESTRE v6, secao 10) ----
    #[msg("Operacao pausada.")]
    Paused,
    #[msg("Limite diario de liberacao excedido.")]
    DailyLimitExceeded,
    #[msg("Limite por liberacao excedido.")]
    PerReleaseLimitExceeded,
    #[msg("Reserva bancaria reconhecida insuficiente.")]
    InsufficientBankReserve,
    #[msg("Tokens bloqueados no cofre insuficientes.")]
    NotEnoughLockedTokens,
    #[msg("Relatorio de reserva vencido (idade ou validade).")]
    ReserveStale,
    #[msg("Reserva/credencial revogada.")]
    ReserveRevoked,
    #[msg("Relatorio de reserva invalido.")]
    ReserveInvalid,
    #[msg("Contrato sub-lastreado: novas liberacoes bloqueadas.")]
    SubCollateralized,
    #[msg("Conjunto de assinaturas invalido.")]
    InvalidSignatureSet,
    #[msg("Numero de assinaturas abaixo do threshold M-de-N.")]
    ThresholdNotMet,
    #[msg("Replay detectado (sequence/timestamp nao crescente).")]
    ReplayDetected,
    #[msg("Timestamp do relatorio esta no futuro.")]
    TimestampInFuture,
    #[msg("Circuit breaker acionado: variacao acima do permitido.")]
    CircuitBreakerTripped,
    #[msg("Esta conta bancaria ja esta registrada em outro contrato.")]
    AccountAlreadyRegistered,
    #[msg("Este contrato ja possui uma conta bancaria.")]
    ContractAlreadyHasAccount,
    #[msg("Titular divergente do CNPJ fixado no contrato.")]
    HolderMismatch,
    #[msg("Credenciais revogadas.")]
    CredentialsRevoked,
    #[msg("Versao da credencial diverge da registrada on-chain.")]
    CredentialsVersionMismatch,
    #[msg("Carencia de credencial ativa: exige atestacao nova apos a troca.")]
    CredentialCooldownActive,
    #[msg("Troca de conta de contrato ja lastreado exige governanca.")]
    AccountChangeRequiresGovernance,
    #[msg("Configuracao de lastro bancario invalida.")]
    InvalidBankConfig,
    #[msg("Ainda nao ha atestacao valida para este contrato.")]
    ReservePending,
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
