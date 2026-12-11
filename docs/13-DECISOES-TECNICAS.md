# 13 — Decisões Técnicas (ADR resumido)

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
> Complementa o `DECISIONS.md` da raiz (fase inicial do projeto).

## Plataforma

| # | Decisão | Motivo / Consequência |
|---|---|---|
| D-01 | **Monorepo npm workspaces** (frontend+backend) com deploy único na Vercel (site estático + 1 função serverless) | Simplicidade operacional; API same-origin elimina CORS/domínio ([ERR-007](11-ERROS-E-SOLUCOES.md#err-007)) |
| D-02 | **Frontend sem framework** (HTML+JS nativo + Tailwind compilado) | Páginas autocontidas; custo: duplicação pontual (ex.: ordem de providers de carteira em 3 lugares) |
| D-03 | **`npm ci` + lockfile como contrato** + override `rpc-websockets→uuid ^9` | Deploy reprodutível; o override é vital ([ERR-001](11-ERROS-E-SOLUCOES.md#err-001)) |
| D-04 | **PGlite** em dev/testes com AS MESMAS migrations de produção | Suíte sem infraestrutura externa; valida migrations nos dois drivers |
| D-05 | Migrations aplicam no boot com `pg_try_advisory_lock` (nunca bloqueia) | Compatível com serverless/pooler ([ERR-002](11-ERROS-E-SOLUCOES.md#err-002)); mudanças grandes aplicam manual antes |

## Autenticação e segurança

| # | Decisão | Motivo / Consequência |
|---|---|---|
| D-10 | **Auth própria** (não Supabase Auth): scrypt + sessões Bearer opacas (sha256 no banco) | Controle total do fluxo; RLS fica irrelevante p/ o backend (owner) e bloqueia PostgREST |
| D-11 | **Admin por allowlist de e-mail em env** (sem role no banco) | Simples p/ a fase atual; limitação registrada (A5) — evolução: papéis no banco |
| D-12 | **scrypt mantido** (não Argon2id) por ora | OWASP-aceitável; argon2 nativo × bundle serverless precisa de validação em preview antes (decisão pendente, com plano de re-hash no login) |
| D-13 | **TOTP antes de WebAuthn** | Implementável sem dependências e sem UI complexa; WebAuthn documentado como evolução (não equivalente anti-phishing) |
| D-14 | **Token em localStorage** (Bearer) em vez de cookie HttpOnly | Legado do frontend estático multi-página; migração = mudança de contrato em 9 páginas (pendente); CSRF não se aplica ao modelo atual |
| D-15 | Throttle de login **persistido no banco** (não só express-rate-limit) | Rate-limit em memória é por instância serverless (inútil contra brute force distribuído entre cold starts) |
| D-16 | Segredo TOTP **cifrado com chave em env** (`MFA_TOTP_KEY`), não KMS | Proporcional à fase; rotação = re-cadastro; KMS/Secret Manager como evolução |

## On-chain

| # | Decisão | Motivo / Consequência |
|---|---|---|
| D-20 | **Programa unificado `verum_protocol`** (issuer+hook+pool+vault em um `declare_id!`) | Um deploy/upgrade/IDL; CPIs viram self-CPI; seeds renomeadas (`btf_config`, `lp_*`, `mf_pool`) |
| D-21 | **Supply 100% pré-cunhado + mint authority queimada no init**; 2 fases de preço (fixo → reserva/circulante) | Elimina risco de cunhagem infinita; valorização só via injeção de lastro |
| D-22 | **Taxa fixa 2%** (1% Casa imutável + 1% split até 2 carteiras), saindo do cofre | Substituiu escada 5,5–10% (simplicidade e previsibilidade); validada on-chain |
| D-23 | **Resgate nunca queima tokens** (voltam ao cofre) | Regra de negócio, espelhada no KUSP |
| D-24 | **Não-custodial por padrão**: backend monta tx (`*-tx`), usuário assina | Plataforma nunca toca fundos do usuário; exigiu o re-sign p/ Verum ([ERR-012](11-ERROS-E-SOLUCOES.md#err-012)) |
| D-25 | **IDs separados por rede**: devnet `2E4Dw…` / mainnet `DDR4r…` (declare_id de build dedicado) | Nunca alterar o id no source de devnet; upgrade SEMPRE pelo endereço ([ERR-005](11-ERROS-E-SOLUCOES.md#err-005)) |
| D-26 | Carteira **fria** p/ deploy/authority (`ERAo8v…`, recebe o 1%) e **quente** p/ backend (`D9GJjY…`) | Chave fria nunca entra em repo/env/chat; agente prepara comandos, responsável executa |
| D-27 | Identidade de token (logo/metadata) no **Supabase Storage via navegador** (chave publishable) | Sem backend no caminho; policies limitadas + janela de delete 30 min p/ órfãos |

## Dados e KUSP

| # | Decisão | Motivo / Consequência |
|---|---|---|
| D-30 | **NUMERIC + BigInt** para todo valor monetário (fiat em centavos string; tokens em unidades-base) | Zero float em dinheiro |
| D-31 | KUSP como **camada aditiva** com honestidade explícita (DECLARED/ATTESTED/AUDITED; "dados insuficientes" quando incompleto) | Nada fictício apresentado como verificado |
| D-32 | Auditoria KUSP com **hash encadeado + `seq` bigserial** e `canonicalJson` | jsonb reordena chaves e uuid não é monotônico — sem isso a cadeia quebra |
| D-33 | Tabelas órfãs (`token_configs`, `*_legacy`) **preservadas** até decisão do responsável | Drop casual quebraria migrations/histórico ([ERR-010](11-ERROS-E-SOLUCOES.md#err-010)) |

## Pendentes de decisão do responsável

1. Migração Argon2id (D-12) · 2. Cookies HttpOnly (D-14) · 3. WebAuthn (D-13) ·
4. `CORS_ORIGINS` restrito · 5. Destino das tabelas órfãs (D-33) · 6. PSP Pix real ·
7. KMS para chaves (D-16) · 8. Multisig (Squads) para upgrade authority de mainnet ·
9. Política de retenção de auditoria · 10. Processo de revisão de código (PRs) — hoje
commits diretos na branch de trabalho.
