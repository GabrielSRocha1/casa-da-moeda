# Kiryat Global Connect — Fase 1: auditoria técnica (2026-12-28)

> Origem: prompt mestre "Kiryat Global Connect" (`APIs.docx`, recebido do responsável em 2026-12-28).
> Esta fase é só leitura: **nenhum código foi escrito, nada foi publicado, nenhuma variável foi alterada.**
> A Fase 2 só começa com autorização do responsável e depois das decisões da seção 6.

## 1. Resumo

1. **A maior parte dos dados pedidos já é servida em produção** pelo Kiryat Scan e pelo Kiryat Ident, em rotas
   públicas de leitura. Dos 21 endpoints da seção 6 do prompt, 14 já têm equivalente respondendo hoje, 3 existem em
   código mas estão desligados em produção e 4 não existem (seção 4).
2. **Já existe um módulo com o mesmo propósito:** a Global Data API do backend (`/v1`, 15 rotas, OpenAPI, chaves de
   parceiro, webhooks, limite de uso). Está desligada em produção (`www.kiryatbit.com/v1/tokens` → 404). Criar o Global
   Connect do zero duplicaria esse módulo e contrariaria a regra 7 do `CLAUDE.md`.
3. **Três afirmações do prompt não batem com o contrato** (seção 2): o cofre não restringe a moeda de entrada a
   USDC/USDT; o preço não é fixado em US$ 1 pelo contrato; e a troca não é 1:1, porque há taxa de 2% na compra e na
   venda. O que o contrato garante, e os dados confirmam, é reserva de 1 dólar por token em circulação nos dois tokens
   de hoje.
4. **O que falta de verdade:** índice de transações e volume de 24 h (existe no Scan, desligado em produção); detecção
   automática de token novo (existe no backend, desligada); um domínio e um formato único para corretoras
   (`api.kiryatbit.com` não existe no DNS); matriz de integração por plataforma; painel administrativo.
5. **Segurança:** as rotas públicas dos três serviços são só de leitura e nenhuma assina transação. O backend da
   Kiryat Bit guarda uma chave de tesouraria para outras funções; o Global Connect não precisa de chave nenhuma e deve
   continuar assim.

## 2. Regras do contrato, como estão no código

Fonte: `backed-token-factory/programs/verum_protocol/src/vault/` (módulo do cofre, o que emitiu USDV e TRC).
Lido o código-fonte do repositório; **não foi conferido** que o binário publicado na mainnet (`DDR4r…`) corresponde a ele.

| O prompt afirma | O que o código faz | Onde |
|---|---|---|
| Supply criado fica travado no cofre | Confirmado. 100% do `max_supply` é cunhado no estoque do cofre na criação | `instructions/initialize_pool.rs` (`mint_to`, `minted_total = max_supply`) |
| Autoridade de cunhagem revogada | Confirmado. Queimada na mesma instrução, logo após cunhar | `initialize_pool.rs` (`set_authority`) |
| Autoridade de congelamento revogada | O token nasce **sem** autoridade de congelamento (não há o que revogar) | comentário e `init` do mint em `initialize_pool.rs` |
| Emissão imutável | Confirmado para preço, taxa e supply: não há instrução que os altere. A administração só pausa compras e transfere a própria administração | `instructions/admin.rs` |
| Liberação só com USDT ou USDC | **Não é regra do contrato.** A moeda de cotação é qualquer mint do SPL Token clássico diferente do próprio token, escolhida na criação. USDV e TRC usam USDC porque foram criados assim | `initialize_pool.rs` (conta `quote_mint`, sem lista permitida) |
| Liberação na proporção 1:1 | **Não é regra do contrato.** O preço inicial é um parâmetro livre da criação. USDV e TRC foram criados com 1 USDC | `initialize_pool.rs` (`initial_price > 0`) |
| US$ 1 de lastro por token liberado | Vale como **cobertura**: a reserva fica com o valor líquido e os tokens entregues valem esse mesmo líquido. Não vale como preço de troca: há taxa de 2% na compra e na venda. Quem paga 1,00 USDC recebe 0,98 token; quem devolve 1 token recebe 0,98 USDC | `math.rs` (`TOTAL_FEE_BPS = 200`, constantes sem setter), `buy.rs`, `sell.rs` |
| Preço fixo | Só na fase 1. Quando o estoque acaba, o preço passa a `reserva / circulante` (fase 2), de forma irreversível | `math.rs` (cabeçalho e `minting_completed`) |
| Dinheiro só sai do cofre contra token | Confirmado: USDC sai na venda ou como taxa das próprias operações. A venda funciona mesmo com o cofre pausado | `sell.rs`, `admin.rs` |

Outros pontos que afetam o Global Connect:

- **Há mais de um caminho de emissão no mesmo programa:** `vault` (cofre, SPL clássico), `issuer` + `pool` (token
  lastreado Token-2022, com lista de moedas de reserva e `withdraw_fees`) e `hook`. Os leitores atuais (`core.ts`, Scan,
  `kiryat_price`) só entendem o cofre (`mf_pool`). **Não foi apurado** se existe token de produção emitido pelos outros
  caminhos.
- **Eventos on-chain existentes** (base para volume e movimentação): `VaultTokensBought`, `VaultTokensSold`,
  `VaultPoolInitialized`, `VaultMintingCompleted`, `VaultPausedChanged` (`vault/events.rs`).
- **Reserva = saldo da conta de reserva do cofre.** As taxas saem para carteiras externas na própria operação, então o
  saldo não acumula taxa.

## 3. O que já existe

| Serviço | Onde roda | Rotas públicas | Estado em produção |
|---|---|---|---|
| Kiryat Scan (`kiryat-scan/`) | VPS, `scan.kiryatbit.com/api/v1` | 67 caminhos no OpenAPI publicado | no ar; índice de transações desligado |
| Kiryat Ident (`kiryat-identity-trust/`) | VPS, `ident.kiryatbit.com/api/v1` | 16 rotas públicas (`src/api/routes.js`) | no ar |
| Global Data API (`backend/src/modules/globaldata/`) | Vercel, `/v1` | 15 rotas (`docs/kiryat-global-data.openapi.json`) | **desligada** (404) |
| Programa `kiryat_price` (feed on-chain) | Solana | PDA por mint | só devnet; mainnet preparada ([KIRYAT_PRICE_MAINNET.md](KIRYAT_PRICE_MAINNET.md)) |
| SDK `sdk/kiryat-global-data` | biblioteca | lê cofre e feed direto da Solana | não publicado |

Conferido por HTTP em 2026-12-28, para o USDV (`tPsdSU…DAC`):

| Dado | Rota | Resposta |
|---|---|---|
| Identidade | Ident `/tokens/solana/{mint}/identity`; Scan `/tokens/{mint}/identity` | 200; token `verified` |
| Lista de tokens | Ident `/lists/token-list/solana`, `/tokens/verified`; Scan `/tokens`, `/registry/identified` | 200; 2 tokens |
| Preço | Ident `/tokens/solana/{mint}/price`; Scan `/tokens/{mint}/price` | 200; mercado `null`, cofre ≈ 1 |
| Supply | Scan `/tokens/{mint}/supply` | 200; total 18 trilhões, circulante 1,96 |
| Reservas | Scan `/tokens/{mint}/reserves` | 200; 1,96 USDC, lido na rede |
| Reservas (relatório assinado) | Ident `/tokens/solana/{mint}/reserves` | 200, `no_published_report` |
| Liquidez | Ident `/…/liquidity` (cofre); Scan `/tokens/{mint}/liquidity` (pools AMM) | 200; cofre presente, pools `POOL_NOT_FOUND` |
| Mercado e volume 24 h | Scan `/tokens/{mint}/market` | 200; `volume24hUsd: null` |
| Transações | Scan `/tokens/{mint}/transactions` | 200, `available: false`, `TOKEN_NOT_INDEXED` |
| Detentores | Scan `/tokens/{mint}/holders` | 200, `available: false` |
| Índice por token | Scan `/index/tokens/...` | 404 `not_configured` |
| Autoridades e programa | Scan `/networks/solana/tokens/{mint}/intelligence` | 200 |
| Saúde | Scan `/network/health`; Ident `/health` | 200 |
| Manifesto assinado | Ident `/tokens/solana/{mint}/manifest` | 404 para o USDV (a TRC tem) |
| Global Data API | `www.kiryatbit.com/v1/tokens` | 404 |
| Domínio pretendido | `api.kiryatbit.com` | não existe no DNS |

## 4. Cobertura dos endpoints pedidos (seção 6 do prompt)

Legenda: **sim** = equivalente respondendo em produção · **código** = implementado, desligado em produção · **não** = não existe.

| Endpoint pedido | Situação | Equivalente |
|---|---|---|
| `GET /tokens` | sim | Scan `/tokens`; Ident `/tokens`; backend `/v1/tokens` (código) |
| `GET /tokens/{mint}` | sim | Scan `/tokens/{mint}`; Ident `/tokens/{rede}/{mint}` |
| `GET /tokens/{mint}/identity` | sim | Scan e Ident |
| `GET /registry` | sim | Ident `/lists/token-list/{rede}`; Scan `/registry/identified`. **CSV não existe** |
| `GET /tokens/{mint}/price` | sim | Scan e Ident. O campo `issuer_reference_price` como pedido não existe (seção 6, decisão 1) |
| `GET /tokens/{mint}/price/history` | código | backend `/v1/tokens/{mint}/history`; Scan guarda histórico de reservas dos pools |
| `GET /market/prices` (lote) | não | — |
| `GET /tokens/{mint}/supply` | sim | Scan |
| `GET /tokens/{mint}/circulation` | sim | Scan `/supply` (campo circulante); backend `/v1/supply/{mint}/circulating` (código) |
| `GET /tokens/{mint}/reserves` | sim | Scan (leitura na rede); Ident (relatório assinado) |
| `GET /tokens/{mint}/proof-of-reserves` | sim, vazio | Ident `/reserves`: nenhum relatório publicado para USDV ou TRC |
| `GET /tokens/{mint}/liquidity` | sim | Scan e Ident |
| `GET /tokens/{mint}/pools` | sim | Scan `/tokens/{mint}/pools`, `/pools/tokens/{mint}` |
| `GET /tokens/{mint}/volume` | código | Scan `/tokens/{mint}/market` devolve `null`; depende do índice desligado |
| `GET /tokens/{mint}/transactions` | código | Scan responde `TOKEN_NOT_INDEXED` |
| `GET /tokens/{mint}/market-activity` | não | parte em Scan `/index/tokens/{mint}/trades` (desligado) |
| `GET /tokens/{mint}/security` | sim, parcial | Scan `/intelligence` traz autoridades; não há rota com esse nome nem resumo próprio |
| `GET /tokens/{mint}/authorities` | sim, parcial | idem |
| `GET /tokens/{mint}/contracts` | não | os endereços aparecem espalhados (`global-price`, `liquidity`) |
| `GET /market/overview` | não | Scan `/home` é parecido, não equivalente |
| `GET /system/status` | sim | Scan `/network/health`, `/providers/external`; backend `/v1/status` (código) |

Requisitos transversais:

| Requisito | Situação |
|---|---|
| OpenAPI 3.x | sim, nos três serviços |
| Swagger UI | **não conferido** |
| Paginação, filtros, cache, limite de uso | existem no Scan e no backend; não comparados item a item |
| Consultas em lote | não |
| Chaves de parceiro | backend (código); Scan aceita `x-api-key` |
| Origem do dado e marcação de indisponível | sim: Scan e Ident já devolvem fonte, método, slot e `null` com motivo |

Submódulos da seção 4 do prompt: A, B (Ident, Scan `registry`), C (Scan `price`, Ident `price`), D (Scan `supply`,
backend `core.ts`), E (Scan `reserves`, Ident relatórios, `kiryat_price`), F (Scan `pools`, Ident `liquidity`) e H (Scan
`intelligence`, verificação de contrato do Ident) **já existem**. G (índice de atividade) existe no Scan, desligado.
I (gateway), J (gestor de integrações), K (centro de documentação) e L (painel e auditoria) **não existem** como peça única.

## 5. Lacunas reais

1. **Volume de 24 h, transações e detentores:** o indexador do Scan existe (`kiryat-scan/docs/INDEXER.md`) e está
   desligado em produção. Ligar é configuração (`KIRYAT_INDEX_TOKENS`) e depende do RPC contratado, que agora existe.
   Com 1,96 e 4,90 tokens em circulação, o volume real hoje é praticamente zero.
2. **Token novo entrar sozinho:** o envio Kiryat Bit → Ident está implementado e desligado (`IDENT_ENABLED=false`,
   `docs/03-FUNCIONALIDADES.md`). O Scan já acompanha o que estiver no Ident. A Global Data API usa lista manual
   (`GLOBAL_DATA_MINTS`). Hoje USDV e TRC foram registrados à mão.
3. **Porta única para corretoras:** os dados estão em dois domínios, com formatos e nomes de campo diferentes, e o
   domínio pretendido não existe.
4. **Prova de reservas publicada:** nenhum relatório assinado no Ident para os dois tokens.
5. **Matriz de integração por plataforma** (seção 7 do prompt): há material parcial em
   `kiryat-identity-trust/docs/KIRYAT_EXTERNAL_LISTINGS.md`, `kiryat-scan/docs/EXTERNAL-PROVIDERS.md`,
   `docs/RELATORIO_COMPATIBILIDADE_CARTEIRAS.md` e `integracao/evidencias/reconhecimento-externo-2026-12-22.json`.
   **Não foi relido nem atualizado nesta fase.** Fato já conhecido e que pesa: sem pool negociável, agregadores de
   preço de mercado não têm o que indexar, e nenhum dos dois tokens tem pool AMM.
6. **Painel administrativo e alertas** (seções 10 e 12): não existem como módulo. O Scan tem `/monitor/metrics` (com chave).
7. **Registro em CSV, lote de preços, `contracts`, `market/overview`:** não existem.

## 6. Decisões que o responsável precisa tomar antes da Fase 2

1. **O que é o "preço de referência de US$ 1,00".** O contrato não garante troca a 1 dólar (taxa de 2%). Regra vigente
   no projeto: valor de resgate só é publicado com resgate 1:1; hoje o status é `UNVERIFIED` /
   `REDEMPTION_NOT_ONE_TO_ONE`. O Ident já publica separado: valor nominal declarado 1 USD, resgate 0,98 e preço do
   cofre. Opções: (a) publicar `issuer_reference_price = 1.00` rotulado como **declarado pelo emissor**, ao lado do
   resgate líquido de 0,98 e da cobertura verificada; (b) manter a regra atual e não publicar 1,00.
   Recomendo (a), com os três números sempre juntos, porque o próprio prompt proíbe confundir referência com mercado.
2. **Módulo novo ou reaproveitar.** Recomendo que o Global Connect seja uma camada fina de leitura sobre o que já
   existe (Scan, Ident e a Global Data API), sem recalcular nada. Refazer os motores duplicaria código e criaria dois
   números para o mesmo dado.
3. **Onde hospedar.** Vercel (junto do backend, sem processo contínuo) ou VPS (junto do Scan e do Ident, com processo
   contínuo para indexar e alertar). Recomendo a VPS, com `api.kiryatbit.com` apontando para ela.
4. **O prompt proíbe alterar Scan e Ident.** Ligar o índice do Scan e o registro automático no Ident é configuração,
   não mudança de código. Confirmar se isso está permitido.
5. **Quais emissões entram.** Só os tokens do cofre (`vault`), ou também os do caminho `issuer` + `pool`? Os leitores
   atuais só cobrem o cofre.
6. **Texto público sobre lastro.** "Liberação só com USDC/USDT" e "1:1" são verdade para USDV e TRC por configuração,
   não por regra do contrato. A API deve dizer isso por token, lendo a moeda de reserva e o preço de cada cofre.

## 7. Segurança (a "primeira missão" do prompt)

- Rotas públicas dos três serviços: só `GET` nas consultas. Nenhuma assina transação, movimenta fundos ou recebe chave.
- Scan: não tem chave de escrita em contrato. Guarda a chave de cliente do Ident (só leitura) e chaves de provedores.
- Ident: guarda a chave que **assina manifestos** (documentos, não transações) e a de serviço. Rotas de escrita ficam em
  `/admin`, com autenticação.
- Backend da Kiryat Bit: guarda `SOLANA_TREASURY_SECRET_KEY` (tesouraria quente) para funções da plataforma
  (`docs/08-SEGURANCA.md`). A Global Data API não a usa; a única chave opcional dela é a do atualizador do feed, que só
  paga taxa e está sem valor.
- Recomendação para o Global Connect: **nenhuma chave privada no serviço**, processo e usuário próprios, sem acesso ao
  ambiente do backend. Se ficar na Vercel junto do backend, a chave de tesouraria estará no mesmo ambiente; é mais um
  motivo para a VPS.
- Pendências antigas que continuam: achados de `docs/RELATORIO_SEGURANCA.md` e a rotação da chave Helius do frontend.
  **Não reavaliados nesta fase.**

## 8. Proposta de escopo para a Fase 2 (arquitetura)

Sujeita às decisões da seção 6. Nada disto foi iniciado.

1. Desenhar o Global Connect como gateway de leitura: um contrato de resposta único (token, rede, mint, horário,
   origem, status de verificação, indisponível/desatualizado) montado a partir das rotas existentes.
2. Mapear cada um dos 21 endpoints para a fonte (Scan, Ident ou cálculo próprio mínimo) e listar os 4 que são novos.
3. Definir o que liga por configuração (índice do Scan, registro automático) e o que exige código novo.
4. Definir hospedagem, domínio, limites de uso e chaves de parceiro.
5. Plano de testes de consistência entre Global Connect, Scan e Ident.

## 9. O que foi e o que não foi verificado

| Como | O quê |
|---|---|
| Conferido ao vivo (HTTP, 2026-12-28) | Tabela da seção 3; DNS de `api.kiryatbit.com`; lista de caminhos do OpenAPI do Scan |
| Leitura de código | Regras do cofre (seção 2); rotas do Ident; rotas da Global Data API pelo arquivo OpenAPI do repositório |
| Só documentação existente | Registro automático desligado; indexador; chaves no servidor |
| **Não verificado** | Binário da mainnet igual ao código lido; tokens emitidos fora do cofre; Swagger UI; material de integrações externas (não relido); comparação item a item de paginação, cache e limites; achados antigos de segurança; a TRC foi conferida só nas listas, não rota a rota |
