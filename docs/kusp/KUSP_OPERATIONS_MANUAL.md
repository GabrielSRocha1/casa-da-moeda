# KUSP — Manual de Operações (Runbook)

Versão v1.0.0 — 2026-12-09. Fontes: `backend/src/modules/kusp/kusp-admin.routes.ts`, `kusp-public.routes.ts`, `rbac.ts`, `index.ts`.

## Convenções

- Base das rotas administrativas: `/api/kusp` (exige `Authorization: Bearer <token>` + papel KUSP). Base pública (sem autenticação, somente leitura): `/api/kusp/public`.
- Respostas: sucesso `{ "data": ... }` (às vezes com `meta`), erro `{ "error": { "code", "message" } }`.
- Dinheiro fiat: strings inteiras em unidades-base na escala 2 (`"150000"` = R$ 1.500,00). Quantidades de token: unidades-base do mint (ex.: `"100000000"` = 100 tokens com 6 decimais).
- Papéis (enum `kusp_role`): `SUPERADMIN`, `FINANCE_ADMIN`, `TREASURY_MANAGER`, `RESERVE_MANAGER`, `INVESTMENT_MANAGER`, `REDEMPTION_OPERATOR`, `AUDITOR`, `ANALYST`, `ISSUER_CLIENT`. `AUDITOR`/`ANALYST` têm leitura ampla, sem escrita. Superadmin (via `KUSP_SUPERADMIN_EMAILS`, fallback `ADMIN_EMAILS`) passa em tudo.

## A. Do cadastro ao Proof of Reserves

### A.1 Cadastrar emissor — `POST /api/kusp/issuers` (FINANCE_ADMIN)

```json
{ "name": "Kiryat Emissora Ltda", "document": "47.509.953/0001-43", "contactEmail": "emissora@kiryat.test" }
```

Status do emissor muda via `PATCH /api/kusp/issuers/:id/status` com `{ "status": "ACTIVE" }` (também aceita `PENDING_KYB`, `SUSPENDED` e um objeto `kyb` opcional).

### A.2 Criar o ativo — `POST /api/kusp/assets` (FINANCE_ADMIN)

```json
{ "assetCode": "KUSD-001", "name": "Kiryat USD", "symbol": "KUSD", "decimals": 6,
  "issuerId": "<uuid do emissor>", "referencePrice": "1", "referenceCurrency": "USD", "redeemable": true }
```

`assetCode` duplicado retorna 409. O ativo nasce `DRAFT`; ative-o com `PATCH /api/kusp/assets/:id` e body `{ "status": "ACTIVE" }`.

### A.3 Registrar deployment on-chain — `POST /api/kusp/deployments` (FINANCE_ADMIN)

Antes, consulte as redes com `GET /api/kusp/chains` (devnet vem seedada como `solana-devnet`; novas redes via `POST /api/kusp/chains`; RPCs via `POST /api/kusp/rpc-endpoints` e `POST /api/kusp/rpc-endpoints/:id/check`).

```json
{ "assetId": "<uuid>", "chainId": "<uuid da chain>", "contractAddress": "<mint/contrato>", "decimals": 6, "isCanonical": true }
```

Par (ativo, rede) duplicado retorna 409 — nunca se presume o mesmo contrato em duas redes.

### A.4 Sincronizar supply (RESERVE_MANAGER ou FINANCE_ADMIN)

- On-chain: `POST /api/kusp/deployments/:id/sync-supply` (sem body).
- Manual (fonte declarada, `verified=false` na API pública): `POST /api/kusp/deployments/:id/manual-supply`

```json
{ "totalSupply": "1000000000000", "circulatingSupply": "400000000000", "treasuryInventory": "600000000000", "note": "carga inicial" }
```

Histórico: `GET /api/kusp/assets/:id/supply-history`. Status das redes: `GET /api/kusp/multichain/status`.

### A.5 Publicar preço de referência — `POST /api/kusp/oracle/publish` (RESERVE_MANAGER ou FINANCE_ADMIN)

```json
{ "asset": "KUSD-001", "price": "1", "currency": "USD", "validMinutes": 1440 }
```

A publicação sai assinada (Ed25519) quando `KUSP_ORACLE_SECRET_KEY` está configurada; sem a chave, sai NÃO assinada. Publicação vencida vira `STALE` e nunca é entregue como válida. Consulta: `GET /api/kusp/oracle/:asset/latest` e `/history`; revogação: `POST /api/kusp/oracle/:publicationId/revoke` com `{ "reason": "..." }`.

### A.6 Conta de tesouraria (TREASURY_MANAGER ou FINANCE_ADMIN)

1. `POST /api/kusp/treasury/accounts` — nasce `PENDING_VERIFICATION` e NÃO aceita movimentação (erro `ACCOUNT_NOT_VERIFIED`):

```json
{ "institution": "Banco Teste", "accountNumber": "123456-7", "currency": "USD",
  "holderName": "Kiryat Emissora Ltda", "holderDocument": "47509953000143" }
```

2. `POST /api/kusp/treasury/accounts/:id/verify` — exige nota de verificação (mínimo 10 caracteres):

```json
{ "verificationNote": "Contrato social + extrato oficial conferidos em 09/12/2026." }
```

Suspensão: `POST /api/kusp/treasury/accounts/:id/suspend` com `{ "reason": "..." }`.

### A.7 Registrar depósitos — `POST /api/kusp/treasury/movements` (TREASURY_MANAGER ou FINANCE_ADMIN)

```json
{ "accountId": "<uuid>", "direction": "IN", "kind": "DEPOSIT", "amountBase": "50000000", "currency": "USD", "assetId": "<uuid>" }
```

- Envie o header `Idempotency-Key` — repetir a chave devolve a MESMA movimentação (não duplica).
- O depósito nasce `PENDING`; só entra no saldo após `POST /api/kusp/treasury/movements/:id/confirm` com comprovante: `{ "proofRef": "extrato-2026-12-09.pdf#sha256=abc" }`. Sem `proofRef` (na criação ou na confirmação) → 400.
- Saída (`direction: "OUT"`) com `amountBase` ≥ `KUSP_APPROVAL_THRESHOLD_BASE` responde `meta.approvalRequired=true` e exige maker-checker (seção C.3).
- Saldos: `GET /api/kusp/treasury/balances?assetId=<uuid>`; listagem: `GET /api/kusp/treasury/movements`.

### A.8 Calcular cobertura — `POST /api/kusp/reserve/:assetId/compute` (RESERVE_MANAGER ou FINANCE_ADMIN)

Sem body. Gera snapshot separando `redemptionObligationsBase` (circulante × preço de referência), `immediateLiquidityBase` (caixa confirmado), investimentos e trânsito; `coverageBps` = 10000 é exatamente 100%. Política de reservas: `PUT /api/kusp/reserve/:assetId/policy` (ex.: `{ "minImmediateLiquidityBps": 5000 }`). Consulta: `GET /api/kusp/reserve/:assetId/latest` e `/history`.

### A.9 Gerar e publicar PoR — `POST /api/kusp/por/generate` (RESERVE_MANAGER ou FINANCE_ADMIN)

```json
{ "asset": "KUSD-001", "verificationLevel": "DECLARED", "publish": true }
```

Níveis: `DECLARED` (padrão), `ATTESTED` (exige `attestor`) e `AUDITED` (exige `auditor` + `documents`) — sem os campos exigidos → 400. Publicação posterior: `POST /api/kusp/por/:id/publish`. A API pública (`GET /api/kusp/public/assets/:code/reserves`) só mostra o último relatório PUBLICADO e, sem relatório, informa explicitamente que ausência não significa cobertura.

## B. Resgates — do pedido ao pagamento (REDEMPTION_OPERATOR ou FINANCE_ADMIN)

1. Pedido — `POST /api/kusp/redemptions` (preço travado no momento do pedido; duplicata idêntica em <10 min sem `Idempotency-Key` → 409):

```json
{ "asset": "KUSD-001", "requesterName": "Cliente Final", "requesterDocument": "123.456.789-09",
  "tokenAmountBase": "100000000", "destination": { "pixKey": "cliente@banco.com" } }
```

Nasce `REQUESTED` com `fiatAmountBase` calculado (escala 2).

2. Triagem — `POST /api/kusp/redemptions/:id/transition` com `{ "to": "IN_REVIEW" }` e depois `{ "to": "AWAITING_APPROVAL" }`. A máquina de estados rejeita transições inválidas com 409 (ex.: `REQUESTED → PROCESSING`). Estados possíveis: `REQUESTED, IN_REVIEW, AWAITING_APPROVAL, AWAITING_LIQUIDITY, APPROVED, PROCESSING, PAID, REJECTED, CANCELLED, INVESTIGATING`.

3. Aprovação com reserva de fundos — `POST /api/kusp/redemptions/:id/approve` com `{ "accountId": "<conta verificada>" }`. Se aprovado, cria movimentação reservada (`reservedMovementId`). Se o valor excede a liquidez imediata, o resgate vai para `AWAITING_LIQUIDITY` — nunca se aprova descoberto.

4. Pagamento — `POST /api/kusp/redemptions/:id/transition` `{ "to": "PROCESSING" }` e então `POST /api/kusp/redemptions/:id/paid`:

```json
{ "paymentProofRef": "pix-e2e-0001", "tokenReturnTx": "<assinatura da tx de retorno ao cofre>" }
```

`paymentProofRef` é obrigatório; os tokens RETORNAM ao cofre (nunca burn) — a tx pode ser registrada depois via `POST /api/kusp/redemptions/:id/token-return`. `PAID` é estado final (qualquer transição posterior → 409). Detalhe + timeline: `GET /api/kusp/redemptions/:id`.

## C. Alertas, exceções e aprovações

1. Alertas (`monitoring.service.ts`): deduplicados por (kind, dedupeKey) enquanto houver um `OPEN`. Listar: `GET /api/kusp/alerts?status=OPEN&severity=CRITICAL` (severidades `INFO|WARNING|HIGH|CRITICAL`). Reconhecer: `POST /api/kusp/alerts/:id/ack` (qualquer papel KUSP). Resolver: `POST /api/kusp/alerts/:id/resolve` (FINANCE_ADMIN) com `{ "note": "..." }` opcional.
2. Exceções de conciliação (divergências, dupla contagem): NUNCA se resolvem sozinhas — sempre exigem análise humana registrada. Listar: `GET /api/kusp/exceptions?status=OPEN`. Resolver: `POST /api/kusp/exceptions/:id/resolve` (FINANCE_ADMIN) com `{ "resolution": "causa e correção aplicada", "status": "RESOLVED" }` (ou `INVESTIGATING`).
3. Aprovações maker-checker: `GET /api/kusp/approvals?status=PENDING`; `POST /api/kusp/approvals/:id/approve` ou `/reject` (TREASURY_MANAGER ou FINANCE_ADMIN). O proponente NÃO pode aprovar a própria operação (erro `SELF_APPROVAL`, 403); confirmar movimentação sem aprovação → `APPROVAL_REQUIRED` (403).
4. Trilha de auditoria: `GET /api/kusp/audit` (filtros `entity`, `entityId`, `actor`, paginação) e `GET /api/kusp/audit/verify-chain` (verifica a cadeia de hashes; esperado `data.ok=true`).

## D. Papéis RBAC (apenas SUPERADMIN)

- Conceder: `POST /api/kusp/roles/grant` — `{ "email": "auditor@kiryat.test", "role": "AUDITOR" }`
- Revogar: `POST /api/kusp/roles/revoke` — mesmo body.
- Listar papéis e concessões: `GET /api/kusp/roles`.

Sem token → 401; autenticado sem papel → 403 (`KUSP_FORBIDDEN`). Visão geral operacional: `GET /api/kusp/dashboard`.

## E. API pública de transparência (sem autenticação)

- `GET /api/kusp/public/assets` — índice de ativos ativos com redes oficiais.
- `GET /api/kusp/public/assets/:code` — ficha completa (emissor, redes, preço, supply, PoR).
- `GET /api/kusp/public/assets/:code/price` e `/price-history` — preço de referência assinado (aviso: não é cotação de mercado).
- `GET /api/kusp/public/assets/:code/supply` — distingue `source` on-chain (`verified=true`) de manual/declarado (`verified=false`).
- `GET /api/kusp/public/assets/:code/reserves` e `/por-history` — último PoR publicado, com nível `DECLARED|ATTESTED|AUDITED` explícito.
- `GET /api/kusp/public/status` — versão do protocolo e `oracleSignerPubkey` para verificação independente das assinaturas.
