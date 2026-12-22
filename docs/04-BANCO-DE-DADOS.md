# 04 — Banco de Dados

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## Motores por ambiente

| Ambiente | Driver | `DATABASE_URL` |
|---|---|---|
| Produção (Vercel) | `pg` (Pool, SSL) | Supabase **Transaction pooler, porta 6543** (var Sensitive no painel) |
| Migração manual | `pg` | Supabase **Session pooler, porta 5432** (advisory lock do migrator precisa de sessão) |
| Dev local | PGlite (Postgres WASM em disco) | `pglite://./data/pglite` (default) |
| Testes | PGlite em memória | `memory://` |

⚠️ **Nunca** use o pooler 5432 como runtime serverless (estoura `EMAXCONNSESSION`) nem o
6543 para `db:migrate` (lock pode ficar órfão) — incidente documentado em
[11-ERROS-E-SOLUCOES](11-ERROS-E-SOLUCOES.md#err-003). Host direto `db.<ref>.supabase.co`
é IPv6-only e NÃO resolve daqui — sempre os poolers IPv4.

**Projeto Supabase:** o `backend/.env` local aponta para o projeto `eztkpnmbnfclxobaqpsf`
(us-east-2). Houve reconstrução em outro projeto (`rzoqoxjckwtenzqblluk`) em dez/2026 e o
`DATABASE_URL` de produção é **Sensitive** (ilegível via `vercel env pull`). ⇒ **Qual
projeto atende produção hoje: PENDENTE DE VALIDAÇÃO** (consequência prática já vivida:
conta criada no banco local não existia em produção — [ERR-009](11-ERROS-E-SOLUCOES.md#err-009)).

## RLS

Todas as tabelas do backend no Supabase têm **RLS habilitado SEM policies**: bloqueia o
PostgREST anônimo; o backend conecta como owner e não é afetado. **Toda tabela nova
precisa de `ALTER TABLE … ENABLE ROW LEVEL SECURITY` na própria migration** (padrão
seguido na 0013).

## Esquema core (`backend/src/db/schema.ts`)

| Tabela | Propósito |
|---|---|
| `tokens` | Ativos (nativos/custom): preço ref BRL, variação 24h, decimais, status |
| `p2p_orders` | Ordens Pix→token: valores, cotação travada, status, idempotência, payload Pix |
| `p2p_order_events` | Trilha append-only de status da ordem |
| `users` | Contas: contato, carteira, `pass_hash` scrypt, flags verificação + KYC |
| `auth_sessions` | Sessões (sha256 do token) + `pending_mfa`/`mfa_verified` |
| `mfa_totp` | Segredo TOTP cifrado (AES-256-GCM; chave `MFA_TOTP_KEY` fora do banco) |
| `mfa_recovery_codes` | Códigos de recuperação (sha256, uso único) |
| `auth_throttle` | Anti força bruta (chaves sha256 de email/email+ip) |
| `auth_events` | Auditoria de autenticação/admin (sem segredos) |
| `email_verification_codes` | Códigos de e-mail (sha256, TTL, tentativas) |
| `kyc_documents` | Documento+selfie base64 (só enquanto pending; apagado na decisão) |
| `business_token_requests` | Solicitações B2B de emissão |
| `business_applications` | Solicitações de parceria (formulário do site) |
| `cofre_fee_configs` | Taxa do cofre por mint (off/única/evolutiva, write-once) |

## Esquema KUSP (`kusp-schema.ts`, 22 tabelas `kusp_*`)

Registry (`issuers`, `assets`, `asset_revisions`), multichain (`chains`,
`rpc_endpoints`, `asset_deployments`, `supply_snapshots`), oráculo
(`price_publications` c/ assinatura opcional), tesouraria (`bank_accounts`,
`treasury_movements`, `investments`, `investment_events`), reservas
(`reserve_policies`, `reserve_snapshots`), resgates (`redemptions`,
`redemption_events`), PoR (`por_reports`), governança (`user_roles`, `approvals`
maker-checker, `audit_log` com hash encadeado + `seq` bigserial, `alerts`,
`reconciliation_exceptions`).

Convenções KUSP: dinheiro fiat = string inteira em centavos (`*_base`); tokens em
unidades-base do mint; NUMERIC no banco + BigInt no código (nunca float). Hash do audit
usa `canonicalJson` (jsonb reordena chaves) e ordena por `seq` (uuid não é monotônico).

## Migrations (`backend/drizzle/`, journal 0000–0013)

| # | Conteúdo |
|---|---|
| 0000 | tokens, p2p_orders(+events), business_token_requests + enums |
| 0001 | email_verification_codes |
| 0002 | business_applications |
| 0003 | users, auth_sessions |
| 0004–0005 | **token_configs + enums (ÓRFÃS — módulo removido no commit `bbb57c0`; tabela segue no banco sem código que a use)** |
| 0006 | cofre_fee_configs |
| 0007–0010 | KYC (colunas em users, kyc_documents, doc_type, selfie) |
| 0011–0012 | KUSP completo + audit_log.seq |
| 0013 | Segurança admin (auth_events, auth_throttle, mfa_*, flags MFA em sessions) + RLS |
| 0014 | integration_outbox + RLS |
| 0015 | Global Data API: gd_token_state, gd_history, gd_api_keys, gd_webhooks, gd_webhook_deliveries + RLS |

Fora do journal: `_fix_prod_kyc_columns.sql` — hotfix idempotente usado quando prod
divergiu (obsoleto após a reconstrução do banco; manter só como referência).

### Como as migrations aplicam

- **Automático**: no boot (server.ts bloqueante; serverless com `pg_try_advisory_lock
  (727275)` — se outra instância tem o lock, pula e aplica no próximo cold start).
- **Manual (recomendado p/ prod em mudanças grandes)**:
  `cd backend && DATABASE_URL='<session pooler 5432>' DATABASE_SSL=true npm run db:migrate`
  e depois `npm run db:seed` se for banco novo.
- **Gerar nova**: `npm run db:generate` (drizzle-kit). ⚠️ O CLI é interativo e vai
  perguntar sobre `token_configs` (órfã) — **responda "create" para as tabelas novas e
  NUNCA aceite DROP de `token_configs`/enums `token_*`** (dropar quebra prod). Em
  ambiente sem TTY, gerar via API programática preservando a órfã no snapshot (feito na
  0013). Toda migration nova: adicionar `ENABLE ROW LEVEL SECURITY` das tabelas novas.

## Regras para alterações de schema

1. Só mudanças **aditivas** em produção (colunas novas com default; nunca renomear/dropar
   sem plano de migração de dados documentado).
2. Nunca editar migration já aplicada — criar a próxima.
3. Avaliar impacto nos dois drivers (PGlite dos testes aplica as MESMAS migrations —
   se a suíte sobe, a migration é sintaticamente válida nos dois).
4. Registrar a mudança em [12-HISTORICO](12-HISTORICO-DE-ATUALIZACOES.md).

## Supabase legado (`supabase/migrations/`)

SQL 001–003 (tokens/p2p/RLS/views + business_applications) de uma fase anterior; as
tabelas dessa era foram renomeadas `*_legacy` no banco. As views `dashboard_*` ainda
apontam para as `_legacy` (recriar se forem usadas). Testes dessas migrations:
`supabase/tests/*.mjs` (PGlite).

## Storage (Supabase)

Bucket público `token-assets` (projeto `eztkpnmbnfclxobaqpsf`): logos (`img/<mint>.*`) e
metadados (`md/<mint>.json`) enviados direto do navegador com a chave publishable;
limite 2 MB; delete permitido só nos primeiros 30 min (limpeza de órfãos). Deleção nas
tabelas `storage.*` direto é bloqueada por trigger — usar a Storage API.

## Backups e restauração

Backups automáticos ficam a cargo do Supabase (plano do projeto). **Política de backup,
retenção e teste de restore: PENDENTE DE VALIDAÇÃO** com o responsável — recomendação em
[14-RECUPERACAO-E-ROLLBACK](14-RECUPERACAO-E-ROLLBACK.md). A reconstrução completa de um
banco vazio está documentada lá (procedimento já executado com sucesso em dez/2026).

## Fila de integrações (`integration_outbox`, migration 0014)

Tabela aditiva em `src/db/integration-schema.ts`. Guarda eventos do Kiryat Universal Token Registry a enviar ao Kiryat Ident: `event_id` (único por destino), `event_type`, `asset_id` (`rede:mint`), `payload`, `status` (`pending`/`sent`/`rejected`/`dead`), `attempts`, `next_attempt_at`, `last_error`, `result`. RLS ligado. Sem dado pessoal: o emissor aparece só como referência opaca e nome público.

## Kiryat Global Data API (tabelas `gd_*`, migration 0015)

Aditivas, em `src/db/globaldata-schema.ts`. Gerada pela API programática do drizzle-kit preservando `token_configs` e os enums `token_*` no snapshot (ERR-010): **nenhum DROP**. RLS ligado nas cinco.

| Tabela | Conteúdo |
|---|---|
| `gd_token_state` | última leitura on-chain validada de cada mint (uma linha por mint) |
| `gd_history` | uma linha por mudança de valor ou status (único por mint + slot); inteiros como texto |
| `gd_api_keys` | chave de parceiro: **só o SHA-256**, prefixo, escopos, limite, último uso, revogação |
| `gd_webhooks` | destino, eventos, segredo do HMAC cifrado (AES-256-GCM), remoção lógica |
| `gd_webhook_deliveries` | fila de entregas (único por webhook + id do evento), tentativas, próximo envio |

Sem dado pessoal, bancário ou de cliente. Detalhe em [KIRYAT_GLOBAL_DATA_API.md](KIRYAT_GLOBAL_DATA_API.md).
