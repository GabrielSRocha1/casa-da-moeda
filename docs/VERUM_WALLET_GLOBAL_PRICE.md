# Verum Wallet — como mostrar o valor pela Kiryat (guia de integração)

> **Situação: NÃO IMPLEMENTADO na carteira.** Este repositório não contém o código-fonte da Verum Wallet (só existe a
> extensão já compilada). Este guia é para a equipe que tem o código aplicar. Hoje o programa `kiryat_price` existe
> apenas na **devnet**.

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
