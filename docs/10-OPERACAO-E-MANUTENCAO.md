# 10 — Operação e Manutenção

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## Rotina de saúde

| O quê | Como | Esperado |
|---|---|---|
| API viva | `curl https://www.kiryatbit.com/health` | `{"status":"ok","database":"postgres"}` |
| Factory on-chain | `GET /api/factory/status` | programId `DDR4r…`, cluster mainnet, signer tesouraria |
| Logs de função | `npx vercel logs https://www.kiryatbit.com --json` | sem `FUNCTION_INVOCATION_FAILED` |
| Deploys | `npx vercel ls casa-da-moeda` | último Production = Ready |

Sinais de incidente conhecidos → consulte primeiro [11-ERROS-E-SOLUCOES](11-ERROS-E-SOLUCOES.md).

## Tarefas administrativas recorrentes

- **Revisão de KYC**: `www.kiryatbit.com/admin-kyc` (conta em `ADMIN_EMAILS`).
  Documentos somem do banco após a decisão.
- **KUSP**: `kusp.html` (papéis RBAC). Publicar preço de referência, registrar
  movimentos de tesouraria, aprovar propostas (maker-checker), processar resgates,
  gerar/publicar PoR. Fila de exceções de conciliação deve ficar vazia.
- **Auditoria**: consultas em `auth_events` (logins/admin) e `GET /api/kusp/audit` +
  `verify-chain` (integridade do hash encadeado).
- **Provisionar admin**: adicionar e-mail em `ADMIN_EMAILS` (Vercel) + conta via
  registro normal em produção (ou `backend/scripts/create-admin.ts` apontando para o
  banco CERTO — ver [ERR-009](11-ERROS-E-SOLUCOES.md#err-009)) + redeploy. Pedir ao
  admin para ativar MFA em `/seguranca`.
- **Tesouraria on-chain**: monitorar saldo SOL da quente `D9GJjY…` (taxas/ATAs;
  recomendação ~0,3–0,5 SOL) e os recebimentos da fria `ERAo8v…` (1% da Casa).
- **RPC**: monitorar quota da Helius; 429 em holders = RPC pública sendo usada
  (corrigir `SOLANA_RPC_URL`).

## Dados e retenção

- `kyc_documents`: efêmero por design (apagado na decisão).
- `auth_events` / `kusp_audit_log`: crescem indefinidamente; **política de retenção
  PENDENTE DE VALIDAÇÃO** (recomendado definir antes de volume real).
- `auth_sessions`: expiradas são limpas oportunisticamente a cada novo login do usuário.
- `auth_throttle`: linhas antigas são inócuas (janela 15 min); limpeza opcional.
- Tabelas órfãs (`token_configs`, `*_legacy`, views `dashboard_*`): candidatas a
  remoção APÓS confirmação do responsável — hoje são inofensivas e NÃO devem ser
  dropadas casualmente (migrations antigas referenciam).

## Manutenção de dependências

- Node: respeitar engines ≥20.10.
- `npm ci` sempre (lockfile é contrato — o override `rpc-websockets→uuid ^9` na raiz é
  CRÍTICO; removê-lo ressuscita o crash [ERR-001](11-ERROS-E-SOLUCOES.md#err-001)).
- Upgrade de `@solana/web3.js`/Anchor: rodar suíte + smoke devnet antes de produção.
- Tailwind fixado em 3.4.17 (CLI standalone via `npx -y tailwindcss@3.4.17`).

## Atualizando a documentação (processo obrigatório)

Ao concluir qualquer mudança relevante (ver CLAUDE.md §Manutenção):
1. Atualizar o(s) doc(s) afetado(s) desta pasta.
2. Registrar em [12-HISTORICO-DE-ATUALIZACOES](12-HISTORICO-DE-ATUALIZACOES.md) e no
   `CHANGELOG.md`.
3. Problema novo? Entrada em [11-ERROS-E-SOLUCOES](11-ERROS-E-SOLUCOES.md).
4. Comandos citados nos docs continuam válidos? (teste os que tocou).

## Contatos/responsável

Responsável pelo projeto: titular do repositório (GabrielSRocha1) — e-mail operacional
`verumcripto@gmail.com`; conta admin de produção `ceo@verumcrypto.com`. Chaves frias e
decisões de negócio ficam exclusivamente com o responsável.
