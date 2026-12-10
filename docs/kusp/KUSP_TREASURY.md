# KUSP Treasury Manager — Contas bancárias e movimentações

Módulo: `backend/src/modules/kusp/treasury.service.ts` (classe `KuspTreasuryService`)
Tabelas: `kusp_bank_accounts`, `kusp_treasury_movements`, `kusp_approvals` (`backend/src/db/kusp-schema.ts`)
Rotas: `/api/kusp/treasury/*` e `/api/kusp/approvals/*` (`kusp-admin.routes.ts`) — todas exigem Bearer + papel KUSP.
Papéis de escrita: `FINANCE_ADMIN` ou `TREASURY_MANAGER` (`treasuryWrite`).

Princípios do módulo (comentário no próprio serviço):

- Titularidade NUNCA é presumida: a conta nasce `PENDING_VERIFICATION` e só é usável
  depois que alguém registra COMO verificou (`verifiedBy` / `verificationNote`).
- Toda movimentação tem id único, idempotência e trilha de auditoria (`kusp_audit_log`).
- Saídas (`OUT`) acima do limiar exigem segunda aprovação de pessoa DIFERENTE
  (maker-checker via `kusp_approvals`) antes de serem confirmadas.
- Saldo = soma de movimentos `CONFIRMED`/`RECONCILED`. `PENDING` = "em trânsito".

Integração com API bancária real (conciliação automática, Pluggy etc.): **Bloqueado por
dependência externa** — hoje todos os movimentos são registrados manualmente com comprovante.

## Contas bancárias (`kusp_bank_accounts`)

Campos reais: `institution`, `institutionCountry` (default `BR`), `agency`, `accountNumber`,
`currency`, `holderName`, `holderDocument` (só dígitos; o serviço remove não dígitos),
`status`, `verificationNote`, `verifiedBy`, `verifiedAt`.

Estados (`kusp_bank_account_status`):

```
PENDING_VERIFICATION --verifyAccount--> VERIFIED --suspendAccount--> SUSPENDED
```

- `createAccount` cria a conta em `PENDING_VERIFICATION`.
- `verifyAccount` exige `verificationNote` não vazia; sem ela o serviço lança
  `VERIFICATION_NOTE_REQUIRED` ("Descreva como a titularidade foi verificada (documento,
  contrato, API…)"). A rota `POST /treasury/accounts/:id/verify` exige nota com 10–2000
  caracteres (zod). Grava `verifiedBy` (e-mail do ator) e `verifiedAt`.
- `suspendAccount` muda para `SUSPENDED` com `reason` auditado.
- `createMovement` recusa contas não verificadas com `ACCOUNT_NOT_VERIFIED` (403).

Exemplo — verificar titularidade:

```
POST /api/kusp/treasury/accounts/6f1c.../verify
{ "verificationNote": "Contrato social + extrato em nome do titular, conferidos por J. Silva em 09/12/2026." }

200 OK
{ "data": { "id": "6f1c...", "institution": "Banco Alfa", "currency": "BRL",
  "holderName": "Verum Ltda", "holderDocument": "12345678000199",
  "status": "VERIFIED", "verificationNote": "Contrato social + extrato...",
  "verifiedBy": "operador@verum.com", "verifiedAt": "2026-12-09T14:00:00.000Z" } }
```

## Movimentações (`kusp_treasury_movements`)

Valores sempre em unidades-base da moeda, como string inteira (centavos para BRL:
`"150000"` = R$ 1.500,00). Campos reais: `accountId`, `direction` (`IN`/`OUT`),
`kind` (`DEPOSIT`, `WITHDRAWAL`, `TRANSFER`, `YIELD`, `FEE`, `REDEMPTION_PAYOUT`,
`ADJUSTMENT`), `amountBase`, `currency`, `assetId` (null = caixa geral), `reference`,
`counterparty`, `proofRef`, `idempotencyKey`, `createdBy`, `confirmedBy`, `confirmedAt`,
`occurredAt`.

Estados (`kusp_movement_status`):

```
PENDING --confirmMovement--> CONFIRMED --(conciliação)--> RECONCILED
   |
   +------rejectMovement---> REJECTED
```

- Toda movimentação nasce `PENDING` ("em trânsito") — não entra no saldo.
- `confirmMovement` exige comprovante: sem `proofRef` (no body ou já gravado) lança
  `PROOF_REQUIRED`. Só movimentos `PENDING` podem ser confirmados (`MOVEMENT_NOT_PENDING`);
  corrida detectada vira `MOVEMENT_RACE`.
- `rejectMovement` só atua sobre `PENDING` (`MOVEMENT_NOT_PENDING`).
- Validações na criação: `INVALID_AMOUNT` (valor <= 0), `CURRENCY_MISMATCH`
  (moeda diferente da conta), `ACCOUNT_NOT_FOUND`.
- Idempotência: header `Idempotency-Key` vira `idempotencyKey` (índice único); repetição
  devolve o movimento existente sem criar outro.

## Saldo confirmado vs em trânsito

`GET /api/kusp/treasury/balances` (método `balances`) consolida por moeda, nunca somando
categorias:

- `confirmedBase` = soma assinada (IN positivo, OUT negativo) dos movimentos
  `CONFIRMED` + `RECONCILED`;
- `inTransitInBase` = movimentos `PENDING` com direção `IN`;
- `inTransitOutBase` = movimentos `PENDING` com direção `OUT`.

```
GET /api/kusp/treasury/balances?assetId=0b2d...

200 OK
{ "data": [ { "currency": "BRL", "confirmedBase": "25000000",
  "inTransitInBase": "150000", "inTransitOutBase": "0" } ] }
```

## Maker-checker (aprovações acima do limiar)

Limiar: `KUSP_APPROVAL_THRESHOLD_BASE` (`backend/src/config/env.ts`), inteiro em
unidades-base; default `1_000_000_00` (= R$ 1.000.000,00 em escala 2). `0` desliga a exigência.

Fluxo real:

1. `createMovement` com `direction: 'OUT'` e `amountBase >= KUSP_APPROVAL_THRESHOLD_BASE`
   cria o movimento `PENDING` e também uma proposta em `kusp_approvals` com
   `kind: 'treasury.movement.confirm'`, `requestedBy` = proponente e `requiredApprovals: 1`.
   A resposta da rota vem com `approvalRequired: true` no meta.
2. `confirmMovement` desse movimento só funciona se a proposta mais recente estiver
   `APPROVED`; caso contrário lança `APPROVAL_REQUIRED` (403: "Esta saída exige aprovação
   prévia de outro responsável (kusp_approvals)."). Ao confirmar, a proposta vira `EXECUTED`.

Estados da proposta (`kusp_approval_status`): `PENDING`, `APPROVED`, `REJECTED`,
`EXECUTED`, `EXPIRED`.

Regras de `approve` (rota `POST /api/kusp/approvals/:id/approve`):

- `SELF_APPROVAL` (403): o proponente (`requestedBy`) NUNCA aprova a própria operação —
  comparação case-insensitive de e-mails.
- `ALREADY_APPROVED` (409): o mesmo aprovador não conta duas vezes.
- A proposta vira `APPROVED` quando `approvals.length >= requiredApprovals`.
- `APPROVAL_NOT_FOUND`, `APPROVAL_NOT_PENDING`, `APPROVAL_RACE` nos demais casos.
- `rejectApproval` registra `{ reason, rejectedBy }` em `result`.

Exemplo — saída acima do limiar:

```
POST /api/kusp/treasury/movements
Idempotency-Key: payout-2026-12-09-001
{ "accountId": "6f1c...", "direction": "OUT", "kind": "WITHDRAWAL",
  "amountBase": "150000000", "currency": "BRL", "reference": "resgate institucional" }

201 Created
{ "data": { "id": "9a77...", "status": "PENDING", "amountBase": "150000000",
  "currency": "BRL", "direction": "OUT", "kind": "WITHDRAWAL" },
  "meta": { "approvalRequired": true } }
```

Tentativa de confirmar sem aprovação:

```
POST /api/kusp/treasury/movements/9a77.../confirm
{ "proofRef": "comprovante-ted-123.pdf" }

403
{ "error": { "code": "APPROVAL_REQUIRED",
  "message": "Esta saída exige aprovação prévia de outro responsável (kusp_approvals)." } }
```

## Auditoria

Toda ação grava em `kusp_audit_log` (append-only, hash encadeado): ações
`treasury.account.create`, `treasury.account.verify`, `treasury.account.suspend`,
`treasury.movement.create`, `treasury.movement.confirm`, `treasury.movement.reject`,
`approval.approve`, `approval.reject`.
