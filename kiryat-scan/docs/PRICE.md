# Motor de preço do Kiryat Scan (Fase 10)

Cinco indicadores **independentes** por token. Nenhum é derivado do outro por suposição, e cada valor publicado leva
`usd`, `source`, `mint`, `pool`, `timestamp`, `method` e `reliability`.

Somente leitura: o motor não altera o contrato do cofre nem o mecanismo de emissão, não assina e não envia transação.

| Indicador | De onde vem | O que NÃO é |
|---|---|---|
| `referencePrice` | Política do ativo gravada no contrato do cofre (`verum_protocol`), lida da rede | Não é preço observado em mercado |
| `marketPrice` | Reservas de pools AMM **conferidos na rede** (Fase 09) | Não é cotação de provedor; não existe sem pool conferido |
| `reserveValue` | Saldo do cofre no ativo de cotação, lido da rede | Não é liquidez de negociação; não torna o token igual a US$ 1 |
| `poolLiquidity` | Saldos dos cofres dos pools AMM conferidos | Não inclui cofre da plataforma nem carteiras |
| `circulatingSupply` | Supply do mint menos estoque do cofre e queima | Não detecta bloqueios nem vesting |

## 1. Preço de referência

O motor localiza a conta de estado do cofre (dona da conta de token que guarda o estoque) e só a aceita se: pertence a
um programa da plataforma, tem o discriminador da conta `Pool`, aponta para este mint e para esta conta de estoque, e o
cofre de cotação é uma conta de token do mint de cotação pertencente ao próprio cofre. A regra é a do contrato:

- **Fase 1** (estoque à venda): preço fixo `initial_price`.
- **Fase 2** (estoque esgotado): `reserva do cofre ÷ tokens em circulação`.

O valor sai primeiro na unidade do contrato (`inQuoteAsset`) e só depois em dólar, multiplicado pela cotação real do
ativo de cotação. **USDC não é presumido igual a US$ 1.** Token sem cofre não tem preço de referência
(`referenceUnavailableReason`). Valor nominal e de resgate declarados pelo emissor ficam no Kiryat Ident, à parte.

## 2. Preço de mercado

Só de pools que passaram na conferência on-chain. Para cada pool de produto constante (Raydium AMM v4, Raydium CPMM,
Pump AMM):

1. **À vista** = reserva do outro ativo ÷ reserva do token, com os decimais de cada mint.
2. **Em dólar** = à vista × cotação em dólar do outro ativo (mediana dos provedores ligados).
3. **Relação entre reservas**: em cada troca recente o produto das reservas não pode diminuir (x·y=k). Violação marca o preço.
4. **Taxa, slippage e profundidade**: impacto de ordens de US$ 10, 100 e 1.000 já com a taxa do pool (a que a fonte
   informa; senão 25 bps, marcado `assumed-default`).
5. **TWAP**: média ponderada pelo tempo das leituras de reservas guardadas pela descoberta, janela de 1 hora. Só existe
   quando as leituras cobrem ao menos metade da janela. Havendo TWAP, **ele é o valor publicado**; o à vista aparece ao lado.

Vários pools: média ponderada pelo lado do outro ativo em dólar. Pools abaixo da liquidez mínima ficam de fora quando
há outro acima dela. Pools de liquidez concentrada não geram preço on-chain (a razão dos cofres não é o preço).

### Estados

| `state` | Quando |
|---|---|
| `PRICE_AVAILABLE` | pool conferido, leitura recente, liquidez ≥ mínimo, sem divergência |
| `PRICE_UNAVAILABLE` | sem pool conferido, sem pool com preço calculável, ou sem cotação em dólar do outro ativo. Nenhum número é publicado |
| `STALE_PRICE` | a última leitura do pool tem mais de 10 minutos. O último valor aparece com `current: false` |
| `LOW_LIQUIDITY` | nenhum pool atinge a liquidez mínima (US$ 1.000, somando os dois lados) |
| `PRICE_DISPUTED` | há ao menos um alerta (abaixo) |

Ordem de precedência: indisponível, desatualizado, em disputa, liquidez baixa, disponível.

### Alertas (`flags`)

| Código | Regra |
|---|---|
| `USD_QUOTE_SOURCES_DIVERGE` | provedores divergem mais de 2% na cotação do outro ativo |
| `EXTERNAL_QUOTE_DIVERGES` | um provedor cota o token a mais de 5% do valor calculado |
| `POOLS_DIVERGE` | um pool usado está a mais de 5% da média |
| `SPOT_DEVIATES_FROM_TWAP` | o à vista está a mais de 10% do TWAP (salto recente) |
| `LARGE_SINGLE_TRADE_MOVE` | sem TWAP, uma negociação na última hora moveu o preço mais de 15% |
| `RESERVE_RELATION_VIOLATED` | alguma troca recente reduziu o produto das reservas |

### Confiabilidade

- `high`: disponível, TWAP presente, cotação do outro ativo por ≥ 2 provedores concordando, liquidez ≥ US$ 50.000 e
  confirmação de um provedor **independente** (o provedor do próprio DEX do pool não conta).
- `medium`: disponível e cotação do outro ativo por ≥ 2 provedores concordando.
- `low`: qualquer outro caso com valor. `none`: sem valor.

`reasons` lista o que impediu um nível maior.

## 3. Valor das reservas

Saldo do cofre no ativo de cotação, lido da rede no mesmo slot do supply e do estoque, convertido pela cotação real.
Traz também a reserva por token em circulação (pela regra do contrato). Reservas declaradas fora da rede não entram.

## 4. Liquidez de pool

Soma dos saldos dos cofres dos pools conferidos: lado do outro ativo × cotação + lado do token × preço de mercado.
`tradableWithin1PctUsd` / `tradableWithin5PctUsd` estimam quanto se negocia movendo o preço médio em até 1% / 5%
(em x·y=k, cerca de 1% / 5% do lado do outro ativo). Token sem pool: `0`.

## 5. Supply em circulação

`supply total − saldo nas contas do cofre da plataforma − saldo em endereços de queima`. Tokens em pools e em carteiras
contam como circulação. Bloqueios, vesting e carteiras do emissor não são detectados. Quando nem todas as contas foram
examinadas, `complete: false`. Os critérios vêm no próprio relatório (`criteria`) e em `/price/info`.

## Provedores de cotação em dólar

| Fonte | Uso | Chave |
|---|---|---|
| Jupiter (Price API) | cotação do outro ativo e comparação | não |
| Raydium (`/mint/price`) | idem | não |
| DexScreener (`/tokens/v1/solana`) | idem (par de maior liquidez) | não |
| Birdeye (`/defi/price`) | idem | **sim** (`KIRYAT_BIRDEYE_KEY_FILE`), enviada em cabeçalho |

Cotação com mais de 5 minutos não é usada. O que os provedores dizem do próprio token fica em
`externalQuotesForToken`, como comparação; sozinho nunca vira preço de mercado.

## API (`/api/v1`, só GET)

| Rota | O que devolve |
|---|---|
| `GET /price/tokens/{mint}` | o relatório com os cinco indicadores, o estado e as cotações usadas. 404 para mint não acompanhado |
| `GET /price/info` | estados, provedores ligados, todos os limites em uso e os critérios de circulação |

## Configuração

| Variável | Efeito |
|---|---|
| `KIRYAT_PRICE` | provedores: `jupiter`, `raydium`, `dexscreener`, `birdeye`. Vazio = motor desligado. Exige `KIRYAT_POOLS` |
| `KIRYAT_BIRDEYE_KEY_FILE` (ou `KIRYAT_BIRDEYE_KEY`) | chave da Birdeye, só se `birdeye` estiver ligado |
| `KIRYAT_PRICE_MIN_LIQUIDITY_USD` | liquidez mínima de pool (padrão 1000) |
| `KIRYAT_PRICE_SERVE_STALE_SECONDS` | por quanto tempo o último relatório é devolvido enquanto outro é recalculado em segundo plano, quando a descoberta de pools venceu (padrão 240; 0 a 290; 0 = sempre esperar). O relatório devolvido mantém o `generatedAt` original |
| `KIRYAT_POOL_MAX_PER_TOKEN` | teto de pools conferidos por token (padrão 25; maior liquidez informada primeiro) |

## Kiryat Ident

Com `KIRYAT_SCAN_URL` e `kiryat-scan` em `KIRYAT_PRICE_SOURCES`, o Price Intelligence do Ident passa a ter o Scan como
fonte de mercado. O Ident lê o relatório público e só aceita o valor quando o estado é `PRICE_AVAILABLE`; nos outros
estados a fonte entra como "sem preço", com o estado registrado. O preço de referência do cofre não é usado como preço
de mercado no Ident.

## Limites

- O TWAP usa leituras feitas pelo servidor (a cada busca de pools), não cada transação. Servidor recém-iniciado não tem TWAP.
- No Raydium AMM v4 o saldo dos cofres não desconta ordens em aberto nem taxas a recolher; a diferença observada para o
  preço da própria Raydium foi de cerca de 0,1%.
- O preço de referência cobre o cofre `Pool` do `verum_protocol`. Outros modelos de emissão não têm referência on-chain aqui.
- A fonte Birdeye foi testada só com respostas simuladas (não há chave neste ambiente).
- As chamadas aos provedores passam pelos adaptadores da Fase 11 ([EXTERNAL-PROVIDERS.md](EXTERNAL-PROVIDERS.md)); o relatório traz também `externalListing` (ficha do token na Jupiter, informação declarada) e `attribution`.
- "Helius RPC": o motor usa o RPC da rede `solana` configurado em `KIRYAT_NETWORKS`; a demonstração usou o nó público.
- Demonstração ao vivo: `node --disable-warning=ExperimentalWarning ../integracao/motor-de-preco.ts [--serve]`.
