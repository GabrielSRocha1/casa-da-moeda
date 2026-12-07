use anchor_lang::prelude::*;

#[error_code]
#[derive(PartialEq, Eq)]
pub enum IssuerError {
    #[msg("O supply total nao pode ser zero.")]
    ZeroTotalSupply,
    #[msg("Supply total invalido: use exatamente 25.000.000, 50.000.000 ou 100.000.000.")]
    UnsupportedTotalSupply,
    #[msg("O preco inicial nao pode ser zero.")]
    ZeroInitialPrice,
    #[msg("O aporte inicial de lastro nao pode ser zero.")]
    ZeroInitialDeposit,
    #[msg("Casas decimais invalidas: maximo de 9.")]
    InvalidDecimals,
    #[msg("Nome invalido: maximo de 32 bytes (UTF-8).")]
    InvalidName,
    #[msg("Simbolo invalido: maximo de 10 bytes (UTF-8).")]
    InvalidSymbol,
    #[msg("URI invalida: maximo de 200 bytes (UTF-8).")]
    InvalidUri,
    #[msg("Estouro aritmetico no calculo dos montantes.")]
    MathOverflow,
    #[msg("Resultaria em zero tokens liberados; aumente o aporte ou reduza o preco.")]
    ZeroTokensReleased,
    #[msg("Tokens liberados excedem o supply total travado.")]
    ReleasedExceedsSupply,
    #[msg("Moeda de lastro (quote mint) nao autorizada na configuracao.")]
    QuoteMintNotAllowed,
    #[msg("Programa de Pool diferente do registrado na configuracao.")]
    InvalidPoolProgram,
    #[msg("Cofre de lastro do Pool nao e a ATA esperada (quote, pool).")]
    InvalidPoolQuoteVault,
    #[msg("Operacao nao autorizada.")]
    Unauthorized,
    #[msg("A autoridade de cunhagem (MintTokens) nao foi queimada.")]
    MintAuthorityNotBurned,
    #[msg("O mint possui freeze authority; deveria nascer sem nenhuma.")]
    FreezeAuthorityPresent,
    #[msg("Supply cunhado diferente do supply total esperado.")]
    SupplyMismatch,
    #[msg("O cofre travado nao recebeu 100% do supply.")]
    VaultNotFullyFunded,
}
