# Kiryat Global Data API

API pública (`/v1`) que entrega a terceiros supply, travado, circulante, reserva e cobertura dos tokens Kiryat.
Criada em 2026-12-22. **Desligada por padrão** (`GLOBAL_DATA_ENABLED=false`) e **não publicada em produção**.

- Especificação: [kiryat-global-data.openapi.json](kiryat-global-data.openapi.json) (OpenAPI 3.1; a mesma servida em `/v1/openapi.json`).
- Portal do desenvolvedor: `GET /v1/docs`.
- SDK: [`sdk/kiryat-global-data/`](../sdk/kiryat-global-data/README.md), com exemplos em curl e JavaScript em `examples/`.
- Sandbox em devnet: [`integracao/global-data-devnet.mts`](../integracao/global-data-devnet.mts).
- Análise que antecedeu: [KIRYAT_GLOBAL_PRICE_ANALISE.md](KIRYAT_GLOBAL_PRICE_ANALISE.md).

## 1. De onde vêm os dados

O prompt original previa ler as PDAs de um programa `kiryat-price`. Esse programa não existe. Por decisão do
responsável (2026-12-22), a API foi construída lendo **direto as contas do cofre** do `verum_protocol`
(módulo `vault`), que já estão na rede:

| Conta | Endereço | O que fornece |
|---|---|---|
| Mint | o próprio mint | supply total, casas decimais, autoridades |
| Cofre (`Pool`) | PDA `["mf_pool", mint]` | mint de reserva, fase, preço inicial, pausa |
| Tokens travados | PDA `["token_vault", cofre]` | quantidade travada, congelamento |
| Reserva | PDA `["quote_vault", cofre]` | saldo de reserva |
| Metadata | PDA Metaplex do mint | nome e símbolo |

As cinco contas são lidas numa única chamada (`getMultipleAccounts`, nível `finalized`), portanto no mesmo slot.
Nenhum endereço é recebido de fora: todos são derivados do mint e do programa. Antes de valer, cada conta é
validada (programa dono, layout, mint, PDA esperado). Ninguém digita preço, saldo ou supply.

Nenhum agregador, oráculo ou provedor de terceiros é consultado. A API não assina, não cunha e não movimenta ativos.

## 2. Contas

```
circulating       = totalSupply − lockedInPool
availableForSale  = lockedInPool   (0 se a conta estiver congelada ou o cofre pausado)
reserveUsd        = saldo da conta de reserva, SÓ se o mint de reserva for USDC/USDT oficial (1 unidade = 1 dólar)
coveragePercent   = reserveUsd ÷ circulating × 100, duas casas, arredondado PARA BAIXO
```

Tudo em inteiros (BigInt); a resposta traz decimais exatos como string.

## 3. Status e a regra de 1 dólar

Ordem de decisão:

| Status | Quando |
|---|---|
| `UNAVAILABLE` | nunca houve leitura válida da rede |
| `STALE` | a última leitura passou de `GLOBAL_DATA_MAX_AGE_SECONDS` (padrão 120 s) |
| `UNVERIFIED` | uma conta não passou na validação (os números ficam `null`), ou a reserva não é dólar oficial, ou o resgate não é 1:1 |
| `NO_CIRCULATION` | nenhum token fora do cofre |
| `UNDERCOVERED` | cobertura abaixo de 100% |
| `COVERED` | cobertura ≥ 100% **e** resgate de 1 token por 1 dólar |

`redemptionValueUsd` é `"1.00"` somente em `COVERED`; em qualquer outro caso é `null`.

**Hoje nenhum token chega a `COVERED`.** A única saída do cofre é a venda, que desconta 2% (taxa fixa do
contrato). Quem devolve 1 token com preço de 1 USDC recebe 0,98. Por isso um cofre com cobertura de 100% sai
como `UNVERIFIED` com `statusReason: "REDEMPTION_NOT_ONE_TO_ONE"`. Os números (supply, reserva, cobertura)
continuam sendo publicados; só o valor de resgate fica vazio. Isso segue a decisão do responsável de deixar de
lado a venda sem taxa, sem declarar um resgate que o contrato não faz.

O que o contrato de fato aplica aparece em `/tokens/{mint}/price`, no objeto `vaultPrice` (preço de compra,
taxa de venda, valor líquido da venda), rotulado como política do contrato e não como cotação de mercado.

Dado vencido nunca é servido como atual: em `STALE` os números aparecem com o `updatedAt` original, e os
endpoints de texto puro respondem `503`.

## 4. Endpoints

Base `{KIRYAT_API_URL}/v1`. Leituras: `GET`, `HEAD`, `OPTIONS`.

| Caminho | Conteúdo |
|---|---|
| `/tokens` · `/tokens/{mint}` | objeto(s) completo(s) |
| `/tokens/{mint}/price` · `/supply` · `/reserves` · `/identity` · `/history` | recortes |
| `/supply/{mint}/total` · `/supply/{mint}/circulating` | texto puro |
| `/tokenlist.json` | lista de tokens |
| `/health` · `/status` | serviço no ar · idade do dado por token |
| `/openapi.json` · `/docs` | especificação · portal |
| `POST /webhooks` · `DELETE /webhooks/{id}` | com chave de escopo `webhooks` |

Erro: `{code, message, requestId}`. Códigos usados: 200, 201, 204, 304, 308, 400, 401, 403, 404, 405, 429, 500, 503.

## 5. Segurança

- **TLS:** com `GLOBAL_DATA_REQUIRE_TLS` (ligado em produção, e não pode ser desligado lá), HTTP puro recebe
  `308` em `GET`/`HEAD` públicos; requisição com `Authorization` é **recusada** (403, sem redirecionar);
  `Strict-Transport-Security` em toda resposta. A versão mínima de TLS é da borda (Vercel/proxy), não do código.
- **Chaves:** uma por parceiro, `Authorization: Bearer kgd_…`. No banco fica só o SHA-256. Escopos `read` e
  `webhooks`, limite por minuto próprio, último uso registrado, revogação imediata.
  Gerência: `cd backend && npx tsx scripts/global-data-key.ts create|list|revoke`.
- **Limites:** por IP sem chave (`GLOBAL_DATA_ANON_LIMIT_PER_MINUTE`), por chave com chave; chave inválida tem
  limite próprio de 10/min por IP. Cabeçalhos `X-RateLimit-*` e `Retry-After`.
- **CORS:** `*` somente nas leituras públicas; rotas de webhook não emitem cabeçalho CORS.
- **Webhooks:** destino `https`, sem credenciais na URL, e que resolva só para endereço público (conferido na
  criação e a cada envio); sem seguir redirecionamento; segredo cifrado no banco (AES-256-GCM, chave em
  `GLOBAL_DATA_SECRET_KEY`); assinatura `v1=HMAC-SHA256(segredo, "<timestamp>.<corpo>")`; id de evento
  `tipo:mint:slot` (único por webhook); até 8 tentativas com espera crescente (30 s → 1 h).
- **Não expõe:** URL de RPC, chaves, dados bancários, dados de clientes. Erros de RPC viram um registro curto
  no log, nunca resposta.
- **Isolamento:** a API entra antes dos middlewares de `/api` e não altera nenhuma rota existente.

## 6. Configuração

| Variável | Padrão | Função |
|---|---|---|
| `GLOBAL_DATA_ENABLED` | `false` | liga `/v1` |
| `GLOBAL_DATA_MINTS` | vazio | mints acompanhados (com cofre na rede de `FACTORY_CLUSTER`) |
| `GLOBAL_DATA_LOGOS` | vazio | `mint=https://…,…` |
| `GLOBAL_DATA_MAX_AGE_SECONDS` | `120` | idade máxima antes de `STALE` |
| `GLOBAL_DATA_REFRESH_SECONDS` | `15` | intervalo mínimo entre leituras da rede por token |
| `GLOBAL_DATA_RPC_URL` | `FACTORY_RPC_URL` | RPC usado |
| `GLOBAL_DATA_SECRET_KEY` | ausente | 32 bytes (base64/hex); sem ela os webhooks respondem 503 |
| `GLOBAL_DATA_REQUIRE_TLS` | ligado em produção | exige TLS |
| `GLOBAL_DATA_ANON_LIMIT_PER_MINUTE` | `120` | limite sem chave |
| `GLOBAL_DATA_PUBLIC_URL` | ausente | URL pública mostrada na documentação |
| `GLOBAL_DATA_USD_MINTS` | vazio | dólar de **teste** extra (`mint:USDC`); recusado em mainnet |

Atrás de proxy (Vercel), `TRUST_PROXY=true` é obrigatório quando o TLS é exigido; a configuração é recusada sem ele.
`vercel.json` ganhou a reescrita `/v1/:path*`.

Banco: migration aditiva `0015_globaldata` (5 tabelas `gd_*`, RLS ligado, nenhum `DROP`).

## 7. Sandbox em devnet

```
cd backend
DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/global-data-devnet.mts [--serve]
```

Descobre os cofres do programa na devnet, sobe a API real com banco em memória, lê a rede, confere pelo SDK e
exercita HTTP e webhooks. Com `--serve` fica no ar em `http://127.0.0.1:8395/v1`. Nada é escrito na rede.

## 8. Relatório final (2026-12-22)

### Testes executados

| O quê | Comando | Resultado |
|---|---|---|
| Tipos do backend | `npm run typecheck` | sem erros |
| Suíte do backend (inclui 48 testes novos) | `npm test` | 293/293 (15 arquivos) |
| Build do backend | `npm run build` | ok |
| Tipos do SDK | `npx tsc -p ../sdk/kiryat-global-data --noEmit` | sem erros |
| Testes do SDK (contra a API real em porta local) | `npx vitest run --root ../sdk/kiryat-global-data` | 7/7 |
| Sandbox devnet (rede real) | comando da seção 7 | 26 verificações, todas ok |
| Script de chaves (banco PGlite temporário) | `create`, `list`, `revoke`, escopo inválido | ok |

Cobertura pedida no aceite, por teste em `backend/tests/globaldata.test.ts`:

| Item | Como foi testado |
|---|---|
| Contrato | campos e tipos de `/tokens/{mint}`; resposta com exatamente os campos obrigatórios do esquema; todas as rotas no OpenAPI; arquivo de `docs/` igual ao servido |
| Carga | 500 requisições disparadas juntas sobre 64 conexões: 500 respostas 200 e 1 leitura da rede por token |
| Autenticação | chave ausente, inválida, malformada, revogada; escopo insuficiente; hash no banco |
| Limites | por IP, por chave, por chave inválida; cabeçalhos; reinício da janela |
| CORS | aberto nas leituras, ausente nos webhooks, pré-voo |
| Redirecionamento | 308 sem TLS; recusa com chave; HSTS; TLS obrigatório em produção |
| Webhooks | criação, segredo cifrado, URL insegura/privada, assinatura, idempotência, nova tentativa, `dead`, remoção, dono |
| Cobertura < 100% | `UNDERCOVERED`, arredondamento para baixo (99,999999% → 99,99) |
| Dado vencido | `STALE` após 121 s, texto puro 503, volta ao normal |
| RPC fora | `UNAVAILABLE` desde o início; nada do RPC na resposta |
| Além do pedido | conta falsa (9 variações), cofre congelado/pausado, circulante zero, reserva não oficial, nó atrasado, metadados falsos |

### Leitura real

- **Devnet:** 7 cofres. 5 `NO_CIRCULATION`; 2 `UNVERIFIED` por `RESERVE_NOT_OFFICIAL_USD` (reserva num mint que
  não é o dólar de teste). O SDK conferiu 4 de 4 tokens direto na rede.
- **Mainnet** (leitura avulsa pelo mesmo código, RPC público): TRC com circulante 4,900000 e reserva 4,900000 USDC;
  USDV com 1,960000 e 1,960000. Cobertura 100,00% nos dois; status `UNVERIFIED` / `REDEMPTION_NOT_ONE_TO_ONE`.

### Limitações (o que não está pronto ou não foi provado)

1. **Nenhum token pode ser `COVERED`** enquanto a venda do cofre cobrar taxa. O caminho `COVERED` só foi
   exercitado em teste de unidade, com a taxa em zero. "Resgate testado" on-chain não existe.
2. **Não há programa `kiryat-price`.** A "PDA conferida pelo SDK" são as contas do cofre, não uma PDA de preço
   registrada por multisig.
3. **Comerciantes:** saldo em dólar e confirmação de recebimento **não foram implementados**. O evento de
   "recebimento" também não. Os quatro eventos existentes são de status, emissão liberada, resgate e reserva.
4. **Eventos de emissão e resgate são inferidos** da variação do circulante entre duas leituras. Movimentos que
   se anulam entre leituras não geram evento, e a API não lê transação por transação.
5. **Histórico** registra mudanças vistas quando a API lê a rede; não é índice completo.
6. **Cobertura em devnet não foi vista ao vivo:** nenhum cofre da devnet tem circulante com reserva em dólar de
   teste. `UNDERCOVERED` e a porcentagem foram provados em teste de unidade e na leitura da mainnet (100,00%).
7. **Entrega de webhook no sandbox** usou um evento montado sobre a leitura real (a devnet não mudou durante o
   teste). A detecção de mudança real foi provada só com fonte simulada nos testes.
8. **Em serverless (Vercel)** o limite de uso é por instância (não global) e a fila de webhooks só anda quando
   chega requisição. Um limite global e um agendador ficam para a publicação.
9. **Revalidação de DNS do webhook** é feita antes do envio, mas a conexão resolve o nome de novo; um DNS que
   troque de resposta entre as duas consultas não é barrado.
10. **Carga** foi medida numa máquina local com fonte simulada; não é ensaio de capacidade da produção.
11. **TLS 1.2+** depende da borda; não há teste aqui.
12. **Só cofres do módulo `vault`.** BDC, VRC e ESCT não têm cofre e não aparecem nesta API. O módulo `pool`
    (venda sem taxa) não é lido.
13. **Reserva bancária e Pluggy** ficaram fora: só a reserva on-chain entra na cobertura.
14. **SDK não publicado** no npm; **portal** é uma página estática.
15. **Não publicado.** Falta: aprovar, definir `GLOBAL_DATA_*` e `TRUST_PROXY` no painel, RPC dedicado
    (o público limita), aplicar a migration e fazer o deploy autorizado.

## 9. Feed on-chain (`GET /v1/tokens/{mint}/feed`) — 2026-12-22

Com `KIRYAT_PRICE_PROGRAM_ID` definido, a rota devolve o feed do programa `kiryat_price` para o mint (`registered`, `status`, valores, `slot`, `ageSlots`, `stale`, `inSyncWithVault`, `feedAccount`). Sem a variável: 404 `FEED_NOT_CONFIGURED`. Falha de leitura: 503 `DATA_UNAVAILABLE`. Com `KIRYAT_PRICE_UPDATER_SECRET_KEY` (chave que só paga taxa), o ciclo em segundo plano envia `update` quando o cofre muda ou o feed envelhece. O SDK lê a PDA sem servidor com `readPriceFeed`. Detalhes: [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md).
