# KUSP — Arquitetura Geral

**KUSP (Kiryat Universal Stablecoin Protocol)** é a camada de orquestração e contabilidade de stablecoins do backend da Casa da Moeda Digital. Vive inteiramente em `backend/src/modules/kusp/` + `backend/src/db/kusp-schema.ts` e é montada em `backend/src/app.ts` via `buildKusp(env, db, auth, logger)`.

## Princípios

### 1. Camada 100% aditiva (Open-Closed)

- Nenhuma tabela, enum ou rota pré-existente é alterada. Todas as 22 tabelas novas têm prefixo `kusp_` e todos os enums prefixo `kusp_`.
- O módulo inteiro é desligável por `KUSP_ENABLED=false` (ver `env.ts`): `buildKusp` retorna `null` e nenhuma rota é registrada — o resto do sistema não percebe.
- Nenhum contrato on-chain foi modificado (ver `KUSP_SMART_CONTRACTS.md`): o KUSP apenas LÊ dados on-chain via RPC.

### 2. Dinheiro em BigInt sobre NUMERIC

- Colunas monetárias são `NUMERIC(30,0)` / `NUMERIC(38,0)` no Postgres e trafegam como **strings de dígitos inteiros** na API e no código (`bigintStr` nas rotas: `z.string().regex(/^\d+$/)`).
- Toda aritmética é feita em `BigInt` (helpers `toUnits`/`divFloor` de `src/shared/money.ts`) — nunca `number`/float.
- Escala fiat uniforme: `KUSP_FIAT_SCALE = 2` (definida em `reserve.service.ts`). Ex.: `"150000"` = R$ 1.500,00. Tokens usam as unidades-base do próprio mint (`decimals` do deployment).

### 3. Separações conceituais (nunca misturadas em um número só)

| Separação | Onde vive |
|---|---|
| Preço de **referência** ≠ preço de **mercado** | `kusp_price_publications` (referência, política contratual) vs. feed existente (`legacyTokenSymbol` em `kusp_assets` liga ao feed de mercado). O oráculo KUSP nunca publica cotação de mercado. |
| **Total** ≠ **circulante** ≠ **cofre** ≠ bloqueado/custódia | `kusp_supply_snapshots`: `total_supply`, `circulating_supply`, `treasury_inventory`, `locked_supply`, `custody_supply`, com `source` = `'onchain'` ou `'manual'` (manual nunca é exibido como verificado). |
| Rendimento **recebido** ≠ **estimado** | `kusp_investments.received_yield_base` (exige comprovante) vs. `accrued_yield_base` (estimativa, nunca somada ao recebido). |
| **Declarado** ≠ **atestado** ≠ **auditado** | enum `kusp_verification_level` (`DECLARED`/`ATTESTED`/`AUDITED`) nos relatórios de PoR; `ATTESTED` exige `attestor`, `AUDITED` exige `auditor` + `documents`. |
| Liquidez **imediata** ≠ investimento **resgatável** ≠ **a vencer** | `kusp_reserve_snapshots`: `immediate_liquidity_base`, `redeemable_investments_base`, `maturing_investments_base` — campos separados, nunca um total único. |
| Saldo **confirmado** ≠ **em trânsito** | `kusp_treasury_movements.status`: saldo = `CONFIRMED`+`RECONCILED`; `PENDING` é exposto à parte (`inTransitInBase`/`inTransitOutBase`). |

### 4. Honestidade por construção

- Dados incompletos/velhos produzem `dataComplete=false` no snapshot de reservas — o painel mostra "dados insuficientes", nunca "coberto".
- Sem chave `KUSP_ORACLE_SECRET_KEY`, publicações de preço e PoR saem **sem assinatura** (nível declarado) — nunca se fabrica assinatura.
- Log de auditoria append-only com hash encadeado (`chain_hash` = sha256 do hash anterior + payload canônico) verificável por `GET /api/kusp/audit/verify-chain`.

## Diagrama textual dos módulos

```
                         Express (backend/src/app.ts)
                                   |
             KUSP_ENABLED? -- buildKusp(env, db, auth, logger)
                                   |
        +--------------------------+---------------------------+
        |                                                      |
  /api/kusp  (admin, Bearer + RBAC)                 /api/kusp/public (sem auth,
  kusp-admin.routes.ts                              somente leitura, transparência)
        |                                           kusp-public.routes.ts
        v
+-------------------- Serviços (modules/kusp/) ---------------------+
|                                                                   |
|  KuspRbac (rbac.ts) ------ papéis em kusp_user_roles              |
|      |                                                            |
|  KuspRegistryService ----- kusp_issuers, kusp_assets,             |
|      |                     kusp_asset_revisions, kusp_chains,     |
|      |                     kusp_rpc_endpoints,                    |
|      |                     kusp_asset_deployments                 |
|      |                                                            |
|  KuspOracleService ------- kusp_price_publications  <-- KuspSigner|
|  KuspTreasuryService ----- kusp_bank_accounts,          (Ed25519) |
|      |                     kusp_treasury_movements,               |
|      |                     kusp_approvals (maker-checker)         |
|  KuspInvestmentsService -- kusp_investments,                      |
|      |                     kusp_investment_events                 |
|  KuspReserveService ------ kusp_reserve_policies,                 |
|      |   (usa treasury +   kusp_reserve_snapshots                 |
|      |    investments +                                           |
|      |    supply snapshots)                                       |
|  KuspRedemptionsService -- kusp_redemptions,                      |
|      |   (usa reserve +    kusp_redemption_events                 |
|      |    treasury)                                               |
|  KuspMultichainService --- kusp_supply_snapshots  <-- RPC Solana  |
|      |                     (SolanaRpcClient: getTokenSupply /     |
|      |                      getTokenLargestAccounts)              |
|  KuspPorService ---------- kusp_por_reports       <-- KuspSigner  |
|      |   (congela reserve + supply snapshots)                     |
|  KuspAuditService -------- kusp_audit_log (hash encadeado)        |
|  KuspMonitoringService --- kusp_alerts,                           |
|                            kusp_reconciliation_exceptions         |
+-------------------------------------------------------------------+
        |                                   |
        v                                   v
  Postgres (Drizzle ORM,              Pool on-chain EXISTENTE
  kusp-schema.ts, aditivo             (verum_protocol em devnet,
  sobre schema.ts — FK para           2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG)
  users apenas)                       — apenas LEITURA via RPC
```

## Integração com o Express/Drizzle existente

Em `app.ts` (trecho real):

```ts
const kusp = buildKusp(env, db, auth, logger);
if (kusp) {
  app.use('/api/kusp/public', kusp.publicRouter());
  app.use('/api/kusp', kusp.adminRouter({ write: guards.write }));
  void kusp.seed().catch(...); // seed idempotente das redes padrão
}
```

- **Autenticação** reutiliza o `AuthService` existente (`bearerToken` + `userFromToken`); o RBAC do KUSP (`kusp_user_roles`) é camada adicional por cima.
- **Banco** reutiliza o client Drizzle existente; `kusp-schema.ts` só referencia a tabela `users` do schema legado (FK), nada mais.
- **RPC Solana** reutiliza `SolanaRpcClient` de `modules/tokens/solana-rpc.ts` — nenhum client novo.
- **Assinatura** reutiliza a stack `@noble/curves` + `bs58` já usada pelo oráculo de lastro bancário (`bank-reserve/`), sem dependência nova.
- `seed()` chama `registry.seedDefaultChains()`: insere `solana-mainnet` e `solana-devnet` com `onConflictDoNothing` (idempotente, nunca derruba o boot).

## Convenções de API

- Sucesso: `{ data, meta? }` (helpers `ok`/`created` de `src/shared/http.ts`; `meta` carrega p.ex. `total`, `approvalRequired`, `notice`).
- Erro: `{ error: { code, message } }` — códigos reais do módulo: `ASSET_NOT_FOUND`, `INVALID_TRANSITION`, `APPROVAL_REQUIRED`, `SELF_APPROVAL`, `PROOF_REQUIRED`, `POLICY_BLOCKED`, `KUSP_FORBIDDEN`, etc.
- Idempotência: header `Idempotency-Key` em `POST /api/kusp/treasury/movements` e `POST /api/kusp/redemptions` (colunas `idempotency_key` com unique index).

## Variáveis de ambiente (env.ts)

| Variável | Default | Função |
|---|---|---|
| `KUSP_ENABLED` | `true` | Liga/desliga as rotas `/api/kusp`. |
| `KUSP_ORACLE_SECRET_KEY` | — (opcional) | Seed Ed25519 (hex 64 chars ou base58) para assinar preços e PoR. Sem ela, dados saem não assinados. |
| `KUSP_SUPERADMIN_EMAILS` | vazio | Superadmins de bootstrap do RBAC; vazio = usa `ADMIN_EMAILS`. |
| `KUSP_PRICE_MAX_AGE_MINUTES` | `1440` | Idade máxima de um preço publicado antes de ser marcado `STALE`. |
| `KUSP_APPROVAL_THRESHOLD_BASE` | `100000000` (= R$ 1.000.000,00 em escala 2) | Valor a partir do qual saídas (OUT) exigem segunda aprovação. |
| `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` | `0` (sem limite) | Limite de resgate por solicitação (unidades-base da moeda). |
| `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` | `0` (sem limite) | Limite de resgate por titular/dia. |

## Dependências externas pendentes

- Conciliação bancária automática (extrato via API bancária real / Pluggy): **Aguardando integração externa** — hoje movimentos são registrados e confirmados manualmente com `proofRef`.
- Sync de supply em redes EVM/other: **Bloqueado por dependência externa** (sem adaptador; `syncDeploymentSupply` lança `CHAIN_NOT_SUPPORTED` e aceita `recordManualSupply` como `source='manual'`).
- Auditoria independente de PoR (nível `AUDITED`): **Bloqueado por dependência externa** — o sistema só registra auditor e documentos fornecidos; não existe auditor integrado.
