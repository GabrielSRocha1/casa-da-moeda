# AUDIT.md — Fase 0: Auditoria do "Criador de Pool de Liquidez & Swap Interno"

> Leitura do repositório inteiro, **sem alterar código**. Estado atual × especificação
> (PROMPT_POOL_LIQUIDEZ_DEVNET.md), divergências e lista de mudanças por fase.
> Data: 2026-11-25. Branch: `feat/backend-onchain-bridge`.

## 1. Mapa do que existe hoje

| Camada | Local | O que é |
|---|---|---|
| Contrato pool (atual) | `mastter-factory/` (Anchor) | Programa `mastter_factory`, **modelo de 2 fases** (cunhagem a preço fixo → capitalização reserva/circulação). Deployado em devnet: `CR2NBJLy4QBRQVC7Wd8wwyC2fFjgWHXLVwJU7QYiUEox`. |
| Fábrica de token | `backed-token-factory/` (Anchor) | **Novo** (construído nesta iniciativa): `create_backed_token` — supply fixo Token-2022 100% cunhado, authorities queimadas, CPI `initialize_pool`. Deployado devnet: `2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz`. Contém `pool_stub` (DUBLÊ de teste do pool). |
| API/backend | `backend/` (Express) + `api/index.mjs` (wrapper serverless Vercel) | Rotas `/api/factory/*` **custodiais** (tesouraria assina). `api/` só embrulha o Express. |
| Front | `frontend/contrato.html` ("Terminal do Contrato") + `assets/*` | Abas Pool, Perpétuos, Mapa de Holders, Admin/Criar, **Cunhagem** (nova). |
| DB | `supabase/` (3 migrations) | **Não** há tabelas de pools/holders/events. Só plataforma, tokens, P2P, business apps. |

### Contrato atual `mastter_factory` (resumo factual)
- **Instruções** (`lib.rs`): `initialize_pool`, `buy`, `sell`, `inject_quote`, `set_paused`, `propose_authority`, `accept_authority`.
- **state.rs** `Pool` (PDA `["pool", token_mint]`): authority + pending_authority, token/quote mint, vaults, decimais, `max_supply`, `minted_total`, `initial_price`, `buy_fee_bps`/`sell_fee_bps`, `minting_completed`, `paused`, contabilidade. `DepositRecord` (PDA `["deposit", pool, reference]`).
- **math.rs** (puro, com simulação aleatória de ~120k operações): Fase 1 preço fixo + cunhagem sob demanda; Fase 2 `reserve/circulating`. `PRICE_SCALE=1e9`. `MAX_FEE_BPS=1000` (10%).
- **initialize_pool.rs**: **cria o mint** (supply 0, mint authority = PDA do pool, sem freeze), cria `token_vault` e `quote_vault`. `authority` é qualquer signer. Usa `anchor_spl::token` (**Token clássico apenas**).
- **inject_quote.rs**: injeta USDC idempotente por `reference`; permitido na fase 1 (não muda preço) e fase 2 (eleva preço). **Não** reverte com circulante 0.
- **errors.rs** `CasaError` (6000–6014): ZeroAmount, ZeroOutput, MathOverflow, InvalidDecimals, InvalidMaxSupply, InvalidPrice, InvalidFee, SameMint, Paused, SlippageExceeded, InsufficientInventory, InsufficientReserve, SoldOut, NotPendingAuthority, InvalidAddress.
- **Eventos**: PoolInitialized, TokensBought, TokensSold, QuoteInjected, PausedChanged, MintingCompleted, AuthorityProposed, AuthorityTransferred.

### API/backend atual (resumo factual)
- `backend/src/modules/factory/`: `factory.routes.ts` (rotas Express `/api/factory`), `factory-client.ts` (Anchor), `markets.ts`, `idl/mastter_factory.json`.
- Endpoints: `GET /status`, `/markets`, `/holders/:mint`, `/pool/:mint`; `POST /pool` (initialize_pool), `/buy`, `/sell`, `/inject`, `/paused`.
- **Modelo CUSTODIAL**: a tesouraria (`FACTORY_BUYER_*` ou fallback `SOLANA_TREASURY_*`) assina **todas** as escritas. Rotas de escrita protegidas por `x-webhook-secret` (`guards.webhook`) + rate-limit.
- `api/index.mjs`: função serverless Vercel que importa `backend/dist/app.js` — **sem rotas próprias**.
- `frontend/assets/env.js`: `CMMD_ENV` = SUPABASE_URL, SUPABASE_ANON_KEY, API_URL (`http://localhost:3333`), PHONE_VERIFICATION_REQUIRED.
- `supabase/`: **não** persiste factory; holders/pool lidos ao vivo via RPC (`getTokenLargestAccounts`, conta `Pool`).

## 2. Divergências em relação à especificação

### A. Contrato (seções 2–5 do prompt)
| # | Spec exige | Hoje (`mastter_factory`) | Ação |
|---|---|---|---|
| A1 | Supply 100% cunhado na origem; `initialize_pool` **recebe** token já cunhado (`supply == locked_vault.amount`, authorities queimadas) | `initialize_pool` **cria** o mint (supply 0) e cunha sob demanda (2 fases) | **Reescrever** modelo p/ pool de supply fixo |
| A2 | Preço = `reserve/circulating` **sempre**; compra/venda não mudam preço; só injeção eleva | Fase 1 preço fixo + cunhagem; Fase 2 reserve/circulating | Remover fase 1; preço único |
| A3 | `GlobalConfig` (PDA) com `issuer_program`+`admin`; `initialize_pool` exige `issuer_authority` PDA (`seeds::program=config.issuer_program`); feature `devnet` permite `admin` direto | Sem GlobalConfig; qualquer signer cria pool | **Novo** `init_config` + autorização |
| A4 | Validar mint: authority None, freeze None, supply==cofre; **rejeitar extensões Token-2022 perigosas** (TransferFee, Hook, PermanentDelegate, etc.); permitir só Metadata. Usar `token_interface` | Usa Token clássico; sem checagem de extensões | Migrar p/ `token_interface` + checagem |
| A5 | `allowed_reserve_mints` (≤8) no GlobalConfig | Sem allowlist | Adicionar |
| A6 | `fee_vault` **separado** do `reserve_vault`; taxa só na compra; `withdraw_fees` (só `fee_authority`); rotação em 2 etapas | Taxa retida no **mesmo** cofre; sem fee_vault/withdraw_fees; taxa na compra **e** venda | Separar fee_vault; taxa só compra |
| A7 | Pausa só compra+injeção via `set_buy_paused`/`pause_authority`; venda nunca pausável (I2) | `set_paused` (authority) cobre compra+injeção; venda aberta ✓ | OK conceito; renomear/segregar authority |
| A8 | `buy` com circulante 0 → bootstrap ao `initial_price`; `inject` reverte `NoCirculatingSupply` se circulante 0; `sell` pode zerar circulante | `inject` **não** reverte com circulante 0; bootstrap via fórmula diferente | Ajustar bordas |
| A9 | `ZeroOutput` em buy; slippage `min_tokens_out`/`min_amount_out` | `ZeroOutput` ✓; slippage ✓ (buy/sell) | Manter |
| A10 | Invariantes I1–I7 com teste cada; proptest ≥1000 seq; IDL sem saída do reserve_vault exceto sell | Simulação aleatória existe (math) mas sem proptest formal; fee no reserve viola I7 | Reimplementar testes |
| A11 | `fee_bps` máx **500** (5%) | `MAX_FEE_BPS=1000` (10%) | Baixar p/ 500 |
| A12 | Upgrade authority → checklist mainnet (multisig/`--final`) | Sem checklist | `MAINNET_CHECKLIST.md` |

### B. API/SDK (seção 6)
| # | Spec | Hoje | Ação |
|---|---|---|---|
| B1 | **Não-custodial**: `build-tx` devolve tx **não assinada** v0, `feePayer=user`, base64 + blockhash + lastValidBlockHeight, ATAs idempotentes, compute budget, **simulação prévia**; nunca assina/recebe chave | **Custodial**: tesouraria assina buy/sell/inject/init | **Reescrever** para build-tx |
| B2 | SDK `@verum/pool-sdk` reimplementa a matemática em `bigint`, idêntico ao on-chain | Não existe SDK | **Criar** |
| B3 | `GET /pool/:mint` com `price_vs_initial`, `released_pct`, estoque, reserve, circulante, fee_bps, buy_paused, vaults | `/pool/:mint` existe mas campos do modelo antigo | Ajustar |
| B4 | `GET /quote?side&amount&slippageBps`; `GET /history` e `/holders` de **eventos on-chain** | quote inexiste; holders via getTokenLargestAccounts (ok); history inexiste | Adicionar |
| B5 | u64/u128 como **string**; zod em tudo; cluster fixo por env; CORS allowlist; RPC fallback | parcial (zod ok; strings parcial) | Completar |

### C. Front-end (seção 7)
| # | Spec | Hoje | Ação |
|---|---|---|---|
| C1 | "Simulação \| Devnet" com faixa fixa da rede; DEMO na simulação | Seletor "Simulação / Devnet real" | Renomear + faixa |
| C2 | Terminologia: "Comprar", "Estoque no cofre", "Liberado ao mercado: X/total (%)" | "Fase 1 — Cunhagem", "Cunhar", "Cunhado/teto" | Trocar textos |
| C3 | Botão "Vender" com mesmo destaque, selo "Venda sempre aberta", Máx, saldos, cotação (recebe/taxa/líquido/preço antes-depois), slippage 0,5% | Barra só "Cunhar/Injetar"; sem venda destacada/cotação | Adicionar |
| C4 | Injetar: aviso obrigatório de irreversibilidade; "Liquidity Providers (0)" → "Injeções" (eventos) | Aba holders tem "Liquidity Providers (0)" fixo | Renomear/avisar |
| C5 | Holders reais (excluir PDAs/vaults), % sobre circulante; eliminar os 367 fictícios | `SAMPLE_HOLDERS` 367 fixos quando sem mint | Remover mock |
| C6 | Ocultar "Perpétuos" (flag `perps=false`); criar "Histórico" (gráfico em degraus do preço por injeções) | Aba Perpétuos (candles SOL + book) presente | Ocultar + Histórico |
| C7 | Admin: supply **seletor 25/50/100M**; preço, taxa 0–5%, depósito, destinatário; pré-visualização; confirmação irreversível | Admin tem supply campo livre + cria pool modelo antigo | Ajustar |
| C8 | Assinar **localmente** tx base64 do build-tx (Verum/Phantom/Solflare); explorer `?cluster=devnet` | `connectWallet` só lê publicKey; escrita via backend custodial | Assinar local |
| C9 | a11y WCAG AA; alvos ≥44px; sem CDN p/ layout | cinzas claros; sem CDN layout ✓ | Ajustar contraste |

## 3. Decisão arquitetural central (ver DECISIONS.md)

Esta especificação descreve **um pool diferente** do `mastter_factory` atual. O pool da spec (supply fixo 100% na origem + preço reserva/circulação + issuer autorizado + fee_vault + checagem Token-2022) **é exatamente o par do `backed_token_factory`** já construído: o `create_backed_token` cunha 100%, queima authorities e faz CPI `initialize_pool` assinada pela PDA `["factory"]`. O `pool_stub` é o placeholder deste pool.

➡️ **Construir o pool real como um novo programa (`liquidity_pool`) dentro do workspace `backed-token-factory/`, substituindo o `pool_stub`**, com `GlobalConfig.issuer_program = backed_token_factory`. O `mastter_factory` (2 fases) é preservado como está (não é removido; é outro produto), mas **não** é o alvo desta spec. Justificativa e alternativas em `DECISIONS.md`.

## 4. Plano de mudanças por fase

- **Fase 1 — Contrato** (`backed-token-factory/programs/liquidity_pool`): `state.rs` (GlobalConfig, PoolState), `math.rs` (puro: fee/tokens_out/amount_out/initial_circulating), `errors.rs`, `events.rs`, `instructions/` (init_config, initialize_pool, buy_tokens, sell_tokens, inject_liquidity, withdraw_fees, set_buy_paused, propose/accept_fee_authority). Feature Cargo `devnet`. Ajustar `backed_token_factory` para CPI no novo pool (hoje aponta p/ `pool_stub`).
- **Fase 2 — Testes**: unit + proptest em `math.rs`; integração TS (Vetores A/B/C + negativos + I3/I4/I5 ≥1000 seq); clippy/fmt/audit; verificação IDL (nenhuma saída do reserve_vault além de sell).
- **Fase 3 — API/SDK**: `sdk/` (`@verum/pool-sdk`, bigint) + rotas não-custodiais `build-tx`/`quote`/`pool`/`history` no `backend` (ou pacote `api/` dedicado), mantendo as rotas custodiais existentes atrás de flag para não quebrar o que funciona.
- **Fase 4 — Front**: ajustes pontuais no `contrato.html` (terminologia, venda destacada, slippage, holders reais, ocultar perps, histórico, admin seletor, assinatura local base64).
- **Fase 5 — Devnet**: `scripts/devnet/00..04`, `.env.example`, `DEVNET.md`, `MAINNET_CHECKLIST.md`, smoke test ao vivo.

## 5. Riscos / pontos de atenção

- **Troca custodial→não-custodial** muda o fluxo do front e do backend; manter as rotas custodiais atuais intactas (não quebrar P2P/outros módulos que usam a tesouraria).
- **Token-2022 no pool**: o `backed_token_factory` emite Token-2022 com MetadataPointer+TokenMetadata; o pool deve aceitar essas 2 extensões e rejeitar as perigosas — `inject_quote` atual assume Token clássico.
- **Preço com decimais diferentes** token×lastro: função pura `initial_circulating` com normalização e teste dedicado.
- **Smoke test real** depende de SOL na devnet (a wallet de deploy tem ~2,3 SOL) e de RPC público (rate-limit) — `DEVNET.md` cobre RPC próprio.
