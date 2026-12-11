# 08 — Segurança

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> Relatório técnico detalhado (levantamento, achados A1–A10, decisões):
> [`docs/security/admin-auth-review.md`](security/admin-auth-review.md).

## Autenticação e sessões

- Conta própria (sem IdP): senha **scrypt** (`N=16384,r=8,p=1,keyLen=64`, salt 16 B,
  formato `scrypt$N$r$p$salt$hash`); a senha INTEIRA entra no KDF (sem truncamento;
  limites 8–200 validados). Política bloqueia senhas comuns PT/EN e derivadas do e-mail.
- Sessões: token opaco 32 B (base64url), **só o sha256 vai ao banco**, TTL 30 dias;
  revogação individual (`logout`), total (`logout-all`) e automática no reset de senha.
- Cliente guarda o token em `localStorage` (decisão pendente de migrar p/ cookie
  HttpOnly — [13-DECISOES](13-DECISOES-TECNICAS.md)). CSRF não se aplica ao modelo
  Bearer-only (nada é enviado automaticamente pelo navegador).

## MFA (TOTP)

RFC 6238 implementado com `node:crypto` (sem libs): cadastro exige reautenticação por
senha; segredo cifrado **AES-256-GCM** com `MFA_TOTP_KEY` (fora do banco; sem a chave o
cadastro é NEGADO); 8 códigos de recuperação de uso único (apenas sha256 persistido);
login vira 2 passos (sessão pendente de 5 min → verificação → sessão plena
**rotacionada**); desativação exige senha + código. UI: `seguranca.html` (QR gerado
localmente) e passo 2 no `login.html`.

## Autorização (modelo atual)

| Escopo | Mecanismo |
|---|---|
| Admin KYC | allowlist `ADMIN_EMAILS` + `adminGuard` central (autentica, autoriza, exige MFA quando `MFA_REQUIRED_FOR_ADMIN=true`, audita concessão E negação) |
| KUSP | RBAC persistido (`kusp_user_roles`, 9 papéis, negar por padrão; superadmin bootstrap por env); segregação maker-checker em operações sensíveis |
| Página do contrato | allowlist `CONTRATO_EMAILS` (gate server-side; ocultação de link é só UX) |
| Máquina-a-máquina | `x-webhook-secret` (timing-safe; ≥16 chars obrigatório em prod) |

Não há papel de admin no banco de usuários — admin é derivado de env (limitação
registrada como A5 no relatório; evolução sugerida: papéis no banco com auditoria).

## Anti-abuso e monitoramento

- **Throttle de login no banco** (`auth_throttle`): 5 falhas conta+IP → trava
  progressiva (1→15 min teto); 30 falhas globais/conta → 15 min. Vale entre instâncias
  serverless. Mensagens genéricas (não revelam existência de conta).
- Rate-limits em memória (helmet + express-rate-limit) como segunda camada.
- **Auditoria** `auth_events` (login ok/falha/lock, MFA, reset, logout-all, admin
  granted/denied, visualização de documento KYC, decisões) e `kusp_audit_log`
  (hash-encadeado, à prova de reordenação). Nenhum segredo/token é gravado.
- Alertas ativos (e-mail/webhook sobre eventos anômalos): **pendente** — a trilha já
  permite construir.

## Segredos e chaves

| Classe | Prática |
|---|---|
| Env de produção | Painel Vercel; segredos marcados **Sensitive** (write-only — guarde cópia no gerenciador de senhas; `vercel env pull` devolve `[SENSITIVE]`) |
| Keypairs Solana (tesouraria quente) | `SOLANA_TREASURY_SECRET_KEY` base58 na Vercel; local em `backend/.secrets/` (gitignored `**/.secrets/`, `**/*-keypair.json`) |
| Chave fria (deploy/upgrade authority mainnet `ERAo8v…`) | SÓ com o responsável; nunca entra no repo/chat/env |
| `MFA_TOTP_KEY` | cifra segredos TOTP; rotação exige re-cadastro dos autenticadores (não há re-encrypt automático) |
| Chaves de CLIENTE no frontend | `SUPABASE_ANON_KEY` (publishable) e API key Helius devnet são públicas por design — não são segredo de servidor |
| Git | `.gitignore` cobre `.env*`, keypairs, `.secrets/`, `env.js`; **verificado**: nenhum `.env` real versionado |

### Rotação (procedimentos)

- Senha de banco: rotacionar no Supabase → atualizar `DATABASE_URL` (Vercel + local) →
  redeploy. ⚠️ Uma senha de banco já foi exposta em chat (dez/2026) — **status da
  rotação: PENDENTE DE VALIDAÇÃO**.
- `WEBHOOK_SECRET`: trocar no painel + em quem chama o webhook; redeploy.
- Sessões comprometidas: `logout-all` do usuário, ou SQL `delete from auth_sessions
  where user_id=…`; incidentes ficam visíveis em `auth_events`.
- Conta admin atual (`ceo@verumcrypto.com`): a senha inicial transitou pelo chat —
  **trocar via "Esqueci minha senha" e ativar MFA** (pendência operacional).

## Superfícies conhecidas e mitigação (resumo do relatório)

| Risco | Estado |
|---|---|
| Sem MFA em admins | Mitigado (TOTP pronto); obrigatoriedade aguarda cadastro dos admins |
| Token em localStorage / CORS `*` | Aberto (decisões 3/4 do relatório); restringir `CORS_ORIGINS` é mudança de 1 env |
| scrypt vs Argon2id | Aceitável (OWASP); migração documentada como decisão pendente (dependência nativa × serverless) |
| Rotas não-custodiais sem Bearer (`*-tx`, `kusp-register`) | Por design (usuário assina; registro vira DRAFT) — reavaliar rate-limit dedicado |
| RLS sem policies | Intencional (backend = owner; PostgREST bloqueado) |

## Regras operacionais

1. Nunca registrar senha/código/token/seed em log, teste, doc ou commit.
2. Teste de intrusão/força bruta somente em ambiente isolado (PGlite/local) — nunca em
   produção sem plano aprovado.
3. Mudança de privilégio (ADMIN_EMAILS, papéis KUSP) → registrar em
   [12-HISTORICO](12-HISTORICO-DE-ATUALIZACOES.md).
4. Novo endpoint sensível → passar pelo `adminGuard`/RBAC + auditoria; negar por padrão.
