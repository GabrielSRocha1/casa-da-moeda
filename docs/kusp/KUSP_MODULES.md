# KUSP — Módulos

Um capítulo por serviço de `backend/src/modules/kusp/`. Tabelas citadas são os nomes reais de `backend/src/db/kusp-schema.ts`. Rotas citadas são de `kusp-admin.routes.ts` (prefixo `/api/kusp`) e `kusp-public.routes.ts` (prefixo `/api/kusp/public`).

## 1. Registry (`registry.service.ts` — `KuspRegistryService`)

Identidade global das stablecoins e cadastro de redes/contratos.

- Tabelas: `kusp_issuers`, `kusp_assets`, `kusp_asset_revisions`, `kusp_chains`, `kusp_rpc_endpoints`, `kusp_asset_deployments` (lê também `kusp_supply_snapshots` em `assetOverview`).
- Regras:
  - `createIssuer`: documento normalizado para dígitos; duplicado lança `ISSUER_EXISTS`. Emissor nasce `PENDING_KYB` (enum `kusp_issuer_status`); campo `kyb` jsonb fica vazio até existir verificação real.
  - `createAsset`: `asset_code` único em caixa alta (`ASSET_CODE_EXISTS`); defaults `decimals=6`, `referencePrice='1'`, `referenceCurrency='USD'`, `redeemable=true`, status `DRAFT`.
  - `updateAsset`: só campos permitidos (nome, descrição, status, `referencePrice`, `redeemable`, políticas, metadata, `legacyTokenSymbol`); cada alteração gera revisão versionada append-only em `kusp_asset_revisions` (`version` incremental, `changedBy`, `changes`).
  - `addDeployment`: 1 linha por (ativo, rede) — `DEPLOYMENT_EXISTS` em duplicata; o mesmo endereço nunca é presumido válido em outra rede. Apenas uma rede canônica por ativo (`CANONICAL_EXISTS`).
  - `seedDefaultChains`: insere `solana-mainnet`/`solana-devnet` com `onConflictDoNothing` (chamado no boot pelo `app.ts`).
- Rotas principais: `GET/POST /issuers`, `GET/POST/PATCH /assets`, `GET /assets/:idOrCode`, `GET /assets/:id/revisions`, `GET/POST /chains`, `GET/POST /rpc-endpoints`, `GET /assets/:id/deployments`, `POST /deployments`, `PATCH /deployments/:id/status`.

## 2. Oracle (`oracle.service.ts` — `KuspOracleService`)

Publica o **preço de referência** (política contratual) — não preço de mercado; o preço de mercado continua vindo do feed existente, exposto separadamente.

- Tabela: `kusp_price_publications`.
- Regras:
  - `publish`: preço positivo (`INVALID_PRICE` via `toUnits(price, 8)`), `validUntil = publishedAt + validMinutes` (default `KUSP_PRICE_MAX_AGE_MINUTES`). Payload canônico (`canonicalJson`) assinado por `KuspSigner` quando há chave; sem chave, grava `payloadHash` mas `signature`/`signerPubkey` nulos — nunca se inventa assinatura. Resolve o alerta `oracle.price_stale` do ativo.
  - `latest`: se `validUntil` venceu e status é `VALID`, marca `STALE` e abre alerta `WARNING oracle.price_stale` — nunca entrega dado velho como válido. Retorno inclui `stale` e `signed`.
  - `revoke`: status `REVOKED` com motivo auditado.
  - `sweepStale`: varre ativos `ACTIVE`; ativo sem publicação gera alerta `oracle.price_missing`.
  - `verifyPublication` (estática): verificação independente da assinatura para integradores.
- Rotas: `POST /oracle/publish`, `GET /oracle/:asset/latest`, `GET /oracle/:asset/history`, `POST /oracle/:publicationId/revoke`; públicas: `GET /assets/:code/price`, `GET /assets/:code/price-history`.

## 3. Treasury (`treasury.service.ts` — `KuspTreasuryService`)

Contas bancárias autorizadas, movimentações e aprovação maker-checker.

- Tabelas: `kusp_bank_accounts`, `kusp_treasury_movements`, `kusp_approvals`.
- Regras:
  - Titularidade nunca presumida: conta nasce `PENDING_VERIFICATION`; `verifyAccount` exige `verificationNote` descrevendo COMO foi verificada (`VERIFICATION_NOTE_REQUIRED`) e grava `verifiedBy`/`verifiedAt`.
  - `createMovement`: só contas `VERIFIED` (`ACCOUNT_NOT_VERIFIED`); moeda deve bater com a conta (`CURRENCY_MISMATCH`); valores positivos em unidades-base; idempotência por `idempotency_key` (retorna o movimento existente). Movimento nasce `PENDING` ("em trânsito").
  - Saídas `OUT` com `amountBase >= KUSP_APPROVAL_THRESHOLD_BASE` criam proposta em `kusp_approvals` (`kind='treasury.movement.confirm'`).
  - `confirmMovement`: exige comprovante (`PROOF_REQUIRED`); saídas acima do limiar exigem proposta `APPROVED` (`APPROVAL_REQUIRED`), que é então marcada `EXECUTED`. Update condicionado a `status='PENDING'` (proteção contra corrida: `MOVEMENT_RACE`).
  - `approve`: proponente nunca aprova a própria operação (`SELF_APPROVAL`); mesmo aprovador não aprova duas vezes (`ALREADY_APPROVED`); vira `APPROVED` ao atingir `required_approvals`.
  - `balances`: `confirmedBase` = soma de `CONFIRMED`+`RECONCILED` (IN positivo, OUT negativo); `PENDING` sai separado em `inTransitInBase`/`inTransitOutBase` — nunca somados juntos.
  - Conciliação com extrato bancário real (status `RECONCILED` automático): **Aguardando integração externa**.
- Rotas: `GET/POST /treasury/accounts`, `POST /treasury/accounts/:id/verify|suspend`, `GET/POST /treasury/movements`, `POST /treasury/movements/:id/confirm|reject`, `GET /treasury/balances`, `GET /approvals`, `POST /approvals/:id/approve|reject`.

## 4. Reserve (`reserve.service.ts` — `KuspReserveService`)

Cálculo de cobertura por ativo: `cobertura = reservas elegíveis / obrigações de resgate`.

- Tabelas: `kusp_reserve_policies`, `kusp_reserve_snapshots` (lê `kusp_supply_snapshots`, `kusp_redemptions`).
- Regras (`computeSnapshot`):
  - Obrigações = `circulating_supply × reference_price` (BigInt: `divFloor(circulante × toUnits(preço,8), 10^(decimals+8-2))`), só quando `redeemable=true`.
  - Sem snapshot de supply, ou snapshot com mais de 24h (`SUPPLY_MAX_AGE_MS`), ou saldos não confirmados → `data_complete=false` + alerta `HIGH reserve.data_incomplete` ("dados insuficientes", nunca "coberto"). Supply `source='manual'` é anotado como declarado.
  - Liquidez imediata = caixa CONFIRMADO da tesouraria na moeda de referência; saldos em outras moedas não entram (sem conversão cambial automática — anotado em `details`).
  - Investimentos segregados via `investments.summary`: `redeemable_investments_base` (IMMEDIATE/SCHEDULED) e `maturing_investments_base` (AT_MATURITY).
  - `committed_to_redemptions_base` = soma de resgates `AWAITING_LIQUIDITY`/`APPROVED`/`PROCESSING`, subtraída das reservas elegíveis (nunca cobre duas vezes).
  - Elegibilidade pelas `eligible_classes` da política (default: `cash`, `investment_immediate`, `investment_scheduled`).
  - Alertas: `reserve.undercoverage` (`CRITICAL` abaixo de `critical_coverage_bps`, senão `HIGH`) e `reserve.low_liquidity`; resolvidos automaticamente quando normaliza.
  - Política default quando não cadastrada: `minCoverageBps=10000`, `minImmediateLiquidityBps=2000`, `criticalCoverageBps=9500`, `maxInstitutionExposureBps=5000`.
  - `checkInvestmentAllowed`: pré-checagem de aplicação — exige snapshot existente e completo, liquidez restante acima do mínimo e exposição por instituição dentro de `max_institution_exposure_bps`.
- Rotas: `GET/PUT /reserve/:assetId/policy`, `POST /reserve/:assetId/compute`, `GET /reserve/:assetId/latest|history`.

## 5. Investments (`investments.service.ts` — `KuspInvestmentsService`)

Aplicações financeiras das reservas, com separação obrigatória: caixa (tesouraria) / resgatável / a vencer / rendimento recebido / rendimento estimado.

- Tabelas: `kusp_investments`, `kusp_investment_events` (eventos `APPLY`, `REDEEM`, `YIELD_RECEIVED`, `FEE`, `MARK`, `MATURITY`).
- Regras:
  - `create`: `SCHEDULED` exige `liquidityDays`; `AT_MATURITY` exige `maturityDate`; taxa em `rate_bps` com `rate_type` `CONTRACTED` ou `ESTIMATED`. A rota `POST /investments` roda `reserve.checkInvestmentAllowed` antes (bloqueio `POLICY_BLOCKED`), salvo `overridePolicy=true` com justificativa em `notes`.
  - `redeem`: resgate parcial/total limitado ao principal remanescente (`REDEEM_EXCEEDS`); total → status `REDEEMED`.
  - `recordYieldReceived`: exige `proofRef` (`PROOF_REQUIRED`); abate o valor recebido do `accrued_yield_base` (o recebido deixa de ser estimado).
  - `markAccruedYield`: atualiza apenas a estimativa — nunca somada ao recebido.
  - `sweepMaturities`: marca `MATURED` ao vencer (alerta `HIGH investment.matured`, dedupe por id) e alerta `WARNING investment.maturing_soon` para vencimentos em até 7 dias.
  - `summary`/`exposureByInstitution`: agregados em BigInt (`principal − redeemed` por classe de liquidez e por instituição) consumidos pelo Reserve.
- Rotas: `GET/POST /investments`, `GET /investments/:id`, `POST /investments/:id/redeem|yield-received|mark-accrued`, `POST /investments/sweep-maturities`.

## 6. Redemptions (`redemptions.service.ts` — `KuspRedemptionsService`)

Resgate de stablecoins pelo preço de referência, com máquina de estados explícita (`TRANSITIONS`): `REQUESTED → IN_REVIEW → AWAITING_APPROVAL → APPROVED → PROCESSING → PAID`, com desvios `AWAITING_LIQUIDITY`, `INVESTIGATING`, `REJECTED`, `CANCELLED` (finais: `PAID`, `REJECTED`, `CANCELLED`).

- Tabelas: `kusp_redemptions`, `kusp_redemption_events` (trilha append-only de transições).
- Regras:
  - `request`: ativo precisa estar `ACTIVE` e `redeemable`; trava o `reference_price` vigente (nunca recalculado); `fiat_amount_base = tokens × preço` em BigInt. Limites `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` (`LIMIT_PER_REQUEST`) e por documento/dia (`LIMIT_PER_DAY`). Duplicidade: mesma pessoa+ativo+quantidade em 10 min sem `Idempotency-Key` → `DUPLICATE_REQUEST`.
  - `transition`: valida a máquina de estados (`INVALID_TRANSITION`); `APPROVED` e `PAID` são bloqueados na rota genérica (`USE_DEDICATED_ENDPOINT`).
  - `approve`: exige último snapshot de cobertura completo com `immediate_liquidity − committed_to_redemptions ≥ valor`; senão vai para `AWAITING_LIQUIDITY` (alerta `HIGH redemption.awaiting_liquidity`) — nunca aprova descoberto. Aprovação cria movimento `OUT PENDING kind=REDEMPTION_PAYOUT` que RESERVA os recursos (`reserved_movement_id`, idempotência `kusp-redemption-<id>`).
  - `markPaid`: exige `paymentProofRef`; confirma o movimento reservado na tesouraria; se não houver `token_return_tx`, abre alerta `redemption.missing_token_return`.
  - `recordTokenReturn`: registra a tx on-chain da **devolução dos tokens ao cofre** — regra do protocolo: nunca burn em resgate/recompra.
  - Pagamento Pix/TED automático ao solicitante: **Aguardando integração externa** (hoje o pagamento é executado fora e comprovado via `paymentProofRef`).
- Rotas: `GET/POST /redemptions`, `GET /redemptions/:id`, `POST /redemptions/:id/transition|approve|paid|token-return`.

## 7. Multichain (`multichain.service.ts` — `KuspMultichainService`)

Sincronização de supply por rede e saúde das RPCs. Detalhe on-chain em `KUSP_SMART_CONTRACTS.md`.

- Tabelas: `kusp_supply_snapshots` (lê `kusp_asset_deployments`, `kusp_chains`, `kusp_rpc_endpoints`).
- Regras:
  - `syncDeploymentSupply` (só família `solana`): `getTokenSupply` → total; saldo da `treasury_address` via `getTokenLargestAccounts` → inventário do cofre; circulante = total − cofre; grava `source='onchain'`. EVM/other: `CHAIN_NOT_SUPPORTED` — **Bloqueado por dependência externa** (sem adaptador EVM); usa-se `recordManualSupply` (`source='manual'`, nunca apresentado como verificado).
  - `consolidate`: snapshot consolidado (`deployment_id=null`) ancorado na rede canônica; deployments-espelho não são somados (mesmo lastro). Se o circulante somado dos espelhos excede o total canônico, abre exceção de conciliação `multichain.double_count`. Consolidado só é `onchain` se TODOS os snapshots-fonte forem onchain.
  - `checkRpc`/`checkAllRpcs`: health-check (`getHealth` Solana / `eth_blockNumber` EVM), grava latência/erro e abre/fecha alerta `multichain.rpc_down`.
- Rotas: `POST /deployments/:id/sync-supply|manual-supply`, `GET /assets/:id/supply-history`, `GET /multichain/status`, `POST /rpc-endpoints/:id/check`; pública: `GET /assets/:code/supply`.

## 8. PoR (`por.service.ts` — `KuspPorService`)

Relatórios de prova de reservas com níveis de verificação nunca confundidos.

- Tabela: `kusp_por_reports` (congela `reserve_snapshot_id` e `supply_snapshot_id`).
- Regras: `generate` exige snapshot de reservas e supply consolidado existentes (`NO_SUPPLY_SNAPSHOT`); `ATTESTED`/`AUDITED` exigem `attestor` (`ATTESTOR_REQUIRED`); `AUDITED` exige `auditor` + `documents` (`AUDITOR_REQUIRED`/`DOCUMENTS_REQUIRED`). Payload canônico assinado quando há chave. Público só vê relatórios `published=true` (`latestPublished`). Auditoria independente real: **Bloqueado por dependência externa**.
- Rotas: `POST /por/generate`, `POST /por/:id/publish`, `GET /por/:asset`; públicas: `GET /assets/:code/reserves`, `GET /assets/:code/por-history` (com `notice` distinguindo declarado/atestado/auditado).

## 9. Audit (`audit.service.ts` — `KuspAuditService`)

- Tabela: `kusp_audit_log` (append-only; sem rota de UPDATE/DELETE).
- Cada linha: `chain_hash = sha256(chainHash anterior + canonicalJson(payload))`, encadeado a partir de `'KUSP_GENESIS'`, ordenado por `seq` (bigserial). `verifyChain()` reconstrói a cadeia inteira e aponta a primeira quebra (`brokenAt`). Todos os serviços KUSP logam aqui (`actor`, `actor_type` user/service/system, `action`, `entity`, `before`/`after`, `onchain_tx`).
- Rotas: `GET /audit`, `GET /audit/verify-chain`.

## 10. Monitoring (`monitoring.service.ts` — `KuspMonitoringService`)

- Tabelas: `kusp_alerts`, `kusp_reconciliation_exceptions`.
- Alertas (`raise`): severidades `INFO/WARNING/HIGH/CRITICAL`; deduplicados por `(kind, dedupe_key)` enquanto houver um `OPEN` (unique index parcial `kusp_alerts_dedupe_uq`); `resolveByKind` fecha automaticamente quando a condição deixa de valer.
- Exceções de conciliação (`openException`): NUNCA resolvidas automaticamente — `resolveException` exige ator humano e texto de `resolution`. `summary()` alimenta o dashboard (`GET /dashboard`).
- Rotas: `GET /alerts`, `POST /alerts/:id/ack|resolve`, `GET /exceptions`, `POST /exceptions/:id/resolve`.

## 11. RBAC (`rbac.ts` — `KuspRbac`)

- Tabela: `kusp_user_roles` (papéis do enum `kusp_role`: `SUPERADMIN`, `FINANCE_ADMIN`, `TREASURY_MANAGER`, `RESERVE_MANAGER`, `INVESTMENT_MANAGER`, `REDEMPTION_OPERATOR`, `AUDITOR`, `ANALYST`, `ISSUER_CLIENT`).
- Regras: autentica via `AuthService` existente (Bearer); superadmin por papel ou bootstrap via `KUSP_SUPERADMIN_EMAILS` (fallback `ADMIN_EMAILS`). Middleware `require(roles, { allowReadAll })`: superadmin passa sempre; `AUDITOR`/`ANALYST` passam em rotas somente leitura (`READ_ALL`). `grant`/`revoke` só por superadmin, auditados. Segregação de funções complementa o maker-checker da tesouraria.
- Guardas reais nas rotas: `financeWrite` (`FINANCE_ADMIN`), `treasuryWrite` (+`TREASURY_MANAGER`), `reserveWrite` (+`RESERVE_MANAGER`), `investWrite` (+`INVESTMENT_MANAGER`), `redemptionWrite` (+`REDEMPTION_OPERATOR`), `superadmin` (lista vazia — só superadmin). Rotas: `GET /roles`, `POST /roles/grant|revoke`.

## Apoio: `kusp-signer.ts` e `kusp-util.ts`

- `KuspSigner`: seed Ed25519 de 32 bytes (hex 64 chars ou base58); `sign(payload)` → `{ payloadHash: sha256, signature: hex, signerPubkey: base58 }`; `verify` estático para terceiros. `canonicalJson` ordena chaves recursivamente — o jsonb do Postgres reordena chaves, então a serialização do hash precisa ser idêntica na escrita e na releitura.
- `must(row)`: afirma que insert/update com `.returning()` devolveu linha; ausência é erro interno `DB_NO_ROW` (500), nunca fluxo normal.
