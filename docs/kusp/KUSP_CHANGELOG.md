# KUSP — Changelog

## v1.0.0 — 2026-12-09

Primeira versão do KUSP (Kiryat Universal Stablecoin Protocol) no backend. Módulo 100% aditivo, desligável por `KUSP_ENABLED=false` sem afetar nada existente.

### Garantia de não-regressão

Nenhum contrato on-chain, rota existente ou tabela existente foi modificado. As únicas mudanças em arquivos existentes são aditivas:

- `backend/src/db/schema.ts` — adicionado o re-export `export * from './kusp-schema.js';` (linha final; nenhuma tabela existente alterada);
- `backend/src/config/env.ts` — adicionadas as variáveis `KUSP_*` (todas com default seguro);
- `backend/src/app.ts` — montagem condicional do módulo (`buildKusp`) com as rotas `/api/kusp` e `/api/kusp/public` e seed idempotente das redes padrão em segundo plano.

Suíte completa: 149/149 testes passando (126 pré-existentes sem regressão + 23 novos do KUSP); typecheck e build OK.

### Adicionado — schema (`backend/src/db/kusp-schema.ts`)

22 tabelas novas, todas com prefixo `kusp_` (mais os enums `kusp_*` correspondentes, migrations abaixo):

1. `kusp_issuers` — emissores (KYB, status)
2. `kusp_assets` — ativos/stablecoins (código global, preço de referência, políticas)
3. `kusp_asset_revisions` — histórico de revisões de ativos
4. `kusp_chains` — redes suportadas (solana / evm / other)
5. `kusp_rpc_endpoints` — endpoints RPC por rede, com prioridade
6. `kusp_asset_deployments` — contratos por (ativo, rede), com canônico
7. `kusp_supply_snapshots` — snapshots de supply (fonte on-chain ou manual)
8. `kusp_price_publications` — publicações do oráculo de preço (assinadas Ed25519)
9. `kusp_bank_accounts` — contas de tesouraria (verificação de titularidade)
10. `kusp_treasury_movements` — movimentações (idempotência, comprovantes)
11. `kusp_investments` — aplicações das reservas
12. `kusp_investment_events` — eventos de investimento (apply/redeem/yield/mark)
13. `kusp_reserve_policies` — política de reservas por ativo (mínimos em bps)
14. `kusp_reserve_snapshots` — snapshots de cobertura
15. `kusp_redemptions` — resgates (máquina de estados)
16. `kusp_redemption_events` — timeline dos resgates
17. `kusp_por_reports` — relatórios de Proof of Reserves (DECLARED/ATTESTED/AUDITED)
18. `kusp_user_roles` — papéis RBAC por usuário
19. `kusp_approvals` — aprovações maker-checker
20. `kusp_audit_log` — trilha de auditoria com hash encadeado
21. `kusp_alerts` — alertas de monitoramento (deduplicados)
22. `kusp_reconciliation_exceptions` — exceções de conciliação (resolução sempre humana)

### Adicionado — serviços (`backend/src/modules/kusp/`)

- `index.ts` — composição do módulo (`buildKusp`), seed idempotente das redes padrão
- `rbac.ts` — RBAC com 9 papéis (`SUPERADMIN`, `FINANCE_ADMIN`, `TREASURY_MANAGER`, `RESERVE_MANAGER`, `INVESTMENT_MANAGER`, `REDEMPTION_OPERATOR`, `AUDITOR`, `ANALYST`, `ISSUER_CLIENT`) e bootstrap por e-mail
- `registry.service.ts` — emissores, ativos, redes, RPCs e deployments
- `oracle.service.ts` — preço de referência assinado, staleness e revogação
- `treasury.service.ts` — contas, movimentações, idempotência e maker-checker
- `investments.service.ts` — aplicações, resgates e rendimentos (estimado vs recebido)
- `reserve.service.ts` — política de reservas e snapshots de cobertura
- `redemptions.service.ts` — máquina de estados de resgate com reserva de fundos
- `multichain.service.ts` — sync/registro de supply e status das redes
- `por.service.ts` — geração e publicação de Proof of Reserves
- `monitoring.service.ts` — alertas com severidade e exceções de conciliação
- `audit.service.ts` — trilha de auditoria com cadeia de hashes verificável
- `kusp-signer.ts` — assinador Ed25519 (oráculo + PoR), verificação independente
- `kusp-util.ts` — utilitários internos

### Adicionado — rotas

- `kusp-admin.routes.ts` — API administrativa em `/api/kusp` (Bearer + papel): dashboard, RBAC, registry, oráculo, tesouraria, aprovações, investimentos, reservas, resgates, PoR, alertas, exceções e auditoria
- `kusp-public.routes.ts` — API pública de transparência em `/api/kusp/public` (somente leitura, sem autenticação): ativos, preço, supply, reservas, históricos e status com chave do assinador

### Adicionado — migrations (`backend/drizzle/`)

- `0011_perfect_radioactive_man.sql` — cria todos os enums `kusp_*` e as 22 tabelas `kusp_*`
- `0012_nifty_forge.sql` — adiciona a coluna `seq bigserial` em `kusp_audit_log` (ordenação estável da cadeia de hashes)

### Adicionado — testes

- `backend/tests/kusp.test.ts` — 23 testes de integração HTTP cobrindo RBAC, registry/multichain, oráculo, tesouraria, cobertura, resgates, PoR, auditoria e API pública (detalhes em `KUSP_TEST_REPORT.md`)

### Adicionado — configuração (`backend/src/config/env.ts`)

- `KUSP_ENABLED` — liga/desliga as rotas `/api/kusp` (default `true`)
- `KUSP_ORACLE_SECRET_KEY` — seed Ed25519 (hex 64 chars ou base58) para assinar preço e PoR; sem ela as publicações saem NÃO assinadas (nível declarado)
- `KUSP_SUPERADMIN_EMAILS` — superadmins de bootstrap do RBAC (vazio = usa `ADMIN_EMAILS`)
- `KUSP_PRICE_MAX_AGE_MINUTES` — idade máxima de um preço antes de virar STALE (default 1440)
- `KUSP_APPROVAL_THRESHOLD_BASE` — valor (unidades-base, escala 2) a partir do qual saídas de tesouraria exigem segunda aprovação (default `100000000` = 1.000.000,00)
- `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` / `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` — limites de resgate (default 0 = sem limite)

### Adicionado — frontend (aditivo; nenhuma página existente alterada)

- `frontend/kusp.html` — painel administrativo do KUSP (SPA vanilla, dark theme navy/gold, 12 módulos: Dashboard, Stablecoins, Tesouraria, Reservas, Investimentos, Resgates, Oráculo, Proof of Reserves, Multichain, Alertas & Conciliação, Auditoria, Papéis). Autentica via `CMMDAuth.requireAuth()` + Bearer; sem papel KUSP mostra overlay "Acesso restrito". Valores em centavos-string com formatação pt-BR; cobertura sem dados aparece como "DADOS INSUFICIENTES" (nunca como coberto).
- `frontend/transparencia.html` — página PÚBLICA de transparência por stablecoin (`?ativo=<assetCode>`): preço de referência com disclaimer obrigatório, redes oficiais com endereço do contrato, supply (verificado on-chain vs declarado), cobertura com selo do nível (Auditado/Atestado/Declarado), históricos e chave pública do assinador para verificação independente.

Ambas as páginas são copiadas ao `public/` pelo build existente (`scripts/vercel-static.mjs` copia `frontend/*.html`), sem mudança de configuração.
