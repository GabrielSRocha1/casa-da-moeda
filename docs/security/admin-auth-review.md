# Revisão de segurança — Autenticação e autorização administrativa

Data: 2026-12-10 · Escopo: `backend/` (Express + Drizzle/Postgres) · Status: levantamento concluído; implementação em andamento (ver §5).

## 1. Arquitetura (levantamento)

| Componente | O quê |
|---|---|
| Framework | Express 4 (Node 22, ESM), composição manual em `src/app.ts` |
| Identidade | **Própria** (sem IdP externo): tabela `users`, senha scrypt (`N=16384,r=8,p=1,keyLen=64`, salt 16 B), formato `scrypt$N$r$p$salt$hash` |
| Sessões | Tokens opacos Bearer (32 B base64url), armazenados como SHA-256 em `auth_sessions`, TTL fixo 30 dias; cliente guarda em `localStorage` (`frontend/assets/auth.js`) |
| Banco | Supabase Postgres (prod, pooler+SSL) / PGlite (dev/test); RLS habilitado sem policies (PostgREST bloqueado; backend conecta como owner) |
| Admin | **Allowlist de e-mail** `ADMIN_EMAILS` (env) — sem papel no banco. KUSP tem RBAC próprio (`kusp_user_roles` + bootstrap por `KUSP_SUPERADMIN_EMAILS`/`ADMIN_EMAILS`) |
| Recuperação | `POST /api/auth/reset-password` com código de 6 dígitos por e-mail (SMTP Zoho); revoga todas as sessões após troca |
| Deploy | Vercel serverless (instâncias efêmeras — rate limit em memória é por instância) |

### Rotas e ações privilegiadas (inventário)

| Rota | Guarda atual |
|---|---|
| `GET /api/kyc/admin/pending` · `GET /api/kyc/admin/:id/document` · `POST /api/kyc/admin/:id/review` | Bearer + e-mail ∈ `ADMIN_EMAILS` |
| `/api/kusp/*` (dashboard, issuers, reservas, tesouraria, resgates, roles grant/revoke…) | Bearer + RBAC KUSP (negar por padrão; superadmin por allowlist) |
| `GET /api/access/contrato` | Bearer + e-mail ∈ `CONTRATO_EMAILS` |
| `PATCH /api/p2p/orders/:id/status` · `POST /api/cofre-fees` · `POST /api/factory/buy` | `x-webhook-secret` (máquina-a-máquina; ≥16 chars obrigatório em prod) |
| Tarefas de fundo | Seed KUSP no boot (sem entrada externa); dispatcher on-chain (chaves via env/arquivo gitignored) |

### Limites de confiança
- **Navegador → backend**: Bearer em header; token em `localStorage` (exposto a XSS do frontend — frontend é estático, sem framework); CORS default `*`.
- **Backend → Supabase**: connection string como owner (pooler, SSL).
- **Backend → serviços externos**: SMTP, Twilio Verify, RPCs Solana, provedor KYC (HTTP opcional). Segredos via env (Vercel "Sensitive" p/ `DATABASE_URL`).
- **Webhooks de entrada**: segredo compartilhado em header.

## 2. Achados (classificados)

| # | Achado | Impacto | Prioridade |
|---|---|---|---|
| A1 | **Sem MFA** em contas administrativas (nenhum segundo fator no sistema) | Alto — senha única protege KYC/admin | P1 |
| A2 | **Brute-force**: rate limit do login (8/10 min) é por IP e **em memória** — em serverless cada instância tem contador próprio; sem travamento por conta | Alto | P1 |
| A3 | **Sem auditoria de autenticação/admin** fora do KUSP: login (sucesso/falha), reset de senha, decisões KYC e acessos negados não geram evento | Médio/Alto | P1 |
| A4 | **Senhas fracas aceitas** (mín. 8, sem lista de senhas comuns — ex.: a senha do admin atual passou pelo chat e é fraca) | Médio | P1 |
| A5 | Admin por **allowlist de e-mail em env**: mudanças não auditadas, sem ciclo de vida (criação/aprovação/remoção), e divergência local×prod já causou incidente (conta criada no banco errado) | Médio | P2 |
| A6 | **Token em `localStorage`** + CORS default `*`: sem cookie `HttpOnly`; XSS no frontend rouba sessão. (CSRF é mitigado pelo próprio Bearer-only — nada é enviado automaticamente.) | Médio | P2 |
| A7 | TTL de sessão fixo de **30 dias** também para admins; sem “logout de todos os dispositivos” exposto | Médio | P2 |
| A8 | Hash **scrypt** (aceitável por OWASP) e não Argon2id; parâmetros não documentados/calibrados | Baixo/Médio | P3 |
| A9 | `GET /api/kyc/admin/:id/document` serve imagem de documento sem rate limit de escrita e sem trilha de quem viu | Médio | P1 (auditoria) |
| A10 | Mensagens de falha: OK (genéricas no login/reset). `register` revela e-mail em uso (409) — aceitável/documentado (UX), mitigar com throttle | Baixo | P3 |

## 3. Decisões pendentes do responsável (não presumidas)

1. **WebAuthn/FIDO2** (preferível a TOTP): exige biblioteca (`@simplewebauthn/server`), UI no frontend e decisão de RP ID/origens. **Implementado TOTP como primeiro fator adicional; WebAuthn fica como evolução recomendada.**
2. **Argon2id (A8)**: exige dependência nativa (`argon2`/`@node-rs/argon2`) — risco de build no bundle serverless da Vercel precisa ser validado em preview antes de trocar. Estratégia proposta: re-hash transparente no login. **Mantido scrypt até essa validação.**
3. **Cookies de sessão `HttpOnly` (A6)**: muda o contrato frontend↔backend (hoje Bearer + localStorage em 10+ páginas). Requer janela de migração.
4. **`MFA_REQUIRED_FOR_ADMIN=true` em produção**: ligar somente após o(s) admin(s) cadastrarem o TOTP (senão auto-bloqueio). Backend E frontend prontos (página `seguranca.html` + passo 2 no `login.html`); habilitar por env.
5. **Chave `MFA_TOTP_KEY`** (32 bytes, base64/hex) precisa ser gerada e colocada na Vercel (Sensitive) — sem ela o cadastro de TOTP é negado por padrão.
6. **Verificação de senhas vazadas (HIBP k-anonymity)**: chamada externa no caminho de registro — decidir se aceitável (latência/disponibilidade). Implementada lista local de senhas comuns como piso.

## 4. O que NÃO foi testado (escopo/autorização)

- Nenhum teste de intrusão/força bruta em produção; validações apenas em ambiente de teste isolado (PGlite em memória, suíte vitest).
- Segredos não são expostos neste relatório; nenhum valor de env é citado.

## 5. Implementação (esta mudança)

Controles aplicados **no backend, negar por padrão**, atrás de flags seguras:

1. **Throttle de login persistido no banco** (`auth_throttle`): por conta+origem e por conta (global), janelas progressivas com teto — funciona entre instâncias serverless; não permite bloqueio permanente por terceiros (lock máx. 15 min, chave conta+IP primária). Mensagens continuam genéricas.
2. **MFA TOTP (RFC 6238)** sem dependências novas (`node:crypto`): cadastro autenticado + reautenticação por senha, confirmação por código, segredo criptografado (AES-256-GCM, chave `MFA_TOTP_KEY` fora do banco), códigos de recuperação de uso único (só verificadores SHA-256 no banco, tentativa limitada), verificação em dois passos no login (sessão pendente de 5 min → sessão plena **rotacionada**). Desativação exige senha + código. `MFA_REQUIRED_FOR_ADMIN` (default `false`) força MFA nas rotas admin.
3. **Auditoria de autenticação/admin** (`auth_events`): login ok/falha/lock, reset, logout-all, MFA (cadastro/uso/falha), acesso admin concedido/negado e decisões KYC — sem senhas, códigos ou tokens; rota de documento KYC audita quem viu o quê.
4. **Política de senha**: mín. 8 / máx. 200 (sem truncamento — scrypt usa a senha inteira), bloqueio de senhas comuns (lista embutida PT/EN) e de senha ≈ e-mail. Aplicada em registro e reset.
5. **Sessões**: `POST /api/auth/logout-all` (revogação centralizada); rotação já existente no reset mantida; sessões pendentes de MFA não passam em nenhuma rota autenticada.
6. **Guarda admin centralizada** (`middlewares/admin-guard.ts`) usada pelo KYC (e reutilizável), com auditoria de negativas e exigência de MFA quando habilitado.

### Fora desta mudança (plano)
- WebAuthn/FIDO2 (decisão 1), Argon2id (2), cookies HttpOnly (3), alertas ativos (e-mail/webhook em evento anômalo — a trilha `auth_events` já permite), gestão de papéis admin no banco em vez de env (A5).

## 6. Verificação e evidências (executado em 2026-12-10)

Ambiente isolado (PGlite em memória, `npm test` / vitest). Resultado: **145/145
testes passam** (10 arquivos), incluindo os 7 novos em `tests/admin-security.test.ts`:

| Critério (§8 do pedido) | Evidência |
|---|---|
| Rota admin sem autenticação / função insuficiente / com admin | `401` sem token, `403` não-admin, `200` admin (teste "rota admin: 401/403/200") |
| Contorno por chamada direta ao backend | Guarda única no backend; sessão pendente de MFA rejeitada em TODAS as rotas (`GET /me` com pendingToken → 401) |
| Reutilização/rotação/expiração/revogação de sessão | pendingToken consumido na rotação (reuso → 401); `logout-all` revoga as 2 sessões; TTL pendente 5 min |
| Falhas no fluxo de MFA (cadastro/troca/recuperação) | reauth errada → 401; confirm errado → 401; recovery reuso → 401; disable exige senha+código |
| Força bruta | 5 falhas → 6ª tentativa (senha CERTA) bloqueada com `429 TOO_MANY_ATTEMPTS`; mensagem de falha sempre genérica |
| Política de senha | `senha123` e senha derivada do e-mail → `400 WEAK_PASSWORD` |
| Negar por padrão na configuração | sem `MFA_TOTP_KEY` → cadastro de MFA `403 MFA_NOT_CONFIGURED` |
| MFA obrigatório p/ admin | flag ligada: admin sem autenticador → `403 MFA_ENROLLMENT_REQUIRED`; sessão sem passo 2 → `403 MFA_REQUIRED`; com MFA → `200` |
| Ausência de segredos em código/logs | segredo TOTP só criptografado (AES-256-GCM); recovery codes só sha256; auditoria sem tokens/senhas; nenhum segredo neste relatório |
| CSRF/CORS | API é Bearer-only (nada enviado automaticamente pelo navegador → CSRF não se aplica ao estado atual); CORS segue `CORS_ORIGINS` (default `*` — restringir é decisão pendente, ver A6/§3) |
| Injeção/validação | zod em todas as entradas novas; suíte de regressão existente cobre validações (145 testes verdes) |

Nota de migração: a geração detectou que `token_configs` (e 3 enums) foram removidos do
código (commit bbb57c0) sem migration de drop — a migration `0013` **preserva** a tabela
e os enums no snapshot de propósito (DROP TYPE falharia em produção). Próximo
`drizzle-kit generate` interativo vai perguntar de novo por isso; decidir o destino da
tabela é tarefa separada.

## 7. Implantação e reversão

- Mudanças de banco: migration Drizzle aditiva (tabelas novas + 2 colunas em `auth_sessions` com default) — **sem** alteração destrutiva; RLS habilitado nas tabelas novas (padrão do projeto).
- Flags: tudo liga-se por env (`MFA_TOTP_KEY`, `MFA_REQUIRED_FOR_ADMIN`, `AUTH_THROTTLE_ENABLED=true` por default — reversível com `false`).
- Rollback: Instant Rollback da Vercel + flags; as tabelas novas podem ficar (inertes).
