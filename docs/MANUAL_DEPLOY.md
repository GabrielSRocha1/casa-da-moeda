# Manual de deploy — integração Kiryat (Fase 14)

Como levar a integração Kiryat Bit + Ident + Scan para staging e, depois, para produção.

- **Nada deste manual foi executado.** Nenhum deploy foi feito nas fases 01 a 14.
- **Produção só com aprovação expressa do responsável**, passo a passo.
- O procedimento do site que já existe continua valendo: [07-DEPLOY.md](07-DEPLOY.md). Este manual cobre só o que a integração acrescenta.
- Os passos marcados **NÃO ENSAIADO** nunca foram executados em ambiente real; precisam ser validados em staging antes.

## 1. O que muda em cada sistema

| Sistema | Onde roda hoje | O que a integração acrescenta |
|---|---|---|
| Kiryat Bit (site + API) | Vercel, projeto `casa-da-moeda`, branch `feat/backend-onchain-bridge` | 22 commits da branch `feat/integracao-kiryat`: migration `0014` (tabela nova `integration_outbox`), módulo `registry`, rotas `/api/factory/created`, links de admin na home. **Tudo desligado por padrão** (`IDENT_ENABLED=false`) |
| Kiryat Ident | **não está em produção** | servidor Node com disco durável (não roda em serverless) |
| Kiryat Scan | **não está em produção** | projeto Vercel separado (sem estado) ou servidor residente (com índice, pools e preço) |

Contratos inteligentes: **nenhuma mudança**. Nenhum deploy on-chain faz parte desta liberação.

## 2. Ordem obrigatória

1. Staging dos três sistemas (seção 3) e o teste real completo (seção 4).
2. Produção, um sistema por vez, nesta ordem: **Ident → Scan → Bit**. O Bit vai por último e continua com a integração desligada até os outros dois estarem conferidos.
3. Ligar a integração no Bit (`IDENT_ENABLED=true`) só depois de tudo conferido.

Cada passo tem um ponto de retorno em [PLANO_ROLLBACK.md](PLANO_ROLLBACK.md).

## 3. Staging (ainda não existe)

Modelos com os nomes das variáveis: `integracao/staging/*.env.example`. Os valores vão no painel do provedor, **nunca em arquivo versionado**.

Pendências que impedem o staging completo hoje:

- Não há ambiente provisionado (servidor do Ident, projeto do Scan, banco de staging).
- O `DATABASE_URL` de Preview da Vercel já apontou para um banco quebrado ([07-DEPLOY §4](07-DEPLOY.md)). Usar um banco de staging próprio.
- **O Scan não lê a devnet.** Um token de teste criado na devnet não aparece nele. Decisão pendente: acrescentar a devnet ao Scan ou fazer o teste de staging com um token de teste na mainnet.
- A carteira de teste da devnet está sem SOL e a torneira do RPC foi fechada; é preciso pedir SOL de teste manualmente.

## 4. Teste real em staging (critério de saída)

Com um token de teste, demonstrar em sequência, guardando a evidência de cada passo:

1. Token criado pela página do Bit.
2. Transação confirmada (`finalized`).
3. Token registrado no Ident (status `registered`, verificação pendente).
4. Token identificado no Scan (`IDENTIFIED`).
5. Pool identificada (se houver pool; sem pool o resultado correto é "nenhuma").
6. Preço consultado (sem pool o resultado correto é `PRICE_UNAVAILABLE`, nunca zero nem US$ 1).
7. Liquidez validada.
8. API respondendo (`/api/v1/tokens/{mint}`).
9. Integrações externas verificadas (`/api/v1/providers/external`).

Situação deste teste na Fase 14: ver [RELATORIO_TESTES.md](RELATORIO_TESTES.md).

## 5. Kiryat Ident — produção (NÃO ENSAIADO)

Requisitos: uma única instância, disco durável, HTTPS na frente, backup.

1. Servidor com Node 22. Copiar `kiryat-identity-trust/` e rodar `npm ci --omit=dev`.
2. Gerar as chaves **no próprio servidor** (`scripts/gen-signing-key.js`): uma para manifestos, outra para os JWT de serviço. São chaves diferentes.
3. Variáveis (nomes em `integracao/staging/ident.env.example`): `NODE_ENV=production`, `KIRYAT_PUBLIC_URL` (https), `KIRYAT_REQUIRE_TLS=1`, `KIRYAT_DATA_FILE`, `KIRYAT_DATA_KEY`, `KIRYAT_SIGNING_KEY_FILE`, `KIRYAT_SERVICE_JWT_KEY_FILE`, `KIRYAT_RPC_SOLANA`, `KIRYAT_TRUST_PROXY`/`KIRYAT_PROXY_HOPS` conforme o proxy.
4. Subir `node src/server.js` sob um supervisor (reinício automático).
5. Criar o primeiro administrador com `scripts/bootstrap-admin.js`.
6. Criar as credenciais de serviço, uma por sistema, com a chave pública de cada um:
   - `kiryat-bit`: escopos `issuers:register`, `tokens:register`, `tokens:read`.
   - `kiryat-scan`: escopos `tokens:read`, `verification:read` (somente leitura).
7. Conferir: `GET /api/v1/health` responde 200; `/oauth/token` recusa HTTP sem TLS.
8. Agendar backup do arquivo de dados e das chaves.

## 6. Kiryat Scan — produção (NÃO ENSAIADO)

Dois formatos. Escolher um antes de começar.

| Formato | O que funciona | O que não funciona |
|---|---|---|
| Vercel (projeto separado, *Root Directory* `kiryat-scan`) | explorador, API, consulta ao vivo, preço e pools calculados a cada instância | índice por token (detentores, histórico de transações), que exige disco; sincronizações periódicas não são garantidas entre invocações |
| Servidor residente (`scripts/serve-scan.ts`) | tudo, inclusive índice em `KIRYAT_DATA_DIR` | — |

Passos comuns:

1. Domínio próprio (ex.: `scan.kiryatbit.com`). Não usar o domínio do site: os caminhos `/api/v1/...` colidem.
2. `KIRYAT_NETWORKS` com um RPC dedicado. Com o RPC público a primeira consulta leva cerca de 20 s e há bloqueios por limite de taxa.
3. Variáveis (nomes em `integracao/staging/scan.env.example`): `KIRYAT_SCAN_PUBLIC_URL`, `KIRYAT_IDENT_URL`, `KIRYAT_IDENT_CLIENT_ID`, `KIRYAT_IDENT_CLIENT_KEY_FILE`, `KIRYAT_POOLS`, `KIRYAT_POOL_TOKENS`, `KIRYAT_PRICE`, e as opcionais `KIRYAT_HELIUS_KEY_FILE`, `KIRYAT_JUPITER_KEY_FILE`, `KIRYAT_API_KEYS_FILE`, `KIRYAT_ACCESS_LOG`.
4. **Birdeye fica desligada** enquanto não houver consentimento por escrito (os termos proíbem repassar os dados a terceiros).
5. Conferir: `/health`, `/api/v1/network/health`, `/api/v1/tokens/{mint}` de um token conhecido, `/api/v1/providers/external`.

## 7. Kiryat Bit — produção

Segue o procedimento de [07-DEPLOY §5](07-DEPLOY.md). O que é específico da integração:

1. **Migration `0014`** (só cria a tabela `integration_outbox`, com RLS ligada; não altera nem remove nada). Ela é aplicada sozinha no primeiro *cold start*. Para controlar o momento, aplicar antes, à mão: `cd backend && DATABASE_URL='<pooler de sessão 5432>' DATABASE_SSL=true npm run db:migrate`. **Fazer backup do banco antes.**
2. Levar os commits para a branch de produção com *merge* (sem reescrever histórico). Hoje a branch de integração está 22 commits à frente e nenhum atrás.
3. Primeiro deploy com a integração **desligada**: não definir `IDENT_ENABLED` (padrão `false`). Conferir a saúde do site ([07-DEPLOY §7](07-DEPLOY.md)).
4. Quando Ident e Scan estiverem conferidos, definir no painel: `IDENT_ENABLED=true`, `IDENT_API_URL` (https), `IDENT_CLIENT_ID`, `IDENT_CLIENT_PRIVATE_KEY` (Sensitive) e, se quiser os links de admin na home, `KIRYAT_SCAN_URL` e `KIRYAT_IDENTITY_URL`. **Variável nova só vale após novo deploy.**
5. O processamento da fila de envio ao Ident em serverless depende de requisições chegarem; agendar o processamento é decisão pendente.
6. Deploy: `npx vercel --prod` a partir da raiz, **somente com autorização**. Nunca o botão "Redeploy" (reusa o commit antigo).

## 8. Conferência depois de cada deploy

- Site: `/health`, `/api/factory/status`, login de teste devolvendo 401 em JSON.
- Ident: `/api/v1/health`; emissão de token de serviço com a credencial do Bit; a credencial do Scan **não** consegue registrar.
- Scan: `/health`; um token registrado aparece como `IDENTIFIED`.
- Ponta a ponta: criar um token de teste e acompanhar `GET /api/factory/created/{mint}` até `registered`.

## 9. Antes de pedir a aprovação de produção

- [ ] Staging provisionado e teste real da seção 4 completo, com evidência.
- [ ] Achados de [RELATORIO_SEGURANCA.md](RELATORIO_SEGURANCA.md) tratados ou aceitos por escrito.
- [ ] Backup do banco de produção feito e restauração conferida.
- [x] RPC dedicado contratado, ou limite do RPC público aceito. (Helius no Scan e no Ident desde 2026-12-28; Scan conferido por HTTP, Ident confirmado pelo responsável.)
- [ ] Decisões pendentes do [RELATORIO_FINAL_KIRYAT.md](RELATORIO_FINAL_KIRYAT.md) respondidas.
- [ ] Aprovação expressa do responsável.
