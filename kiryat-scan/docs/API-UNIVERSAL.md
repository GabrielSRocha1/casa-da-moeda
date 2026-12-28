# Kiryat Universal Token & Market API (Fase 12)

API pública, somente leitura, que entrega por token, num formato único, o que o Kiryat Scan já calcula: identidade,
preço de referência, preço de mercado, reservas, liquidez, supply, holders, transações e pools.

- Especificação OpenAPI 3.1: `GET /api/v1/openapi.json` (cópia em [openapi.json](openapi.json)).
- Página navegável: `GET /docs`.
- Ligada quando o motor de preço está ligado (`KIRYAT_POOLS` + `KIRYAT_PRICE`).

## O que já existia e o que é novo

Antes de implementar, a API do Scan foi levantada. **Já existiam** e foram reaproveitados: o prefixo versionado
`/api/v1`, a especificação OpenAPI e a página `/docs`, a validação de parâmetros, o limite por IP, o cache HTTP
(`Cache-Control` + `ETag`), o formato único de erro, os cabeçalhos de segurança e as rotas `/pools/{poolId}`,
`/price/tokens/{mint}`, `/pools/tokens/{mint}`, `/index/tokens/{mint}/…` e `/registry/assets/…`.

**Não existia:** um conjunto de endpoints por token com resposta padronizada. Foi isso que entrou, como uma fachada
(`src/api/universal.ts`) sobre os módulos existentes. Nenhuma regra de preço foi duplicada. Também entraram chave de
API opcional, métricas, log de acesso e limite de requisições simultâneas.

## Endpoints

Os caminhos de referência (`/v1/…`) ficaram sob o prefixo que o Scan já usa: **`/api/v1/…`**.

| Referência | No Scan | Observação |
|---|---|---|
| `GET /v1/tokens` | `GET /api/v1/tokens` | paginado (`limit` 1–50, `cursor`); usa a última descoberta guardada, não refaz a busca |
| `GET /v1/tokens/{mint}` | `GET /api/v1/tokens/{mint}` | resposta padrão |
| `…/identity` | `GET /api/v1/tokens/{mint}/identity` | registro do Ident e leitura da rede, separados |
| `…/price` | `GET /api/v1/tokens/{mint}/price` | referência e mercado separados |
| `…/market` | `GET /api/v1/tokens/{mint}/market` | estado, à vista, TWAP, alertas, volume, comparação externa |
| `…/liquidity` | `GET /api/v1/tokens/{mint}/liquidity` | por pool, com profundidade e taxa |
| `…/reserves` | `GET /api/v1/tokens/{mint}/reserves` | reserva do cofre conferida na rede |
| `…/holders` | `GET /api/v1/tokens/{mint}/holders` | do índice do servidor; sem índice, `available: false` |
| `…/transactions` | `GET /api/v1/tokens/{mint}/transactions` | idem |
| `…/pools` | `GET /api/v1/tokens/{mint}/pools` | pools conferidos na rede |
| `GET /v1/pools/{poolId}` | `GET /api/v1/pools/{poolId}` | **já existia** (Fase 09); não foi duplicada |
| `GET /v1/network/health` | `GET /api/v1/network/health` | nó, pools, índice e provedores |
| — | `GET /api/v1/tokens/{mint}/supply` | adicional: circulação e total com os critérios |
| — | `GET /api/v1/tokens/{mint}/global-price` | adicional (2026-12-22): Kiryat Global Price — emitido, travado, disponível, circulante, reserva (`reserveAmount` no ativo de reserva; `reserveUsd` pela cotação desse ativo, `null` sem cotação — corrigido em 2026-12-28, antes o saldo em USDC saía rotulado como dólar), cobertura, valor de resgate, slot e contas, lidos do cofre pelo próprio Scan; feed do programa `kiryat_price` ao lado quando `KIRYAT_GLOBAL_PRICE_PROGRAM` está definido |
| — | `GET /api/v1/monitor/metrics` | adicional, restrito (chave com escopo `monitor`) |

`/api/v1/tokens/compare` (anterior) continua funcionando.

## Resposta padrão (`TokenSummary`)

Toda resposta vem no envelope `{ data, meta }`. Valores decimais são texto, para não perder precisão.

| Campo do padrão | Campo | Origem |
|---|---|---|
| Network | `network` | sempre `solana` |
| Mint | `mint` | o endereço consultado |
| Name / Symbol | `name`, `symbol` | registro sincronizado (valor da rede); sem registro, o que a Jupiter declara, marcado em `provenance.name` |
| Identity Status | `identityStatus` | `IDENTIFIED`, `VERIFIED_BY_KIRYAT`, `UNVERIFIED`, `SUSPENDED` ou `null` |
| Price Reference USD | `priceReferenceUsd` | política gravada no contrato do cofre |
| Market Price USD | `marketPriceUsd` | pools AMM conferidos na rede |
| Reserve Value USD | `reserveValueUsd` | saldo do cofre lido na rede |
| Pool Liquidity USD | `poolLiquidityUsd` | saldos dos cofres dos pools conferidos |
| Circulating Supply | `circulatingSupply` | total − estoque do cofre − queima |
| Total Supply | `totalSupply` | supply do mint |
| Volume 24h | `volume24hUsd` | declarado por fonte externa para os pools conferidos (terceiro, não conferido na rede) |
| Price Source | `priceSource` | fonte do preço publicado |
| Pool ID | `poolId` | pool principal |
| Timestamp | `timestamp` | horário do dado |
| Data Confidence | `dataConfidence` | `high`, `medium`, `low`, `none` |
| Market Status | `marketStatus` | `PRICE_AVAILABLE`, `PRICE_UNAVAILABLE`, `STALE_PRICE`, `LOW_LIQUIDITY`, `PRICE_DISPUTED` |

`provenance` diz de onde veio cada campo ou por que ele está vazio.

### Regras de valor ausente

- Campo sem informação confiável vem **`null`**. Um preço inexistente nunca é devolvido como zero nem como US$ 1.
- `marketPriceUsd` só é preenchido em `PRICE_AVAILABLE`. Nos estados `LOW_LIQUIDITY`, `STALE_PRICE` e
  `PRICE_DISPUTED` ele é `null`, e o último valor observado aparece em `provenance.marketPrice.unconfirmedUsd`, com o motivo.
- `poolLiquidityUsd: "0"` significa ausência de pools **conferida**; quando a consulta não concluiu, é `null`.
- `priceReferenceUsd` de um cofre a "1 USDC" é a cotação real do USDC, não `1`.
- Holders e transações sem índice: `available: false`, `items: null`. Nada é estimado.
- Mint que o servidor não acompanha: `404 TOKEN_NOT_TRACKED`, sem nenhuma consulta à rede ou a provedor.

## Os dez requisitos

| # | Requisito | Como está |
|---|---|---|
| 1 | Documentação OpenAPI | `/api/v1/openapi.json`, `/docs`, `docs/openapi.json` (um teste garante que o arquivo é igual ao servido) |
| 2 | Versionamento | versão no caminho (`/api/v1`); acréscimos são compatíveis; mudança incompatível = nova versão. `/api/v2` responde 404 |
| 3 | Validação de entrada | mint em base58, limites numéricos, cursor, tamanho de caminho e de query, codificação; só GET/HEAD/OPTIONS |
| 4 | Rate limiting | por cliente (padrão 120 por minuto; `KIRYAT_SCAN_RATE`), cabeçalhos `ratelimit-*`, `Retry-After` no 429 |
| 5 | Cache | `Cache-Control: public, max-age` por rota, `ETag` e 304; erros e métricas com `no-store`; cache interno do motor e dos provedores |
| 6 | Controle de acesso | leitura pública sem chave; chave opcional (`x-api-key`) com limite próprio; métricas só com escopo `monitor`; chave desconhecida = 401 |
| 7 | Monitoramento | `/api/v1/monitor/metrics` (por rota: total, 2xx/3xx/4xx/5xx, bloqueios, latência média e máxima) e `/api/v1/network/health` |
| 8 | Logs | `KIRYAT_ACCESS_LOG=1`: uma linha por requisição (rota, status, duração, cliente em hash, id da chave). Sem IP, sem query, sem chave |
| 9 | Tratamento de erros | `{ error: { code, message, retriable } }` com status coerente; falha de fonte vira `null` no campo, não erro 500 |
| 10 | Proteção contra abuso | limite por cliente, teto de requisições simultâneas (16), bloqueio de tentativas de adivinhar chave (10 por minuto), tetos de tamanho, mint de fora não gera trabalho |

Cada resposta leva `x-request-id`.

### Chaves de API

`KIRYAT_API_KEYS_FILE` aponta para um JSON `[{ "id", "sha256", "limit"?, "scopes"? }]`. O arquivo guarda só o
**SHA-256** da chave; a chave em claro fica com quem a usa. Sem `limit`, a chave tem cinco vezes o limite público.

### O que a API pública não mostra

Endereço de nó, chaves, cotas de plano, IPs e configuração de acesso não aparecem em nenhuma resposta
(`/network/health` mostra só o estado de cada provedor). Há teste dedicado para isso.

## Relatório dos testes

**Suíte offline** `tests/universal-api.test.ts` — 22 testes, todos aprovados (rede, pools e provedores simulados):

| Área | Testes |
|---|---|
| Resposta padrão | campos completos; token com pool; token do cofre; preço não confiável → `null`; volume de terceiro |
| Endpoints | `/tokens` (paginação, sem refazer busca), `/price`, `/market`, `/liquidity`, `/reserves`, `/supply`, `/pools`, `/pools/{poolId}`, `/holders`, `/transactions`, `/identity`, `/network/health` |
| Validação | mint malformado (400) e não acompanhado (404, zero chamadas) em todas as sub-rotas; limites; cursor; query longa (414); POST/DELETE (405); versão desconhecida |
| Limite e abuso | 429 com `Retry-After`; outro cliente intacto; janela renovada; teto de simultâneas; adivinhação de chave bloqueada |
| Cache e erros | `Cache-Control`, `ETag`, 304; erro sem cache; formato único; rede fora do ar → 200 com `null`, não 500 |
| Acesso, métricas, logs | público sem chave; 401/403/200 nas métricas; limite próprio da chave; contagem por rota; log sem IP, query ou chave |
| Sigilo | nenhuma das 15 respostas traz URL de nó, chave ou configuração |
| OpenAPI | todos os caminhos, esquema `TokenSummary`, segurança, resposta real conforme o esquema, arquivo igual ao servido |

**Ao vivo** (`integracao/api-universal.ts`, mainnet, somente leitura, 22/12/2026) — 28 conferências aprovadas:

- BodeCoin: mercado US$ 0,002824 (pool Raydium AMM v4, confiança média), referência `null`, reserva `null`, liquidez US$ 1.432, volume 24h US$ 59,14 (declarado por terceiro).
- Terra Verde Coin: referência US$ 0,99964 (contrato do cofre), mercado `null`, reserva US$ 4,898, liquidez `0`.
- Holders e transações: `available: false` (o servidor do ensaio não mantinha o índice desses tokens).
- Mint não acompanhado: 404 sem nenhuma consulta externa. Métricas: 21 requisições, nenhum 5xx.

## Limites conhecidos

- Só a rede `solana` (mainnet) e só tokens acompanhados (registrados no Ident ou listados em `KIRYAT_POOL_TOKENS`).
- A primeira consulta a um token após iniciar o servidor refaz a descoberta de pools; no nó público levou cerca de 22 s.
- Limites, métricas e contagem de simultâneas ficam na memória do processo: com mais de uma instância, cada uma conta por si.
- Volume 24h depende de fonte externa; não é calculado a partir da rede.
- `/network/health` responde `degraded` enquanto a primeira sincronização de pools não roda.
