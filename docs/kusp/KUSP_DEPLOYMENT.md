# KUSP — Deploy e Operação

Como ligar, configurar, operar e reverter o KUSP (Kiryat Universal Stablecoin
Protocol) no backend. Fontes: `backend/src/config/env.ts`,
`backend/src/app.ts`, `backend/src/modules/kusp/index.ts` (`buildKusp`),
`backend/src/db/client.ts` (runner de migrations), `backend/drizzle/`.

## Variáveis de ambiente (defaults reais do env.ts)

| Variável | Default | Descrição |
| --- | --- | --- |
| `KUSP_ENABLED` | `true` | Liga/desliga as rotas `/api/kusp` e `/api/kusp/public`. Módulo aditivo: não afeta nada existente. |
| `KUSP_ORACLE_SECRET_KEY` | (vazia / opcional) | Seed Ed25519 (hex de 64 chars ou base58) para ASSINAR publicações de preço e relatórios de PoR. Sem a chave, os dados saem como NÃO assinados (nível "declarado") — nunca se inventa assinatura. |
| `KUSP_SUPERADMIN_EMAILS` | `''` (lista vazia) | Superadmins do KUSP (bootstrap do RBAC), CSV de e-mails. Vazio = usa `ADMIN_EMAILS`. |
| `KUSP_PRICE_MAX_AGE_MINUTES` | `1440` | Idade máxima (minutos) de um preço publicado antes de ser marcado STALE. |
| `KUSP_APPROVAL_THRESHOLD_BASE` | `100000000` (`1_000_000_00`, ou seja R$ 1.000.000,00 em centavos) | Valor em unidades-base a partir do qual movimentos de tesouraria exigem segunda aprovação (maker-checker). |
| `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` | `0` (sem limite) | Limite de resgate por solicitação (unidades-base da moeda). |
| `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` | `0` (sem limite) | Limite de resgate por usuário por dia (unidades-base). |

Dinheiro é sempre string inteira em unidades-base (centavos para BRL — escala 2).
`KUSP_ENABLED` aceita `1/true/yes/on` (case-insensitive) como verdadeiro.

## Migrations 0011 e 0012 (aplicadas no boot, com advisory lock)

As migrations ficam em `backend/drizzle/`:

- `backend/drizzle/0011_perfect_radioactive_man.sql` — cria TODOS os enums
  `kusp_*` e tabelas `kusp_*` (issuers, assets, chains, rpc_endpoints,
  deployments, supply_snapshots, price_publications, bank_accounts,
  treasury_movements, investments, reserve_*, redemptions, por_reports,
  user_roles, approvals, audit_log, alerts, reconciliation_exceptions).
- `backend/drizzle/0012_nifty_forge.sql` — adiciona a coluna `seq`
  (`bigserial NOT NULL`) em `kusp_audit_log` (ordem monotônica da cadeia de hash).

Como são aplicadas: `backend/src/server.ts` chama `database.migrate()` no boot.
Em Postgres real (`createDatabase` em `backend/src/db/client.ts`), o runner:

1. Abre uma conexão dedicada do pool e executa
   `select pg_advisory_lock(727274)` — cold starts concorrentes (ex.: várias
   lambdas na Vercel) serializam: só uma instância aplica migrations por vez.
2. Roda `migrate` do drizzle (`drizzle-orm/node-postgres/migrator`) apontando
   para a pasta `drizzle/` (`MIGRATIONS_FOLDER`); migrations já aplicadas são
   puladas pelo journal do drizzle.
3. No `finally`, `select pg_advisory_unlock(727274)` e libera a conexão.

Em dev/teste (`pglite://` ou `memory://`) o migrate roda direto, sem lock
(instância única embutida).

## Ligar / desligar (KUSP_ENABLED)

Montagem condicionada em `backend/src/app.ts`: `buildKusp(env, db, auth, logger)`
retorna `null` quando `KUSP_ENABLED=false` (log: "KUSP: desativado por
KUSP_ENABLED=false"). Só quando o módulo existe:

```
app.use('/api/kusp/public', kusp.publicRouter());
app.use('/api/kusp', kusp.adminRouter({ write: guards.write }));
void kusp.seed();  // seed idempotente das redes padrão, em segundo plano — nunca derruba o boot
```

Com `false`, as rotas simplesmente não são montadas (requisições a `/api/kusp/*`
caem no `notFoundHandler`) e NADA mais é afetado — nenhum outro módulo depende
do KUSP (`AppContainer.kusp` fica `null`).

## Gerar a chave do oráculo

`KUSP_ORACLE_SECRET_KEY` é uma seed Ed25519 de 32 bytes, em hex de 64 chars
(ou base58). O construtor de `KuspSigner` rejeita qualquer outro tamanho.
Gerar com Node:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

ou com OpenSSL:

```
openssl rand -hex 32
```

Guarde a seed como segredo (painel da Vercel / cofre). A chave PÚBLICA derivada
(base58) é exposta em `GET /api/kusp/public/status` (`oracleSignerPubkey`) para
verificação independente. No boot, chave válida gera o log "KUSP: assinador
Ed25519 ativo (oráculo + PoR)"; chave inválida NÃO derruba o boot — loga erro e
as publicações seguem não assinadas; ausência de chave gera warning.

## Primeiro acesso / superadmin

Confirmado em `backend/src/modules/kusp/index.ts`:

```ts
const superadmins = env.KUSP_SUPERADMIN_EMAILS.length ? env.KUSP_SUPERADMIN_EMAILS : env.ADMIN_EMAILS;
```

Ou seja: `KUSP_SUPERADMIN_EMAILS` (CSV) quando preenchida; senão, fallback para
`ADMIN_EMAILS`. Esses e-mails passam nos guards de superadmin do RBAC
(`rbac.require([])` nas rotas de papéis). Fluxo de bootstrap:

1. Defina `KUSP_SUPERADMIN_EMAILS=voce@dominio.com` (ou use `ADMIN_EMAILS`).
2. Faça login normal (`POST /api/auth/login`) com esse e-mail e use o Bearer.
3. Conceda papéis operacionais aos demais usuários:

```
POST /api/kusp/roles/grant
Authorization: Bearer <token do superadmin>
{ "email": "operador@dominio.com", "role": "FINANCE_ADMIN" }
```

```json
{ "data": { "granted": { "email": "operador@dominio.com", "role": "FINANCE_ADMIN" } } }
```

Papéis disponíveis (enum `kusp_role`): `SUPERADMIN`, `FINANCE_ADMIN`,
`TREASURY_MANAGER`, `RESERVE_MANAGER`, `INVESTMENT_MANAGER`,
`REDEMPTION_OPERATOR`, `AUDITOR`, `ANALYST`, `ISSUER_CLIENT`. Todas as rotas
admin exigem Bearer + papel; erros seguem
`{ "error": { "code": "...", "message": "..." } }`.

## Verificação pós-deploy

```
GET /health                      → { "status": "ok", ... }
GET /api/kusp/public/status      → { "data": { "protocol": "KUSP — Kiryat Universal Stablecoin Protocol", "version": "1.0.0", "activeAssets": 0, "oracleSignerPubkey": "...", "signatureScheme": "ed25519(sha256(canonical_json))", "docs": "/api/kusp/public/openapi.json" } }
```

Log esperado no boot: "KUSP: rotas ativas (/api/kusp admin+RBAC,
/api/kusp/public transparência)". As páginas `frontend/kusp.html` (painel
administrativo) e `frontend/transparencia.html` (transparência pública) são
copiadas ao `public/` pelo build existente (`scripts/vercel-static.mjs`) sem
mudança de configuração.

## Rollback seguro

1. Defina `KUSP_ENABLED=false` e redeploye: as rotas `/api/kusp*` deixam de ser
   montadas; o restante da aplicação segue intacto (nenhum serviço legado
   referencia o KUSP).
2. As tabelas `kusp_*` são ADITIVAS (schema separado em
   `backend/src/db/kusp-schema.ts`; nenhuma tabela/enum anterior é alterado) e
   podem permanecer no banco sem efeito colateral — não é preciso dropar nada.
3. Reativar depois é só voltar `KUSP_ENABLED=true`: os dados existentes nas
   tabelas `kusp_*` são reaproveitados; o seed de redes padrão é idempotente.
