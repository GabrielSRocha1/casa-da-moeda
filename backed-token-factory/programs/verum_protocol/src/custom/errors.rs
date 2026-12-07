use anchor_lang::prelude::*;

#[error_code]
#[derive(PartialEq, Eq)]
pub enum CustomError {
    #[msg("Nome invalido: maximo de 32 bytes (UTF-8).")]
    InvalidName,
    #[msg("Simbolo invalido: maximo de 10 bytes (UTF-8).")]
    InvalidSymbol,
    #[msg("URI invalida: maximo de 200 bytes (UTF-8).")]
    InvalidUri,
    #[msg("Casas decimais invalidas: maximo de 9.")]
    InvalidDecimals,
    #[msg("O supply inicial nao pode ser zero.")]
    ZeroSupply,
    #[msg("Categoria invalida: 0 = cripto moeda, 1 = utility token.")]
    InvalidCategory,
    #[msg("Taxa total invalida: minimo 100 bps (Casa 1%), maximo 1000 bps (10%).")]
    InvalidTransferFee,
    #[msg("Taxa de transferencia e hook exigem Token-2022.")]
    RequiresToken2022,
    #[msg("Parcela do usuario acima do maximo (900 bps = 9%).")]
    UserFeeTooHigh,
    #[msg("Carteiras recebedoras obrigatorias quando ha parcela do usuario.")]
    FeeRecipientsRequired,
    #[msg("Maximo de 4 carteiras recebedoras.")]
    TooManyFeeRecipients,
    #[msg("A soma dos bps das carteiras do usuario deve ser 10000.")]
    FeeSplitNot100,
    #[msg("Carteira da Casa nao corresponde a config on-chain.")]
    CasaRecipientMismatch,
    #[msg("Estouro aritmetico.")]
    MathOverflow,
    #[msg("Operacao nao autorizada.")]
    Unauthorized,
    #[msg("Nada a distribuir/sacar.")]
    NothingToDistribute,
    #[msg("Conta de taxa (fee config) nao corresponde ao mint.")]
    FeeConfigMismatch,
    #[msg("O preco inicial do lastro nao pode ser zero.")]
    ZeroPrice,
    #[msg("O aporte de lastro nao pode ser zero.")]
    ZeroDeposit,
    #[msg("Conta de lastro nao corresponde ao mint/quote informado.")]
    BackingMintMismatch,
}
