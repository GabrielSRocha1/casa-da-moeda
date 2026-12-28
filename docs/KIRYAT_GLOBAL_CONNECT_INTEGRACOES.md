# Kiryat Global Connect — Fase 6: integração com corretoras, agregadores e carteiras

- **Data:** 28/12/2026. Solana mainnet. Somente leitura.
- **Nenhuma submissão foi feita, nenhuma conta foi criada e nada foi pago.** Nenhuma integração está concluída.
- **Tokens do levantamento:** USDV (`tPsdSU…JDAC`) e TRC (`DHSNvL…PBMK`), os dois emitidos pelo cofre.
- **Evidência bruta:** [integracao/evidencias/reconhecimento-externo-global-connect-2026-12-28.json](../integracao/evidencias/reconhecimento-externo-global-connect-2026-12-28.json).
- **Como repetir:** `cd kiryat-connect && node scripts/external-recognition.js USDV=<mint> TRC=<mint> --out <arquivo>`.
- Complementa [MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md](MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md) (22/12/2026: BDC, VRC, ESCT e TRC em
  Phantom, Solflare, OKX Wallet, Jupiter, Birdeye e DexScreener). Nada lido agora contradiz aquele levantamento.

## 1. Conclusão

1. **Nenhuma das plataformas pesquisadas documenta aceitar preço servido pela API do emissor.** Jupiter, DexScreener,
   CoinGecko, GeckoTerminal e Phantom dizem de onde vem o preço: de negociações em mercados que elas acompanham. Nas
   demais a documentação não trata do assunto.
2. **Nenhuma documenta aceitar dados de reserva fornecidos pelo emissor.**
3. **O que elas aceitam do emissor é pouco:** o endereço de supply (CoinGecko), o circulante informado (Jupiter,
   DexScreener) e dados cadastrais (logo, site, redes sociais).
4. **O preço em plataforma externa depende de negociação em mercado acompanhado por ela.** O cofre da Kiryat não é um
   mercado que alguma delas acompanhe hoje. USDV e TRC não têm pool em DEX; por isso não têm preço em nenhuma.
5. O Global Connect serve, portanto, para: quem integra direto (corretora, parceiro, carteira própria), para o
   endereço de supply e como fonte de conferência pública. Ele **não** faz o preço aparecer em Phantom, Jupiter ou CoinGecko.

## 2. Estado de cada token hoje (consulta ao vivo)

Cada consulta foi validada com o USDC como controle: só vale se reconhece o USDC.

| Plataforma | USDV | TRC | O que a consulta devolveu |
|---|---|---|---|
| Jupiter | `INDEXED` | `INDEXED` | constam na Token API, `tags: ["unknown"]`, sem selo, *organic score* 0, 2 detentores; a Price API não devolve preço |
| DexScreener | `NOT_STARTED` | `NOT_STARTED` | nenhum par |
| GeckoTerminal | `NOT_STARTED` | `NOT_STARTED` | 404 |
| CoinGecko | `NOT_STARTED` | `NOT_STARTED` | 404 na busca por contrato |
| Raydium (apoio) | `NOT_STARTED` | `NOT_STARTED` | fora da lista de mints |
| Solflare (lista de tokens) | `NOT_STARTED` | `NOT_STARTED` | fora da lista |
| CoinMarketCap, Birdeye, Solscan, OKX Web3, Phantom | não verificado | não verificado | sem consulta pública sem chave; não consultadas |

Estados: os mesmos de `MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md` (`NOT_STARTED`, `SUBMITTED`, `INDEXED`, `PRICE_AVAILABLE`,
`VERIFIED_BY_PROVIDER`, `REJECTED`). Nenhum token tem `SUBMITTED`, `PRICE_AVAILABLE` ou `VERIFIED_BY_PROVIDER`.

## 3. Matriz de compatibilidade (documentação oficial, lida em 28/12/2026)

"n/d" = a documentação oficial não trata do assunto. Não foi presumido nada onde ela é omissa.

| Pergunta | Jupiter | Birdeye | DexScreener | GeckoTerminal | CoinGecko | CoinMarketCap | Solscan | Phantom | OKX Web3 |
|---|---|---|---|---|---|---|---|---|---|
| Aceita API externa de preço do emissor | **não** | n/d | **não** | **não** | **não** | n/d | n/d | **não** | n/d |
| Tem cadastro de tokens | sim (verificação e dados) | só dados (pago) | só dados (pago) | só dados (pago) | sim (formulário) | sim (formulário) | sim (dados e reputação) | não | n/d |
| Indexa tokens SPL sozinha | sim, com mercado em DEX suportado | n/d | sim, com pool e 1 transação | sim, com negociação em DEX suportado | não (análise manual) | sim, páginas automáticas do DexScan (\*) | parcial: entra como "Unclassified" | sim, lê o metadado da rede | parcial: fora da lista, o usuário adiciona à mão |
| Aceita lista pública de mints do emissor | n/d | n/d | só listas de terceiros (ex.: CoinGecko) | n/d | n/d | n/d | n/d | **não** | n/d |
| Tem processo de verificação | sim (`verified.jup.ag`) | não tem próprio; segue a Jupiter | n/d | n/d | sem selo | parcial: páginas "verificadas" (\*) | parcial: níveis de reputação | indireto, por terceiros | parcial: indicador `communityRecognized` |
| Exige pool ou mercado negociável | sim | n/d | sim | sim | sim: 1 corretora integrada | sim (\*) | n/d | sim | n/d |
| Exige volume ou liquidez mínima | sim, com números | n/d | sem números | n/d | não publica | "volume relevante", sem número (\*) | n/d | sim, sem números | n/d para Solana |
| API de submissão ou formulário | portal | formulário | n/d | formulário | formulário | formulário | formulário | nenhum | n/d |
| Aceita dados de reserva do emissor | n/d | n/d | n/d | n/d | **não** | n/d | n/d | n/d | n/d |
| Aceita supply informado pelo emissor | circulante, no portal | não | circulante "autodeclarado" | opcional, na API de DEX | **sim: endereço de supply** | prefere cálculo próprio (\*) | não há campo | n/d | n/d |

(\*) As páginas de suporte da CoinMarketCap recusaram a leitura (HTTP 403). O que está marcado veio só de trechos em
resultado de busca, não da página inteira. **Tratar como não confirmado.**

### O que cada documentação diz, com os números

| Plataforma | Pontos lidos |
|---|---|
| **Jupiter** | Preço = último preço negociado; "tokens não são cadastrados à mão". Token sem negociação em 7 dias costuma ser omitido. Mercado em DEX suportado entra sozinho; a cada 30 minutos precisa passar no teste de liquidez (ida e volta de US$ 500 perdendo menos de 30%, ou impacto de até 20% entre comprar US$ 1.000 e US$ 500). Verificação: gratuita sem prazo, ou expressa por 1.000 JUP com primeira análise em 24 a 48 h. Dados do token (logo, descrição, circulante): gratuito, 2 a 3 dias úteis |
| **Birdeye** | Puxa dados de fontes públicas como CoinGecko e CoinMarketCap. Atualização de dados por formulário: US$ 200 (7 dias úteis) ou US$ 300 (2 dias úteis). O selo verde não é dela: é processado pela Jupiter |
| **DexScreener** | "Todos os dados vêm direto das blockchains, sem APIs ou fontes externas." Lista sozinha o token que entra num pool e tem 1 transação. Dados do token vêm de listas como a da CoinGecko ou do *Enhanced Token Info* (pago) |
| **GeckoTerminal** | O token aparece se é negociado num DEX suportado. Não há pedido de listagem de token; só atualização de dados, com *Fast Pass* de US$ 199 por pedido. Incluir um DEX novo é gratuito, 5 a 10 dias úteis |
| **CoinGecko** | Preço = média ponderada por volume das corretoras integradas. Exige estar em ao menos 1 corretora ativa integrada. Formulário com login; análise em até 5 dias. Aceita um endereço de supply do projeto (seção 4) |
| **CoinMarketCap** | Formulário "Get Listed"; processo "em grande parte manual", sem prazo. O restante não pôde ser lido (\*) |
| **Solscan** | Formulário em `solscan.io/token-update`, gratuito, sem prazo; há atendimento prioritário pago (24 h, preço não informado). Tipos de pedido: reputação, logo e redes, mudança de controle, migração. Pede site, e-mail do domínio do projeto, logo e descrição. Não há campo de preço nem de supply. A origem do preço não pôde ser lida |
| **Phantom** | Mostra preço de token verificado na CoinGecko; senão recorre à Birdeye. Não tem formulário nem e-mail de verificação. A lista de tokens da Solana Labs está descontinuada |
| **OKX Web3** | A lista traz tokens "de plataformas grandes ou considerados relevantes pela OKX"; os demais o usuário adiciona pelo endereço. Não foi encontrado canal de cadastro para token da Solana nem processo para incluir uma fonte de liquidez no agregador |
| **Solflare** (apoio) | A lista de troca segue a Jupiter: liquidez mínima de US$ 250 e impacto máximo de 30%. A marca "Unverified" sai sozinha com idade acima de 24 h, liquidez, volume e detentores; sem números para os dois últimos |

## 4. Adaptadores

### Implementado: endereço de supply (o único dado do emissor que uma plataforma pede por API)

A CoinGecko pede um endereço REST público, em HTTPS, sem chave, em JSON, "com as casas decimais incluídas", consultável a
cada 30 minutos. Ela não publica o formato exato da resposta.

| Rota | Resposta |
|---|---|
| `GET /v1/tokens/{mint}/supply/circulating` | só o número do circulante, por exemplo `1.96` |
| `GET /v1/tokens/{mint}/supply/total` | só o número do supply total |

- O corpo é um número decimal por extenso: é JSON válido e também texto puro. `?format=text` troca só o tipo de conteúdo.
- Vem da mesma leitura da rede das rotas `supply` e `circulation`. Sem leitura não há número: a resposta é `503`.
- Os cabeçalhos `x-kiryat-as-of` e `x-kiryat-stale` dizem a hora e se a leitura é antiga.
- A CoinGecko consulta com o cabeçalho `X-Requested-With: com.coingecko`. O serviço não bloqueia cabeçalho algum; se um
  dia houver firewall na frente, esse cabeçalho precisa passar.
- A CoinGecko avisa que dá prioridade a dados da rede e a declarações da equipe sobre o endereço informado.

**Atenção antes de informar este endereço a qualquer plataforma:** o supply total do USDV na rede é
**18.000.000.000.000** e o circulante é **1,96**. Um agregador que multiplique o supply total pelo preço mostrará uma
avaliação diluída de 18 trilhões de dólares. É o número real do mint; a decisão sobre como apresentá-lo é do responsável.

### Não implementado, e por quê

| Adaptador | Quem pede | Situação |
|---|---|---|
| Preço do emissor | ninguém | nenhuma plataforma documenta aceitar; não há o que adaptar |
| Reservas do emissor | ninguém | idem. Continuam publicadas em `/reserves` e `/proof-of-reserves` para quem integra direto |
| Lista de tokens do emissor | ninguém | a Phantom diz que não usa; as demais não tratam. O Ident já publica `lists/token-list/solana` e o Global Connect publica `registry/mints.txt` |
| API de mercado no padrão CoinGecko (`/tickers`, `/orderbook`, `/historical_trades`) ou CoinMarketCap (`summary`, `ticker`, `trades`) | CoinGecko e CoinMarketCap, **para corretoras e DEX** | exige que o cofre seja aceito como mercado pela plataforma e que haja volume real; decisão do responsável (seção 6) |
| API de eventos da GeckoTerminal (`/latest-block`, `/asset`, `/pair`, `/events`) | GeckoTerminal, para DEX fora da lista | o padrão fala de pools de dois ativos; cofre de emissão não é mencionado. Consultável a cada 2 segundos. Decisão do responsável |
| Interface de AMM da Jupiter (`jupiter-amm-interface`) | Jupiter, para entrar no roteamento | é código Rust do lado da Jupiter, não uma API nossa. Pré-requisitos: auditoria de segurança, uso comprovado, equipe, SDK aberto e teste provando que a cotação é igual à do programa. Decisão do responsável |

Nenhum desses foi escrito porque escrever uma API de mercado sem a plataforma ter aceitado o cofre como mercado seria
simular uma integração.

## 5. Processos de submissão (preparados, **nenhum executado**)

Todos exigem conta, identidade ou pagamento do responsável. O agente não envia nenhum.

| Plataforma | Onde | Custo publicado | O que levar | Situação hoje |
|---|---|---|---|---|
| Jupiter: dados do token | `verified.jup.ag/dashboard/<mint>` | gratuito | logo, descrição, redes, circulante | possível já; não traz preço nem selo |
| Jupiter: verificação | `verified.jup.ag/tokens/submit` | gratuito, ou 1.000 JUP na via expressa | conta do projeto no X, dados do token | recusa provável: 2 detentores, *organic score* 0, sem mercado |
| Solscan | `solscan.io/token-update` | gratuito | site, e-mail do domínio do projeto, logo, descrição neutra, redes | possível já; "todo envio é definitivo" |
| CoinGecko | `partner.coingecko.com/request-form/new` | gratuito (via rápida paga) | endereço de supply (seção 4), site, contratos | não atende ao requisito: nenhuma corretora integrada |
| CoinMarketCap | formulário "Get Listed" | não confirmado | não confirmado (\*) | não atende: sem mercado acompanhado |
| GeckoTerminal | formulário de atualização de dados | US$ 199 | dados do token | sem efeito: o token não é negociado em DEX suportado |
| Birdeye | formulário | US$ 200 a 300 | dados do token | sem efeito antes de haver mercado |
| DexScreener | *Enhanced Token Info* | pago | dados do token | sem efeito: não há par |
| Phantom, OKX Web3 | não existe canal | — | — | dependem de CoinGecko, Birdeye e Jupiter |

Dados cadastrais já disponíveis para qualquer formulário: `GET /v1/tokens/{mint}/identity` (nome, símbolo, logo, site) e
`GET /v1/tokens/{mint}/contracts`.

## 6. Decisões do responsável

1. **Mercado negociável.** Sem pool em DEX suportado, ou sem o cofre aceito como mercado, nenhuma plataforma externa
   mostra preço. Os dois caminhos documentados: criar pool num DEX suportado (liquidez própria, sujeita aos testes de
   liquidez da Jupiter), ou pedir a inclusão do cofre como fonte de liquidez (Jupiter, GeckoTerminal), o que exige
   auditoria, uso comprovado e código aberto.
2. **Supply total do USDV** (18 trilhões na rede contra 1,96 em circulação): decidir antes de informar o endereço de supply.
3. **Pedidos gratuitos e possíveis hoje:** dados do token na Jupiter e na Solscan. Dependem de conta e e-mail do projeto.
4. **Presença pública do projeto** (conta no X, site com domínio próprio): é pré-requisito da verificação da Jupiter e do
   formulário da Solscan.

## 7. Não verificado

- **CoinMarketCap:** critérios de listagem, regras de supply e preço da via prioritária (páginas com HTTP 403).
- **Solscan:** origem do preço, critérios dos níveis de reputação e preço do atendimento prioritário (páginas com HTTP 403).
  Um trecho de busca diz que o preço exige o token na CoinGecko; não confirmado.
- **OKX Web3:** origem do preço e canal de cadastro para tokens da Solana.
- **CoinGecko:** exemplo do corpo esperado no endereço de supply; valor da via rápida (US$ 1.000, só em trecho de busca).
- **GeckoTerminal:** conteúdo do formulário (um trecho de busca mostra US$ 399, em conflito com os US$ 199 do artigo).
- **Jupiter:** se um cofre de emissão, que não é AMM, é aceito como fonte de liquidez; não há valor mínimo publicado.
- **Estado de USDV e TRC** em CoinMarketCap, Birdeye, Solscan, OKX Web3 e dentro das carteiras.
- As páginas foram lidas por uma ferramenta que resume o conteúdo; as citações são as que ela devolveu.
