# Kiryat Scan

Explorador de blockchain **somente leitura** (API pública + interface) da Kiryat. Não assina, não envia
transações e não guarda chaves. Sem dependências de execução (Node ≥ 22.18; TypeScript roda direto).

Origem: recorte do pacote `@kiryat/chain-intel` v0.13.0 — só o que o Scan usa (adaptadores de rede, Scan,
análise de tokens, portfólio de endereços públicos e mercado). Ficaram **de fora**: Casa da Moeda (mint), Pool,
Vault, Reserve Monitor, Admin e camada de provedores.

> **Nada é fictício.** O Scan não tem dados embutidos nem de demonstração: sem redes configuradas ele não sobe,
> e cada bloco de informação declara de onde veio e se está disponível (`ok`, `partial`, `unsupported`,
> `unavailable`, `error`). O arquivo de pré-visualização com dados simulados **não** faz parte deste pacote.

## Rodar

```bash
npm ci
# nós públicos reais, sem chave (limites de taxa baixos):
KIRYAT_NETWORKS_FILE=config/networks.public.json npm start        # http://127.0.0.1:8080
npm test            # 490 testes offline (transporte simulado)
npm run typecheck
npm run smoke       # verificação AO VIVO nas redes configuradas (precisa de KIRYAT_NETWORKS[_FILE])
npm run build       # dist/ em JS puro (usado pela função da Vercel)
```

PowerShell: `$env:KIRYAT_NETWORKS_FILE='config/networks.public.json'; npm start`.

## Configuração (variáveis)

| Variável | Para quê |
|---|---|
| `KIRYAT_NETWORKS` | JSON com as redes e endpoints. **A ordem é a ordem de exibição; a primeira é a rede padrão.** Chaves vão em `headers`, nunca na URL. |
| `KIRYAT_NETWORKS_FILE` | Caminho de um arquivo com o mesmo JSON (usado se `KIRYAT_NETWORKS` estiver vazio). |
| `KIRYAT_SCAN_HOST` / `KIRYAT_SCAN_PORT` | Só no servidor residente (`npm start`). Padrão `127.0.0.1:8080`. |
| `KIRYAT_SCAN_RATE` | `requisições:segundos` por IP (padrão `120:60`). Em memória, por processo/instância. |
| `KIRYAT_SCAN_TRUST_PROXY=1`, `KIRYAT_SCAN_PROXY_HOPS` | Só no servidor residente atrás de proxy confiável. |
| `KIRYAT_SCAN_SHOW_ALL_NETWORKS=1` | Volta a listar o catálogo inteiro (redes não configuradas aparecem como desabilitadas). Padrão: só as configuradas aparecem. |
| `KIRYAT_SCAN_PUBLIC_URL` | URL pública mostrada em `/docs` e no OpenAPI. |
| `KIRYAT_MARKET` | `binance,kraken,okx,jupiter,coingecko` — habilita `/market` (APIs públicas). Opcional. |
| `KIRYAT_TOKEN_LABELS` | Arquivo de rótulos do operador (tesouraria, pool, queima…) para a análise de tokens. Opcional. |
| `KIRYAT_DATA_DIR` | Se existir `<dir>/index`, é usado como índice local da Solana (leitura). Opcional. |

Exemplo de rede com chave: `{"networkId":"solana","endpoints":[{"url":"https://mainnet.helius-rpc.com","headers":{"authorization":"Bearer <chave>"}}]}`.
Provedores que só aceitam a chave no caminho/query da URL também funcionam (a URL nunca aparece em erros —
só a origem), mas prefira cabeçalho.

### Redes: só Solana
Por decisão do responsável (2026-12-22) o Scan opera **somente na Solana** — é onde estão os contratos e tokens do projeto. A interface, a busca e a API só enxergam as redes configuradas; as demais respondem 404.

- `config/networks.public.json` — **Solana**, nó público real e sem chave. Serve para subir e validar; para operação com tráfego use um RPC próprio em `KIRYAT_NETWORKS`: o público limita forte (a página inicial pode carregar só parte dos últimos blocos e a lista de transferências de um token pode devolver `rate_limited`).
- `config/networks.multichain.json` — as 14 redes validadas ao vivo na mesma data, guardadas para o caso de voltar a habilitar outras (basta apontar `KIRYAT_NETWORKS_FILE` para ele; **não** vai no deploy). Os adaptadores continuam no código e cobertos por teste.

## Deploy (Vercel)

Projeto **separado** do site (`www.kiryatbit.com`), com *Root Directory* = `kiryat-scan` e domínio próprio
(ex.: `scan.kiryatbit.com`). Motivo: a interface e a API do Scan usam caminhos na raiz (`/api/v1/...`, `/n/...`),
e o site já usa `/api/v1/pool/...` — no mesmo domínio haveria colisão.

- `vercel.json`: build `npm run build` (tsc → `dist/`), função `api/index.mjs`, tudo reescrito para ela.
- Variável `KIRYAT_NETWORKS` (Sensitive) com as redes de produção. Sem ela a função usa
  `config/networks.public.json`.
- IP do visitante para o limite de taxa: `x-real-ip` (definido pela Vercel).
- Não há estado: nenhuma base de dados, nenhum arquivo gravado.

O `.vercelignore` da raiz do repositório exclui `kiryat-scan/` do deploy do site.

## Estrutura

```
src/adapters   17 redes (11 famílias) · src/core, model, transport, util, networks   base comum
src/scan       ScanService, servidor HTTP/rotas/OpenAPI e a interface (ui/)
src/token      análise de tokens com origem por dado · src/portfolio · src/market · src/indexer (índice local, opcional)
scripts/app.ts        monta o app a partir do ambiente (usado por todos os pontos de entrada)
scripts/serve-scan.ts servidor residente · api/index.mjs função serverless · scripts/smoke-live.ts verificação ao vivo
config/               nós públicos e alvos da verificação · tests/ suíte offline
```

## Estado real e limites

Ver [docs/VERIFICACAO_AO_VIVO.md](docs/VERIFICACAO_AO_VIVO.md): o que foi validado em rede real, os defeitos
que só apareceram ao vivo (e foram corrigidos) e o que continua limitado. Sem auditoria externa.

## Registro universal de tokens (KUTR)

`GET /api/v1/registry/assets/{network}/{mint}` junta duas coisas independentes: `identity` (lida do Kiryat Ident, autenticada, somente leitura) e `indexing` (o que este Scan lê do ativo agora). Contrato em `../contratos/kutr/v1/README.md`.

Configuração opcional: `KIRYAT_IDENT_URL`, `KIRYAT_IDENT_CLIENT_ID` e `KIRYAT_IDENT_CLIENT_KEY_FILE` (ou `KIRYAT_IDENT_CLIENT_KEY`). Sem elas a identidade aparece como indisponível, nunca como "não verificada".

A biblioteca (`src/`) continua sem chaves: a credencial de leitura é carregada só em `scripts/ident-signer.ts`, que entrega um assinador pronto ao cliente. Ela não é chave de carteira e não assina nada na blockchain.

## Identidade dos tokens (sincronização com o Kiryat Ident)

Com o Kiryat Ident configurado, o Scan mantém uma cópia **conferida** do registro de identidade: lê a listagem do Ident e, para cada ativo, vai à Solana validar o mint (existência, programa do token, decimais, nome, símbolo, metadados). Código em `src/registry/sync.ts`; regras e status em `../contratos/kutr/v1/README.md` (seção 9).

| Rota | O que devolve |
|---|---|
| `GET /api/v1/registry/identified?status=&network=&cursor=&limit=` | ativos sincronizados, com status e origem de cada campo |
| `GET /api/v1/registry/assets/{network}/{mint}` | visão do ativo: `status`, `identified` (rede × identidade), identidade e indexação |
| `GET /api/v1/registry/assets/{network}/{mint}/history` | histórico de alterações |
| `GET /api/v1/registry/assets/{network}/{mint}/logo` | imagem validada (bytes servidos pelo Scan) |
| `GET /api/v1/registry/sync` | situação da sincronização |

Tela: página `/identified` e o cartão "Identidade Kiryat" na página do token.

| Variável | Efeito |
|---|---|
| `KIRYAT_REGISTRY_SYNC_SECONDS` | intervalo da sincronização (padrão 300, mínimo 30). No servidor residente roda em segundo plano; em serverless ocorre sob demanda |
| `KIRYAT_REGISTRY_FILE` | arquivo onde o estado conferido é guardado (padrão `<KIRYAT_DATA_DIR>/registry/identified.json`; sem nenhum dos dois fica em memória) |
| `KIRYAT_LOGO_HOSTS` | hosts de onde o servidor pode baixar JSON de metadados e logo. Sem isto nenhum arquivo externo é buscado e os tokens aparecem sem logo |

Limites: o Scan só lê a rede `solana` (mainnet) — identidade registrada em `solana-devnet` aparece como `UNVERIFIED` (não há como conferir). Em serverless sem disco o estado e o histórico se perdem a cada instância nova.

Demonstração ao vivo (mainnet, só leitura): `node --disable-warning=ExperimentalWarning ../integracao/identidade-no-scan.ts [--serve]`.

## API por token (Kiryat Universal Token & Market API)

`GET /api/v1/tokens`, `/tokens/{mint}` e `/tokens/{mint}/identity|price|market|liquidity|reserves|supply|holders|transactions|pools`,
mais `/pools/{poolId}` e `/network/health`: a mesma informação do Scan num formato único por token. Valor sem
informação confiável vem `null`. Especificação em `/api/v1/openapi.json` e `/docs`; chave opcional, métricas e log em
[docs/API-UNIVERSAL.md](docs/API-UNIVERSAL.md).

## Provedores externos (Helius, Raydium, Jupiter, Birdeye, DexScreener)

Cada provedor tem um adaptador próprio: chave só em cabeçalho, timeout, repetição limitada, limite de taxa, cota do
plano, cache, disjuntor e log. Se um cai, os outros seguem; valor que um provedor não informa não é inventado.
Estado em `GET /api/v1/providers/external`. Chaves: `KIRYAT_HELIUS_KEY_FILE`, `KIRYAT_JUPITER_KEY_FILE`,
`KIRYAT_BIRDEYE_KEY_FILE`. Endpoints, limites, termos de uso e custos: [docs/EXTERNAL-PROVIDERS.md](docs/EXTERNAL-PROVIDERS.md).

## Motor de preço (referência, mercado, reservas, liquidez, circulação)

Com `KIRYAT_PRICE=jupiter,raydium,dexscreener` (e `KIRYAT_POOLS` ligado), `GET /api/v1/price/tokens/{mint}` devolve cinco
indicadores independentes: preço de referência (política do contrato do cofre), preço de mercado (reservas de pools
conferidos na rede; à vista e TWAP), valor das reservas verificadas, liquidez de pool e supply em circulação. Estados:
`PRICE_AVAILABLE`, `PRICE_UNAVAILABLE`, `STALE_PRICE`, `LOW_LIQUIDITY`, `PRICE_DISPUTED`. Nenhum preço é inventado e
nenhum ativo é presumido igual a US$ 1. Métodos, limites e alertas: [docs/PRICE.md](docs/PRICE.md).

## Pools AMM (Raydium, DexScreener, Jupiter + conferência on-chain)

Com `KIRYAT_POOLS=raydium,dexscreener,jupiter`, o servidor localiza os pools AMM dos tokens registrados no Kiryat Ident
(e dos mints em `KIRYAT_POOL_TOKENS`). As fontes só dão pistas: um pool só aparece depois de conferido na rede (conta
existe, pertence ao programa AMM esperado, guarda os dois mints e um cofre de cada). Reservas são os saldos dos cofres.
Sem pool: `POOL_NOT_FOUND`. Rotas `GET /api/v1/pools`, `/pools/sync`, `/pools/tokens/{mint}`, `/pools/{poolId}`; a página
do token ganha o cartão "Pools AMM". Nada é criado, movido ou assinado. Tudo em [docs/POOLS.md](docs/POOLS.md).

## Índice por token (holders, supply, negociações, pools)

Com `KIRYAT_INDEX_TOKENS`, o servidor indexa cada mint listado transação a transação, **só o que está finalizado**, e
confere o resultado com a rede. Como funciona, garantias e limites: [docs/INDEXER.md](docs/INDEXER.md).

| Rota (`/api/v1`) | O que devolve |
|---|---|
| `GET /index/tokens` | situação do índice (slot finalizado, pendências, histórico completo ou não) |
| `GET /index/tokens/{mint}` | resumo: cobertura, criação, autoridades, supply, contadores, última reconciliação |
| `…/transactions` · `…/transfers?kind=` | transações (inclusive as que falharam) e movimentações |
| `…/accounts` · `…/holders` | contas de token com saldo e saldo por dono |
| `…/supply` | supply atual e cada emissão/queima |
| `…/trades` · `…/pools` · `…/liquidity` | negociações, pools com reservas, depósitos e retiradas (inferidos pela variação de saldo). Cada pool traz `category`: `amm`, `platform-vault` (cofre, não é liquidez de negociação) ou `unknown-program` |
| `…/programs` | programas chamados |
| `…/reconciliation` | conferências com a rede |

| Variável | Efeito |
|---|---|
| `KIRYAT_INDEX_TOKENS` | mints a indexar, separados por vírgula. Usa os endpoints da rede `solana` de `KIRYAT_NETWORKS` |
| `KIRYAT_INDEX_POLL_SECONDS` | intervalo entre ciclos (padrão 30, mínimo 5) |
| `KIRYAT_INDEX_RECONCILE_MINUTES` | intervalo da reconciliação com a rede (padrão 60; 0 desliga) |
| `KIRYAT_DATA_DIR` | o índice fica em `<dir>/token-index`; sem ele, só em memória (refeito a cada início) |

Endereço que não existe, que não é um mint ou que a rede recusa **não é indexado** e a API responde 404.
Não há tela para estas rotas ainda. Demonstração ao vivo (mainnet, só leitura):
`node --disable-warning=ExperimentalWarning ../integracao/indexador-token.ts [MINT] [--serve]`.
