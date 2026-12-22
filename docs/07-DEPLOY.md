# 07 — Deploy

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> Todos os comandos abaixo foram executados neste repositório/infra, exceto onde
> marcado **PENDENTE DE VALIDAÇÃO**.

## 1. Requisitos de ambiente

| Alvo | Requisito |
|---|---|
| Backend/site | Node **≥ 20.10** (engines; produção usa 22), npm |
| Dev Windows | Git Bash/PowerShell funcionam para tudo exceto on-chain |
| On-chain (build/deploy de programa) | **WSL Ubuntu-24.04** com Rust + Agave **4.4.2** (ver §8) |
| Banco dev | nenhum (PGlite embutido) |

## 2. Instalação

```bash
# na raiz do repo (workspaces frontend+backend)
npm ci --include=dev
# supabase (testes das migrations legadas) não é workspace:
npm --prefix supabase install        # (script: npm run setup faz os dois)
```

## 3. Ambiente local (desenvolvimento)

```bash
# Backend (porta 3333; PGlite em ./backend/data por default — não precisa de Postgres)
cd backend && npm run dev            # tsx watch; migra+seed no boot

# Frontend (porta 5173; gera env.js e serve estático + tailwind --watch)
cd frontend && npm run dev

# Banco em memória (ex.: smoke rápido sem sujar disco)
DATABASE_URL=memory:// npm run dev
```

- `backend/.env` local controla credenciais de dev (gitignored). Sem SMTP/Twilio os
  códigos de verificação saem no console do backend.
- CSS: `assets/app.css` é gerado — editar `tailwind.config.js`/HTML e rodar
  `npm run build:css` (ou `npx -y tailwindcss@3.4.17 -c tailwind.config.js -i
  src/tailwind.css -o assets/app.css --minify` se o bin não estiver instalado).
  **Página nova → adicionar ao `content` do tailwind.config.js.**

## 4. Homologação

Não existe ambiente de homologação dedicado. Previews da Vercel são criados por push,
mas o `DATABASE_URL` de **Preview** já apontou para banco quebrado — estado atual
**PENDENTE DE VALIDAÇÃO** antes de confiar em previews para teste de banco.

## 5. Produção (Vercel)

- **Projeto**: `casa-da-moeda` (team gabriiels-projects) · **Domínios**:
  `www.kiryatbit.com`, `kiryatbit.com`, `casa-da-moeda.vercel.app`.
- **⚠️ Branch de produção = `feat/backend-onchain-bridge`** (a `main` está ~12 commits
  atrás e sem KUSP). Push na branch gera deploy; **para garantir produção do HEAD use a
  CLI** (ver armadilha abaixo).
- **Build** (`vercel.json`): install `npm ci --include=dev` → `npm run vercel-build` =
  build backend (tsc + copy-idl) → build:css frontend → `env.mjs` (gera env.js) →
  `vercel-static.mjs` (frontend→public). Função: `api/index.mjs` (maxDuration 60 s,
  includeFiles drizzle+IDLs). `cleanUrls: true` (páginas sem `.html`).

### Comandos (CLI já autenticada e linkada via `.vercel/project.json`)

```bash
# A PARTIR DA RAIZ DO REPO (o link não está em backend/)
npx vercel --prod          # deploy de produção do código ATUAL (o comando correto)
npx vercel ls casa-da-moeda
npx vercel inspect <url-do-deploy>
npx vercel logs https://www.kiryatbit.com --json
```

**⚠️ ARMADILHAS (ambas já causaram incidente):**
1. O botão **"Redeploy"** do painel (e `vercel redeploy`) reusa o commit do deploy
   antigo — NÃO publica seu último push. Para código novo: `vercel --prod` ou
   "Promote to Production" no deploy do commit certo.
2. Mudança de variável de ambiente **só vale após novo deploy**.

### Variáveis de ambiente (painel Vercel)

Checklist mínimo de produção (detalhe em [06-CONFIGURACOES](06-CONFIGURACOES.md)):
`DATABASE_URL` (pooler **6543**, Sensitive) · `DATABASE_SSL=true` · `WEBHOOK_SECRET` ·
SMTP (2) + Twilio (3) · `ADMIN_EMAILS` · `CONTRATO_EMAILS` · `SOLANA_RPC_URL` (RPC
dedicada) · FACTORY_* (mainnet: `FACTORY_CLUSTER=mainnet`, `FACTORY_PROGRAM_ID=DDR4r…`,
`FACTORY_RPC_URL`, `FACTORY_QUOTE_MINT=EPjF…`, `FACTORY_CASA_RECIPIENT`) ·
`SOLANA_TREASURY_SECRET_KEY` (**base58**, Sensitive) · opcionais MFA/KUSP.

### Domínio/DNS/SSL

Domínios atribuídos ao projeto na Vercel; SSL automático (certificado gerenciado pela
Vercel). Configuração do registrador/DNS: **PENDENTE DE VALIDAÇÃO** (gerenciada pelo
responsável; não visível pelo repo).

## 6. Banco e migrações no deploy

- Migrations aplicam **no cold start** (lock `pg_try_advisory_lock`; pode pular p/ o
  próximo cold start — comportamento esperado).
- Mudança grande de schema: aplicar manualmente ANTES do deploy:
  `cd backend && DATABASE_URL='<session pooler 5432>' DATABASE_SSL=true npm run db:migrate`
- Banco novo do zero: ver [14-RECUPERACAO](14-RECUPERACAO-E-ROLLBACK.md#reconstrucao-do-banco).

## 7. Pós-deploy: verificação de saúde

```bash
curl https://www.kiryatbit.com/health            # {"status":"ok","database":"postgres",...}
curl https://www.kiryatbit.com/api/factory/status # programId/cluster/signer esperados
curl -X POST https://www.kiryatbit.com/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"probe@exemplo.com","password":"x"}'   # 401 JSON limpo = app ok + migrations ok
```
Um `FUNCTION_INVOCATION_FAILED` (página da plataforma, não JSON) = crash no boot — ver
[ERR-001](11-ERROS-E-SOLUCOES.md#err-001). CDN pode servir HTML cacheado logo após o
deploy — teste com cache-buster `?v=<timestamp>`.

Logs: `npx vercel logs https://www.kiryatbit.com --json` (ou painel → Functions).

## 8. Deploy on-chain (programas Solana) — fora da Vercel

Executar no **WSL Ubuntu-24.04**. Regras aprendidas a caro preço
([ERR-004/005](11-ERROS-E-SOLUCOES.md#err-004)):

```bash
# Toolchain OBRIGATÓRIA (o default 2.3.13 gera binário rejeitado pelo cluster):
agave-install init 4.4.2
# Build (SBPFv3; conferir Flags 0x3):
cd backed-token-factory && cargo build-sbf --arch v3
readelf -h target/deploy/verum_protocol.so | grep Flags   # => 0x3

# UPGRADE (programa existente): passe o ENDEREÇO, nunca o keypair local
solana program deploy target/deploy/verum_protocol.so \
  --program-id 2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG \
  --upgrade-authority ~/.config/solana/id.json
# Se o binário cresceu: solana program extend <PROGRAM_ID> <bytes extras>
# Deploy FALHOU? Recupere o rent do buffer: solana program close <BUFFER> --bypass-warning

# IDL (rodar DENTRO de programs/verum_protocol): anchor idl build
# e copiar o json para backend/src/modules/factory/idl/
```

Mainnet: binário byte-idêntico ao devnet; `declare_id!` do build de mainnet = `DDR4r…`
(NUNCA mudar o id no source de devnet). A chave de deploy (fria, `ERAo8v…`) fica com o
responsável — o agente prepara comandos, o responsável executa.
Armadilhas WSL: `/tmp` é tmpfs (some com hibernação) — artefatos em `/root/…`; `$VAR`
não expande de forma confiável em `wsl.exe bash -lc` — caminhos absolutos inline.

## 9. Workers / agendados / webhooks

- **Não há workers nem cron**: tudo roda no request (serverless) ou no processo
  residente (dev). Preço: tick sob demanda (mín. 15 s entre atualizações).
- Webhook de entrada: `PATCH /api/p2p/orders/:id/status` com `x-webhook-secret`
  (liquidação P2P). Seeds KUSP rodam no boot em background (não derrubam o boot).

## 9-A. Kiryat Scan (projeto Vercel separado)

O Scan fica em `kiryat-scan/` e **não** entra no deploy do site (`.vercelignore` da raiz). Deploy próprio: novo projeto na Vercel com *Root Directory* `kiryat-scan`, domínio dedicado (ex.: `scan.kiryatbit.com`) e a variável `KIRYAT_NETWORKS` (Sensitive). Não usa banco. Passos, variáveis e limites: `kiryat-scan/README.md`. **PENDENTE DE VALIDAÇÃO**: nunca foi publicado; só exercitado localmente (função compilada por HTTP).

## 9-B. Kiryat Identity & Trust (servidor residente)

Fica em `kiryat-identity-trust/` e **não** entra no deploy do site (`.vercelignore`). Precisa de processo residente com disco persistente (arquivo de dados + chave de assinatura); **não** roda em serverless como está. Variáveis e passos: `kiryat-identity-trust/README.md`. **PENDENTE DE VALIDAÇÃO**: nunca publicado.

## 10. Rollback

Resumo (procedimento completo em [14-RECUPERACAO-E-ROLLBACK](14-RECUPERACAO-E-ROLLBACK.md)):
1. **Instant Rollback** no painel da Vercel (ou "Promote" de um deploy anterior READY).
2. Flags de desativação sem deploy de código (requer redeploy p/ valer): `KUSP_ENABLED=false`,
   `MFA_REQUIRED_FOR_ADMIN=false`, `DISPATCHER_MODE=simulated`, `AUTH_THROTTLE_ENABLED=false`.
3. Código: `git revert` (nunca force-push na branch de produção).
4. Banco: migrations são aditivas; não há down-migrations — reverter exige SQL manual
   documentado caso a caso.
5. On-chain: upgrade do programa para o binário anterior (authority fria necessária).
