# 02 — Arquitetura

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## Visão macro

```
Navegador (HTML+JS nativo, Tailwind)                 Carteira (Verum/Phantom)
  │  fetch /api/* (Bearer em localStorage)             │ assina tx não-custodial
  ▼                                                    ▼
Vercel (www.kiryatbit.com) ────────────────────► Solana RPC (Helius/públicas)
  ├─ site estático  (public/, copiado de frontend/)    ▲
  └─ função api/index.mjs (Express compilado)          │ Anchor (@coral-xyz)
       │ pg (pooler 6543, SSL)                         │
       ▼                                               │
Supabase Postgres (RLS on, sem policies) ──────── programas on-chain
                                                   verum_protocol (devnet 2E4Dw / mainnet DDR4r)
Serviços externos: SMTP Zoho · Twilio Verify · Jupiter/DexScreener/GeckoTerminal
                   AwesomeAPI/er-api (USD-BRL) · Supabase Storage (token-assets)
```

- **Mesma origem**: na Vercel, site e API dividem o domínio (rewrites `/api/:path*` e
  `/health` → função). O `frontend/scripts/env.mjs` força `API_URL=''` em deploy —
  qualquer URL absoluta é ignorada (proteção contra o incidente do localhost, ver
  [11-ERROS](11-ERROS-E-SOLUCOES.md#err-007)).
- **Não-custodial**: compra/venda/criação de pool montam a transação no backend
  (`/api/factory/*-tx`), e o **usuário assina** na carteira. O backend só move fundos da
  própria tesouraria (dispatcher P2P custodial, se configurado).

## Monorepo (workspaces npm: `frontend`, `backend`)

```
casa-da-moeda-master-digital/
├── api/index.mjs            Adaptador serverless Vercel → Express (backend/dist)
├── vercel.json              Build/função/rewrites (outputDirectory: public)
├── scripts/vercel-static.mjs  Copia frontend/ → public/
├── frontend/                HTML + JS nativo (sem framework/bundler)
│   ├── *.html               index, login, seguranca, contrato, kusp, transparencia,
│   │                        admin-kyc, termos, privacidade
│   ├── assets/              auth.js (CMMDAuth), wallet-actions.js, otc-panels.js,
│   │                        i18n.js (PT/ES/EN), env.js (GERADO), app.css (GERADO),
│   │                        qrcode.min.js
│   └── scripts/env.mjs      Gera env.js com allowlist pública
├── backend/                 Express + TypeScript (ESM) + Drizzle
│   ├── src/app.ts           Composição (DI manual), middlewares, rotas
│   ├── src/server.ts        Processo residente (dev/standalone)
│   ├── src/config/env.ts    TODAS as envs validadas com zod
│   ├── src/db/              schema.ts + kusp-schema.ts + client.ts (pg/PGlite)
│   ├── src/modules/         auth, verification, kyc, p2p, b2b, tokens, wallet,
│   │                        holders, factory, cofre-fees, access, kusp
│   ├── src/middlewares/     security (helmet/cors/rate-limit), webhook-auth,
│   │                        admin-guard, error-handler, request-logger
│   ├── drizzle/             migrations 0000–0013 (+ hotfix fora do journal)
│   └── tests/               vitest + supertest (PGlite em memória)
├── backed-token-factory/    Workspace Anchor (6 programas; verum_protocol é o vivo)
├── mastter-factory/         Workspace Anchor do cofre antigo (BC3W)
├── supabase/                Migrations SQL legadas + testes PGlite (NÃO é workspace)
└── docs/                    Esta documentação + docs/kusp/ + docs/security/
```

## Backend — composição e boot

- `createApp()` (`src/app.ts`): injeção manual de dependências. Ordem de middlewares:
  `requestLogger → helmet → CORS → json 8 MB (só /api/kyc) → json 20 kB → rate limit global`.
  Guards reutilizáveis: `write` (rate), `verify` (rate), `webhook` (`x-webhook-secret`,
  timing-safe), `adminGuard` (Bearer + `ADMIN_EMAILS` + MFA opcional + auditoria).
- **Dois modos de execução:**
  - `src/server.ts` — processo residente (dev): migra (bloqueante) → seed → listen →
    feed de preços com `setInterval`.
  - `api/index.mjs` — serverless: bootstrap por cold start (cacheado), `migrate()` com
    `pg_try_advisory_lock` (não espera; instância concorrente pula e migra no próximo
    cold start), preços sob demanda por request. Falha de boot → zera cache e 500.
- Banco por URL: `postgres://` → pg Pool (prod) · `pglite://pasta` (dev) · `memory://`
  (testes). Ver [04-BANCO-DE-DADOS](04-BANCO-DE-DADOS.md).

## Frontend — padrões

- Sem framework: cada página é autocontida; estado de sessão via
  `localStorage['cmmd_session']` (token Bearer + cache do usuário) — `CMMDAuth`.
- `env.js` é **gerado** (nunca editar) com allowlist pública: `SUPABASE_URL`,
  `SUPABASE_ANON_KEY` (publishable), `API_URL`, `PHONE_VERIFICATION_REQUIRED`,
  `POOL_API_URL`.
- Web3 no cliente: `@solana/web3.js`/`spl-token` via esm.sh; provider de carteira na
  ordem `window.verum → verumWallet → solana.isVerum → phantom → solana`. A Verum tem
  `signTransaction` não-padrão (devolve bytes e descarta co-signers) — `_rawFromSigned`
  re-assina (ver [11-ERROS](11-ERROS-E-SOLUCOES.md#err-012)).
- i18n: dicionário PT→{ES,EN} com TreeWalker reversível; `data-i18n-skip` protege dados.

## Programas Solana

`verum_protocol` (Anchor 0.31.1) unifica 4 módulos sob um `declare_id!`:
`issuer/` (tokens lastreados, seed `btf_config`), `hook/` (transfer hook anti-baleia,
servido pelo `fallback`), `pool/` (liquidez, seeds `lp_config`/`lp_pool`), `vault/`
(cofre de cunhagem, seed `mf_pool`, taxa 2% fixa, supply pré-cunhado). Programas
legados (`backed_token_factory`, `custom_token_factory`, `custom_transfer_hook`,
`liquidity_pool`, `pool_stub` [dublê de teste], `mastter_factory`) permanecem no repo
como histórico/testes — o vivo é o `verum_protocol`.

**Build/deploy on-chain é FORA da Vercel** (`.vercelignore` exclui os workspaces
Anchor) e exige toolchain específica — ver [07-DEPLOY §On-chain](07-DEPLOY.md).

## Limites de confiança

1. **Navegador → backend**: Bearer em header; token em localStorage (XSS no front
   rouba sessão — mitigação: sem dependências de terceiros no runtime das páginas,
   CSP da API; cookies HttpOnly é decisão pendente, [13-DECISOES](13-DECISOES-TECNICAS.md)).
2. **Backend → banco**: conexão como owner (RLS não se aplica ao backend; bloqueia
   PostgREST anônimo).
3. **Webhooks de entrada**: segredo compartilhado `x-webhook-secret` (≥16 chars em prod).
4. **Backend → on-chain**: keypairs da tesouraria só via env/arquivo gitignored; o
   usuário final assina as próprias transações.
5. **Frontend → Supabase Storage**: upload direto com chave publishable (bucket
   `token-assets`, policies públicas limitadas, delete só nos primeiros 30 min).
