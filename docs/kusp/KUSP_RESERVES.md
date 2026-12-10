# KUSP Reserve Manager — Cobertura de reservas por ativo

Módulo: `backend/src/modules/kusp/reserve.service.ts` (classe `KuspReserveService`)
Tabelas: `kusp_reserve_policies`, `kusp_reserve_snapshots`, lê `kusp_supply_snapshots` e
`kusp_redemptions` (`backend/src/db/kusp-schema.ts`)
Rotas: `/api/kusp/reserve/:assetId/{policy,compute,latest,history}` — escrita exige
`FINANCE_ADMIN` ou `RESERVE_MANAGER`.

Escala fiat uniforme: `KUSP_FIAT_SCALE = 2` (centavos). Todos os valores monetários são
strings inteiras em escala 2 (`"150000"` = R$ 1.500,00 / US$ 1.500,00 conforme a moeda).

## Fórmula de cobertura (como implementada em `computeSnapshot`)

```
Cobertura = ativos elegíveis p/ cobertura / obrigações de resgate
coverageBps = floor(eligible * 10000 / obligationsBase)        (null se obrigações = 0)
```

Componentes, na ordem do código:

1. Obrigações de resgate (`redemptionObligationsBase`) — só se `asset.redeemable`:

   ```
   obligationsBase = floor(circulatingSupply * priceUnits / 10^(decimals + 8 - 2))
   ```

   onde `priceUnits = toUnits(asset.referencePrice, 8)` e `circulatingSupply` vem do
   snapshot consolidado mais recente de `kusp_supply_snapshots` (`deploymentId is null`).

2. Liquidez imediata (`immediateLiquidityBase`) = saldo `confirmedBase` da tesouraria
   (movimentos `CONFIRMED`/`RECONCILED`) na moeda de referência do ativo. Saldos em
   outras moedas NÃO entram na cobertura (sem conversão cambial automática — anotado
   em `details.otherCurrencies`). `inTransitBase` = entradas `PENDING` (separado, não soma).

3. Investimentos segregados (via `KuspInvestmentsService.summary`):
   `redeemableInvestmentsBase` (classes `IMMEDIATE`/`SCHEDULED`) e
   `maturingInvestmentsBase` (classe `AT_MATURITY` — nunca conta como liquidez imediata).

4. Comprometido com resgates (`committedToRedemptionsBase`) = soma de `fiatAmountBase`
   dos resgates do ativo em status `AWAITING_LIQUIDITY`, `APPROVED` ou `PROCESSING`.

5. Elegibilidade conforme a política (`eligibleClasses`):

   ```
   eligible  = 0
   + immediateLiquidity        se a política inclui 'cash'
   + redeemableInvestments     se inclui 'investment_immediate' OU 'investment_scheduled'
   + maturingInvestments       se inclui 'investment_at_maturity'
   eligible  = max(0, eligible - committedToRedemptions)
   ```

   Recursos já reservados para resgates aprovados não cobrem o circulante duas vezes.

O snapshot é append-only; o painel lê sempre o mais recente (`latestSnapshot`) e NÃO
recalcula a cada page view. Sem snapshot: `NO_RESERVE_SNAPSHOT` (404).

## Política por ativo (`kusp_reserve_policies`)

Uma linha por ativo; sem linha, vale o `DEFAULT_POLICY` do código (resposta de
`getPolicy` traz `isDefault: true`):

| Campo | Default | Significado |
|---|---|---|
| `minCoverageBps` | `10000` | Cobertura mínima exigida (10000 = 100%) |
| `minImmediateLiquidityBps` | `2000` | Liquidez imediata mínima sobre as obrigações (20%) |
| `criticalCoverageBps` | `9500` | Abaixo disso o alerta de subcobertura vira `CRITICAL` |
| `eligibleClasses` | `["cash","investment_immediate","investment_scheduled"]` | Classes que contam na cobertura |
| `maxInstitutionExposureBps` | `5000` | Exposição máxima por instituição (bps das reservas elegíveis) |

Classes aceitas pela rota (`PUT /reserve/:assetId/policy`, zod):
`cash`, `investment_immediate`, `investment_scheduled`, `investment_at_maturity`.

## Flag `dataComplete` — "sem dados ≠ coberto"

`dataComplete` sai `false` quando:

- não existe nenhum snapshot consolidado de supply (`details.supply`:
  "Nenhum snapshot de supply registrado — obrigações desconhecidas."); ou
- o snapshot de supply tem mais de 24h (`SUPPLY_MAX_AGE_MS = 24h`).

Além disso, `details.supplySource` anota quando o supply tem origem diferente de
`onchain` (declarado, não verificado) — sem derrubar `dataComplete`.

Consequências de `dataComplete=false` (dados incompletos nunca contam como cobertura):

- o painel mostra "dados insuficientes", nunca "coberto";
- alerta `reserve.data_incomplete` (severidade `HIGH`) é aberto e os demais alertas de
  cobertura nem são avaliados nesse snapshot;
- `approve` de resgate recusa aprovar e manda para `AWAITING_LIQUIDITY`;
- `checkInvestmentAllowed` adiciona a razão "Dados de cobertura incompletos/desatualizados."

## Alertas gerados (`evaluateAlerts`, via monitoring)

| kind | Severidade | Condição |
|---|---|---|
| `reserve.data_incomplete` | `HIGH` | `dataComplete=false` (resolvido quando normaliza) |
| `reserve.undercoverage` | `HIGH` ou `CRITICAL` | `coverageBps < minCoverageBps`; `CRITICAL` se `< criticalCoverageBps` |
| `reserve.low_liquidity` | `HIGH` | `immediateLiquidityBase / obrigações < minImmediateLiquidityBps` |

Alertas são deduplicados por `(kind, dedupeKey)` enquanto `OPEN` e resolvidos
automaticamente (`resolveByKind`) quando a condição deixa de valer.

## Checagem pré-aplicação (`checkInvestmentAllowed`)

Usada pela rota `POST /api/kusp/investments` ANTES de registrar a aplicação (ver
KUSP_INVESTMENTS.md). Razões de bloqueio reais: sem snapshot; dados incompletos;
aplicação excede o caixa imediato; liquidez restante abaixo de
`minImmediateLiquidityBps`; exposição à instituição acima de `maxInstitutionExposureBps`.

## Exemplo de request/response

```
POST /api/kusp/reserve/0b2d4e58-.../compute

200 OK
{ "data": {
  "id": "77aa...", "assetId": "0b2d4e58-...", "currency": "BRL",
  "redemptionObligationsBase": "100000000",
  "eligibleReservesBase": "105000000",
  "immediateLiquidityBase": "30000000",
  "redeemableInvestmentsBase": "75000000",
  "maturingInvestmentsBase": "20000000",
  "inTransitBase": "150000",
  "committedToRedemptionsBase": "0",
  "coverageBps": 10500,
  "openExceptions": 0,
  "dataComplete": true,
  "details": {},
  "computedAt": "2026-12-09T14:05:00.000Z" } }
```

Leitura sem cálculo prévio:

```
GET /api/kusp/reserve/0b2d4e58-.../latest

404
{ "error": { "code": "NO_RESERVE_SNAPSHOT",
  "message": "Nenhum cálculo de cobertura registrado para este ativo. Execute o cálculo primeiro." } }
```

Observação: leitura automática de saldos bancários para alimentar a liquidez imediata
(API bancária real / Pluggy): **Bloqueado por dependência externa** — a liquidez vem dos
movimentos de tesouraria confirmados manualmente com comprovante.
