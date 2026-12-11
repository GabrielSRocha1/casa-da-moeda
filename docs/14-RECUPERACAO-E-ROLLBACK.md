# 14 — Recuperação e Rollback

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## 1. Rollback de aplicação (Vercel) — minutos

1. Painel → Deployments → deploy anterior READY → **Instant Rollback** (ou Promote).
2. Ou via CLI: identificar com `npx vercel ls casa-da-moeda` e promover o anterior.
3. Confirmar: `curl https://www.kiryatbit.com/health` + checagem do artefato revertido.

⚠️ Lembrar: produção publica da branch `feat/backend-onchain-bridge`; "Redeploy" reusa
commit antigo (isso aqui é o comportamento DESEJADO num rollback — e a armadilha num
deploy normal, [ERR-008](11-ERROS-E-SOLUCOES.md#err-008)).

## 2. Desativação por flags (sem reverter código; exige redeploy p/ valer)

| Problema | Flag |
|---|---|
| KUSP com defeito | `KUSP_ENABLED=false` (rotas somem; resto intacto) |
| MFA bloqueando admins | `MFA_REQUIRED_FOR_ADMIN=false` |
| Throttle com falso positivo | `AUTH_THROTTLE_ENABLED=false` (ou `delete from auth_throttle`) |
| Entrega on-chain com problema | `DISPATCHER_MODE=simulated` (ordens seguem; entrega manual depois) |
| KYC bloqueando compra | `KYC_REQUIRED_FOR_P2P=false` |

## 3. Reversão de código (git)

- `git revert <hash>` (nunca `reset --hard`/force-push em branch publicada).
- Branches: `main` (defasada) e `feat/backend-onchain-bridge` (produção). Sem tags —
  para marcar versões futuras: `git tag -a vX.Y.Z && git push --tags` (decisão pendente).
- Commits de Claude citam escopo no corpo — use `git log --oneline` + este histórico
  ([12](12-HISTORICO-DE-ATUALIZACOES.md)) para localizar o ponto de reversão.

## 4. Banco de dados

- **Não existem down-migrations.** Migrations são aditivas por política
  ([04-BANCO](04-BANCO-DE-DADOS.md)); reverter código é seguro porque colunas/tabelas
  extras são ignoradas pelo código antigo.
- Para desfazer dados (não schema): usar as trilhas (`p2p_order_events`,
  `kusp_audit_log`, `auth_events`) para reconstituir o estado e corrigir via SQL
  pontual, documentando em [11-ERROS](11-ERROS-E-SOLUCOES.md).
- Backup/restore gerenciado pelo Supabase — **plano/retention/teste de restore:
  PENDENTE DE VALIDAÇÃO** com o responsável (recomendado: teste trimestral de restore
  em projeto temporário).

### <a name="reconstrucao-do-banco"></a>Reconstrução do banco do ZERO (procedimento já executado com sucesso, dez/2026)

1. Criar projeto Supabase → usar **poolers IPv4** (host direto é IPv6-only).
2. Migrations: `cd backend && DATABASE_URL='<Session pooler 5432>' DATABASE_SSL=true npm run db:migrate` → "Migrations aplicadas".
3. Seed: `npm run db:seed` (3 tokens nativos).
4. Vercel: `DATABASE_URL` = **Transaction pooler 6543** (Sensitive) + `DATABASE_SSL=true`.
5. Reconfigurar envs de acesso (`ADMIN_EMAILS`, `CONTRATO_EMAILS` — vazios negam tudo).
6. Recriar contas admin **pela API de produção** (`POST /api/auth/register`) — não pelo script local ([ERR-009](11-ERROS-E-SOLUCOES.md#err-009)).
7. Redeploy (`vercel --prod`) e bateria do [07-DEPLOY §7](07-DEPLOY.md).

## 5. On-chain

- **Upgrade reverso**: redeployar o binário anterior no MESMO endereço
  (`solana program deploy <so-antigo> --program-id <ID> --upgrade-authority <fria>`).
  Guarde os `.so` buildados por versão (sha256 anotado no histórico; o de produção atual
  tem 739.696 bytes). Binário maior que o espaço → `solana program extend`.
- **Deploy falho**: SEMPRE recuperar o buffer (`solana program close <buffer>
  --bypass-warning`) — já ficaram ~5 SOL presos por pular isso.
- **Programa errado criado por engano**: `solana program close <id> --bypass-warning`
  recupera o rent (feito com o 9BNW…, 1,905 SOL de volta).
- **Perda da upgrade authority = programa imutável para sempre.** A chave fria
  (`ERAo8v…`) é o single point of failure — custódia com o responsável; migração para
  multisig Squads é decisão pendente ([13-DECISOES](13-DECISOES-TECNICAS.md)).
- Dados on-chain (pools/tokens criados) NÃO são reversíveis — apenas pausáveis
  (`set_paused`) quando a instrução existir no fluxo.

## 6. Credenciais comprometidas (ordem de resposta)

1. Sessões: `logout-all` da conta (ou SQL em `auth_sessions`); conferir `auth_events`.
2. Senha: reset via fluxo de e-mail (revoga todas as sessões automaticamente).
3. `WEBHOOK_SECRET`/`MFA_TOTP_KEY`/senha do banco: rotacionar na origem + painel Vercel
   + redeploy (MFA_TOTP_KEY nova invalida segredos TOTP → re-cadastro dos admins).
4. Tesouraria quente (`D9GJjY…`): transferir fundos p/ carteira nova, trocar
   `SOLANA_TREASURY_SECRET_KEY`, redeploy.
5. Registrar o incidente em [11-ERROS](11-ERROS-E-SOLUCOES.md) com timeline.

## 7. Site fora do ar — árvore rápida

`FUNCTION_INVOCATION_FAILED` → ERR-001/ERR-002 (logs da função primeiro) ·
"Servidor indisponível" no front → ERR-007 (env.js) · 401 inesperado em tudo →
sessões/banco trocado (ERR-009) · 429 em holders → ERR-006 · deploy "não sobe" →
ERR-008. Sempre: `vercel logs` + `/health` + este runbook antes de mexer em código.
