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
