# backed_token_factory — Casa da Moeda Master Digital

Fábrica Anchor (Solana) que **cria e cunha com segurança um token SPL Token-2022
de oferta fixa e lastro garantido**, trava **100% do supply** no cofre do Pool e
inicializa o Pool por CPI. O programa **não faz mais nada**.

> Token-2022 • Anchor 0.31.1 • Agave/Solana 2.3.x • Rust (host 1.100, SBF 1.84)

---

## 1. O que a fábrica garante

- **Oferta fixa**: supply ∈ {25.000.000, 50.000.000, 100.000.000}, cunhado 100%
  de uma só vez, na criação.
- **100% travado** no cofre do Pool (`locked_token_vault` = ATA do mint cujo dono
  é a PDA `["pool", mint]` do programa do Pool). **Zero vesting**: nada vai para
  fundador, equipe ou tesouraria.
- **Autoridades queimadas**: Mint Authority → `None`, Freeze Authority nunca
  existe (`None` desde o nascimento), Metadata Pointer authority → `None`,
  update authority dos metadados → `None`. Resultado: **impossível** cunhar mais,
  congelar carteiras ou trocar nome/símbolo/imagem.
- **Metadados embutidos** no próprio mint (padrão Token-2022 `MetadataPointer` +
  `TokenMetadata`), **sem Metaplex**. Apenas a URI aponta para o JSON externo.
- **Só a fábrica cria pools**: a CPI `initialize_pool` é assinada pela PDA
  `["factory"]`; o Pool exige essa assinatura.

## 2. Estrutura do workspace

```
backed-token-factory/
├── Anchor.toml                 # localnet (testes) + devnet (deploy)
├── Cargo.toml                  # workspace
├── .cargo/config.toml          # resolver.incompatible-rust-versions = fallback
├── package.json / tsconfig.json
├── programs/
│   ├── backed_token_factory/   # a fábrica
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── compute.rs       # logica PURA + testes Rust
│   │       ├── state.rs         # Config
│   │       ├── errors.rs        # ErrorCode (mensagens em PT)
│   │       ├── events.rs        # TokenMintedAndLockedEvent
│   │       └── instructions/
│   │           ├── config.rs            # initialize_config / update_config
│   │           └── create_backed_token.rs
│   └── pool_stub/              # DUBLE DE TESTE (ver aviso abaixo)
│       └── src/lib.rs
├── tests/backed-token.ts      # testes de integracao (anchor test)
└── scripts/
    ├── init-devnet.ts
    └── create-token-devnet.ts
```

### ⚠️ pool_stub é um DUBLÊ DE TESTE

`pool_stub` **não é o Pool real**. Ele tem a **mesma assinatura** de
`initialize_pool` que o Contrato do Criador de Pool deve expor e serve para
exercer a CPI de ponta a ponta. Ele documenta — via `require!` — exatamente o que
o Pool real precisa verificar ao ser criado por CPI (mint authority `None`,
freeze `None`, supply == cofre == total travado) e, em seguida, transfere o
lastro do criador para o cofre USDC do Pool.

**Único ponto de acoplamento** da fábrica: em
`programs/backed_token_factory/Cargo.toml`,
`pool_stub = { path = "../pool_stub", features = ["cpi"] }`. Para ir à produção,
troque esse crate pelo Pool real (mesma assinatura). O `pool_stub` carrega a
constante `FACTORY_PROGRAM_ID`, que **deve ser igual** ao `declare_id!` da fábrica.

## 3. A instrução `create_backed_token(args)` — tudo atômico

`args = { name (≤32 bytes), symbol (≤10), uri (≤200), decimals (≤9),
total_supply (tokens inteiros), initial_price (unidades mínimas do lastro por 1
token inteiro), initial_deposit (unidades mínimas do lastro) }`

1. **Validações puras** (`compute_amounts` / `validate_metadata`, antes de
   qualquer efeito): hard caps, preço/aporte > 0, decimais ≤ 9, limites de
   nome/símbolo/URI, e
   `tokens_liberados = initial_deposit × 10^decimals ÷ initial_price` (u128,
   `checked_*`), com `0 < tokens_liberados ≤ total_supply × 10^decimals`.
   *Ex.: 100 USDC a 1,00 = 100 tokens.*
2. **Cria o mint Token-2022** com `MetadataPointer` + `TokenMetadata` embutidos
   (sem Metaplex). Mint authority = PDA `["mint_authority", mint]`. Freeze
   authority nasce `None`. O aluguel extra dos metadados é coberto por
   transferência de lamports antes de `token_metadata_initialize`.
3. **Cunhagem única** de 100% do supply direto no `locked_token_vault`.
4. **Queima de autoridades** (MintTokens, MetadataPointer, update authority dos
   metadados → `None`).
5. **Invariantes**: `reload` do mint e do cofre; exige mint authority `None`,
   freeze `None`, `supply == total` e `vault.amount == total`.
6. **CPI `initialize_pool`** no programa registrado na config, assinada pela PDA
   `["factory"]`.
7. **Evento** `TokenMintedAndLockedEvent`.

## 4. Segurança

- PDA `config` (`["config"]`): `admin`, `pool_program`, `quote_mints [USDC, USDT]`.
- `initialize_config`: **só o upgrade authority** do programa (validado lendo a
  conta `ProgramData` do BPF Loader Upgradeable). `update_config`: **só o admin**.
- Rejeita: `pool_program` ≠ registrado (`InvalidPoolProgram`), `quote_mint` fora
  da lista (`QuoteMintNotAllowed`), `pool_quote_vault` que não seja a ATA esperada
  (`InvalidPoolQuoteVault`). O mint emitido é obrigatoriamente Token-2022
  (`token_program`); o lastro pode ser Token clássico ou Token-2022 (Interface).

## 5. Build — armadilhas conhecidas (já resolvidas aqui)

A toolchain **SBF** do Agave 2.3.x compila com **cargo 1.84**, que **não** entende
crates `edition2024`. O `Cargo.lock` deste repo já está fixado para evitar isso:

- `anchor-lang = "=0.31.1"`, `anchor-spl = "=0.31.1"` (feature
  `token_2022_extensions` na fábrica).
- **`blake3` fixado em `1.5.5`** — as versões novas puxam
  `cpufeatures 0.3`, `constant_time_eq 0.4`, `digest 0.11` etc., todas
  `edition2024`. Com `blake3 1.5.5`, a cadeia volta para `cpufeatures 0.2.17`
  (edition2021). O `Cargo.lock` versionado já reflete isso.
- `.cargo/config.toml` com `[resolver] incompatible-rust-versions = "fallback"`.

Se um novo crate `edition2024` aparecer após mexer em dependências:

```bash
cargo tree -i <crate>                 # descubra quem o puxa
cargo update -p blake3 --precise 1.5.5
cargo update -p <crate> --precise <versao-edition2021>
```

Ferramentas: Agave/Solana **2.3.13** e Anchor CLI **0.31.1**.

## 6. Como rodar os testes

```bash
# 1) Testes Rust (lógica pura: compute_amounts / validate_metadata) — 13 testes
cargo test -p backed_token_factory

# 2) Testes de integração (sobe validador local, deploya e exercita a CPI) — 20 testes
bash scripts/localnet-test.sh
```

> **Por que não `anchor test` puro?** O `anchor test` carrega os programas no
> validador via *genesis* com o **upgrade authority zerado**, o que impediria
> testar o gate de `initialize_config` (que exige o upgrade authority real).
> O script `scripts/localnet-test.sh` sobe um validador próprio e usa
> `anchor deploy` (que define o upgrade authority = carteira), tornando o fluxo
> completo testável. Os testes são compilados com `tsc` para CommonJS e rodados
> com `mocha` (evita o conflito ESM/`.ts` do mocha 10 e o `ERR_REQUIRE_ESM` do
> `rpc-websockets`, já tratado via `overrides.uuid` no `package.json`).

## 7. Deploy em devnet (passos testados)

```bash
# 1) Cluster + saldo
solana config set --url devnet
solana airdrop 2            # repita se limitado

# 2) Build e deploy (pool_stub + fábrica)
anchor build
anchor deploy --provider.cluster devnet

# 3) Inicializa a config (cria USDC/USDT de teste e registra o pool)
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET=$HOME/.config/solana/id.json \
npx ts-node scripts/init-devnet.ts

# 4) Cria um token de 25M (100 USDC a 1,00) e imprime os links do Explorer
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET=$HOME/.config/solana/id.json \
npx ts-node scripts/create-token-devnet.ts

# 5) Para a USDC real de devnet, o admin troca o quote mint:
#    program.methods.updateConfig(null, [USDC_REAL, USDT], null)...
```

### Checklist de mainnet

- [ ] Auditoria externa do programa.
- [ ] Trocar o `pool_stub` pelo **Pool real** (mesma assinatura de `initialize_pool`).
- [ ] Mover o **upgrade authority** da fábrica para um **multisig**.
- [ ] Registrar as `quote_mints` de produção (USDC/USDT reais) via `update_config`.

## 8. IDs dos programas (devnet/localnet)

| Programa | ID |
|---|---|
| `backed_token_factory` | `2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz` |
| `pool_stub` (dublê) | `4XqzcpByjz6fbrSpebyqeDudabo3F3NRu7Paa3kyDwg2` |

---

## 9. Deploy em devnet — registro (testado)

Execução real em `https://api.devnet.solana.com` (wallet
`HkLBLiYWcPA22fKxRMUqKDDn1ULzYqcqWPuq2tU6hqgK`):

| Item | Endereço / assinatura |
|---|---|
| `backed_token_factory` (deploy) | [`2aKT…Qocz`](https://explorer.solana.com/address/2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz?cluster=devnet) |
| `pool_stub` (deploy) | [`4Xqz…Dwg2`](https://explorer.solana.com/address/4XqzcpByjz6fbrSpebyqeDudabo3F3NRu7Paa3kyDwg2?cluster=devnet) |
| Config PDA | `5bdA2phWnWFfNAkexvr8jVjR1SdaE1PCbU743bVmctZ7` |
| USDC de teste (quote[0]) | `Fy6UhNSqn61bxZedTqjtVFjnHmBYdPgiNcqnUDsctrRG` |
| USDT de teste (quote[1]) | `9ikNWu7WMust8nLEfxzguzf8cVeQMX9a9zXo2HRw6kZJ` |
| `initialize_config` tx | [`3fsvK8oN…`](https://explorer.solana.com/tx/3fsvK8oNwH6iWZLDNb8HV9zmvwiFBnnmwFrjDsZyFCbpuEHyvHx7GwaCYS11hj4gU9wWy2gGYCTydiMrZ51UTE7U?cluster=devnet) |
| Token criado — mint (25M) | [`9czfYRi8…`](https://explorer.solana.com/address/9czfYRi8byibfvg9MDdsAnRR68hw3ryNY2qFKnmVJD2W?cluster=devnet) |
| Token criado — cofre travado | [`89W5Az6e…`](https://explorer.solana.com/address/89W5Az6eJZ6FyNkHugTfjU551GSumNomkR9YMKELahjx?cluster=devnet) |
| Token criado — Pool PDA | `F6fKBxWSN6WVJiwmUaV16eSNFcXDMg1zdGMAFqawVMXM` |
| `create_backed_token` tx | [`4Jg1WuMN…`](https://explorer.solana.com/tx/4Jg1WuMNRuBroswFf8Gw6yUgjKQGmmQFTB8FBpVr594qTBNUTDft2mwxY1gxH2gC2WhpUv9Ffr25qJXmjBg9obar?cluster=devnet) |

Os keypairs dos programas estão em `deploy-keys/` e os IDLs/types gerados em
`idl/` (consumíveis pelo front-end). **`deploy-keys/` é sensível**: define a
identidade dos programas; guarde com cuidado e não exponha publicamente.

## 10. Rastreabilidade: requisito → teste → resultado

**Totais: 13 testes Rust + 20 testes de integração = 33 passando, 0 falhando.**

| Requisito (prompt) | Teste que prova | Resultado |
|---|---|---|
| 100 USDC a 1,00 = 100 tokens | Rust `exemplo_100_usdc_a_1_00_da_100_tokens` | ✅ |
| Só os 3 hard caps (25M/50M/100M) | Rust `aceita_apenas_os_tres_hard_caps` | ✅ |
| Zeros (supply/preço/aporte) | Rust `rejeita_supply_zero` / `rejeita_preco_zero` / `rejeita_deposito_zero` | ✅ |
| Excesso e liberação zero | Rust `rejeita_liberacao_acima_do_supply` / `rejeita_liberacao_zero` | ✅ |
| Decimais > 9 | Rust `rejeita_decimais_acima_de_9` | ✅ |
| `validate_metadata` (bytes UTF-8) | Rust `validate_metadata_limites` / `..._conta_bytes_utf8_nao_chars` | ✅ |
| initialize_config rejeita não-upgrade-authority | TS `initialize_config: rejeita quem NAO e o upgrade authority` | ✅ |
| initialize_config aceita upgrade authority | TS `initialize_config: aceito para o upgrade authority` | ✅ |
| update_config só pelo admin | TS `update_config: so o admin` | ✅ |
| 25M: mint/freeze null, supply, cofre, 1 holder, criador sem ATA, pointer/metadata authority null, nome/símbolo/URI, estado do Pool, evento | TS `cria token 25M (6 casas)...` | ✅ |
| mintTo / setAuthority / freezeAccount falham após criação | TS `pos-criacao: mintTo, setAuthority(MintTokens) e freezeAccount falham` | ✅ |
| 50M com 9 casas (75.000 USDC a 0,01 = 7,5M) | TS `cria token 50M (9 casas)...` | ✅ |
| 100M | TS `cria token 100M (6 casas)` | ✅ |
| Um teste por erro customizado | TS `erro ZeroTotalSupply` … `erro InvalidPoolQuoteVault` (13 erros, incl. `QuoteMintNotAllowed` e `InvalidPoolProgram`) | ✅ |
| Deploy em devnet documentado | Seção 9 (deploy + init + create-token executados) | ✅ |

### Erros defensivos (invariantes não acionáveis pelo cliente)

Estes `ErrorCode` são **pós-condições/guardas** que só disparariam se a própria
lógica do programa falhasse; não há como acioná-los por entrada do cliente no
caminho feliz. São re-verificados, de forma independente, pelo `pool_stub` na CPI
(que documenta o que o Pool real deve checar):

- `MintAuthorityNotBurned`, `FreezeAuthorityPresent`, `SupplyMismatch`,
  `VaultNotFullyFunded`: garantidos pelas etapas 3–5 e re-checados pelo `pool_stub`
  (`MintAuthorityPresent`, `FreezeAuthorityPresent`, `SupplyMismatch`,
  `VaultOwnerMismatch`/`VaultNotFullyFunded`) — se qualquer um falhasse, a CPI
  reverteria toda a transação.
- `MathOverflow`: inalcançável dados os invariantes (hard caps fixos ×
  `10^decimals≤9` cabem com folga em u128/u64); mantido como guarda `checked_*`.

