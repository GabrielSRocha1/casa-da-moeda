# Pools AMM no Kiryat Scan (Fase 09)

O Scan localiza os pools AMM reais de um token na Solana e os relaciona ao mint registrado no Kiryat Ident.
É somente leitura: **não cria pool, não move fundos, não assina nem envia transação, não altera contrato.**

## Como funciona

1. **Quais tokens.** Os mints da rede `solana` que vêm do registro do Ident (sincronização da Fase 07) e os que o
   operador listar em `KIRYAT_POOL_TOKENS`. Mint fora dessa lista não é consultado (a rota responde 404).
2. **Pistas.** Fontes externas dizem onde pode haver pool. Elas não são tratadas como verdade.

   | Fonte | O que informa |
   |---|---|
   | Raydium (API v3) | pools da própria Raydium com o mint: Pool ID, programa, par, preço, TVL |
   | DexScreener | pares de qualquer DEX da Solana: endereço do par, nome do DEX, preço, liquidez em dólar |
   | Jupiter (cotação) | os pools por onde o agregador rotearia uma compra pequena. Só a cotação é pedida; nada é executado. "Token não negociável" conta como "sem dado" |

3. **Conferência na rede** (RPC da rede `solana`, nível `finalized`). Um pool só é listado se:
   - a conta do Pool ID existe;
   - o dono da conta é um programa AMM do catálogo (`src/indexer/programs.ts`) **e** é o programa que a fonte afirma
     (programa informado ou nome do DEX);
   - os dois mints do par estão gravados no estado do pool;
   - o estado referencia **exatamente um** cofre de cada mint, ambos contas de token de verdade e com a mesma autoridade.

   Os cofres são achados pelo conteúdo da conta (endereços gravados no mesmo alinhamento dos mints), sem posições
   fixas por protocolo. Pista que não passa fica em `rejected`, com o motivo:
   `pool_account_not_found`, `not_an_amm_program`, `program_mismatch`, `pair_does_not_include_token`,
   `sources_disagree_on_pair`, `mints_not_in_pool_state`, `reserve_accounts_unresolved`.
4. **Reservas.** São os saldos dos dois cofres lidos na rede, com os decimais de cada mint. Os números que a fonte
   informa não são usados como reserva.
5. **Preço.** Em pool de produto constante (Raydium AMM v4, Raydium CPMM, Pump AMM) é a razão entre os cofres. Em
   liquidez concentrada (Raydium CLMM, Orca, Meteora) essa razão não é o preço: fica só o preço da fonte, com o nome
   dela. Valor em dólar vem sempre de fonte externa e aparece com a fonte ao lado.
6. **Operações e histórico.** A cada consulta o Scan lê as transações finalizadas mais recentes do pool e registra
   compras, vendas, depósitos e retiradas (mesma derivação do índice por token: variação de saldo dos dois cofres),
   sem duplicar. Cada mudança nas reservas vira um ponto no histórico; cada compra/venda traz a variação de preço sobre
   a anterior. Guarda as últimas 200 operações e 300 leituras por pool.

## Situação do token

| `status` | Significado |
|---|---|
| `POOLS_FOUND` | ao menos um pool foi localizado e conferido na rede |
| `POOL_NOT_FOUND` | **todas** as fontes responderam e nenhum pool passou na conferência |
| `UNAVAILABLE` | fonte ou rede fora do ar. Não significa que não existe pool; os dados anteriores são mantidos e marcados `stale` |

Pool já conferido continua sendo relido direto da rede mesmo que nenhuma fonte o liste mais.

## Onde está o supply (`assets`)

Cada **conta de token** entra em uma única categoria; as categorias somam o supply total.

| Campo | O que é |
|---|---|
| `poolLiquidity` | saldo nos cofres de pools AMM conferidos. Única parcela que é liquidez de negociação |
| `platformVaultReserves` | saldo em contas controladas por programa da plataforma (cofre). **Não** é liquidez de negociação |
| `walletBalances` | saldo em contas cujo dono é uma carteira comum |
| `otherPrograms` | saldo em contas de outros programas |
| `unknownOwners` | dono sem conta própria na rede (não dá para classificar) |
| `notExamined` | supply em contas fora das maiores examinadas |
| `totalSupply` | supply do mint |

## API (`/api/v1`, só GET)

| Rota | O que devolve |
|---|---|
| `GET /pools` | tokens acompanhados, situação de cada um e seus pools |
| `GET /pools/sync` | fontes ligadas, quantos mints, última execução |
| `GET /pools/tokens/{mint}` | situação, pools (ID, protocolo, programa, ativos, reservas, preço, operações, histórico), pistas recusadas e o quadro do supply |
| `GET /pools/{poolId}` | um pool conferido, com o token a que pertence. 404 `POOL_NOT_FOUND` se não houver |

## Configuração

| Variável | Efeito |
|---|---|
| `KIRYAT_POOLS` | fontes, separadas por vírgula: `raydium`, `dexscreener`, `jupiter`. Vazio = módulo desligado |
| `KIRYAT_POOL_TOKENS` | mints extras a acompanhar, além dos registrados no Ident |
| `KIRYAT_POOL_SYNC_SECONDS` | intervalo da busca (padrão 300, mínimo 60) |
| `KIRYAT_DATA_DIR` | o estado fica em `<dir>/pools/pools.json`; sem ele, só em memória |

Usa os endpoints da rede `solana` de `KIRYAT_NETWORKS`, respeitando `maxRequestsPerSecond`. Nenhuma fonte exige chave.

## Kiryat Ident

O Scan não escreve no Ident. É o Ident que busca: `POST /api/v1/admin/tokens/{rede}/{endereço}/pools/discover`
(permissão `liquidity.write`) lê `GET {KIRYAT_SCAN_URL}/api/v1/pools/tokens/{mint}` e, para cada pool, confere de novo
com o próprio leitor de rede (conta existe, dono é o programa informado, os dois cofres são contas de token dos mints
esperados). Só então registra o pool, com o saldo que o Ident leu. Pool descoberto **não** vira endereço provado pelo
emissor e segue com o aviso de que liquidez de negociação não é recurso de resgate. `POOL_NOT_FOUND` fica registrado;
`UNAVAILABLE` não apaga nada.

## Limites

- Só programas AMM do catálogo são aceitos; um AMM novo precisa entrar no catálogo.
- As operações são as mais recentes de cada pool (10 novas por consulta), não o histórico completo.
- O quadro do supply examina as maiores contas (20, ou todas quando o nó permite listar).
- Um teto de 25 pools por token é conferido a cada consulta.
- Demonstração ao vivo (mainnet, só leitura): `node --disable-warning=ExperimentalWarning ../integracao/pools-amm.ts [MINT] [--serve]`.
