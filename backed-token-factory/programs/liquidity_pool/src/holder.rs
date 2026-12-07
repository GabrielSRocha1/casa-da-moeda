//! Trava do titular (PROMPT_MESTRE v6, secoes 3 e 7).
//!
//! O titular aceito e UNICO e esta FIXADO no codigo: Util Atividade Web,
//! CNPJ 47.509.953/0001-43. O valor abaixo e o SHA-256 do dominio concatenado
//! com o CNPJ normalizado (apenas digitos), SEM salt. Nenhuma instrucao, de
//! nenhum papel, altera esta constante — nao existe `set_holder`.
//!
//! Qualquer pessoa confere o valor rodando `scripts/verify-holder-hash.mjs`,
//! e o teste `holder_hash_matches_cnpj` recalcula o hash on-chain.

use anchor_lang::solana_program::hash::hashv;

/// Dominio de separacao do hash do titular. Versionado para permitir uma
/// eventual v2 em um PROGRAMA NOVO (nunca por upgrade desta constante).
pub const HOLDER_DOMAIN: &[u8] = b"KIRYAT_HOLDER_V1";

/// CNPJ do unico titular aceito, normalizado (apenas digitos).
/// Util Atividade Web — 47.509.953/0001-43.
pub const AUTHORIZED_HOLDER_CNPJ: &str = "47509953000143";

/// SHA-256("KIRYAT_HOLDER_V1" || "47509953000143").
/// Conferido em build: 8289780847ba726c9a0e719b27ac380b4152da11233b805ab73b12a49f71f6f3
pub const AUTHORIZED_HOLDER_HASH: [u8; 32] = [
    130, 137, 120, 8, 71, 186, 114, 108, 154, 14, 113, 155, 39, 172, 56, 11, 65, 82, 218, 17, 35,
    59, 128, 90, 183, 59, 18, 164, 159, 113, 246, 243,
];

/// Recalcula o hash do titular a partir dos digitos do CNPJ. Usado pelo teste
/// de verificacao e disponivel para qualquer auditor reproduzir o valor fixo.
pub fn compute_holder_hash(cnpj_digits: &str) -> [u8; 32] {
    hashv(&[HOLDER_DOMAIN, cnpj_digits.as_bytes()]).to_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// O hash compilado corresponde ao CNPJ 47509953000143 (secao 14).
    #[test]
    fn holder_hash_matches_cnpj() {
        assert_eq!(
            compute_holder_hash(AUTHORIZED_HOLDER_CNPJ),
            AUTHORIZED_HOLDER_HASH
        );
    }

    /// Qualquer CNPJ diferente produz hash diferente (nao ha colisao trivial).
    #[test]
    fn other_cnpj_differs() {
        assert_ne!(
            compute_holder_hash("00000000000000"),
            AUTHORIZED_HOLDER_HASH
        );
    }
}
