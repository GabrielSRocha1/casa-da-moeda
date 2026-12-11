# Casa da Moeda Master Digital (Kiryat Bit)

Plataforma de **utility tokens comunitários na Solana** com auto-custódia: ativos
nativos (Bode Coin, Verum Coin, Escoteiros Coin), Mesa OTC com Pix, cofre de cunhagem
on-chain (supply pré-cunhado, taxa 2%), protocolo de stablecoins (KUSP) com
transparência pública, KYC e painel administrativo.

- **Produção:** https://www.kiryatbit.com
- **📚 Documentação oficial:** [DOCUMENTACAO.md](DOCUMENTACAO.md) — comece por lá.
- **🤖 Regras de trabalho (humanos e IA):** [CLAUDE.md](CLAUDE.md) — leitura obrigatória
  antes de qualquer alteração.
- Estado REAL de cada funcionalidade (real × simulado × pendente):
  [docs/03-FUNCIONALIDADES.md](docs/03-FUNCIONALIDADES.md). Destaques honestos: o
  provedor **Pix é simulado** (nenhum PSP integrado); o **swap** usa cotação simulada;
  cunhagem/compra/venda no cofre são **on-chain reais em devnet** (mainnet deployada,
  UI ainda bloqueada).

## Stack

Frontend HTML+JS nativo + Tailwind (sem framework) · Backend Node ≥20.10 + Express +
TypeScript (ESM) + Drizzle · Postgres (Supabase em prod; PGlite em dev/teste) ·
Vercel (site estático + 1 função serverless, mesma origem) · Programas Anchor 0.31
(`verum_protocol`: devnet `2E4Dw…`, mainnet `DDR4r…`).

## Quickstart

```bash
npm ci --include=dev            # raiz (workspaces frontend+backend)

# Backend — porta 3333 (PGlite local; sem Postgres externo)
cd backend && npm run dev

# Frontend — porta 5173 (gera env.js + tailwind --watch + estático)
cd frontend && npm run dev

# Testes (não tocam rede nem Supabase)
cd backend && npm test          # vitest (145 na última execução completa)
npm --prefix supabase test      # migrations SQL legadas
```

Deploy, produção e on-chain: [docs/07-DEPLOY.md](docs/07-DEPLOY.md).
⚠️ Produção publica da branch **`feat/backend-onchain-bridge`** e exige `vercel --prod`
(o botão Redeploy NÃO publica código novo — [ERR-008](docs/11-ERROS-E-SOLUCOES.md#err-008)).

## Estrutura

```
frontend/            Site (index, login, seguranca, contrato, kusp, transparencia, admin-kyc…)
backend/             API Express (auth+MFA, KYC, P2P, factory on-chain, KUSP…) + migrations
api/index.mjs        Adaptador serverless (Vercel) do Express
backed-token-factory/  Workspace Anchor — verum_protocol (programa vivo) + legados
mastter-factory/     Workspace Anchor legado (cofre antigo)
supabase/            Migrations SQL legadas + testes
docs/                Documentação oficial (01–14 + kusp/ + security/)
```

## Antes de contribuir

1. Leia [CLAUDE.md](CLAUDE.md) (regras permanentes) e o doc da área que vai tocar.
2. Problema? Consulte [docs/11-ERROS-E-SOLUCOES.md](docs/11-ERROS-E-SOLUCOES.md) antes
   de corrigir — provavelmente já aconteceu.
3. Toda alteração relevante atualiza testes + documentação + [CHANGELOG.md](CHANGELOG.md).
4. Nunca commite segredos (`.env` é gitignored; só NOMES de variáveis na doc).
