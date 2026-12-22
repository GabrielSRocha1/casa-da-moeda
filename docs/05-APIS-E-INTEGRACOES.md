# 05 — APIs e Integrações

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> Formato de resposta: `{ data, meta? }` em sucesso; `{ error: { code, message,
> details?, requestId } }` em erro. Guardas: **(B)** Bearer · **(A)** adminGuard
> (Bearer + `ADMIN_EMAILS` + MFA quando exigido + auditoria) · **(W)** header
> `x-webhook-secret` · **(R)** papel KUSP (RBAC) · *(rl)* apenas rate-limit.

## API própria (Express — mesma origem em produção)

### Infra
- `GET /health` — ping do banco. `GET /api` — índice. `GET|POST /api/p2p/admin/orders…` — painel do operador (admin): lista, `confirm-payment`, `deliver` (`{txHash}` = entrega manual) e `cancel`; consumidor: `admin-pix.html`. `GET /api/custody` — modo do dispatcher, rede da entrega e `pixProvider` (`PIX_CHAVE`/`SIMULATED_PIX`); `rpcUrl` só com o host.
- `GET /api/geo` — `{ country }` do IP (header `x-vercel-ip-country` da borda da Vercel;
  `null` fora dela). Consumido por `frontend/assets/geo.js` para idioma automático e DDI
  sugerido — conveniência de UI, nunca segurança.

### Auth (`/api/auth`)
`POST /register` *(rl; exige `cpfCnpj` válido — dígitos verificadores, 1 documento por
conta — e `emailCode` de 6 dígitos obtido em `/api/verification/email/send` quando
`REGISTER_EMAIL_CODE_REQUIRED`, o padrão; conta nasce com `emailVerified=true`)* ·
`POST /login` *(rl; throttle; pode devolver `{mfaRequired,
pendingToken}`)* · `POST /mfa/verify` *(rl; Bearer pendente)* · `GET /mfa/status` (B) ·
`POST /mfa/totp/enroll|confirm|disable` (B + senha) · `POST /reset-password` *(rl)* ·
`GET /me` (B) · `POST /logout` (B) · `POST /logout-all` (B)

### Verificação (`/api/verification`) *(rl)*
`POST /email/send|confirm` · `POST /phone/send|confirm`

### KYC (`/api/kyc`)
`POST /submit` (B) · `GET /status` (B) · `GET /admin/pending` (A) ·
`GET /admin/:userId/document?kind=document|selfie` (A, auditado) ·
`POST /admin/:userId/review` (A, auditado)

### P2P (`/api/p2p`)
`POST /orders` *(rl write; Bearer+KYC se `KYC_REQUIRED_FOR_P2P`)* · `GET /orders/:id` ·
`POST /orders/:id/cancel` *(rl)* · `PATCH /orders/:id/status` (W — confirmação de pagamento)

### Tokens/Carteira/Holders
`GET /api/tokens` · `GET /api/tokens/:symbol` · `GET /api/tokens/:symbol/activity`
(RPC, cache 30 s) · `POST /api/wallet/validate` · `GET /api/holders/:mintOrSymbol`
*(rl; exige RPC dedicada p/ não tomar 429)*

### B2B (`/api/b2b`)
`GET /tokens/categories` · `POST /tokens/create` *(rl)* · `GET /tokens/requests/:id` ·
`POST /partnerships` *(rl)*

### Factory / cofre on-chain (`/api/factory` — só monta com keypair configurada)
Leitura: `GET /status | /markets | /pools | /pool/:mint | /pool/:mint/history |
/holders/:mint`.
Custodial (W + rl): `POST /pool | /buy | /sell | /paused`.
Não-custodial (sem guard — monta tx p/ o USUÁRIO assinar): `POST /pool-tx | /buy-tx |
/sell-tx`. · `POST /kusp-register` (sem guard; cria ativo DRAFT no KUSP).

### Cofre-fees (`/api/cofre-fees`)
`GET /:mint` · `POST /` (W; write-once por mint)

### Acesso restrito
`GET /api/access/contrato` (B) — 200 se e-mail ∈ `CONTRATO_EMAILS`.
`GET /api/access/ferramentas` (B) — 200 `{allowed, tools:{scan,identity}}` se e-mail ∈ `ADMIN_EMAILS`; 403 `ADMIN_FORBIDDEN` caso contrário. `tools` traz os endereços de `KIRYAT_SCAN_URL`/`KIRYAT_IDENTITY_URL` (só http/https; senão `null`).

### KUSP admin (`/api/kusp`, todos (B)+(R))
`/dashboard` · `/roles` (+`grant|revoke` superadmin) · `/issuers` · `/assets` (+revisions)
· `/chains` · `/rpc-endpoints` · `/deployments` (+`sync-supply`, supply manual/history) ·
`/oracle/*` (publish/latest/history/revoke) · `/treasury/*` (accounts/movements/balances)
· `/approvals` (maker-checker) · `/investments/*` · `/reserve/*` (policy/compute/
snapshots) · `/redemptions/*` (máquina de estados) · `/por/*` · `/alerts` ·
`/exceptions` · `/audit` (+verify-chain)

### KUSP público (`/api/kusp/public`, sem auth)
`/assets` · `/assets/:code` · `/assets/:code/price|supply|reserves|por-history|
price-history` · `/status`

## Compatibilidade de contrato de API

Antes de alterar formato de rota existente, verifique os consumidores: as páginas do
frontend chamam as rotas diretamente (grep por `fetch(`/`callApi(`); `kusp.html` cobre
quase todo o `/api/kusp`. Mudanças de payload exigem atualização casada do frontend —
documentar em [12-HISTORICO](12-HISTORICO-DE-ATUALIZACOES.md).

## Integrações externas (saída)

| Serviço | Uso | Onde | Falha → |
|---|---|---|---|
| Jupiter `lite-api.jup.ag` | Preço USD dos nativos | backend `live-price-feed` + index.html | fallback DexScreener |
| DexScreener | Preço fallback (BDC quase sempre) | backend | mantém último preço |
| GeckoTerminal | OHLCV 24h (gráficos) | index.html | gráfico some/placeholder |
| AwesomeAPI / open.er-api | Câmbio USD→BRL | backend | último câmbio conhecido |
| RPC Solana mainnet (`SOLANA_RPC_URL`) | Preço/atividade/holders | backend | holders 429 sem RPC dedicada |
| RPC devnet Helius (`SOLANA_DISPATCH_RPC_URL`, front `RPC_DEVNET`) | Dispatcher, assinaturas no cliente | backend + wallet-actions.js | operações falham com retry/backoff |
| SMTP Zoho | Códigos de e-mail | verification | console sender (dev) |
| Twilio Verify | SMS | verification | console verifier (dev) |
| Supabase Storage `token-assets` | Logo/metadata de token | contrato.html (direto do browser) | criação de token falha na etapa de identidade |
| esm.sh | web3.js/spl-token no browser | wallet-actions.js | ações de carteira indisponíveis |

## Programas on-chain (IDs canônicos)

| Programa | ID | Rede | Status |
|---|---|---|---|
| `verum_protocol` | `2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG` | devnet | ATIVO (25 instruções após remoção do módulo custom) |
| `verum_protocol` | `DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn` | mainnet | LIVE (deploy 2026-12-10; authority fria `ERAo8v…`) |
| `mastter_factory` | `BC3WUYCqQiBPW2MiBeJjQrRrHBjfZsQfdGzvvEbKy5p7` | devnet | legado (cofre antigo) |
| `backed_token_factory` / `custom_token_factory` / `custom_transfer_hook` / `liquidity_pool` | `2aKT…` / `9xb1…` / `6DDT…` / `8s6t…` | devnet | legados (fundidos no verum_protocol; custom descontinuado) |
| `pool_stub` | `4Xqz…` | — | **dublê de TESTE — nunca deployar em mainnet** |

IDLs consumidos pelo backend: `backend/src/modules/factory/idl/{verum_protocol,
mastter_factory}.json` (copiados a `dist/` pelo `copy-idl.mjs` no build — sem isso as
rotas on-chain quebram em produção).

⚠️ Discrepância conhecida: `mastter-factory/idl/mastter_factory.json` traz address
`FZ4d…` ≠ `declare_id` `BC3W…`. O backend usa a cópia própria com `BC3W…` (correta).
Qual IDL da pasta legada está desatualizado: PENDENTE DE VALIDAÇÃO (baixa prioridade —
programa legado).

## Webhooks (entrada)

Único webhook de entrada: `PATCH /api/p2p/orders/:id/status` (+ rotas custodiais do
factory e `POST /api/cofre-fees`), autenticados por `x-webhook-secret` (timing-safe,
mín. 16 chars, obrigatório em produção). Não há assinatura HMAC por payload — ao
integrar um PSP real, implementar verificação de assinatura do provedor
([03-FUNCIONALIDADES pendência 1](03-FUNCIONALIDADES.md)).

## Kiryat Universal Token Registry (Bit ↔ Ident ↔ Scan)

**Encaminhamento automático (Fase 06)** — rotas em `src/modules/registry/registration.routes.ts`, montadas em `/api/factory` (só respondem `enabled:false` quando `IDENT_ENABLED=false`):

| Rota | Quem chama | Proteção | O que faz |
|---|---|---|---|
| `POST /api/factory/created` `{mint, signature, name?, symbol?, decimals?}` | `contrato.html`, após a criação | sessão + `CONTRATO_EMAILS` | captura a criação; confere na rede quando finalizada; registra no Ident. Idempotente por mint. |
| `GET /api/factory/created/:mint` | `contrato.html` (acompanhamento) | sessão + `CONTRATO_EMAILS` | devolve a etapa (`awaiting_confirmation`, `sending`, `registered`, `rejected`, `dead`), a conferência on-chain e o status no Ident. |
| `POST /api/factory/registry/process` | agendador/operador | `x-webhook-secret` | reprocessa a fila. |

**Identificação no Scan (Fase 07)** — o Scan lê a listagem do Ident (`GET /api/v1/service/registry/assets`, escopo `tokens:read`), confere cada mint na Solana e expõe `GET /api/v1/registry/identified`, `/registry/sync`, `/registry/assets/{rede}/{mint}` (com `status` e `identified`), `…/history` e `…/logo`. Status: `IDENTIFIED`, `INDEXED`, `VERIFIED_BY_KIRYAT`, `UNVERIFIED`, `SUSPENDED`. Consumidor: a própria interface do Scan (`/identified` e página do token).

**Carteiras e plataformas externas (Fase 13)** — não há integração técnica a fazer do nosso lado: Phantom, Solflare, OKX Wallet, Jupiter, Birdeye e DexScreener leem a metadata na rede e usam as suas próprias fontes de preço; a API da Kiryat não é consultada por elas. Situação comprovada de cada token e procedimentos oficiais em [MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md](MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md).

**Kiryat Universal Token & Market API (Fase 12)** — no Scan, sob `/api/v1`: `/tokens`, `/tokens/{mint}` (resposta padrão: rede, mint, nome, símbolo, status de identidade, preço de referência, preço de mercado, reservas, liquidez, circulação, supply total, volume 24h, fonte, pool, horário, confiança e estado de mercado), `/tokens/{mint}/identity|price|market|liquidity|reserves|supply|holders|transactions|pools`, `/pools/{poolId}` e `/network/health`. Pública e somente leitura; valor ausente é `null`. Chave opcional em `x-api-key` (limite próprio; escopo `monitor` abre `/monitor/metrics`). Especificação em `/api/v1/openapi.json` e [kiryat-scan/docs/API-UNIVERSAL.md](../kiryat-scan/docs/API-UNIVERSAL.md).

**Provedores externos do Scan (Fase 11)** — Helius RPC (`mainnet.helius-rpc.com`, chave em `X-Api-Key`), Raydium API V3, Jupiter Token API v2 e Price API v3 (`api.jup.ag`, chave opcional em `x-api-key`), Birdeye (`X-API-KEY`) e DexScreener, cada um atrás de um adaptador próprio (`kiryat-scan/src/external/`). `GET /api/v1/providers/external` mostra saúde, limites, cota usada e planos, sem chave nenhuma. Endpoints, limites, termos e custos lidos na documentação oficial em 22/12/2026: [kiryat-scan/docs/EXTERNAL-PROVIDERS.md](../kiryat-scan/docs/EXTERNAL-PROVIDERS.md). Atenção aos termos: Birdeye exige consentimento escrito para exibir os dados a terceiros; Jupiter exige o crédito "Powered by Jupiter".

**Motor de preço no Scan (Fase 10)** — `GET /api/v1/price/tokens/{mint}` (relatório com `referencePrice`, `marketPrice`, `reserveValue`, `poolLiquidity`, `circulatingSupply` e `state`) e `GET /api/v1/price/info` (estados, limites e critérios). Públicas, só leitura; mint não acompanhado responde 404. Provedores de cotação em dólar: Jupiter (`lite-api.jup.ag/price/v3`), Raydium (`/mint/price`), DexScreener (`/tokens/v1/solana/{mints}`) e Birdeye (`public-api.birdeye.so/defi/price`, exige chave em cabeçalho). O preço de mercado sai dos pools conferidos na rede; os provedores só convertem o outro ativo para dólar e servem de comparação. No Ident, a fonte `kiryat-scan` (`KIRYAT_PRICE_SOURCES`) lê esse relatório sem credencial e só aceita `PRICE_AVAILABLE`. Detalhes em [kiryat-scan/docs/PRICE.md](../kiryat-scan/docs/PRICE.md).

**Pools AMM no Scan (Fase 09)** — `GET /api/v1/pools`, `/pools/sync`, `/pools/tokens/{mint}` e `/pools/{poolId}` (públicas, só leitura; mint fora do registro do Ident e da lista do operador responde 404 sem consultar nada). Fontes externas de pista: Raydium (`api-v3.raydium.io/pools/info/mint`), DexScreener (`api.dexscreener.com/token-pairs/v1/solana/{mint}`) e cotação do Jupiter (`…/swap/v1/quote`); nenhuma exige chave. Todo pool é conferido na rede pelo RPC da rede `solana` antes de aparecer. No Ident: `POST /api/v1/admin/tokens/{rede}/{endereço}/pools/discover` (permissão `liquidity.write`) lê `GET {KIRYAT_SCAN_URL}/api/v1/pools/tokens/{mint}` sem credencial e confere cada pool com o leitor de rede do próprio Ident. O Scan continua sem escrever no Ident. Detalhes em [kiryat-scan/docs/POOLS.md](../kiryat-scan/docs/POOLS.md).

**Índice por token no Scan (Fase 08)** — `GET /api/v1/index/tokens`, `/index/tokens/{mint}` e `…/transactions`, `/transfers`, `/accounts`, `/holders`, `/supply`, `/trades`, `/pools`, `/liquidity`, `/programs`, `/reconciliation`. Só leitura, só transações finalizadas, só para mints listados em `KIRYAT_INDEX_TOKENS`. Ainda sem consumidor (nenhuma tela chama estas rotas). Detalhes em `kiryat-scan/docs/INDEXER.md`.

Contrato completo em [contratos/kutr/v1/README.md](../contratos/kutr/v1/README.md). No backend: `src/modules/registry/` — `IdentClient` (OAuth `private_key_jwt`), `RegistryOutbox` (fila com reenvio). Desligado por padrão (`IDENT_ENABLED`); **nenhuma rota do site chama isto ainda**.

## Kiryat Global Data API (`/v1` — pública, desligada por padrão)

Montada em `src/app.ts` **antes** dos middlewares de `/api` (CORS, cabeçalhos, limites e formato de erro próprios: `{code, message, requestId}`). Só existe com `GLOBAL_DATA_ENABLED=true`. Não altera nenhuma rota de `/api`. Consumidores: terceiros (carteiras, DEX, corretoras, exploradores); o frontend do site não a usa.

Leituras (`GET`/`HEAD`/`OPTIONS`, sem chave): `/tokens`, `/tokens/{mint}`, `/tokens/{mint}/price|supply|reserves|identity|history`, `/supply/{mint}/total|circulating` (texto puro), `/tokenlist.json`, `/health`, `/status`, `/openapi.json`, `/docs`. Escrita só em `POST /webhooks` e `DELETE /webhooks/{id}`, com chave de escopo `webhooks`.

Fonte: contas do cofre do `verum_protocol` lidas direto da Solana (`GLOBAL_DATA_RPC_URL` ou `FACTORY_RPC_URL`). **Sem integração externa**: nenhum agregador ou oráculo. Saída: entregas de webhook aos destinos cadastrados pelos parceiros.

Especificação: [kiryat-global-data.openapi.json](kiryat-global-data.openapi.json). Tudo o mais em [KIRYAT_GLOBAL_DATA_API.md](KIRYAT_GLOBAL_DATA_API.md).

### Feed on-chain do Global Price

`GET /v1/tokens/{mint}/feed` (backend, pública, só com `KIRYAT_PRICE_PROGRAM_ID`) e `GET /api/v1/tokens/{mint}/global-price` (Kiryat Scan, leitura própria do cofre + feed se `KIRYAT_GLOBAL_PRICE_PROGRAM`). Sem integração externa. Ver [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md).
