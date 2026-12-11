# 09 — Testes

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## Backend (vitest + supertest; banco PGlite em memória — sem rede, sem Supabase)

```bash
cd backend && npm test          # suíte completa
npx vitest run tests/<arquivo>  # um arquivo
npm run typecheck               # tsc --noEmit
```

| Arquivo | Cobre |
|---|---|
| `api.test.ts` | Infra/segurança (500 genérico, rate limit), tokens/cotações, wallet, fluxo P2P completo (webhooks concorrentes, AUTO_SETTLE, falha on-chain → 502), B2B |
| `auth.test.ts` | Cadastro/login, flags de verificação, recuperação de senha |
| `admin-security.test.ts` | Matriz 401/403 admin, throttle (lock com senha certa → 429), MFA ponta a ponta (enroll/confirm/2 passos/recovery uso único/disable/status), política de senha, logout-all, `MFA_REQUIRED_FOR_ADMIN` |
| `kyc.test.ts` | CPF/CNPJ, submissão/qualificação de documento, revisão admin, gate `KYC_REQUIRED_FOR_P2P` |
| `kusp.test.ts` | RBAC, registry, oráculo (assinatura), tesouraria (idempotência/maker-checker), cobertura, resgates, PoR, auditoria hash-encadeada, API pública |
| `verification.test.ts` | Códigos de e-mail/telefone (TTL, cooldown, tentativas) |
| `cofre-fees.test.ts` / `partnerships.test.ts` | Rotas respectivas |
| `solana-dispatcher.test.ts` / `unit.test.ts` | Unitários (toBaseUnits; money/Pix BR Code/carteira/compliance/máquina de estados) |

- `tests/helpers.ts` (`buildTestApp`): sobe o app com `memory://`, migrations reais,
  seed, rate-limit HTTP desligado, `DISPATCHER_MODE=simulated` (testes NUNCA tocam
  rede/chain).
- **Última execução completa registrada: 2026-12-10 — 145/145 verdes** (10 arquivos).
  Após pequenas adições ao `admin-security.test.ts` no mesmo dia, o arquivo re-rodou
  7/7; **rode a suíte completa antes do próximo release**.

## Supabase legado

```bash
npm --prefix supabase test   # PGlite valida as migrations SQL 001/002 (RLS, papéis, payloads reais)
```

## Frontend

- `frontend/tests/` contém testes Python (`test_site.py`, `test_parceria.py` —
  navegador/payloads) e `mint-logic.test.js`. Execução via `frontend/scripts/run-tests.mjs`.
  **Estado de execução recente: PENDENTE DE VALIDAÇÃO** (não rodados nesta auditoria;
  dependem de Python/Playwright instalados).
- Smoke visual manual: subir `npm run dev` nos dois workspaces e exercitar os fluxos
  (ou screenshots via Chrome headless, como feito para o MFA).

## Programas on-chain

| Projeto | Como | Observação |
|---|---|---|
| `backed-token-factory` (verum_protocol e legados) | `cargo test -p verum_protocol` (unitários de math/invariantes; 44/44 na última execução registrada, 2026-12-06) · Mocha/TS em `tests/` via Anchor (localnet) · scripts `scripts/devnet/` p/ devnet real | `validate-2pct.mjs` é a referência da taxa 2% (10/10). `smoke-verum-4.mjs` usa assinatura ANTIGA do initialize_pool — não usar como referência |
| `mastter-factory` (legado) | `cargo test` (solana-program-test) + `scripts/localnet-e2e.sh` | mantido por histórico |

Build on-chain exige WSL + toolchain correta — ver [07-DEPLOY §8](07-DEPLOY.md).

## Política de testes (obrigatória — ver CLAUDE.md)

1. Toda correção de bug ganha **teste de regressão** (ex.: throttle, MFA, webhooks
   concorrentes já seguem isso).
2. Nunca apagar/afrouxar teste para "fazer passar"; nunca desativar validação de
   segurança para contornar erro.
3. Nunca registrar teste como aprovado sem executá-lo — anote o comando e o resultado
   em [12-HISTORICO](12-HISTORICO-DE-ATUALIZACOES.md).
4. Mudou rota/contrato? Atualize o teste correspondente E o consumidor no frontend.
5. Testes que precisariam de rede/chain real ficam em scripts separados (smoke`*.mjs`),
   nunca na suíte vitest.
