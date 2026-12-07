# Fase 2 — Token customizável on-chain (SPL / Token-2022)

> ✅ **IMPLEMENTADO.** Dois programas Anchor novos e independentes, que **não tocam**
> no `backed_token_factory` (ele continua 100% intacto). Ambos compilam para SBF
> (anchor 0.31.1 / solana 2.3.13).
>
> | Programa | Program ID | Papel |
> |---|---|---|
> | `custom_token_factory` | `9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix` | criação SPL/2022, metadados+categoria, revoke opcional, taxa, deflação, reflexão |
> | `custom_transfer_hook`  | `6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN` | hook de transferência: blacklist, anti-baleia, anti-bot |
>
> **Build:** `bash _wsl_build.sh custom_token_factory && bash _wsl_build.sh custom_transfer_hook`
> **Testes (host):** `npm run test:rust` (inclui `custom_token_factory`)
> **Testes (localnet):** `anchor test` (usa `tests/custom-token.ts`) — requer `npm install`
> **Deploy devnet:** `bash scripts/deploy-custom-devnet.sh`
>
> Instruções implementadas:
> - `custom_token_factory`: `create_custom_token`, `initialize_fee_config`, `harvest_fees`,
>   `distribute_fees`, `claim_reflection`.
> - `custom_transfer_hook`: `initialize_policy`, `initialize_extra_account_meta_list`,
>   `update_policy`, `set_exempt_wallets`, `transfer_hook` (execute via fallback).
>
> **ANTI LISTA NEGRA:** o hook **NÃO possui** blacklist nem allowlist — nenhuma carteira
> pode ser bloqueada, impedida de comprar ou ter compras canceladas (o mecanismo não existe
> no programa). Os únicos limites são de **quantidade/tempo** (anti-baleia/anti-bot), iguais
> para todos. `PolicyArgs` tem 5 campos (anti_whale, max_wallet, max_tx, anti_bot,
> anti_bot_window_slots) — sem `blacklist_enabled`.
>
> **Anti-baleia com isenção:** só o criador (authority) e as carteiras em `exempt_wallets`
> (**máx. 32**, definidas por `set_exempt_wallets`) podem ultrapassar `max_wallet`/`max_tx`.
> Espelhado no backend (`token_configs.anti_whale_exempt`) e no frontend.
>
> A config persistida na fase 1 (`POST /api/token-configs`) alimenta os args dessas
> instruções; após criar on-chain, chame `PATCH /api/token-configs/:id { onchainMint }`.
>
> **Limitação conhecida (combo taxa + hook):** transferir um mint que tem a extensão
> Transfer Hook, a partir de dentro de um programa, exige o helper
> `spl_token_2022::onchain::invoke_transfer_checked` (anexa as contas do hook). Por isso
> `distribute_fees`/`claim_reflection` — que fazem `transfer_checked` interno — funcionam
> plenamente para tokens **com taxa e SEM hook** (e o hook funciona pleno em tokens **sem taxa**).
> Para um token que habilite **taxa + hook ao mesmo tempo**, a coleta/distribuição on-chain
> precisa da variante com `invoke_transfer_checked` (follow-up pontual). Cada recurso,
> isoladamente, está completo e testável.
>
> O texto abaixo é a especificação de referência que guiou a implementação.

## Princípio

O token customizável é um **programa novo e separado** (`custom_token_factory`), com seu
próprio `program_id`. Ele **não** entra no fluxo do cofre/pool lastreado. A emissão não
trava supply nem cria pool — é um mint configurável clássico.

## Mapa config (backend) → on-chain

| Campo `token_configs`              | SPL Token            | Token-2022                                    |
|-----------------------------------|----------------------|-----------------------------------------------|
| `standard`                        | `spl_token`          | `spl_token_2022`                              |
| `name`/`symbol`/`image(url/uri)`  | Metaplex Metadata    | extensão `TokenMetadata` + `MetadataPointer`  |
| `category`                        | `additional_metadata` (chave `category`)                             |
| `transferFeeBps` + `feeRecipients`| ❌ (exige 2022)      | extensão `TransferFeeConfig` (fee → withheld) |
| `revokeMint`                      | `set_authority(MintTokens, None)`                                     |
| `revokeFreeze`                    | `set_authority(FreezeAccount, None)` (+0,1 SOL cobrado na UI)         |
| `revokeUpdate`                    | Metaplex `is_mutable=false` / 2022 `metadata update_authority = None` |
| `antiWhale`/`antiBot`/`blacklist` | **Transfer Hook** (só 2022) — ver abaixo                             |
| `reflection*`                     | **Transfer Hook** + acumulador de recompensas                        |

> `transfer_fee`, `deflation` e `reflection` **exigem Token-2022** — o backend já rejeita
> essas combinações em SPL (`INVALID_TOKEN_CONFIG`), e a UI trava o seletor. Reaproveite
> essa validação; não a duplique on-chain além do `require!` de segurança.

## Instrução `create_custom_token`

```rust
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateCustomTokenArgs {
    pub name: String,         // ≤ 32 bytes  (validar == backend)
    pub symbol: String,       // ≤ 10 bytes
    pub uri: String,          // ≤ 200 bytes (imagem imutável vive aqui/no JSON)
    pub decimals: u8,         // ≤ 9
    pub category: u8,         // 0 = crypto_currency, 1 = utility_token
    pub is_token_2022: bool,  // espelha `standard`
    pub initial_supply: u64,  // unidades mínimas
    // revogações
    pub revoke_mint: bool,
    pub revoke_freeze: bool,
    pub revoke_update: bool,
    // taxa (só 2022)
    pub transfer_fee_bps: u16,          // ≤ 1000
    pub fee_recipients: Vec<FeeShare>,  // Σ bps == 10_000, ≤ 4
    // mecânicas da taxa (frações da taxa, bps)
    pub deflation_burn_bps: u16,
    pub reflection_bps: u16,
    pub reflection_min_hold: u64,
    // limites (hook)
    pub anti_whale: bool, pub max_wallet_bps: u16, pub max_tx_bps: u16,
    pub anti_bot: bool,   pub anti_bot_window_blocks: u16,
    pub blacklist_enabled: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct FeeShare { pub wallet: Pubkey, pub bps: u16 }
```

### Fluxo (resumo)

1. **Validação pura** (espelha `validateTokenConfig` do backend):
   `require!(byte_len(name) <= 32, ...)`, `require!(Σ fee_recipients.bps == 10_000, ...)`,
   `require!(!needs_2022 || is_token_2022, ...)`, etc.
2. **Criar mint**:
   - SPL: `system::create_account` + `spl_token::initialize_mint2` (+ Metaplex metadata via CPI).
   - 2022: calcular `space` com as extensões escolhidas
     (`MetadataPointer`, `TransferFeeConfig` quando `transfer_fee_bps>0`), `create_account`,
     `metadata_pointer_initialize`, `transfer_fee_initialize`, `initialize_mint2`,
     `token_metadata_initialize` + `additional_metadata` `("category", ...)`.
     (Reaproveitar o padrão já existente em `create_backed_token.rs`.)
3. **Cunhar** `initial_supply` para a ATA do criador.
4. **Revogações condicionais** (só quando a flag for `true`):
   `if revoke_mint { set_authority(MintTokens, None) }` — idem Freeze/Update.
   > Diferença-chave vs. backed token: aqui a revogação é **opcional**.
5. **Hook (opcional)**: se `anti_whale || anti_bot || blacklist_enabled || reflection_bps>0`,
   inicializar a extensão `TransferHook` apontando para o programa `custom_transfer_hook`
   e criar a PDA `TokenPolicy` (ver abaixo).
6. `emit!(CustomTokenCreatedEvent { mint, creator, standard, category, transfer_fee_bps, ... })`.

### Segurança (obrigatório)

- `signer`/autoridade: só o `creator` (Signer) muta o mint; revogações assinadas pela PDA
  `mint_authority` (como em `create_backed_token`).
- Overflow: toda aritmética em `checked_add/checked_sub/checked_mul/checked_div`
  (fee = `amount.checked_mul(bps)?.checked_div(10_000)?`).
- Validar `ExtensionType` presentes após init; `require!` no estado final (ex.: se
  `revoke_mint`, `mint_authority.is_none()`).

## Programa `custom_transfer_hook` (anti-whale / anti-bot / blacklist / reflection)

Token-2022 chama `execute` do hook a cada transferência. Conta de política por mint:

```rust
#[account]
pub struct TokenPolicy {
    pub mint: Pubkey,
    pub max_wallet: u64,            // 0 = sem limite (derivado de max_wallet_bps * supply)
    pub max_tx: u64,               // 0 = sem limite
    pub launch_slot: u64,          // base do anti-bot
    pub anti_bot_window_blocks: u16,
    pub reflection_bps: u16,
    pub reflection_min_hold: u64,
    pub reflection_index: u128,    // acumulador global de recompensa por token
    pub authority: Pubkey,         // gestor da blacklist (ou None se imutável)
    pub bump: u8,
}
// Blacklist: PDA ["blacklist", mint, wallet] (existência = bloqueado) — escalável e barato.
```

`execute(ctx, amount)`:
1. `require!(!is_blacklisted(source) && !is_blacklisted(dest), Blacklisted)`.
2. anti-bot: `require!(clock.slot >= launch_slot + window || throttle_ok, AntiBot)`.
3. anti-whale: `require!(max_tx==0 || amount <= max_tx, MaxTxExceeded)` e
   `require!(max_wallet==0 || dest_balance.checked_add(amount)? <= max_wallet, MaxWalletExceeded)`.
4. reflection: `reflection_index` atualizado com a fração refletida da taxa retida;
   holders ≥ `reflection_min_hold` sacam via `claim_reflection` (pull, não push — evita custo
   de transferência por conta).

> **Deflação** = parte da taxa retida é enviada para burn (`burn` da conta de taxa) em vez de
> distribuída. É um parâmetro do coletor de taxa (`withdraw_withheld` → split burn/wallets/reflection).

## Instruções auxiliares (fase 2)

- `collect_fees(mint)` — `withdraw_withheld_tokens_from_accounts` → aplica split
  `deflation_burn_bps` (burn) / `reflection_bps` (índice) / restante → `fee_recipients`.
- `add_to_blacklist(mint, wallet)` / `remove_from_blacklist(...)` — exige `policy.authority`.
- `claim_reflection(mint, holder)` — paga `(index - holder_index) * balance`.

## Integração com o que já existe

- Após criar on-chain, o cliente faz `PATCH /api/token-configs/:id { onchainMint }`
  (rota e campo **já existem**) para vincular o mint à config persistida.
- O frontend (modo customizável) só precisa trocar o `onSave` por um fluxo que, além de
  persistir, monte a transação `create_custom_token` (Borsh manual, igual ao
  `doCreateToken` do `create_backed_token`) e depois faça o PATCH. Nada do fluxo lastreado muda.

## Checklist de deploy (devnet → mainnet)

- [ ] `anchor build` dos dois programas novos (`custom_token_factory`, `custom_transfer_hook`).
- [ ] Testes: criação SPL, criação 2022 c/ taxa, revogações opcionais, hook (whale/bot/blacklist), reflection claim.
- [ ] Deploy devnet; preencher `FACTORY_CUSTOM_DEVNET`/`HOOK_DEVNET` no `env.js` do frontend.
- [ ] Smoke on-chain + `PATCH onchainMint`.
- [ ] Auditoria de overflow e de autoridades antes de mainnet.
