# Matriz de compatibilidade — carteiras e plataformas externas (Fase 13)

Situação dos tokens Kiryat em Phantom, Solflare, OKX Wallet, Jupiter, Birdeye e DexScreener.

- **Data do levantamento:** 22/12/2026, Solana mainnet, somente leitura.
- **Nenhuma submissão foi feita** a nenhuma plataforma e nenhuma conta foi criada.
- **Evidência bruta:** [integracao/evidencias/reconhecimento-externo-2026-12-22.json](../integracao/evidencias/reconhecimento-externo-2026-12-22.json).
- **Como repetir:** `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/reconhecimento-externo.ts`.

Quatro avisos que valem para o documento inteiro:

1. A API da Kiryat **não obriga** carteira nenhuma a usar os nossos preços. Cada carteira escolhe as suas fontes.
2. **Token visível não é token com preço.** Uma carteira pode listar o saldo sem mostrar valor em dólar.
3. **Verificação interna não é aprovação externa.** O status do Kiryat Ident não vale como selo de Jupiter, Phantom ou Solflare.
4. Só foram usados estados **comprovados** por consulta feita neste levantamento. O que não pôde ser consultado está marcado como não verificado.

## Estados

| Estado | Significado aqui | Prova exigida |
|---|---|---|
| `NOT_STARTED` | nenhuma evidência de reconhecimento e nenhuma submissão feita | consulta que voltou vazia, ou impossibilidade de consultar |
| `SUBMITTED` | pedido enviado à plataforma | comprovante do envio |
| `INDEXED` | a plataforma conhece o mint | resposta da API pública da plataforma |
| `PRICE_AVAILABLE` | a plataforma publica preço para o mint | resposta da API pública com preço |
| `VERIFIED_BY_PROVIDER` | selo de verificação da própria plataforma | campo de verificação na API ou na página oficial |
| `REJECTED` | pedido recusado pela plataforma | resposta da plataforma |

## Matriz

| Plataforma | BodeCoin (BDC) | Verum (VRC) | Escoteiros (ESCT) | Terra Verde Coin (TRC) |
|---|---|---|---|---|
| **Jupiter** | `INDEXED` | `INDEXED` | `PRICE_AVAILABLE` | `INDEXED` |
| **DexScreener** | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| **Birdeye** | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) |
| **Phantom** | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| **Solflare** | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| **OKX Wallet** | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) | `NOT_STARTED` (não verificado) |

Nenhum token tem `VERIFIED_BY_PROVIDER`, `SUBMITTED` ou `REJECTED` em plataforma alguma.

### O que comprova cada célula

| Plataforma | Consulta | Resultado |
|---|---|---|
| Jupiter | Token API v2 (`/tokens/v2/search`) e Price API v3 | Os quatro mints constam da Token API, todos com `tags: ["unknown"]`, sem selo de verificação e com *organic score* 0 ("low"). A Price API só devolve preço para ESCT (US$ 0,000355); BDC, VRC e TRC são omitidos |
| DexScreener | `/token-pairs/v1`, `/tokens/v1`, `/latest/dex/pairs` (pelos IDs dos pools) e busca | Todas vazias para os quatro mints e para os pools de BDC e ESCT. Nenhum pedido de *token info* registrado (`/orders/v1`) |
| Birdeye | — | A API exige chave e não há chave neste ambiente. **Não verificado** |
| Phantom | página pública `phantom.com/tokens/solana/<mint>` | 404 para os quatro (200 para o USDC, usado como controle). Não é um meio documentado de verificação e **não prova** como o token aparece dentro da carteira |
| Solflare | API pública da lista de tokens (`token-list-api.solana.cloud`) | Nenhum dos quatro mints está na lista (o USDC, de controle, voltou como `verified: true`) |
| OKX Wallet | — | Não há consulta pública sem credencial. **Não verificado** |

A DexScreener documenta listagem automática para token com pool e ao menos uma transação. BDC, VRC e ESCT têm pool e
negociações e, mesmo assim, estão ausentes da API. **A causa não foi determinada.**

Informação de apoio (fora da lista de plataformas): a **Raydium** tem BDC, VRC e ESCT na sua lista de mints, com logo e
preço. VRC aparece com a marca `hasFreeze`. TRC não consta.

## Etapa 1 — Metadata (lida direto da rede)

| Item | BDC | VRC | ESCT | TRC |
|---|---|---|---|---|
| Mint | `AeAQdg…7dH9` | `42NcQ9…kgxY` | `Ctauy5…ppZt` | `DHSNvL…PBMK` |
| Nome | BodeCoin | Verum | Escoteiros | Terra Verde Coin |
| Símbolo | BDC | VRC | ESCT | TRC |
| Decimais | 9 | 9 | 9 | 6 |
| Token Program | SPL Token | SPL Token | SPL Token | SPL Token |
| Fonte da metadata | Metaplex | Metaplex | Metaplex | Metaplex |
| Mint authority | nenhuma | **ativa** (`GDTNBs…ZrzS`) | nenhuma | nenhuma |
| Freeze authority | nenhuma | **ativa** (`GDTNBs…ZrzS`) | nenhuma | nenhuma |
| Update authority | carteira `13hnHL…D9M8` | carteira `GDTNBs…ZrzS` | carteira `7xPaK9…E8th` | conta do cofre `5iuZfw…HWt` |
| Metadata mutável | sim | sim | sim | sim |
| URI acessível, JSON válido | sim | sim | sim | sim |
| Nome e símbolo do JSON iguais aos da rede | sim | sim | sim | sim |
| Hospedagem da URI | gateway IPFS (Lighthouse) | gateway IPFS (Lighthouse) | gateway IPFS (Lighthouse) | Supabase Storage |
| Logo | PNG, 100 KB | PNG, 87 KB | PNG, 82 KB | PNG, 335 KB |

Os endereços completos estão no arquivo de evidência.

**Conclusão da etapa 1:** os quatro tokens têm metadata completa e coerente no padrão que Phantom e Solflare documentam
(conta Metaplex + JSON na URI). Não há extensão Token-2022 em nenhum deles. Pontos de atenção:

- **VRC mantém autoridade de emissão e de congelamento.** A Raydium já o marca com `hasFreeze`, e a Phantom informa que
  verificações de segurança de terceiros (Blockaid) podem ocultar um token ou exibi-lo com alerta. Remover essas
  autoridades é irreversível e é decisão do responsável; nada foi alterado.
- **Metadata mutável** nos quatro: quem tem a update authority pode trocar nome e logo.
- **Hospedagem:** três tokens dependem de um único gateway IPFS; o TRC depende de um bucket da própria plataforma. Se o
  endereço sair do ar, o logo some das carteiras.
- **Concentração:** a Jupiter informa de 94% a 99,9% do supply nos maiores detentores (BDC, VRC, ESCT), o que pesa
  contra o *organic score* e contra a verificação.

## Etapa 2 — Mercado (conferido na rede pelo Kiryat Scan)

| Item | BDC | VRC | ESCT | TRC |
|---|---|---|---|---|
| Pool AMM | Raydium AMM v4 | Raydium AMM v4 | Raydium AMM v4 + Raydium CPMM | **nenhum** |
| Pool ID | `Gsf3ry…bA5u` | `BoQGrQ…6oWa` | `6nsYVv…4uVA`, `3jZBcD…o1Rv` | — |
| Liquidez (os dois lados) | US$ 1.443 | US$ 973 | US$ 1.174 | US$ 0 |
| Volume 24h (declarado por terceiro) | US$ 59,14 | US$ 3,52 | US$ 1,10 | — |
| Negociações recentes lidas na rede | 2 | 3 | 11 | 0 |
| Preço de mercado (Scan) | US$ 0,002844 | não confirmado (US$ 0,004922 observado) | US$ 0,000356 | — |
| Estado no Scan | `PRICE_AVAILABLE` | `LOW_LIQUIDITY` | `PRICE_AVAILABLE` | `PRICE_UNAVAILABLE` |
| Preço de referência (cofre) | — | — | — | 1 USDC por token |
| Primeiro pool (segundo a Jupiter) | 18/01/2026 | 03/10/2026 | 04/02/2026 | — |
| Detentores (segundo a Jupiter) | 377 | 175 | 292 | 2 |

**Conclusão da etapa 2:** BDC, VRC e ESCT têm pool real e negociações reais, mas com liquidez em torno de US$ 1.000 e
volume diário de poucos dólares. O TRC não tem pool: o preço dele existe só como política do cofre, que nenhuma
plataforma externa lê. **Sem pool não há preço em carteira nenhuma.**

## Etapa 3 — Procedimentos oficiais dos provedores

Lidos na documentação oficial de cada um em 22/12/2026.

### Jupiter

- **Indexação de pools:** automática para mercados criados em DEX suportados (inclui Raydium, Raydium CPMM e CLMM).
  Passado o período de carência, a cada 30 minutos o mercado precisa passar num teste de liquidez (compra de US$ 500
  revendida perdendo menos de 30%, ou diferença de preço de até 20% entre comprar US$ 1.000 e US$ 500); senão sai do roteamento.
- **Preço:** baseado na última troca, com heurísticas. Token sem preço confiável é **omitido** (tipicamente, sem
  negociação em 7 dias).
- **Verificação (programa VRFD):** pedido em `verified.jup.ag/tokens/submit`. Via padrão gratuita, com login pelo X e
  sem prazo; via expressa a 1.000 JUP, primeira análise em 24–48 h, não reembolsável e sem garantia de aprovação.
  Critérios avaliados em conjunto: valor de mercado, *organic score*, distribuição de detentores, unicidade do símbolo,
  liquidez on-chain e apoio social (o mais importante; exige conta do projeto no X). Limites numéricos não publicados.
  O selo significa "versão canônica do token", não endosso, e pode ser retirado.
- **Metadata:** atualização pelo mesmo site (logo, nome, símbolo, descrição, redes, supply em circulação).
- **Motivos de recusa documentados:** conflito de símbolo, abaixo dos limites, pouca atividade, prova social insuficiente.

### Birdeye

- **Indexação:** cobre Raydium (AMM, CLMM, CP). Gatilho e prazo não publicados.
- **Verificação:** não tem processo próprio; o selo verde de tokens SPL é "gerido pela Jupiter".
- **Preço:** só pela API com chave.
- **Metadata:** vem de CoinGecko e CoinMarketCap; atualização manual por formulário pago (US$ 200 a US$ 300). Há duas
  descrições oficiais divergentes do fluxo; qual está em vigor não foi confirmado.

### DexScreener

- **Listagem:** automática quando o token está num pool e tem ao menos uma transação. Sem liquidez mínima publicada.
- **Verificação:** não há programa. Existe o *Enhanced Token Info*, pago (a página mostra US$ 299 e US$ 499).
- **Metadata:** de listas externas (como CoinGecko) ou pelo *Enhanced Token Info*.

## Etapa 4 — Relatório por carteira

### Phantom

| Item | Situação |
|---|---|
| Requisitos técnicos | SPL Token e Token-2022 são compatíveis, mas "a detecção não garante que o token apareça": verificações de segurança podem ocultar ou alertar. Os critérios de spam não são publicados |
| Requisitos de metadata | Lê primeiro a conta Metaplex; depois o JSON da URI; campos on-chain têm prioridade. Token sem metadata aparece como "Unknown". Formato e tamanho de imagem não publicados |
| Fonte de preço documentada | "CoinGecko ou Birdeye". A Jupiter **não** é citada como fonte de preço |
| Necessidade de pool | Sim, na prática: sem liquidez ou negociação recente a Phantom "pode não conseguir exibir um preço confiável". Sem números |
| Processo de submissão | **Não existe** formulário nem e-mail de verificação. A orientação é ser reconhecido por fontes como CoinGecko ou Jupiter, sem garantia e sem prazo. Alerta de spam: recurso no portal da Blockaid |
| Status de reconhecimento | `NOT_STARTED` para os quatro tokens |
| Resultado do teste | Metadata: atende ao que a Phantom documenta (conferido na rede). Página pública do token: 404 para os quatro. **Teste dentro da carteira: não executado** |

### Solflare

| Item | Situação |
|---|---|
| Requisitos técnicos | Token pode receber a marca "Unverified" por ter menos de 24 h, baixa liquidez ou volume, poucos detentores ou falta de volume orgânico. Limites não publicados. Tratamento de Token-2022 não publicado |
| Requisitos de metadata | Lê a metadata on-chain e o JSON da URI. A lista de tokens é gerada por um agregador próprio (repositório `solflare-wallet/token-list`) |
| Fonte de preço documentada | **Não publicada** |
| Necessidade de pool | Sim: para exibir preço o token "precisa atingir patamares de liquidez e volume". Sem números |
| Processo de submissão | **Não existe** formulário. A marca sai sozinha quando os critérios são atingidos; fora isso, só o suporte |
| Status de reconhecimento | `NOT_STARTED` para os quatro tokens (ausentes da lista pública) |
| Resultado do teste | Consulta à API pública da lista: nenhum dos quatro consta. **Teste dentro da carteira: não executado** |

### OKX Wallet

| Item | Situação |
|---|---|
| Requisitos técnicos | Token fora da lista não aparece sozinho: o usuário adiciona como "custom crypto" pelo endereço do mint. Ativos abaixo de 1 USDT vão para "low-value assets". Tokens de alto risco são sinalizados |
| Requisitos de metadata | Origem de nome, símbolo e logo **não publicada** |
| Fonte de preço documentada | **Não publicada** |
| Necessidade de pool | **Não publicada** |
| Processo de submissão | Só o procedimento do usuário (adicionar token personalizado). Não foi encontrado canal para emissores de tokens Solana. O formulário de listagem da OKX é da corretora, não da carteira |
| Status de reconhecimento | `NOT_STARTED` (não verificado: não há consulta pública sem credencial) |
| Resultado do teste | **Não executado** |

### Teste dentro das carteiras (pendente, manual)

Só quem tem uma carteira com saldo dos tokens consegue fazer. Para cada carteira e cada token, registrar com captura de tela:

1. O token aparece na lista principal, em "ocultos/spam" ou não aparece?
2. Nome, símbolo e logo estão corretos?
3. Há selo de verificado, marca de "não verificado" ou alerta de segurança?
4. Há valor em dólar ao lado do saldo? (token visível ≠ preço exibido)
5. Na OKX Wallet: foi preciso adicionar como token personalizado?

## O que falta para avançar (avaliação, não fato)

Em ordem de dependência. Os itens 1 a 4 são decisões do responsável; nenhum foi executado.

1. **VRC:** decidir se as autoridades de emissão e congelamento ficam. Enquanto existirem, alertas de segurança são prováveis.
2. **Presença pública dos projetos:** a Jupiter exige conta própria no X e trata apoio social como o critério mais importante.
3. **Liquidez e atividade:** com cerca de US$ 1.000 por pool e *organic score* 0, a recusa por "abaixo dos limites" é o resultado mais provável de um pedido hoje.
4. **TRC:** sem pool AMM, nenhuma plataforma externa terá preço para ele.
5. **Pedido de verificação na Jupiter** (via gratuita), só com informações verdadeiras e depois dos itens acima. É o passo com maior efeito: a Birdeye usa o selo da Jupiter e a Phantom a cita como fonte confiável.
6. **DexScreener:** investigar por que os pools não aparecem, antes de considerar qualquer serviço pago.
7. **Refazer este levantamento** depois de cada passo e atualizar a matriz.

Custos publicados, caso algum dia sejam considerados: Jupiter via expressa 1.000 JUP; Birdeye US$ 200 a US$ 300; DexScreener US$ 299 a US$ 499. **Nada foi contratado nem pago.**

## Não verificado neste levantamento

- Birdeye (sem chave) e OKX Wallet (sem consulta pública).
- Como cada token aparece **dentro** de Phantom, Solflare e OKX Wallet.
- Por que a DexScreener não lista os pools.
- Por que a Jupiter omite o preço de BDC e VRC (a documentação cita falta de negociação em 7 dias ou heurísticas; a causa exata não é informada).
- Limites numéricos de Phantom, Solflare e Jupiter: não são publicados.
