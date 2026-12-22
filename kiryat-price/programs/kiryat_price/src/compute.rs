//! Calculo PURO do Kiryat Global Price: recebe os bytes das contas e devolve os numeros.
//!
//! Nada aqui e digitado por ninguem. Toda conta e validada (programa dono, layout, mint e
//! endereco derivado) antes de valer; conta que nao passa DERRUBA a instrucao, e o dado
//! anterior simplesmente envelhece ate vencer.

use anchor_lang::prelude::*;

pub const SPL_TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const SPL_TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

/// sha256("account:Pool")[0..8] — conta `Pool` do modulo vault do verum_protocol.
pub const POOL_DISCRIMINATOR: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];
pub const POOL_LEN: usize = 387;
pub const POOL_SEED: &[u8] = b"mf_pool";
pub const TOKEN_VAULT_SEED: &[u8] = b"token_vault";
pub const QUOTE_VAULT_SEED: &[u8] = b"quote_vault";

/// Taxa TOTAL cobrada na venda pelo cofre (constante de codigo do verum_protocol:
/// CASA_FIXED_BPS 100 + EXTRA_FEE_BPS 100). Enquanto for maior que zero, devolver 1 token
/// nao rende 1 dolar, e o valor de resgate NAO e publicado.
pub const VAULT_SELL_FEE_BPS: u16 = 200;
/// initial_price do cofre = unidades atomicas da reserva por token inteiro x 1e9.
pub const PRICE_SCALE: u128 = 1_000_000_000;
/// 1,00 dolar em micro-dolares.
pub const ONE_USD_MICROS: u64 = 1_000_000;
pub const BPS_100_PERCENT: u64 = 10_000;
/// Com ate 12 casas, u64::MAX x 10^12 x 10^4 cabe em u128: a conta da cobertura nunca estoura.
/// (O cofre do verum_protocol aceita no maximo 9 casas no token.)
pub const MAX_DECIMALS: u8 = 12;

#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    /// Feed desativado pela autoridade (ou nunca calculado).
    Unavailable = 0,
    Covered = 1,
    Undercovered = 2,
    NoCirculation = 3,
    Unverified = 4,
}

#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Reason {
    None = 0,
    ReserveNotOfficialUsd = 1,
    ReserveVaultFrozen = 2,
    RedemptionNotOneToOne = 3,
    NoTokensInCirculation = 4,
    CoverageBelow100 = 5,
    FeedInactive = 6,
}

#[error_code]
#[derive(PartialEq, Eq)]
pub enum PriceError {
    #[msg("Somente a autoridade pode executar esta instrucao")]
    Unauthorized,
    #[msg("Mint invalido: nao pertence a um programa de token ou nao esta inicializado")]
    InvalidMint,
    #[msg("Cofre invalido: nao pertence ao programa da plataforma")]
    VaultWrongOwner,
    #[msg("Cofre invalido: layout inesperado")]
    VaultBadLayout,
    #[msg("Cofre invalido: aponta para outro mint")]
    VaultMintMismatch,
    #[msg("Conta nao e o endereco derivado esperado")]
    AddressNotDerived,
    #[msg("Conta de tokens travados invalida")]
    TokenVaultInvalid,
    #[msg("Conta de reserva invalida")]
    ReserveVaultInvalid,
    #[msg("Supply inconsistente: travado maior que o total")]
    SupplyInconsistent,
    #[msg("Casas decimais fora do limite")]
    DecimalsOutOfRange,
    #[msg("Lista de dolares oficiais invalida")]
    InvalidUsdMints,
    #[msg("Idade maxima invalida")]
    InvalidMaxAge,
    #[msg("Nao ha transferencia de autoridade pendente para esta carteira")]
    NoPendingAuthority,
    #[msg("Conta nao corresponde a registrada neste feed")]
    AccountMismatch,
    #[msg("Feed desativado")]
    FeedInactive,
}

pub struct Raw<'a> {
    pub key: Pubkey,
    pub owner: Pubkey,
    pub data: &'a [u8],
}

pub struct Inputs<'a> {
    /// Programa da plataforma (verum_protocol) dono dos cofres, vindo da configuracao.
    pub vault_program: Pubkey,
    pub mint: Raw<'a>,
    pub pool: Raw<'a>,
    pub token_vault: Raw<'a>,
    pub quote_vault: Raw<'a>,
    /// USDC/USDT oficiais registrados pela autoridade.
    pub usd_mints: &'a [Pubkey],
    /// Taxa de venda do contrato lido (VAULT_SELL_FEE_BPS em producao).
    pub sell_fee_bps: u16,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Snapshot {
    pub reserve_mint: Pubkey,
    pub token_decimals: u8,
    pub reserve_decimals: u8,
    pub total_supply: u64,
    pub locked_in_pool: u64,
    pub available_for_sale: u64,
    pub circulating: u64,
    /// Unidades atomicas do dolar de reserva. 0 quando a reserva nao e dolar oficial.
    pub reserve_usd: u64,
    pub has_coverage: bool,
    /// Centesimos de ponto percentual, arredondado PARA BAIXO (10_000 = 100,00%).
    pub coverage_bps: u64,
    /// Micro-dolares. 0 = valor NAO publicado.
    pub redemption_value_usd: u64,
    pub status: Status,
    pub reason: Reason,
}

fn u64_at(d: &[u8], o: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[o..o + 8]);
    u64::from_le_bytes(b)
}
fn key_at(d: &[u8], o: usize) -> Pubkey {
    let mut b = [0u8; 32];
    b.copy_from_slice(&d[o..o + 32]);
    Pubkey::new_from_array(b)
}
fn is_token_program(p: &Pubkey) -> bool {
    *p == SPL_TOKEN || *p == SPL_TOKEN_2022
}

/// Endereco do cofre de um mint: PDA ["mf_pool", mint] do programa da plataforma.
pub fn pool_address(vault_program: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[POOL_SEED, mint.as_ref()], vault_program).0
}

/// Reserva / circulante, em centesimos de ponto percentual, sem arredondar para cima.
pub fn coverage_bps(reserve: u64, reserve_decimals: u8, circulating: u64, token_decimals: u8) -> Option<u64> {
    if circulating == 0 {
        return None;
    }
    let num = (reserve as u128)
        .checked_mul(10u128.checked_pow(token_decimals as u32)?)?
        .checked_mul(BPS_100_PERCENT as u128)?;
    let den = (circulating as u128).checked_mul(10u128.checked_pow(reserve_decimals as u32)?)?;
    Some(u64::try_from(num / den).unwrap_or(u64::MAX))
}

pub fn evaluate(i: &Inputs) -> std::result::Result<Snapshot, PriceError> {
    // 1) mint: de um programa de token e inicializado
    if !is_token_program(&i.mint.owner) || i.mint.data.len() < 82 || i.mint.data[45] != 1 {
        return Err(PriceError::InvalidMint);
    }
    let total_supply = u64_at(i.mint.data, 36);
    let token_decimals = i.mint.data[44];

    // 2) cofre: do programa da plataforma, com o layout esperado, deste mint, no endereco derivado
    if i.pool.owner != i.vault_program {
        return Err(PriceError::VaultWrongOwner);
    }
    let p = i.pool.data;
    if p.len() < POOL_LEN || p[..8] != POOL_DISCRIMINATOR {
        return Err(PriceError::VaultBadLayout);
    }
    if key_at(p, 72) != i.mint.key {
        return Err(PriceError::VaultMintMismatch);
    }
    let derive = |seeds: &[&[u8]]| Pubkey::create_program_address(seeds, &i.vault_program).ok();
    if derive(&[POOL_SEED, i.mint.key.as_ref(), &[p[384]]]) != Some(i.pool.key) {
        return Err(PriceError::AddressNotDerived);
    }
    let tv_ok = derive(&[TOKEN_VAULT_SEED, i.pool.key.as_ref(), &[p[385]]]) == Some(i.token_vault.key);
    let qv_ok = derive(&[QUOTE_VAULT_SEED, i.pool.key.as_ref(), &[p[386]]]) == Some(i.quote_vault.key);
    if !tv_ok || !qv_ok || key_at(p, 136) != i.token_vault.key || key_at(p, 168) != i.quote_vault.key {
        return Err(PriceError::AddressNotDerived);
    }
    let reserve_mint = key_at(p, 104);
    let reserve_decimals = p[201];
    let initial_price = u64_at(p, 218);
    let minting_completed = p[326] == 1;
    let paused = p[335] == 1;
    if token_decimals > MAX_DECIMALS || reserve_decimals > MAX_DECIMALS || p[200] != token_decimals {
        return Err(PriceError::DecimalsOutOfRange);
    }

    // 3) tokens travados: mesmo programa do mint, deste mint, controlados pelo cofre
    let tv = i.token_vault.data;
    if i.token_vault.owner != i.mint.owner || tv.len() < 165 || key_at(tv, 0) != i.mint.key || key_at(tv, 32) != i.pool.key || tv[108] == 0 {
        return Err(PriceError::TokenVaultInvalid);
    }
    // 4) reserva: de um programa de token, do mint de reserva do cofre, controlada pelo cofre
    let qv = i.quote_vault.data;
    if !is_token_program(&i.quote_vault.owner) || qv.len() < 165 || key_at(qv, 0) != reserve_mint || key_at(qv, 32) != i.pool.key || qv[108] == 0 {
        return Err(PriceError::ReserveVaultInvalid);
    }

    let locked_in_pool = u64_at(tv, 64);
    if locked_in_pool > total_supply {
        return Err(PriceError::SupplyInconsistent);
    }
    let circulating = total_supply - locked_in_pool;
    let token_vault_frozen = tv[108] == 2;
    let available_for_sale = if token_vault_frozen || paused { 0 } else { locked_in_pool };

    let mut s = Snapshot {
        reserve_mint,
        token_decimals,
        reserve_decimals,
        total_supply,
        locked_in_pool,
        available_for_sale,
        circulating,
        reserve_usd: 0,
        has_coverage: false,
        coverage_bps: 0,
        redemption_value_usd: 0,
        status: Status::Unverified,
        reason: Reason::None,
    };

    // 5) a reserva so conta como dolar se for USDC/USDT oficial registrado
    if !i.usd_mints.contains(&reserve_mint) {
        s.reason = Reason::ReserveNotOfficialUsd;
        return Ok(s);
    }
    s.reserve_usd = u64_at(qv, 64);
    if circulating == 0 {
        s.status = Status::NoCirculation;
        s.reason = Reason::NoTokensInCirculation;
        return Ok(s);
    }
    let cov = coverage_bps(s.reserve_usd, reserve_decimals, circulating, token_decimals).ok_or(PriceError::DecimalsOutOfRange)?;
    s.has_coverage = true;
    s.coverage_bps = cov;
    if qv[108] == 2 {
        s.reason = Reason::ReserveVaultFrozen;
        return Ok(s);
    }
    if cov < BPS_100_PERCENT {
        s.status = Status::Undercovered;
        s.reason = Reason::CoverageBelow100;
        return Ok(s);
    }
    // Regra de 1 dolar: alem da cobertura, devolver 1 token precisa render 1 dolar no contrato.
    let one_usd_price = 10u128.checked_pow(reserve_decimals as u32).and_then(|u| u.checked_mul(PRICE_SCALE));
    let one_to_one = i.sell_fee_bps == 0 && !minting_completed && one_usd_price == Some(initial_price as u128);
    if !one_to_one {
        s.reason = Reason::RedemptionNotOneToOne;
        return Ok(s);
    }
    s.status = Status::Covered;
    s.redemption_value_usd = ONE_USD_MICROS;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROGRAM: Pubkey = pubkey!("2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG");
    const USDC: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
    const ONE: u64 = 1_000_000; // 6 casas

    #[derive(Clone)]
    struct Fx {
        mint: Pubkey,
        pool: Pubkey,
        token_vault: Pubkey,
        quote_vault: Pubkey,
        mint_owner: Pubkey,
        mint_data: Vec<u8>,
        pool_owner: Pubkey,
        pool_data: Vec<u8>,
        tv_owner: Pubkey,
        tv_data: Vec<u8>,
        qv_owner: Pubkey,
        qv_data: Vec<u8>,
        usd: Vec<Pubkey>,
        fee: u16,
    }
    fn token_account(mint: &Pubkey, owner: &Pubkey, amount: u64, state: u8) -> Vec<u8> {
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&amount.to_le_bytes());
        d[108] = state;
        d
    }
    /// Cofre coerente: 1.000 emitidos, 900 travados, 100 em circulacao, 100 USDC de reserva, preco inicial 1 USDC.
    fn fx() -> Fx {
        let mint = Pubkey::new_unique();
        let (pool, pb) = Pubkey::find_program_address(&[POOL_SEED, mint.as_ref()], &PROGRAM);
        let (token_vault, tb) = Pubkey::find_program_address(&[TOKEN_VAULT_SEED, pool.as_ref()], &PROGRAM);
        let (quote_vault, qb) = Pubkey::find_program_address(&[QUOTE_VAULT_SEED, pool.as_ref()], &PROGRAM);
        let mut m = vec![0u8; 82];
        m[36..44].copy_from_slice(&(1_000 * ONE).to_le_bytes());
        m[44] = 6;
        m[45] = 1;
        let mut p = vec![0u8; POOL_LEN];
        p[..8].copy_from_slice(&POOL_DISCRIMINATOR);
        p[72..104].copy_from_slice(mint.as_ref());
        p[104..136].copy_from_slice(USDC.as_ref());
        p[136..168].copy_from_slice(token_vault.as_ref());
        p[168..200].copy_from_slice(quote_vault.as_ref());
        p[200] = 6;
        p[201] = 6;
        p[218..226].copy_from_slice(&((ONE as u128 * PRICE_SCALE) as u64).to_le_bytes());
        p[384] = pb;
        p[385] = tb;
        p[386] = qb;
        Fx {
            mint,
            pool,
            token_vault,
            quote_vault,
            mint_owner: SPL_TOKEN,
            mint_data: m,
            pool_owner: PROGRAM,
            pool_data: p,
            tv_owner: SPL_TOKEN,
            tv_data: token_account(&mint, &pool, 900 * ONE, 1),
            qv_owner: SPL_TOKEN,
            qv_data: token_account(&USDC, &pool, 100 * ONE, 1),
            usd: vec![USDC],
            fee: VAULT_SELL_FEE_BPS,
        }
    }
    fn run(f: &Fx) -> std::result::Result<Snapshot, PriceError> {
        evaluate(&Inputs {
            vault_program: PROGRAM,
            mint: Raw { key: f.mint, owner: f.mint_owner, data: &f.mint_data },
            pool: Raw { key: f.pool, owner: f.pool_owner, data: &f.pool_data },
            token_vault: Raw { key: f.token_vault, owner: f.tv_owner, data: &f.tv_data },
            quote_vault: Raw { key: f.quote_vault, owner: f.qv_owner, data: &f.qv_data },
            usd_mints: &f.usd,
            sell_fee_bps: f.fee,
        })
    }
    fn set_reserve(f: &mut Fx, v: u64) {
        f.qv_data[64..72].copy_from_slice(&v.to_le_bytes());
    }
    fn set_locked(f: &mut Fx, v: u64) {
        f.tv_data[64..72].copy_from_slice(&v.to_le_bytes());
    }

    #[test]
    fn numeros_saem_das_contas() {
        let s = run(&fx()).unwrap();
        assert_eq!((s.total_supply, s.locked_in_pool, s.available_for_sale, s.circulating, s.reserve_usd), (1_000 * ONE, 900 * ONE, 900 * ONE, 100 * ONE, 100 * ONE));
        assert!(s.has_coverage);
        assert_eq!(s.coverage_bps, 10_000);
        assert_eq!(s.reserve_mint, USDC);
    }

    #[test]
    fn cobertura_100_com_taxa_de_venda_nao_publica_valor() {
        let s = run(&fx()).unwrap();
        assert_eq!((s.status, s.reason, s.redemption_value_usd), (Status::Unverified, Reason::RedemptionNotOneToOne, 0));
    }

    #[test]
    fn covered_so_com_cobertura_e_resgate_um_para_um() {
        let mut f = fx();
        f.fee = 0;
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.reason, s.redemption_value_usd), (Status::Covered, Reason::None, ONE_USD_MICROS));
        // acima de 100% continua COVERED, e o valor nunca passa de 1,00
        set_reserve(&mut f, 250 * ONE);
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.coverage_bps, s.redemption_value_usd), (Status::Covered, 25_000, ONE_USD_MICROS));
        // fase 2 do cofre (preco = reserva / circulante): nao e resgate fixo de 1 dolar
        let mut g = f.clone();
        g.pool_data[326] = 1;
        assert_eq!(run(&g).unwrap().reason, Reason::RedemptionNotOneToOne);
        // preco inicial diferente de 1 dolar
        let mut g = f.clone();
        g.pool_data[218..226].copy_from_slice(&((ONE as u128 / 2 * PRICE_SCALE) as u64).to_le_bytes());
        assert_eq!((run(&g).unwrap().status, run(&g).unwrap().redemption_value_usd), (Status::Unverified, 0));
    }

    #[test]
    fn abaixo_de_100_e_undercovered_e_arredonda_para_baixo() {
        let mut f = fx();
        f.fee = 0;
        set_reserve(&mut f, 100 * ONE - 1);
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.reason, s.coverage_bps, s.redemption_value_usd), (Status::Undercovered, Reason::CoverageBelow100, 9_999, 0));
        set_reserve(&mut f, 0);
        assert_eq!(run(&f).unwrap().coverage_bps, 0);
    }

    #[test]
    fn zero_circulante() {
        let mut f = fx();
        set_locked(&mut f, 1_000 * ONE);
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.reason, s.has_coverage, s.circulating, s.redemption_value_usd), (Status::NoCirculation, Reason::NoTokensInCirculation, false, 0, 0));
    }

    #[test]
    fn cofre_congelado_ou_pausado_nao_tem_nada_disponivel() {
        let mut f = fx();
        f.tv_data[108] = 2;
        let s = run(&f).unwrap();
        assert_eq!((s.available_for_sale, s.locked_in_pool), (0, 900 * ONE));
        let mut f = fx();
        f.pool_data[335] = 1;
        assert_eq!(run(&f).unwrap().available_for_sale, 0);
    }

    #[test]
    fn reserva_congelada_nao_vale_como_cobertura_utilizavel() {
        let mut f = fx();
        f.fee = 0;
        f.qv_data[108] = 2;
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.reason, s.redemption_value_usd), (Status::Unverified, Reason::ReserveVaultFrozen, 0));
    }

    #[test]
    fn reserva_que_nao_e_dolar_oficial_nao_conta() {
        let mut f = fx();
        f.fee = 0;
        f.usd = vec![Pubkey::new_unique()];
        let s = run(&f).unwrap();
        assert_eq!((s.status, s.reason, s.reserve_usd, s.has_coverage), (Status::Unverified, Reason::ReserveNotOfficialUsd, 0, false));
        f.usd = vec![];
        assert_eq!(run(&f).unwrap().reason, Reason::ReserveNotOfficialUsd);
    }

    #[test]
    fn conta_falsa_derruba_a_leitura() {
        let other = Pubkey::new_unique();
        // cofre de outro programa
        let mut f = fx();
        f.pool_owner = other;
        assert_eq!(run(&f), Err(PriceError::VaultWrongOwner));
        // layout
        let mut f = fx();
        f.pool_data[0] ^= 1;
        assert_eq!(run(&f), Err(PriceError::VaultBadLayout));
        let mut f = fx();
        f.pool_data.truncate(100);
        assert_eq!(run(&f), Err(PriceError::VaultBadLayout));
        // cofre de outro mint
        let mut f = fx();
        f.pool_data[72..104].copy_from_slice(other.as_ref());
        assert_eq!(run(&f), Err(PriceError::VaultMintMismatch));
        // conta com dados de cofre validos, mas em endereco que nao e o derivado
        let mut f = fx();
        f.pool = other;
        assert_eq!(run(&f), Err(PriceError::AddressNotDerived));
        // conta de tokens em outro endereco (mesmo que o cofre a aponte)
        let mut f = fx();
        f.token_vault = other;
        f.pool_data[136..168].copy_from_slice(other.as_ref());
        assert_eq!(run(&f), Err(PriceError::AddressNotDerived));
        let mut f = fx();
        f.quote_vault = other;
        assert_eq!(run(&f), Err(PriceError::AddressNotDerived));
        // conta de tokens que o cofre nao controla / de outro mint / de outro programa / nao inicializada
        for edit in [0usize, 1, 2, 3] {
            let mut f = fx();
            match edit {
                0 => f.tv_data[32..64].copy_from_slice(other.as_ref()),
                1 => f.tv_data[0..32].copy_from_slice(other.as_ref()),
                2 => f.tv_owner = other,
                _ => f.tv_data[108] = 0,
            }
            assert_eq!(run(&f), Err(PriceError::TokenVaultInvalid));
        }
        for edit in [0usize, 1, 2, 3] {
            let mut f = fx();
            match edit {
                0 => f.qv_data[32..64].copy_from_slice(other.as_ref()),
                1 => f.qv_data[0..32].copy_from_slice(other.as_ref()),
                2 => f.qv_owner = other,
                _ => f.qv_data[108] = 0,
            }
            assert_eq!(run(&f), Err(PriceError::ReserveVaultInvalid));
        }
        // mint de outro programa / nao inicializado
        let mut f = fx();
        f.mint_owner = other;
        assert_eq!(run(&f), Err(PriceError::InvalidMint));
        let mut f = fx();
        f.mint_data[45] = 0;
        assert_eq!(run(&f), Err(PriceError::InvalidMint));
        // travado maior que o total
        let mut f = fx();
        set_locked(&mut f, 1_000 * ONE + 1);
        assert_eq!(run(&f), Err(PriceError::SupplyInconsistent));
    }

    #[test]
    fn token_2022_e_aceito_com_conta_estendida() {
        let mut f = fx();
        f.mint_owner = SPL_TOKEN_2022;
        f.tv_owner = SPL_TOKEN_2022;
        f.tv_data.extend_from_slice(&[2u8; 40]);
        assert_eq!(run(&f).unwrap().circulating, 100 * ONE);
        // conta de tokens no programa errado em relacao ao mint
        f.tv_owner = SPL_TOKEN;
        assert_eq!(run(&f), Err(PriceError::TokenVaultInvalid));
    }

    #[test]
    fn cobertura_com_casas_diferentes_e_valores_extremos() {
        // token com 9 casas, reserva com 6: 4,9 tokens e 4,9 USDC = 100,00%
        assert_eq!(coverage_bps(4_900_000, 6, 4_900_000_000, 9), Some(10_000));
        assert_eq!(coverage_bps(4_899_999, 6, 4_900_000_000, 9), Some(9_999));
        assert_eq!(coverage_bps(1, 6, 0, 9), None);
        // supply de 18 trilhoes com 6 casas nao estoura
        assert_eq!(coverage_bps(u64::MAX, 6, 1, 6), Some(u64::MAX));
        assert_eq!(coverage_bps(1, 6, u64::MAX, 6), Some(0));
        // no limite de casas a conta nao estoura; alem dele, devolve None em vez de um numero errado
        assert_eq!(coverage_bps(u64::MAX, 0, u64::MAX, MAX_DECIMALS), Some(10_000 * 10u64.pow(MAX_DECIMALS as u32)));
        assert_eq!(coverage_bps(u64::MAX, MAX_DECIMALS, u64::MAX, 0), Some(0));
        assert_eq!(coverage_bps(u64::MAX, 0, u64::MAX, 30), None);
    }

    #[test]
    fn endereco_do_cofre_e_derivado_do_mint() {
        let f = fx();
        assert_eq!(pool_address(&PROGRAM, &f.mint), f.pool);
    }
}
