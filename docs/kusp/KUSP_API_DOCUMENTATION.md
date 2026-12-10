# KUSP — Documentação da API

KUSP (Kiryat Universal Stablecoin Protocol). Módulo aditivo do backend, ligado por `KUSP_ENABLED=true` (padrão). Montagem em `backend/src/app.ts`:

- `/api/kusp` — rotas administrativas (Bearer token + papel RBAC; ver `KUSP_SECURITY.md`).
- `/api/kusp/public` — transparência pública, somente leitura, sem autenticação.

## Convenções

- **Sucesso**: `{ "data": ..., "meta"?: {...} }` (200; criação = 201). `meta` carrega paginação (`total`) ou flags (`approvalRequired`, `notice`).
- **Erro**: `{ "error": { "code", "message", "details"?, "requestId" } }` com status HTTP adequado (400/401/403/404/409/429).
- **Valores monetários** (`amountBase`, `principalBase`, `tokenAmountBase`, limites): **strings de dígitos inteiros em unidades-base** (escala 2 para moeda fiat — ex.: `"150000"` = R$ 1.500,00). Regex do schema: `^\d+$`. Preços do oráculo (`price`, `referencePrice`) são strings decimais (`^\d+(\.\d+)?$`).
- **Idempotency-Key** (header): suportado em `POST /treasury/movements` e `POST /redemptions`. Reenvio com a mesma chave devolve o registro já criado em vez de duplicar.
- Corpos inválidos (zod) → `400 INVALID_INPUT` com os caminhos dos campos na mensagem. Papel insuficiente → `403 KUSP_FORBIDDEN`. Toda rota de escrita passa pelo rate limit de escrita (`RATE_LIMITED`).

## Papéis de escrita (resumo)

| Guarda | Papéis aceitos (superadmin sempre passa) |
|---|---|
| read | qualquer papel KUSP, incl. `AUDITOR`/`ANALYST` |
| financeWrite | `FINANCE_ADMIN` |
| treasuryWrite | `FINANCE_ADMIN`, `TREASURY_MANAGER` |
| reserveWrite | `FINANCE_ADMIN`, `RESERVE_MANAGER` |
| investWrite | `FINANCE_ADMIN`, `INVESTMENT_MANAGER` |
| redemptionWrite | `FINANCE_ADMIN`, `REDEMPTION_OPERATOR` |
| superadmin | somente superadmin |

## Rotas administrativas (`/api/kusp`)

### Dashboard e RBAC

| Método | Path | Papel | Body / Query | Erros específicos |
|---|---|---|---|---|
| GET | `/dashboard` | read | — | — |
| GET | `/roles` | read | — | — |
| POST | `/roles/grant` | superadmin | `{ email, role }` (role ∈ 9 papéis) | `USER_NOT_FOUND` |
| POST | `/roles/revoke` | superadmin | `{ email, role }` | `USER_NOT_FOUND` |

### Registry — emissores, ativos, redes, deployments

| Método | Path | Papel | Body / Query | Erros específicos |
|---|---|---|---|---|
| GET | `/issuers` | read | — | — |
| POST | `/issuers` | financeWrite | `{ name, document, documentType?, country?, contactEmail? }` | `ISSUER_EXISTS` |
| PATCH | `/issuers/:id/status` | financeWrite | `{ status: PENDING_KYB\|ACTIVE\|SUSPENDED, kyb? }` | `ISSUER_NOT_FOUND` |
| GET | `/assets` | read | `?status=DRAFT\|ACTIVE\|PAUSED\|RETIRED` | — |
| POST | `/assets` | financeWrite | `{ assetCode, name, symbol, decimals?, description?, iconUrl?, issuerId?, referencePrice?, referenceCurrency?, redeemable?, maxSupply?, issuancePolicy?, redemptionPolicy?, metadata?, legacyTokenSymbol? }` | `ASSET_CODE_EXISTS` |
| GET | `/assets/:idOrCode` | read | — | `ASSET_NOT_FOUND` |
| PATCH | `/assets/:id` | financeWrite | subconjunto de POST + `status` | `ASSET_NOT_FOUND` |
| GET | `/assets/:id/revisions` | read | — | — |
| GET | `/chains` | read | — | — |
| POST | `/chains` | financeWrite | `{ key, name, family: solana\|evm\|other, chainRef?, explorerUrl? }` | `INVALID_CHAIN_KEY`, `CHAIN_EXISTS` |
| GET | `/rpc-endpoints` | read | `?chainId=uuid` | — |
| POST | `/rpc-endpoints` | financeWrite | `{ chainId, url, priority? }` | `CHAIN_NOT_FOUND` |
| POST | `/rpc-endpoints/:id/check` | read | — | `RPC_NOT_FOUND`, `CHAIN_NOT_FOUND` |
| GET | `/assets/:id/deployments` | read | — | — |
| POST | `/deployments` | financeWrite | `{ assetId, chainId, contractAddress, tokenStandard?, decimals, isCanonical?, treasuryAddress?, deployedAt? }` | `CHAIN_NOT_FOUND`, `DEPLOYMENT_EXISTS`, `CANONICAL_EXISTS` |
| PATCH | `/deployments/:id/status` | financeWrite | `{ status: PLANNED\|ACTIVE\|PAUSED\|RETIRED }` | `DEPLOYMENT_NOT_FOUND` |

### Multichain — supply

| Método | Path | Papel | Body | Erros específicos |
|---|---|---|---|---|
| POST | `/deployments/:id/sync-supply` | reserveWrite | — | `DEPLOYMENT_NOT_FOUND`, `CHAIN_NOT_SUPPORTED`, `NO_RPC` |
| POST | `/deployments/:id/manual-supply` | reserveWrite | `{ totalSupply, circulatingSupply, treasuryInventory?, note? }` | `DEPLOYMENT_NOT_FOUND` |
| GET | `/assets/:id/supply-history` | read | — | — |
| GET | `/multichain/status` | read | — | — |

### Oracle de preço de referência

| Método | Path | Papel | Body | Erros específicos |
|---|---|---|---|---|
| POST | `/oracle/publish` | reserveWrite | `{ asset, price, currency?, source?, validMinutes? (1–10080) }` | `INVALID_PRICE`, `ASSET_NOT_FOUND` |
| GET | `/oracle/:asset/latest` | read | — | `ASSET_NOT_FOUND` |
| GET | `/oracle/:asset/history` | read | — | `ASSET_NOT_FOUND` |
| POST | `/oracle/:publicationId/revoke` | reserveWrite | `{ reason }` | `PUBLICATION_NOT_FOUND` |

### Treasury (contas, movimentações, aprovações)

| Método | Path | Papel | Body / Query | Erros específicos |
|---|---|---|---|---|
| GET | `/treasury/accounts` | read | — | — |
| POST | `/treasury/accounts` | treasuryWrite | `{ institution, institutionCountry?, agency?, accountNumber, currency, holderName, holderDocument }` | — |
| POST | `/treasury/accounts/:id/verify` | treasuryWrite | `{ verificationNote (10–2000) }` | `VERIFICATION_NOTE_REQUIRED`, `ACCOUNT_NOT_FOUND` |
| POST | `/treasury/accounts/:id/suspend` | treasuryWrite | `{ reason }` | `ACCOUNT_NOT_FOUND` |
| GET | `/treasury/movements` | read | `?accountId&assetId&status=PENDING\|CONFIRMED\|RECONCILED\|REJECTED&limit&offset` | — |
| POST | `/treasury/movements` | treasuryWrite | `{ accountId, direction: IN\|OUT, kind: DEPOSIT\|WITHDRAWAL\|TRANSFER\|YIELD\|FEE\|REDEMPTION_PAYOUT\|ADJUSTMENT, amountBase, currency, assetId?, reference?, counterparty?, proofRef?, occurredAt? }` + header `Idempotency-Key` | `INVALID_AMOUNT`, `ACCOUNT_NOT_FOUND`, `ACCOUNT_NOT_VERIFIED`, `CURRENCY_MISMATCH` |
| POST | `/treasury/movements/:id/confirm` | treasuryWrite | `{ proofRef? }` (obrigatório se não veio na criação) | `MOVEMENT_NOT_FOUND`, `MOVEMENT_NOT_PENDING`, `PROOF_REQUIRED`, `APPROVAL_REQUIRED`, `MOVEMENT_RACE` |
| POST | `/treasury/movements/:id/reject` | treasuryWrite | `{ reason }` | `MOVEMENT_NOT_FOUND`, `MOVEMENT_NOT_PENDING` |
| GET | `/treasury/balances` | read | `?assetId=uuid` | — |
| GET | `/approvals` | read | `?status=PENDING\|APPROVED\|REJECTED\|EXECUTED\|EXPIRED` | — |
| POST | `/approvals/:id/approve` | treasuryWrite | — | `APPROVAL_NOT_FOUND`, `APPROVAL_NOT_PENDING`, `SELF_APPROVAL`, `ALREADY_APPROVED`, `APPROVAL_RACE` |
| POST | `/approvals/:id/reject` | treasuryWrite | `{ reason }` | `APPROVAL_NOT_PENDING` |

Movimentação nasce `PENDING` e só entra no saldo após `confirm` com comprovante. Saída (`OUT`) com `amountBase >= KUSP_APPROVAL_THRESHOLD_BASE` cria proposta em `/approvals`; a resposta do POST traz `meta.approvalRequired: true` e o `confirm` falha com `APPROVAL_REQUIRED` até outra pessoa aprovar.

### Investments

| Método | Path | Papel | Body | Erros específicos |
|---|---|---|---|---|
| GET | `/investments` | read | `?assetId&status=ACTIVE\|MATURED\|REDEEMED\|DEFAULTED` | — |
| POST | `/investments` | investWrite | `{ assetId?, accountId?, institution, instrument, principalBase, currency, rateBps?, rateType?: CONTRACTED\|ESTIMATED, startDate, maturityDate?, liquidityClass: IMMEDIATE\|SCHEDULED\|AT_MATURITY, liquidityDays?, riskGrade?, notes?, overridePolicy? }` | `POLICY_BLOCKED` (checagem de reservas; `overridePolicy: true` pula, exige justificativa em notes), `INVALID_PRINCIPAL`, `LIQUIDITY_DAYS_REQUIRED`, `MATURITY_REQUIRED` |
| GET | `/investments/:id` | read | — | `INVESTMENT_NOT_FOUND` |
| POST | `/investments/:id/redeem` | investWrite | `{ amountBase, proofRef? }` | `ALREADY_REDEEMED`, `INVALID_AMOUNT`, `REDEEM_EXCEEDS` |
| POST | `/investments/:id/yield-received` | investWrite | `{ amountBase, proofRef (obrigatório) }` | `PROOF_REQUIRED`, `INVALID_AMOUNT` |
| POST | `/investments/:id/mark-accrued` | investWrite | `{ accruedBase, note? }` | `INVALID_AMOUNT` |
| POST | `/investments/sweep-maturities` | investWrite | — | — |

### Reserve (política e cobertura)

| Método | Path | Papel | Body | Erros específicos |
|---|---|---|---|---|
| GET | `/reserve/:assetId/policy` | read | — | — |
| PUT | `/reserve/:assetId/policy` | reserveWrite | `{ minCoverageBps?, minImmediateLiquidityBps?, criticalCoverageBps?, eligibleClasses?: [cash\|investment_immediate\|investment_scheduled\|investment_at_maturity], maxInstitutionExposureBps? }` | — |
| POST | `/reserve/:assetId/compute` | reserveWrite | — | — |
| GET | `/reserve/:assetId/latest` | read | — | `NO_RESERVE_SNAPSHOT` |
| GET | `/reserve/:assetId/history` | read | — | — |

### Redemptions (resgates)

| Método | Path | Papel | Body | Erros específicos |
|---|---|---|---|---|
| GET | `/redemptions` | read | `?assetId&status&limit&offset` (status: REQUESTED, IN_REVIEW, AWAITING_APPROVAL, AWAITING_LIQUIDITY, APPROVED, PROCESSING, PAID, REJECTED, CANCELLED, INVESTIGATING) | — |
| POST | `/redemptions` | redemptionWrite | `{ asset, requesterName, requesterDocument, tokenAmountBase, destination (objeto livre), sourceWallet?, userId? }` + header `Idempotency-Key` | `ASSET_NOT_ACTIVE`, `NOT_REDEEMABLE`, `INVALID_AMOUNT`, `INVALID_DOCUMENT`, `AMOUNT_TOO_SMALL`, `LIMIT_PER_REQUEST`, `LIMIT_PER_DAY`, `DUPLICATE_REQUEST` (idêntica em <10 min sem Idempotency-Key) |
| GET | `/redemptions/:id` | read | — | `REDEMPTION_NOT_FOUND` |
| POST | `/redemptions/:id/transition` | redemptionWrite | `{ to: IN_REVIEW\|AWAITING_APPROVAL\|AWAITING_LIQUIDITY\|PROCESSING\|REJECTED\|CANCELLED\|INVESTIGATING, note? }` | `INVALID_TRANSITION`, `USE_DEDICATED_ENDPOINT` (APPROVED/PAID têm rota própria), `REDEMPTION_RACE` |
| POST | `/redemptions/:id/approve` | redemptionWrite | `{ accountId }` (conta pagadora) | `REDEMPTION_NOT_FOUND`, `INVALID_TRANSITION`, `REDEMPTION_RACE` |
| POST | `/redemptions/:id/paid` | redemptionWrite | `{ paymentProofRef (obrigatório), tokenReturnTx? }` | `PROOF_REQUIRED`, `INVALID_TRANSITION`, `REDEMPTION_RACE` |
| POST | `/redemptions/:id/token-return` | redemptionWrite | `{ tokenReturnTx }` | `REDEMPTION_NOT_FOUND` |

Limites: `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` e `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` (0 = sem limite).

### Proof of Reserves, monitoramento e auditoria

| Método | Path | Papel | Body / Query | Erros específicos |
|---|---|---|---|---|
| POST | `/por/generate` | reserveWrite | `{ asset, verificationLevel?: DECLARED\|ATTESTED\|AUDITED, attestor?, auditor?, documents?, publish? }` | `ATTESTOR_REQUIRED`, `AUDITOR_REQUIRED`, `DOCUMENTS_REQUIRED`, `NO_SUPPLY_SNAPSHOT`, `NO_RESERVE_SNAPSHOT` |
| POST | `/por/:id/publish` | reserveWrite | — | `REPORT_NOT_FOUND` |
| GET | `/por/:asset` | read | — | `ASSET_NOT_FOUND` |
| GET | `/alerts` | read | `?status=OPEN\|ACKNOWLEDGED\|RESOLVED&severity=INFO\|WARNING\|HIGH\|CRITICAL` | — |
| POST | `/alerts/:id/ack` | read | — | `ALERT_NOT_FOUND` |
| POST | `/alerts/:id/resolve` | financeWrite | `{ note? }` | `ALERT_NOT_FOUND` |
| GET | `/exceptions` | read | `?status=OPEN\|INVESTIGATING\|RESOLVED` | — |
| POST | `/exceptions/:id/resolve` | financeWrite | `{ resolution (5–2000), status: INVESTIGATING\|RESOLVED }` | `EXCEPTION_NOT_FOUND` |
| GET | `/audit` | read | `?entity&entityId&actor&limit&offset` (limit máx. 200) | — |
| GET | `/audit/verify-chain` | read | — | — |

## Rotas públicas (`/api/kusp/public`) — sem autenticação

| Método | Path | Descrição |
|---|---|---|
| GET | `/assets` | Ativos ACTIVE com redes oficiais (contrato, explorer, canônica). `meta.notice` explicita que o preço é de referência. |
| GET | `/assets/:code` | Ficha completa: emissor, redes, preço assinado, supply, último PoR publicado. |
| GET | `/assets/:code/price` | Preço de referência com `payloadHash`, `signature`, `signerPubkey` e `status: VALID\|STALE\|NO_PUBLICATION`. |
| GET | `/assets/:code/supply` | Supply total/circulante/cofre com `source` e `verified` (true só quando `source === 'onchain'`). |
| GET | `/assets/:code/reserves` | Último PoR publicado (cobertura, nível de verificação, assinatura). Sem relatório → campos nulos + `notice` honesto. |
| GET | `/assets/:code/por-history` | Histórico de relatórios publicados. |
| GET | `/assets/:code/price-history` | Últimas 100 publicações de preço. |
| GET | `/status` | Versão do protocolo, nº de ativos ativos, `oracleSignerPubkey` e esquema `ed25519(sha256(canonical_json))`. |

Erros: `ASSET_NOT_FOUND` (404) para código inexistente; rate limit global 600 req/15 min.

## Exemplo — criar movimentação de tesouraria

```http
POST /api/kusp/treasury/movements
Authorization: Bearer <token>
Idempotency-Key: mov-2026-12-09-001
Content-Type: application/json

{ "accountId": "7c9e6679-7425-40de-944b-e07fc1f90ae7", "direction": "OUT",
  "kind": "REDEMPTION_PAYOUT", "amountBase": "150000", "currency": "BRL",
  "reference": "resgate KUSD #123", "proofRef": "ted-0001.pdf" }
```

Resposta `201`:

```json
{ "data": { "id": "…", "status": "PENDING", "amountBase": "150000", "currency": "BRL", "direction": "OUT", "kind": "REDEMPTION_PAYOUT", "createdBy": "operador@kiryat.com" },
  "meta": { "approvalRequired": false } }
```

Erro típico (`403`): `{ "error": { "code": "SELF_APPROVAL", "message": "Segregação de funções: quem propôs não pode aprovar a própria operação." } }`

## Integrações externas

Sincronização automática de supply só para a família `solana`; outras famílias respondem `CHAIN_NOT_SUPPORTED` (use `manual-supply`). Conciliação bancária automática e pagamento Pix/TED reais: **Bloqueado por dependência externa** — o fluxo atual registra comprovantes (`proofRef`) manualmente.
