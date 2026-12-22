# Provedores externos do Kiryat Scan (Fase 11) — relatório de integração

Seis APIs, cada uma atrás de um **adaptador independente** (`src/external/`). A documentação oficial de cada serviço foi
consultada em **22/12/2026**; o que ela não publica está marcado "não publicado". Nenhum plano foi contratado.

## Como funciona

`ExternalProviders` é o transporte HTTP usado pelas fontes de pools, de cotação e pelo RPC. Ele escolhe o adaptador pelo
host (e caminho) da requisição; host que não é de provedor conhecido passa direto, sem receber chave nenhuma.

Cada adaptador (`ExternalAdapter`) tem:

| Item | Comportamento |
|---|---|
| Autenticação | chave do operador só em cabeçalho, só para o host do próprio provedor. Nunca em URL, log, resposta ou frontend |
| Timeout | por chamada (10 s; Helius 15 s) |
| Repetição | limitada (2 vezes; Helius 1), só para falha de rede, 5xx e 429 com espera curta; recuo exponencial com sorteio |
| Limite de taxa | balde próprio, no limite do plano gratuito com folga. Jupiter Token e Price dividem um balde (é assim no provedor) |
| Cota do plano | Helius (créditos/mês) e Birdeye (CU/mês): ao esgotar, o adaptador para de chamar em vez de gerar cobrança |
| Cache | respostas 2xx válidas de GET, por tempo curto. Leitura de RPC não é guardada |
| Disjuntor | 5 falhas em 1 min abrem o circuito por 30 s; depois uma sondagem |
| Chave recusada | 401/403 não é repetido; o adaptador fica 10 min sem chamar |
| Validação | formato mínimo do corpo por provedor; dado inválido é contado e não entra no cache. As fontes validam campo a campo |
| Log | uma entrada por chamada (provedor, caminho sem query, status, duração, tentativa, resultado). `KIRYAT_PROVIDER_LOG=1` imprime |

**Resposta velha nunca é servida no lugar de uma falha.** Se um provedor cai, ele fica de fora daquele relatório, com a
causa registrada; os outros continuam. Se nenhum cotar o ativo, o preço fica `PRICE_UNAVAILABLE`.

Estado ao vivo: `GET /api/v1/providers/external` (saúde, contadores, limites, cota usada, planos, atribuição).

## Configuração

| Variável | Efeito |
|---|---|
| `KIRYAT_HELIUS_KEY_FILE` (ou `KIRYAT_HELIUS_KEY`) | liga a Helius como primeiro endpoint da rede `solana`; os de `KIRYAT_NETWORKS` ficam de reserva |
| `KIRYAT_JUPITER_KEY_FILE` (ou `KIRYAT_JUPITER_KEY`) | opcional; sem ela vale o limite sem chave |
| `KIRYAT_BIRDEYE_KEY_FILE` (ou `KIRYAT_BIRDEYE_KEY`) | exigida só se `birdeye` estiver em `KIRYAT_PRICE` |
| `KIRYAT_PROVIDER_LOG` | `1` = uma linha de log por chamada |

Segredos: arquivo fora do repositório ou variável marcada como sensível no painel de hospedagem. Só os NOMES aparecem aqui.

## 1. Helius RPC

- **Documentação:** helius.dev/docs (endpoints, authentication, billing/rate-limits, billing/credits), helius.dev/pricing.
- **Endpoint:** `https://mainnet.helius-rpc.com` (JSON-RPC 2.0, sem versão no caminho). Devnet: `devnet.helius-rpc.com`.
- **Autenticação:** cabeçalho `X-Api-Key` (método recomendado pela documentação). O parâmetro `api-key` na URL existe, mas **não é usado** aqui.
- **Limites e planos:**

| Plano | US$/mês | Créditos/mês | RPC req/s |
|---|---|---|---|
| Free | 0 | 1 milhão | 10 (getProgramAccounts: 5) |
| Developer | 49 | 10 milhões | 50 |
| Business | 499 | 100 milhões | 200 |
| Professional | 999 | 200 milhões | 500 |

  Chamada RPC comum = 1 crédito; `getProgramAccounts` e DAS = 10. Comportamento ao esgotar os créditos: não publicado.
- **Termos:** uso para o próprio negócio; proibido revender ou fornecer o serviço a terceiros; chave confidencial. Atribuição: não exigida.
- **Uso no Scan:** todas as leituras da rede Solana. Adaptador: 8 req/s, cota de 1 milhão de créditos/mês, sem cache.
- **Testado:** suíte (todos os cenários). Ao vivo: chave inválida → HTTP 401, reconhecida. **Com chave válida: não executado (não há chave neste ambiente).**

## 2. Raydium API V3

- **Documentação:** docs.raydium.io (for-developers/api e a especificação OpenAPI da api-v3).
- **Endpoint:** `https://api-v3.raydium.io`. Usados: `/pools/info/mint`, `/mint/price`. Resposta `{id, success, data}`.
- **Autenticação:** nenhuma.
- **Limites:** limite progressivo por IP atrás da Cloudflare; **número não publicado**. 429 vem com `Retry-After`. Cache do lado deles: 5 s (`/mint/price`) a 60 s (pools). A documentação avisa que os dados podem estar minutos atrasados.
- **Planos:** só o público, gratuito. Termos comerciais, atribuição e SLA: não publicados.
- **Uso no Scan:** pista de pools e cotação em dólar. Adaptador: 2 req/s, cache de 5 s (preço) e 60 s (pools).
- **Observado ao vivo:** mint desconhecido responde `data: {mint: null}` ou lista vazia, sem erro.
- **Testado:** suíte e ao vivo (disponível, token sem mercado, pool não encontrada).

## 3. Jupiter Token API (v2)

- **Documentação:** developers.jup.ag (tokens/v2, api-setup, api-rate-limit, portal/plans, portal/responses, legal).
- **Endpoint:** `https://api.jup.ag/tokens/v2/search?query=<mint>` (até 100 mints). Mint desconhecido: lista vazia (observado; não documentado).
- **Autenticação:** cabeçalho `x-api-key`, opcional. Chaves no portal developers.jup.ag.
- **Limites e planos** (janela de 60 s, por organização; Token, Price e Swap dividem um balde):

| Plano | US$/mês | Req/s |
|---|---|---|
| Sem chave | 0 | 0,5 |
| Free (com chave) | 0 | 1 |
| Developer | 25 | 10 |
| Launch | 100 | 50 |
| Pro | 500 | 150 |

- **Termos (SDK & API License Agreement):** licença para desenvolvimento interno; §3.2(d) proíbe vender, compartilhar ou sublicenciar o conteúdo obtido; §8.4 exige exibir **"Powered by Jupiter"** ao usuário final. Não há cláusula explícita sobre cache.
- **Uso no Scan:** ficha do token (`externalListing` no relatório de preço): verificação, holders, auditoria. É informação **declarada pelo provedor**; não entra em cálculo nenhum. Cache de 5 min.
- **Testado:** suíte e ao vivo (ficha da BodeCoin; endereço desconhecido → `known: false`).

## 4. Jupiter Price API (v3)

- **Endpoint:** `https://api.jup.ag/price/v3?ids=<mints>` (até 50). Resposta por mint: `usdPrice`, `blockId`, `decimals`, `priceChange24h`, `liquidity`.
- **Regra documentada:** token sem preço confiável é **omitido** da resposta (tipicamente, sem negociação nos últimos 7 dias). O Scan trata a omissão como "sem cotação" e não põe valor no lugar.
- **Autenticação, limites, planos e termos:** os mesmos da Jupiter Token API (balde compartilhado).
- **Mudança de host:** a documentação informa que `lite-api.jup.ag` será desativado aos poucos; o Scan passou a usar `api.jup.ag` (conferido ao vivo, sem chave). Vale também para a cotação de rota (`/swap/v1/quote`), que a documentação atual já substitui pela v2 — segue funcionando, mas é ponto de atenção.
- **Erros:** 401 chave inválida (observado: `{"code":401,"message":"Unauthorized"}`), 429 limite; cabeçalhos `x-ratelimit-*`.
- **Testado:** suíte e ao vivo (disponível sem chave; BodeCoin e Terra Verde Coin omitidas; chave inválida → 401).

## 5. Birdeye

- **Documentação:** data.birdeye.so/docs e birdeye.so/data-api/pricing.
- **Endpoint:** `https://public-api.birdeye.so/defi/price?address=<mint>` (3 CU). Lote (`/defi/multi_price`) **não está no plano gratuito**; por isso o Scan chama um mint por vez.
- **Autenticação:** cabeçalho `X-API-KEY` (obrigatória) e `x-chain: solana`.
- **Limites e planos:**

| Plano | US$/mês | CU/mês | Req/s |
|---|---|---|---|
| Standard | 0 | 30 mil | 1 |
| Lite | 39 | 2,5 milhões | 15 |
| Starter | 99 | 8 milhões | 15 |
| Premium | 199 | 20 milhões | 50 |
| Business | 499 | 60 milhões | 100 |

- **Termos (11/04/2025) — ATENÇÃO:** as cláusulas 10.2.1 e 10.2.3 proíbem armazenar, reproduzir ou fornecer os dados a terceiros, "para fins comerciais ou não", sem consentimento escrito. **Exibir cotação da Birdeye numa página pública exige essa autorização.** Recomendação: manter `birdeye` fora de `KIRYAT_PRICE` até obtê-la.
- **Uso no Scan:** cotação em dólar, opcional. Adaptador: 0,9 req/s, cota de 30 mil CU/mês, cache de 30 s.
- **Testado:** suíte (todos os cenários). Ao vivo: chave inválida → HTTP 401, reconhecida. **Com chave válida: não executado (não há chave neste ambiente).**

## 6. DexScreener

- **Documentação:** docs.dexscreener.com/api/reference e api-terms-and-conditions.
- **Endpoint:** `https://api.dexscreener.com`. Usados: `/token-pairs/v1/solana/{mint}` e `/tokens/v1/solana/{mints}` (até 30 endereços).
- **Autenticação:** nenhuma.
- **Limites:** 300 requisições por minuto nesses endpoints. Status do bloqueio: não publicado.
- **Planos:** gratuito; existe versão paga, com preço só na contratação.
- **Termos:** uso comercial permitido; proibido revender ou disponibilizar a API a terceiros e criar produto concorrente. Atribuição: não exigida.
- **Uso no Scan:** pista de pools e cotação em dólar (par de maior liquidez). Adaptador: 4 req/s, cache de 10 s.
- **Testado:** suíte e ao vivo (disponível; token sem par → lista vazia).

## Testes realizados

Suíte offline `tests/external-providers.test.ts` (53 testes, transporte simulado):

| Cenário pedido | Como foi testado |
|---|---|
| API disponível | por provedor: responde, conta, registra log, serve do cache |
| API indisponível | por provedor: repetição limitada, disjuntor abre, nenhuma chamada sai; falha de rede não vira resposta velha |
| Chave inválida | Helius, Jupiter (Token e Price) e Birdeye: sem repetição, bloqueio de 10 min, demais provedores intactos |
| Limite excedido | por provedor: `Retry-After` curto é respeitado, longo não é esperado; cota do plano esgotada para as chamadas |
| Dados incompletos | por provedor: corpo fora do formato é contado e não entra no cache; ficha da Jupiter com campos inválidos |
| Preço divergente | provedores discordando → `PRICE_DISPUTED`, cada valor com a sua origem |
| Pool não encontrada | Raydium e DexScreener respondem vazio, sem erro |
| Fallback | Birdeye fora do ar, com chave recusada ou no limite: o preço sai com os outros três |
| Jupiter sem preço | nenhum valor substituto; só Jupiter ligada e sem preço → `PRICE_UNAVAILABLE` |

Ao vivo (`integracao/provedores-externos.ts`, 22/12/2026, somente leitura): 19 conferências aprovadas. Não executados ao
vivo: Helius e Birdeye com chave válida (sem chave no ambiente) e o estouro de limite (não se provoca bloqueio de provedor).

## Custos estimados

Estimativa, não medição: assume busca de pools a cada 5 minutos e cerca de 20 leituras de RPC por token em cada busca
(perto de 170 mil chamadas por mês por token acompanhado).

| Cenário | Helius | Jupiter | Raydium | DexScreener | Birdeye | Total/mês |
|---|---|---|---|---|---|---|
| Hoje (ensaio, RPC público) | — | sem chave | grátis | grátis | desligada | **US$ 0** |
| Só planos gratuitos, até ~5 tokens | Free | Free | grátis | grátis | desligada | **US$ 0** |
| Produção inicial, até ~50 tokens | Developer 49 | Free | grátis | grátis | desligada | **US$ 49** |
| Idem, com Birdeye (após autorização escrita) | Developer 49 | Free | grátis | grátis | Lite 39 | **US$ 88** |
| Centenas de tokens | Business 499 | Developer 25 | grátis | grátis | Lite 39 | **US$ 563** |

O plano gratuito da Birdeye (30 mil CU) rende cerca de 10 mil cotações por mês: serve para ensaio, não para produção.

## Pendências de decisão do responsável

1. Contratar (ou não) a Helius; sem ela o Scan segue no RPC público, lento e sujeito a bloqueio.
2. Criar a chave gratuita da Jupiter (dobra o limite) e avaliar a licença, que é restritiva quanto a compartilhar o conteúdo.
3. Birdeye: pedir autorização escrita antes de exibir os dados; até lá, desligada.
