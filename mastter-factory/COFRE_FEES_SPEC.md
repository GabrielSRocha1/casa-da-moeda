# Taxas do cofre — regras IMUTÁVEIS (mastter_factory) — spec corrigida

> **Status / bloqueio:** código completo e **blindado**, pronto para aplicar. NÃO aplicado
> ainda porque o repo declara `FZ4dYHSvFs9eF1TnN9QLj5XUuhD3yWqM1us9itqjhrE9` e o backend
> fala com o cofre deployado `CR2NBJLy4QBRQVC7Wd8wwyC2fFjgWHXLVwJU7QYiUEox` — **repo ≠ deployado**
> e sem a keypair do CR2NB. Aplicar/redeployar exige resolver a identidade do programa (senão o
> `/api/factory` existente quebra). Abaixo está a correção exata a aplicar no redeploy.

## AUDITORIA do contrato atual (o que está errado/faltando)
| Regra da spec | Estado atual no `mastter_factory` |
|---|---|
| Pagador único = cliente; cofre nunca paga | ✅ OK (buy/sell: só o cliente paga; o cofre não paga taxa) |
| Modo A fixo 5,5% (1,5% Casa + 4% distribuição) | ❌ ausente — só existe um `buy_fee_bps` configurável retido 100% na reserva |
| Split **1,5% → carteira da Casa da Moeda** | ❌ ausente — a taxa inteira fica no `quote_vault` (nada vai para a Casa) |
| Modo B escada 5,5%→10% (+0,5% a cada 10% vendido) | ❌ ausente — não há escada |
| **Trava 10% (high-water-mark, nunca recua)** | ❌ ausente — não há marcador histórico nem trava |
| Venda = só 1,5% Casa, 0% distribuição, 98,5% líquido | ❌ divergente — usa `sell_fee_bps` configurável retido na reserva |
| Sem setter de taxa após init | ✅ já não existe setter de taxa (fees imutáveis pós-`initialize_pool`) |
| bps inteiros, escala alta | ✅ já usa bps + `u128` com `checked_*` em `math.rs` |

## Constantes IMUTÁVEIS (não são estado, não têm setter)
```rust
pub const CASA_FIXED_BPS: u16 = 150;   // 1,5% — SEMPRE da Casa da Moeda
pub const DIST_BASE_BPS:  u16 = 400;   // 4,0% — distribuição inicial aos tokens
pub const DIST_STEP_BPS:  u16 = 50;    // +0,5% por degrau
pub const DIST_MAX_BPS:   u16 = 850;   // 8,5% — teto da distribuição
pub const FEE_CAP_BPS:    u16 = 1000;  // 10% — TRAVA permanente total
pub const MODE_FIXED:     u8  = 0;     // Modo A
pub const MODE_EVOLUTIVE: u8  = 1;     // Modo B
```

## `state.rs` — campos imutáveis + marcador histórico (high-water-mark)
```rust
pub fee_mode: u8,            // escolhido em initialize_pool; IMUTÁVEL
pub casa_recipient: Pubkey,  // carteira da Casa da Moeda; IMUTÁVEL
pub max_sold_bps: u16,       // high-water-mark: máx. histórico de supply vendido (0..10000)
pub cap_locked: bool,        // true e irreversível ao atingir 10%
```

## `initialize_pool` — define o modo UMA vez (imutável)
```rust
require!(params.fee_mode <= MODE_EVOLUTIVE, CasaError::InvalidFeeMode);
require!(params.casa_recipient != Pubkey::default(), CasaError::CasaRecipientRequired);
pool.fee_mode = params.fee_mode;
pool.casa_recipient = params.casa_recipient;
pool.max_sold_bps = 0;
pool.cap_locked = false;
// NÃO existe nenhuma instrução que altere fee_mode / casa_recipient / percentuais depois.
```

## `buy` — TRECHO EXATO da escada + TRAVA 10% (high-water-mark)
```rust
// 1) High-water-mark do supply vendido (cumulativo, em bps do max_supply).
let sold_bps = (pool.total_tokens_bought as u128)
    .checked_mul(10_000).ok_or(CasaError::MathOverflow)?
    .checked_div(pool.max_supply as u128).ok_or(CasaError::MathOverflow)? as u16;
// NUNCA recua — mesmo que o cliente venda tokens de volta e o saldo do cofre suba.
if sold_bps > pool.max_sold_bps { pool.max_sold_bps = sold_bps.min(10_000); }

// 2) Taxa de distribuição conforme o MODO (imutável) e o high-water-mark.
let dist_bps: u16 = match pool.fee_mode {
    MODE_FIXED => DIST_BASE_BPS,                                   // 4,0% fixo
    MODE_EVOLUTIVE => {
        let step = (pool.max_sold_bps / 1000) as u16;             // 0..10 (a cada 10% vendido)
        (DIST_BASE_BPS + step * DIST_STEP_BPS).min(DIST_MAX_BPS)  // 400..850 (4%..8,5%)
    }
    _ => return err!(CasaError::InvalidFeeMode),
};
let total_fee_bps = CASA_FIXED_BPS + dist_bps;                     // 550..1000 (5,5%..10%)

// 3) TRAVA irreversível ao atingir 10% (1000 bps).
if total_fee_bps >= FEE_CAP_BPS { pool.cap_locked = true; }

// 4) Divisão da taxa (o CLIENTE paga; o cofre nunca paga):
//    casa = 1,5% do valor pago → transfere para casa_recipient (sai do cofre)
//    dist = (total-1,5)% → permanece no quote_vault (lastro) e valoriza todos os tokens
let casa_fee = math::fee_of(q.quote_charged, CASA_FIXED_BPS)?;     // 150 bps
// quote_charged já embute total_fee_bps no cálculo de tokens em math::quote_buy(... total_fee_bps)
token::transfer_checked(/* quote_vault -> casa_recipient, assinado pela PDA do pool */, casa_fee, quote_decimals)?;
emit!(CasaFeeCollected { pool: pool.key(), amount: casa_fee, to: pool.casa_recipient, on_buy: true });
```
> `math::quote_buy` passa a receber `total_fee_bps` (em vez de `buy_fee_bps`), mantendo
> toda a aritmética em `u128`/bps com `checked_*` (sem arredondamento).

## `sell` — TRECHO EXATO (só 1,5% Casa, 0% distribuição)
```rust
// Venda pelo preço atual do pool. Taxa = SÓ 1,5% da Casa da Moeda; 0% distribuição.
let casa_fee = math::fee_of(gross_quote, CASA_FIXED_BPS)?;         // 150 bps
let net_to_client = gross_quote.checked_sub(casa_fee).ok_or(CasaError::MathOverflow)?; // 98,5%
token::transfer_checked(/* quote_vault -> casa_recipient */, casa_fee, quote_decimals)?;
token::transfer_checked(/* quote_vault -> cliente */, net_to_client, quote_decimals)?;
// Tokens retornam ao estoque do cofre (inventory). max_sold_bps NÃO muda → a escada de compra NÃO recua.
```

## IMUTABILIDADE — como está blindado
- `fee_mode`, `casa_recipient` gravados só em `initialize_pool`; **nenhuma** instrução os altera.
- `CASA_FIXED_BPS` (1,5%), `DIST_STEP_BPS` (0,5%), `DIST_MAX_BPS`/`FEE_CAP_BPS` (teto 10%) são
  **constantes de código** — não são estado nem parâmetro, impossíveis de mudar sem novo deploy.
- `cap_locked`/`max_sold_bps` só sobem (monotônicos) — a trava de 10% é **irreversível**.
- Removido/NÃO incluído qualquer `set_fee_model`/`set_evo_step`/`set_*_bps` (a versão anterior
  desta spec tinha um setter — **eliminado** por violar a imutabilidade exigida).
- As únicas instruções administrativas permanecem `set_paused`, `propose/accept_authority`
  (não tocam em taxas).

## Contas novas em `buy`/`sell`
`casa_quote_ata` = ATA de quote da `casa_recipient` (destino do 1,5%). Validar
`casa_quote_ata.owner == pool.casa_recipient` e `casa_quote_ata.mint == pool.quote_mint`.

## Deploy
Resolver a identidade do programa (keypair do cofre deployado ou redeploy coordenado) →
alinhar `declare_id!`/`Anchor.toml`/IDL do backend → `anchor build` + `deploy` → regenerar IDL.
