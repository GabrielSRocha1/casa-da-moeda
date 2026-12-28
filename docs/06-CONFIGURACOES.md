# 06 — Configurações (variáveis de ambiente)

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> Fonte da verdade: `backend/src/config/env.ts` (validação zod; boot falha com config
> inválida). **NUNCA** commitar valores reais — `.env*` está no `.gitignore` (exceto
> `.env.example`). Em produção, configurar no painel da Vercel (marcar segredos como
> **Sensitive**; lembrando que Sensitive é write-only — guarde cópia no gerenciador de
> senhas do responsável).

## Núcleo

| Variável | Default | Propósito |
|---|---|---|
| `NODE_ENV` | development | production ativa exigências extras (abaixo) |
| `PORT` | 3333 | porta do server residente |
| `LOG_LEVEL` | info | pino |
| `DATABASE_URL` | `pglite://./data/pglite` | ver [04-BANCO](04-BANCO-DE-DADOS.md) (prod: pooler 6543) |
| `DATABASE_SSL` | false | true em Supabase |
| `CORS_ORIGINS` | `*` | csv de origens; restringir é pendência ([08](08-SEGURANCA.md)) |
| `WEBHOOK_SECRET` | dev fixo | **obrigatório em prod, ≥16 chars, ≠ default** |
| `RATE_LIMIT_ENABLED` | true | desliga rate-limits (só p/ testes) |
| `TRUST_PROXY` | false | forçado true na Vercel (IP real p/ throttle/audit) |

## P2P / Pix

`P2P_FEE_BPS`(690 = 6,9%) · `P2P_MIN_FIAT`(20) · `P2P_MAX_FIAT`(50000) · `ORDER_TTL_MINUTES`(40)
(defaults desde 2026-12-21; antes 150 e 15, depois 500. O site tem os mesmos valores fixos em
`index.html` — `P2P_FEE`, `MIN_BRL`, `MAX_BRL`, `PAY_EXPIRY_SECONDS` — e precisa mudar junto)
· `AUTO_SETTLE`(false — PAID já dispara entrega) · `WALLET_NETWORKS`(`solana,evm`) ·
`PIX_KEY`/`PIX_MERCHANT_NAME`/`PIX_MERCHANT_CITY` (dados do BR Code) ·
`P2P_FOUR_EYES`(auto — dupla aprovação da confirmação de pagamento; liga com 2+ admins) ·
`P2P_VERIFY_MANUAL_DELIVERY`(true em produção — confere na rede a entrega manual).

## Segurança (padrões de 2026-12-21)

`MFA_REQUIRED_FOR_ADMIN`(true em produção, false em dev/test) · `ADMIN_SESSION_HOURS`(12) ·
`CORS_ORIGINS`(`*`; em produção `*` vira `PUBLIC_ORIGINS`) ·
`PUBLIC_ORIGINS`(`https://www.kiryatbit.com,https://kiryatbit.com`). Valor gravado no painel
da Vercel VENCE o padrão: `MFA_REQUIRED_FOR_ADMIN=false` lá desliga a exigência.

**Pix por chave:** com `PIX_KEY` real, o provedor ativo é `PIX_CHAVE` — cada ordem gera um BR
Code de verdade (chave + valor + txid próprios) e o dinheiro cai direto na conta da chave. Só o
valor de sandbox (`pix-sandbox@casadamoeda.dev`, default de dev/test) mantém `SIMULATED_PIX`.
O provedor ativo aparece em `GET /api/custody` (`pixProvider`). Não há PSP: quem confirma o
recebimento é o operador, pelo painel `admin-pix` (contas em `ADMIN_EMAILS`) ou via
`PATCH /api/p2p/orders/:id/status` com `x-webhook-secret`. Produção: `PIX_KEY` = CNPJ da
empresa, só dígitos (definido em 2026-12-21).

## Preços / Solana (leitura)

`PRICE_FEED_MODE`(live|simulated) · `PRICE_FEED_INTERVAL_MS`(15000; serverless mínimo
15 s) · `FX_SPREAD_BPS`(190 = 1,9% somado ao câmbio USD→BRL antes de converter o preço dos
tokens nativos para reais; o site repete o valor em `FX_SPREAD` no `index.html`) · `SOLANA_RPC_URL`(mainnet-beta pública — **produção precisa de RPC dedicada**,
senão holders toma 429)

## Custódia P2P (dispatcher)

| Variável | Default | Propósito |
|---|---|---|
| `DISPATCHER_MODE` | auto | auto = real se houver keypair; `solana` força; `simulated` força mock |
| `SOLANA_DISPATCH_RPC_URL` / `SOLANA_DISPATCH_CLUSTER` | devnet | rede da ENTREGA (separada do preço!). **Produção = mainnet desde 2026-12-20** (antes estava devnet). Em mainnet os mints BDC/VRC/ESCT nativos entram sozinhos; a tesouraria precisa TER saldo desses tokens |
| `SOLANA_TREASURY_KEYPAIR_PATH` | — | arquivo local (gitignored, `backend/.secrets/`) |
| `SOLANA_TREASURY_SECRET_KEY` | — | **base58** (Vercel). ⚠️ Array JSON aqui derruba as rotas (`Non-base58 character`) — array é só p/ CLI |
| `SOLANA_TOKEN_MINTS` | — | mapa `SYMBOL:mint` por cluster |

## Factory (cofre on-chain)

`FACTORY_RPC_URL`(devnet) · `FACTORY_CLUSTER`(devnet) · `FACTORY_PROGRAM_ID`(default =
address do IDL; produção usa `DDR4r…` mainnet) · `FACTORY_BUYER_KEYPAIR_PATH` /
`FACTORY_BUYER_SECRET_KEY`(default = tesouraria) · `FACTORY_QUOTE_MINT`(USDC real em
mainnet: `EPjF…`) · `FACTORY_CASA_RECIPIENT`(carteira que recebe o 1% da Casa)

**Rede do SITE segue o backend:** no build, `frontend/scripts/env.mjs` copia
`FACTORY_CLUSTER`/`FACTORY_PROGRAM_ID`/`FACTORY_QUOTE_MINT` para o `env.js` como
`SOLANA_CLUSTER`/`VERUM_PROGRAM_ID`/`QUOTE_MINT` (dados públicos). O navegador usa a RPC
padrão da rede ou `SOLANA_PUBLIC_RPC_URL` (opcional — NUNCA colocar aqui a RPC do backend,
porque vai para o navegador). `rpcUrl` em `/api/factory/status` e `/api/custody` sai só com o
host (sem a chave do provedor).

Sem keypair de comprador → rotas `/api/factory` **não são montadas**.

## E-mail / SMS

`SMTP_HOST`(smtp.zoho.com) · `SMTP_PORT`(465) · `SMTP_SECURE`(true) · `SMTP_USER` ·
`SMTP_PASS` · `MAIL_FROM` · `TWILIO_ACCOUNT_SID` · `TWILIO_AUTH_TOKEN` ·
`TWILIO_VERIFY_SERVICE_SID`
**Em produção os 5 (SMTP_USER/PASS + trio Twilio) são OBRIGATÓRIOS** (boot falha).
Dev sem credenciais: códigos saem no console. `VERIFY_CODE_TTL_MINUTES`(10) ·
`VERIFY_MAX_ATTEMPTS`(5) · `VERIFY_RESEND_COOLDOWN_SECONDS`(60) ·
`REGISTER_EMAIL_CODE_REQUIRED`(**true** — cadastro exige o código de 6 dígitos enviado
ao e-mail; desligar apenas em teste) ·
`PHONE_VERIFICATION_REQUIRED` (frontend, via env.js)

## KYC / Admin / Acesso

`KYC_API_URL` + `KYC_API_KEY` (presentes → provedor automático HTTP; ausentes → revisão
manual) · `KYC_REQUIRED_FOR_P2P`(false) · `ADMIN_EMAILS`(csv — admin KYC + fallback
superadmin KUSP) · `CONTRATO_EMAILS`(csv — gate da página do contrato)

⚠️ `ADMIN_EMAILS`/`CONTRATO_EMAILS` **vazios negam todo mundo** — primeiro setup de um
ambiente novo precisa defini-los ([ERR-003](11-ERROS-E-SOLUCOES.md#err-003)).

## Segurança admin (MFA/throttle)

| Variável | Default | Propósito |
|---|---|---|
| `MFA_TOTP_KEY` | — | 32 bytes (base64/hex) que cifram segredos TOTP. Sem ela, CADASTRO de MFA é negado. Gerar: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `MFA_REQUIRED_FOR_ADMIN` | false | ligar SÓ depois dos admins cadastrarem TOTP (senão auto-bloqueio) |
| `AUTH_THROTTLE_ENABLED` | true | trava anti força bruta persistida |

## KUSP

`KUSP_ENABLED`(true) · `KUSP_ORACLE_SECRET_KEY`(seed ed25519; sem ela publica NÃO
assinado) · `KUSP_SUPERADMIN_EMAILS`(vazio → usa ADMIN_EMAILS) ·
`KUSP_PRICE_MAX_AGE_MINUTES`(1440) · `KUSP_APPROVAL_THRESHOLD_BASE`(1.000.000,00 em
centavos) · `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE`(0=∞) ·
`KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE`(0=∞)

`KIRYAT_SCAN_URL` · `KIRYAT_IDENTITY_URL` (opcionais; endereço https do Kiryat Scan e do Identity & Trust — entregues só a `ADMIN_EMAILS` para a home mostrar os links "Scan"/"Identity"; vazio = link não aparece)

## Frontend (allowlist pública gerada em `assets/env.js` por `frontend/scripts/env.mjs`)

`SUPABASE_URL` · `SUPABASE_ANON_KEY` (publishable — chave de CLIENTE, não é segredo de
servidor) · `API_URL` (deploy força `''` same-origin; URLs absolutas são ignoradas) ·
`PHONE_VERIFICATION_REQUIRED` · `POOL_API_URL` (obsoleta p/ histórico — mantida por
compat). Nada além da allowlist entra no env.js; `SUPABASE_SERVICE_ROLE_KEY` NUNCA.

## Arquivos de configuração

| Arquivo | Papel |
|---|---|
| `backend/.env` | dev local (gitignored) |
| `backend/.env.example` | catálogo de variáveis com placeholders (ver abaixo) |
| `vercel.json` | build, função, rewrites, includeFiles (IDLs/drizzle) |
| `.vercelignore` | exclui workspaces Anchor, docs, supabase, tests do deploy |
| `frontend/tailwind.config.js` | paleta/fontes; **content precisa listar cada página** que usa classes utilitárias (senão purge remove) |
| `backend/drizzle.config.ts` | schemas (array) + pasta de migrations |

⚠️ Armadilhas de `.env` já tropeçadas: valor com `#` precisa de aspas; senha com `@` na
connection string vira `%40`; `vercel env pull` devolve `[SENSITIVE]` para variáveis
Sensitive (não dá para ler de volta — use a API pública da aplicação ou o painel).

## Pendências de validação

- Valores efetivos em produção (painel Vercel) de: `KYC_REQUIRED_FOR_P2P`,
  `SOLANA_RPC_URL`/`FACTORY_RPC_URL` (dedicadas?), `CORS_ORIGINS`, projeto Supabase do
  `DATABASE_URL` — **PENDENTE DE VALIDAÇÃO** (Sensitive/consulta ao painel).

## Ambiente de integração local (Bit + Ident + Scan)

Ver [integracao/README.md](../integracao/README.md). Usa arquivos próprios em `integracao/.local/` e **não** lê `backend/.env`. Atenção: o `backend/.env` de desenvolvimento pode apontar para o banco remoto — `npm run dev:api` grava onde ele apontar.

## Integração com o Kiryat Ident (registro de tokens)

| Variável | Uso |
|---|---|
| `IDENT_ENABLED` | liga o envio (padrão `false`) |
| `IDENT_API_URL` | URL base do Ident; https obrigatório em produção |
| `IDENT_CLIENT_ID` | identificador do cliente de serviço |
| `IDENT_CLIENT_PRIVATE_KEY` | chave Ed25519 em PEM, só no servidor |

API por token (Fase 12), no Scan: `KIRYAT_API_KEYS_FILE` (JSON com `id`, `sha256`, `limit`, `scopes`; guarda só o SHA-256 da chave), `KIRYAT_ACCESS_LOG=1` (log por requisição, sem IP nem query), `KIRYAT_SCAN_RATE` (limite público, já existente).

Provedores externos (Fase 11), no Scan: `KIRYAT_HELIUS_KEY_FILE`, `KIRYAT_JUPITER_KEY_FILE`, `KIRYAT_BIRDEYE_KEY_FILE` (segredos; só os NOMES aqui; a chave vai em cabeçalho, nunca em URL) e `KIRYAT_PROVIDER_LOG=1` (log por chamada).

Motor de preço (Fase 10): no Scan `KIRYAT_PRICE_SERVE_STALE_SECONDS` (padrão 240; devolve o último relatório enquanto recalcula — ERR-021), `KIRYAT_PRICE` (provedores: `jupiter,raydium,dexscreener,birdeye`; exige `KIRYAT_POOLS`), `KIRYAT_BIRDEYE_KEY_FILE` (segredo; só o NOME aqui), `KIRYAT_PRICE_MIN_LIQUIDITY_USD`, `KIRYAT_POOL_MAX_PER_TOKEN`; no Ident, `kiryat-scan` em `KIRYAT_PRICE_SOURCES` (usa `KIRYAT_SCAN_URL`).

Pools AMM (Fase 09): no Scan `KIRYAT_POOLS` (fontes: `raydium,dexscreener,jupiter`), `KIRYAT_POOL_TOKENS`, `KIRYAT_POOL_SYNC_SECONDS`; no Ident `KIRYAT_SCAN_URL` (endereço público do Scan; sem credencial). Todas opcionais; vazias = desligado.

Ligado sem as três últimas, o backend recusa iniciar. No Scan: `KIRYAT_IDENT_URL`, `KIRYAT_IDENT_CLIENT_ID` e `KIRYAT_IDENT_CLIENT_KEY_FILE` (ou `KIRYAT_IDENT_CLIENT_KEY`), as três juntas ou nenhuma. Com elas, o Scan sincroniza a identidade dos tokens: `KIRYAT_REGISTRY_SYNC_SECONDS` (padrão 300), `KIRYAT_REGISTRY_FILE` (onde guardar o estado conferido; padrão dentro de `KIRYAT_DATA_DIR`) e `KIRYAT_LOGO_HOSTS` (hosts de onde o Scan pode baixar metadados e logo; vazio = nenhum arquivo externo é buscado). Índice por token (opcional): `KIRYAT_INDEX_TOKENS` (mints, separados por vírgula), `KIRYAT_INDEX_POLL_SECONDS` (padrão 30) e `KIRYAT_INDEX_RECONCILE_MINUTES` (padrão 60; 0 desliga); usa os endpoints da rede `solana` de `KIRYAT_NETWORKS` e grava em `<KIRYAT_DATA_DIR>/token-index`.

## Kiryat Global Data API (`/v1`)

`GLOBAL_DATA_ENABLED` (padrão `false`), `GLOBAL_DATA_MINTS`, `GLOBAL_DATA_LOGOS`, `GLOBAL_DATA_MAX_AGE_SECONDS` (120), `GLOBAL_DATA_REFRESH_SECONDS` (15), `GLOBAL_DATA_RPC_URL`, `GLOBAL_DATA_SECRET_KEY` (**segredo**, 32 bytes; sem ela os webhooks ficam desligados), `GLOBAL_DATA_REQUIRE_TLS` (ligado em produção; não pode ser desligado lá), `GLOBAL_DATA_ANON_LIMIT_PER_MINUTE` (120), `GLOBAL_DATA_PUBLIC_URL`, `GLOBAL_DATA_USD_MINTS` (dólar de teste; recusado em mainnet).

Na Vercel, `TRUST_PROXY=true` é obrigatório quando o TLS é exigido (a configuração é recusada sem ele, para não virar laço de redirecionamento). `vercel.json` reescreve `/v1/:path*` para a função. Tabela completa em [KIRYAT_GLOBAL_DATA_API.md §6](KIRYAT_GLOBAL_DATA_API.md).

## Kiryat Global Price (2026-12-22) — opcionais

| Variável | Onde | Para quê |
|---|---|---|
| `KIRYAT_PRICE_PROGRAM_ID` | backend | endereço do programa `kiryat_price` na rede de `FACTORY_CLUSTER`; liga `/v1/tokens/{mint}/feed` |
| `KIRYAT_PRICE_UPDATER_SECRET_KEY` | backend (Sensitive) | chave que **só paga taxa** das transações `update`; sem ela o serviço só lê |
| `KIRYAT_GLOBAL_PRICE_PROGRAM` | Kiryat Scan | endereço do `kiryat_price` na rede do Scan (hoje não existe na mainnet) |
| `KIRYAT_VAULT_PROGRAM` | Kiryat Scan | programa do cofre (padrão: `verum_protocol` da mainnet) |

## Kiryat Global Connect (`kiryat-connect/`, Fase 3 — não publicado)

Arquivo na VPS: `/etc/kiryat/connect.env` (modelo em `deploy/vps/connect.env.example`). Só nomes; nenhum valor é segredo,
exceto o conteúdo do arquivo apontado por `KIRYAT_CONNECT_HELIUS_KEY_FILE`.

`KIRYAT_CONNECT_CLUSTER` · `KIRYAT_CONNECT_HELIUS_KEY_FILE` · `KIRYAT_CONNECT_RPC_URLS` · `KIRYAT_CONNECT_DATA_FILE` ·
`KIRYAT_CONNECT_SCAN_SECONDS` · `KIRYAT_CONNECT_IDENT_URL` · `KIRYAT_CONNECT_SCAN_URL` · `KIRYAT_CONNECT_PROGRAM` · `HOST` · `PORT`.
Fase 5: `KIRYAT_CONNECT_RATE_LIMIT` · `KIRYAT_CONNECT_KEY_RATE_LIMIT` · `KIRYAT_CONNECT_API_KEYS_FILE` · `KIRYAT_CONNECT_TRUST_PROXY` ·
`KIRYAT_CONNECT_HISTORY_FILE` · `KIRYAT_CONNECT_PUBLIC_URL`. O arquivo de chaves guarda só o SHA-256 de cada chave.
Fase 7: `KIRYAT_CONNECT_ADMIN_PORT` · `KIRYAT_CONNECT_ADMIN_KEYS_FILE` · `KIRYAT_CONNECT_ALERTS_FILE` · `KIRYAT_CONNECT_INTEGRATIONS_FILE`. A área administrativa escuta só em `127.0.0.1`.
Descrição de cada uma em [kiryat-connect/README.md](../kiryat-connect/README.md).
