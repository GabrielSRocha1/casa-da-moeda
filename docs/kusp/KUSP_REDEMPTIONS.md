# KUSP Redemption Manager — Resgate pelo valor de referência

Módulo: `backend/src/modules/kusp/redemptions.service.ts` (classe `KuspRedemptionsService`)
Tabelas: `kusp_redemptions`, `kusp_redemption_events` (`backend/src/db/kusp-schema.ts`)
Rotas: `/api/kusp/redemptions*` — escrita exige `FINANCE_ADMIN` ou `REDEMPTION_OPERATOR`.

Regra herdada do protocolo on-chain (verum_protocol, devnet): recompra/resgate NUNCA
queima tokens — eles RETORNAM AO COFRE (locked_token_vault/token_vault); `total_supply`
é imutável. O KUSP registra a tx de devolução em `tokenReturnTx` e alerta quando ela falta.

Pagamento bancário/Pix automático do resgate: **Bloqueado por dependência externa** —
o pagamento é executado fora do sistema e comprovado via `paymentProofRef`.

## Máquina de estados (TRANSITIONS, exatamente como no código)

Estados (`kusp_redemption_status`): `REQUESTED`, `IN_REVIEW`, `AWAITING_APPROVAL`,
`AWAITING_LIQUIDITY`, `APPROVED`, `PROCESSING`, `PAID`, `REJECTED`, `CANCELLED`,
`INVESTIGATING`.

```
REQUESTED ----------> IN_REVIEW | REJECTED | CANCELLED
IN_REVIEW ----------> AWAITING_APPROVAL | REJECTED | CANCELLED | INVESTIGATING
AWAITING_APPROVAL --> APPROVED | AWAITING_LIQUIDITY | REJECTED | CANCELLED
AWAITING_LIQUIDITY -> APPROVED | REJECTED | CANCELLED
APPROVED -----------> PROCESSING | INVESTIGATING | CANCELLED
PROCESSING ---------> PAID | INVESTIGATING
INVESTIGATING ------> PROCESSING | REJECTED | CANCELLED
PAID ---------------> (final)
REJECTED -----------> (final)
CANCELLED ----------> (final)
```

Transição inválida → `INVALID_TRANSITION` (409):
`"Transição PAID → PROCESSING não permitida. Permitidas: (nenhuma — estado final)."`

A rota genérica `POST /redemptions/:id/transition` aceita apenas `to` em
`IN_REVIEW`, `AWAITING_APPROVAL`, `AWAITING_LIQUIDITY`, `PROCESSING`, `REJECTED`,
`CANCELLED`, `INVESTIGATING`. `APPROVED` e `PAID` têm endpoints dedicados — tentar pela
genérica dá `USE_DEDICATED_ENDPOINT` ("exige liquidez/comprovante"). `REJECTED` grava
`rejectionReason` + `closedAt`; `CANCELLED` grava `closedAt`. Toda mudança gera evento
append-only em `kusp_redemption_events` (`fromStatus`, `toStatus`, `actor`, `note`).

## Solicitação (`POST /api/kusp/redemptions`) e preço travado

Pré-condições: ativo `ACTIVE` (`ASSET_NOT_ACTIVE`, 409) e `redeemable`
(`NOT_REDEEMABLE`, 403); `INVALID_AMOUNT`, `INVALID_DOCUMENT` nos campos.

Preço travado: o pedido grava `referencePrice` do ativo NO MOMENTO da solicitação —
nunca recalculado depois. O valor devido é:

```
fiatAmountBase = floor(tokenAmountBase * toUnits(referencePrice, 8)
                 / 10^(decimals + 8 - KUSP_FIAT_SCALE))        // KUSP_FIAT_SCALE = 2
```

`AMOUNT_TOO_SMALL` quando o resultado é zero. O preço de referência é publicado pelo
oráculo KUSP (`oracle.service.ts`): publicações têm `validUntil` derivado de
`KUSP_PRICE_MAX_AGE_MINUTES` (`env.ts`, default `1440` minutos); vencidas viram `STALE`
com alerta `oracle.price_stale` — dado velho nunca é entregue como válido.

### Limites (env.ts; unidades-base da moeda; 0 = sem limite, ambos default 0)

- `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` → `LIMIT_PER_REQUEST` (403): "Valor acima do
  limite por solicitação. Divida em solicitações menores ou contate o suporte."
- `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` → `LIMIT_PER_DAY` (403): soma `fiatAmountBase`
  das últimas 24h do mesmo `requesterDocument` (ignorando `REJECTED`/`CANCELLED`).

### Idempotência e duplicidade

- Header `Idempotency-Key` → coluna `idempotencyKey` (índice único); reenvio com a mesma
  chave devolve a solicitação existente.
- Sem a chave, pedido idêntico (mesmo ativo + documento + `tokenAmountBase`) nos últimos
  10 minutos, não rejeitado/cancelado → `DUPLICATE_REQUEST` (409): "Solicitação idêntica
  registrada há menos de 10 minutos (<id>). Use Idempotency-Key para reenvio intencional."

## Aprovação (`POST /redemptions/:id/approve`) — reserva de fundos

Body: `{ "accountId": "<uuid da conta verificada>" }`. Nunca aprova descoberto:

1. Lê o ÚLTIMO snapshot de cobertura; disponível =
   `immediateLiquidityBase - committedToRedemptionsBase`.
2. Se não há snapshot, `dataComplete=false` ou disponível < `fiatAmountBase`:
   estado vira `AWAITING_LIQUIDITY` e abre alerta `redemption.awaiting_liquidity` (HIGH).
3. Com liquidez: cria movimento de tesouraria `OUT` / `REDEMPTION_PAYOUT` em estado
   `PENDING` (a RESERVA dos recursos), com `reference: "redemption:<id>"` e
   `idempotencyKey: "kusp-redemption-<id>"`; grava `reservedMovementId`, `approvedBy`,
   `approvedAt` e o estado vira `APPROVED`.

## Pagamento (`POST /redemptions/:id/paid`)

- Comprovante obrigatório: sem `paymentProofRef` → `PROOF_REQUIRED` (400):
  "Pagamento exige comprovante (paymentProofRef)."
- Confirma o movimento reservado na tesouraria (`confirmMovement`, mesmo comprovante) —
  o valor sai de "em trânsito" e entra no saldo confirmado como saída.
- Grava `payoutMovementId = reservedMovementId`, `paidAt`, `closedAt`, status `PAID`.
- `tokenReturnTx` (opcional aqui): tx on-chain da devolução dos tokens ao cofre.
  Se `PAID` sem `tokenReturnTx`, abre alerta `redemption.missing_token_return`
  (WARNING): "pago sem registro da devolução on-chain dos tokens ao cofre".
  `POST /redemptions/:id/token-return` registra a tx depois e resolve o alerta.
  NUNCA há burn: `tokenReturnTx` referencia a transferência de volta ao cofre.

Concorrência: atualizações condicionais ao status atual; corrida → `REDEMPTION_RACE` (409).

## Exemplo de request/response

Solicitação (token com 6 decimais, preço de referência 1.00 BRL;
`"1500000000"` tokens-base = 1.500 tokens → `"150000"` = R$ 1.500,00):

```
POST /api/kusp/redemptions
Idempotency-Key: resgate-cliente42-001
{ "asset": "KBRL-001", "requesterName": "Maria Souza",
  "requesterDocument": "12345678901", "tokenAmountBase": "1500000000",
  "destination": { "type": "pix", "key": "maria@example.com" },
  "sourceWallet": "9xQe...W1tH" }

201 Created
{ "data": { "id": "e51b...", "status": "REQUESTED",
  "tokenAmountBase": "1500000000", "referencePrice": "1.00000000",
  "fiatAmountBase": "150000", "currency": "BRL",
  "requestedAt": "2026-12-09T15:00:00.000Z", "tokenReturnTx": null } }
```

Reenvio sem Idempotency-Key em menos de 10 minutos:

```
409
{ "error": { "code": "DUPLICATE_REQUEST",
  "message": "Solicitação idêntica registrada há menos de 10 minutos (e51b...). Use Idempotency-Key para reenvio intencional." } }
```

Transição inválida:

```
POST /api/kusp/redemptions/e51b.../transition
{ "to": "PROCESSING" }

409
{ "error": { "code": "INVALID_TRANSITION",
  "message": "Transição REQUESTED → PROCESSING não permitida. Permitidas: IN_REVIEW, REJECTED, CANCELLED." } }
```

## Auditoria

Ações gravadas em `kusp_audit_log`: `redemption.request`, `redemption.transition`,
`redemption.approve`, `redemption.paid`, `redemption.token_return` (esta com `onchainTx`).
Timeline completa por pedido em `GET /redemptions/:id` (campo `timeline`).
