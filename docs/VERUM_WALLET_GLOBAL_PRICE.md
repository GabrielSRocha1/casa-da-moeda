# Verum Wallet — como mostrar o valor pela Kiryat (guia de integração)

> **Situação: NÃO IMPLEMENTADO na carteira.** A API do Scan abaixo está pronta para a carteira consumir.
> Este repositório não contém o código-fonte da Verum Wallet (só existe a
> extensão já compilada). Este guia é para a equipe que tem o código aplicar. Hoje o programa `kiryat_price` existe
> apenas na **devnet**.

## Saldo com valor pela API do Kiryat Scan (caminho disponível hoje)

> **Em produção desde 2026-12-24** (conferido em 2026-12-25: `GET /api/v1/portfolio/info` devolve
> `prices: "kiryat-scan-price"`). Esta seção é tudo o que a carteira precisa para mostrar saldo com valor hoje;
> as seções "Leitura direta da Solana" em diante descrevem o feed on-chain, que ainda só existe na devnet.

Um pedido devolve os saldos de um endereço público já com preço e valor. Sem chave, só `GET`, com CORS aberto
(`Access-Control-Allow-Origin: *`), limite de 120 pedidos por minuto por IP.

```
GET https://scan.kiryatbit.com/api/v1/portfolio?items=solana:<endereço>:<mint1>+<mint2>+...
```

**Os mints precisam ir no pedido.** O Scan não descobre sozinho quais tokens o endereço tem: só com o endereço
(`items=solana:<endereço>`) a resposta traz apenas o SOL. A carteira já conhece os mints do usuário pela própria
leitura de RPC; basta enviá-los, separados por `+` (até 25 por endereço, até 20 endereços por pedido).

Exemplo real (USDV, mint `tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC`), resposta resumida de 2026-12-25:

```json
{ "kind": "token", "id": "tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC", "symbol": "USDV",
  "identityStatus": "VERIFIED_BY_KIRYAT", "amount": { "value": "1.96" },
  "priceUsd": "1", "priceKind": "reference", "priceSource": "onchain:vault-policy", "valueUsd": "1.960000" }
```

Cada posição em `data.entries[].holdings[]`:

| Campo | Significado |
|---|---|
| `kind` | `native` (SOL) ou `token` |
| `id` | mint do token (`null` no SOL). **Identifique o token por aqui, nunca pelo símbolo.** |
| `symbol`, `name` | símbolo e nome; para token do registro Kiryat vêm do registro, conferidos na rede |
| `identityStatus` | `VERIFIED_BY_KIRYAT` etc. para token do registro; `null` fora dele |
| `amount.value` | quantidade em texto decimal (já com as casas do token) |
| `priceUsd` | preço unitário em dólar, ou `null` |
| `priceKind` | `market` (pool conferido na rede) · `reference` (preço que o cofre pratica) · `null` |
| `priceSource`, `priceAsOf` | origem e horário da leitura do preço |
| `valueUsd` | `amount × priceUsd`, ou `null` quando não há preço |

`data.totals.value.usd` soma só as posições com preço; `data.coverage.unpriced` lista as que ficaram de fora.

### Regras de exibição

| `priceKind` | O que mostrar |
|---|---|
| `market` | valor em dólar, sem ressalva |
| `reference` | valor em dólar **com a indicação "preço de referência do cofre"** (ex.: um "ref." ao lado). Não é preço de mercado nem o valor líquido de resgate: a venda ao cofre desconta taxa (2% hoje no USDV) |
| `null` | só a quantidade; **não** mostrar US$ 0,00 nem US$ 1,00 |

- Mostrar o selo "verificado pela Kiryat" só com `identityStatus === "VERIFIED_BY_KIRYAT"`.
- Falha de rede ou resposta diferente de 200: manter a quantidade lida pela própria carteira e esconder o valor. Não reaproveitar valor antigo sem mostrar o horário (`priceAsOf`).
- Valores chegam como texto decimal. Não converter para `Number` antes de multiplicar quantias grandes.
- O Scan lê o saldo por RPC a cada pedido (cache de 20 s). Não é tempo real; `data.freshness` traz a idade da leitura.
- Hoje só tokens acompanhados pelo Scan (registrados no Kiryat Ident ou listados pelo operador) têm preço. SOL e os demais tokens vêm com `priceUsd: null`.

### Só o preço de um token

`GET https://scan.kiryatbit.com/api/v1/tokens/<mint>` devolve `marketPriceUsd` (só com pool conferido), `priceReferenceUsd`
(preço do cofre) e `identityStatus`. Regra para avaliar saldo: usar `marketPriceUsd` quando não for `null`; senão
`priceReferenceUsd`, com a ressalva acima.

O Kiryat Ident expõe a mesma escolha em `GET https://ident.kiryatbit.com/api/v1/tokens/solana/<mint>/price`, campo
`displayPrice` (`kind: "market"` ou `"vault_policy"`), desde que a fonte `kiryat-scan` esteja ligada no Ident.

## Leitura direta da Solana (sem servidor)

```ts
import { readPriceFeed, KIRYAT_PRICE_DEVNET } from '@kiryat/global-data'; // sdk/kiryat-global-data

const r = await readPriceFeed(mint, { connection, priceProgramId: KIRYAT_PRICE_DEVNET });
// r.status: 'COVERED' | 'UNDERCOVERED' | 'NO_CIRCULATION' | 'UNVERIFIED' | 'STALE' | 'UNAVAILABLE' | null
// r.redemptionValueUsd: "1.00" somente com COVERED e dado dentro da validade; senão null
```

Uma conta, um pedido ao RPC que a carteira já usa. O SDK confere o dono da conta, o endereço derivado e o mint antes de
aceitar o dado.

## Regras de exibição

| Situação | O que mostrar |
|---|---|
| `status === 'COVERED'` | `US$ 1,00` com a indicação "valor de resgate Kiryat" |
| `UNDERCOVERED`, `UNVERIFIED`, `NO_CIRCULATION`, `STALE`, `UNAVAILABLE` | **não mostrar valor da Kiryat**; mostrar o status |
| `status === null` (mint sem feed) | manter o comportamento atual da carteira |

Nunca exibir US$ 1,00 por padrão, nunca usar valor antigo quando o status for `STALE`, e nunca apresentar preço de
agregador como "valor Kiryat".

## Alternativa por API

`GET /v1/tokens/{mint}` da Kiryat Global Data API devolve os mesmos campos ([KIRYAT_GLOBAL_DATA_API.md](KIRYAT_GLOBAL_DATA_API.md)).
A API está desligada por padrão e não foi publicada.

## Estado atual que a carteira verá

Nenhum token está `COVERED` (o cofre cobra 2% na venda, então não há resgate de 1 por 1). Com a integração feita hoje, a
carteira mostraria status e não valor. Detalhes: [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md) §5.
