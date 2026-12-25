# CHANGELOG

Resumo cronológico (mais recente primeiro). Detalhes, testes executados e impactos:
[docs/12-HISTORICO-DE-ATUALIZACOES.md](docs/12-HISTORICO-DE-ATUALIZACOES.md).
Projeto sem tags/versões git — referência é **data + commit**.

## 2026-12-25
- **Kiryat Ident — publicação conferida e rascunho de reservas do USDV calculado:** commits `6dd52b2`, `741e36b` e `2b57b84` publicados na VPS em 2026-12-25 e conferidos por HTTP (painel com os botões novos e o modelo corrigido; `/liquidity` devolve `vaultLiquidity` e as condições de resgate gravadas pelo responsável). Valor de resgate 0,98 USD gravado no token. Rascunho `krep_af5a095142c1b4f1`: reserva verificada US$ 1,959594, 1,96 USDV fora do cofre, obrigação US$ 1,9208, cobertura 102,01% (0% sobre todos os emitidos); contas refeitas e saldos conferidos direto na rede. **Relatório NÃO publicado, por decisão do responsável**; a página pública continua com "nenhum relatório de reservas publicado".
- **Kiryat Ident — "Calcular relatório (rascunho)" falhava com o modelo do painel:** o campo vinha com `"eligibleTokens":""` e o backend recusava o texto vazio (`INVALID_DECIMAL`), visto pelo responsável em produção. O backend passa a tratar vazio como não declarado e o modelo do painel deixa de trazer o campo. Leituras do cofre e da reserva (commits `6dd52b2` e `741e36b`) funcionaram em produção em 2026-12-25 23:15 UTC. Testes 220/220. **Publicado na VPS em 2026-12-25** (pull como `kiryat`, restart, is-active).
- **Kiryat Ident — relatório de reservas entende o cofre:** com as regras antigas, o relatório do USDV sairia com a reserva do cofre como "informada" (o cofre não assina) e cobertura perto de 0% (reserva dividida pelos 18 trilhões emitidos). Três mudanças: (1) o cofre provado na conferência do contrato passa a valer como titular verificado, só para o item gravado pela leitura própria do cofre; (2) a cobertura oficial passa a ser sobre os tokens emitidos menos o estoque do cofre provado, lido na rede (a conta sobre todos os emitidos continua no relatório, em `confirmedVsIssuedBps`); carteiras do emissor não são descontadas, por decisão do responsável; (3) novo botão em Reservas, "Ler a reserva do cofre na rede agora" (`POST /admin/tokens/:rede/:mint/reserves/collect-vault`): saldo, estoque e total emitido lidos na rede e cotação do ativo de reserva vinda do Kiryat Scan, sem valor digitado. O caminho antigo com valor digitado recusa o cofre como titular (`USE_VAULT_COLLECT`). Leitura do cofre vencida (48 h) perde o desconto. Testes 220/220. **Publicado na VPS em 2026-12-25.** Comandos usados: `sudo -u kiryat git -C /opt/kiryat/repo pull`, `systemctl restart kiryat-ident`, `systemctl is-active kiryat-ident` (sem variável nova).
- **Kiryat Ident — liquidez do cofre e busca de pools no painel:** a página Liquidez só conhecia pools e mostrava "nenhum pool" para o USDV, cuja liquidez é o cofre. Novo bloco `vaultLiquidity` em `GET /tokens/:rede/:mint/liquidity`: preço de venda do cofre, recompra líquida da taxa, reserva e quantos tokens ela recompra, estoque não vendido. O Scan indica a conta de reserva, o preço, a taxa e a cotação do ativo; o Ident confere que o cofre é o PDA provado e lê estoque e reserva na rede. Relido sozinho a cada 5 min quando alguém consulta. Painel: botões "Ler o cofre na rede agora" e "Buscar pools no Kiryat Scan" (a rota já existia sem botão); o token único passa a vir selecionado em todas as seções. Página pública: cartão do cofre na aba Liquidez e resgate. Testes 218/218; leitura conferida contra a mainnet (reserva 1,96 USDC, conta pertencente ao cofre). **Não publicado na VPS.**
- **Kiryat Ident — ícone da aba:** página pública e painel passam a ter o "K" do Kiryat como ícone da aba do navegador, igual ao do Scan, em verde dólar (`kiryat-identity-trust/src/public/logo.svg`, servido em `/assets/logo.svg`). Testes 213/213. **Publicado na VPS em 2026-12-25 (commit `7633217`); código novo conferido por HTTP e as três telas testadas pelo responsável no navegador.**
- **Kiryat Ident — painel: Resultado na lateral, botão copiar e rolagem das abas:** o cartão Resultado saiu do rodapé de cada seção e virou um painel fixo à direita (telas a partir de 1180 px; abaixo disso continua preso ao rodapé), único para as 13 seções, com botão "Copiar" que copia exatamente o texto exibido. Clicar numa aba leva a barra de abas ao topo da janela; redesenhar a seção (abrir dados de token/emissor, "Atualizar listas") devolve a rolagem em vez de voltar ao início; trocar de seção começa do topo. Testes 213/213; layout e rolagem conferidos no Edge sem interface com dados de teste. **Publicado na VPS em 2026-12-25 (commit `7633217`); código novo conferido por HTTP e as três telas testadas pelo responsável no navegador.**
- **Kiryat Ident — preço visível nas telas:** a página Preço do painel só devolvia JSON e a Visão geral da página pública não mostrava preço. Painel: cartão "Preço atual do token" (preço exibido com a origem + as 6 categorias + fontes), carregado ao abrir a seção; o token único já vem selecionado. Página pública: cartão de preço na Visão geral e linha do cofre na tabela de fontes (fonte sem mercado deixa de aparecer como "descartada"). Nenhum valor é presumido: campo sem dado real mostra o motivo. Testes 211/211. **Publicado na VPS em 2026-12-25 (commit `414fad1`); API devolve `displayPrice` do cofre e o cartão do painel foi visto pelo responsável no navegador.**
- **Kiryat Ident — supply circulante desconta o cofre provado:** o USDV tem supply total de 18 trilhões (confirmado pelo responsável e pela rede) e quase tudo fica no cofre, saindo conforme entra USDC/USDT; o Ident mostrava os 18 trilhões como circulantes. Agora o cálculo desconta também o saldo do cofre PDA provado na conferência do contrato (`basis: onchain_pda_proof`), sem depender de cadastro de endereço (o PDA não assina). Página pública do token passa a mostrar "Supply circulante" com data e endereços descontados. Testes 209/209. **Publicado na VPS em 2026-12-25 (commit `eb61617`):** a API pública devolve circulante `1960000` (1,96 USDV) com o cofre `AiqU…ZhFy` descontado (`17999999999998040000`), igual à leitura direta na mainnet.
- **Kiryat Ident — registros de produção (sem código):** metadados do USDV publicados nos dois destinos e conferidos por HTTP (hash do conteúdo = nome do arquivo; CIDs do IPFS codificam os mesmos hashes; gateways IPFS públicos não confirmados, responderam 429). Verificação de contrato refeita: aviso `SUPPLY_DIVERGES` sumiu; surgiu `ONCHAIN_METADATA_URI_DIFFERS` (o metadado on-chain aponta para arquivo no Supabase).

## 2026-12-24
- **Kiryat Ident — armazenamento dos metadados (dois destinos):** em produção o Ident não tinha destino de armazenamento (`"storages": []`), então "Gerar e publicar logo + JSON" falhava. Nova rota pública `GET /files/<sha256>.<svg|json>` serve a pasta do destino `cdn` (só leitura, hash conferido, SVG com CSP `sandbox`), sem servidor web à parte. Passo a passo e variáveis dos dois destinos (pasta na VPS + nó IPFS em Docker) em `deploy/vps/README.md` e `deploy/vps/ident-storage.env.example`. Testes 207/207. **Ativado na VPS em 2026-12-24:** `GET /api/v1/health` devolve `"storages":["cdn","ipfs"]` e a rota `/files` responde (`STORAGE_NOT_FOUND` para arquivo ausente). Ainda não conferido: publicação real de metadados (gravação nos dois destinos).
- **Kiryat Scan — portfólio mostra o saldo com valor:** o portfólio era criado sem fonte de preço, então só mostrava quantidades. Agora usa o motor de preço do próprio Scan para os tokens acompanhados: preço de mercado quando `PRICE_AVAILABLE`; senão o **preço de referência do cofre** (decisão do responsável), marcado `priceKind: "reference"`, com rótulo "ref. cofre" na tela e aviso de que não é preço de mercado nem valor líquido de resgate. Cofre pausado, mint não acompanhado e SOL ficam sem valor. Exige `KIRYAT_PRICE` + `KIRYAT_POOLS` (já no `scan.env.example`). O portfólio também passou a trazer `name`, `identityStatus` e o símbolo do registro Kiryat (antes o USDV aparecia como "token sem símbolo"). Publicado na VPS pelo responsável no mesmo dia e conferido por HTTP em produção: `GET /api/v1/portfolio` devolve o USDV com símbolo, `VERIFIED_BY_KIRYAT`, preço 0,9998 `reference` e valor calculado (tela não conferida em navegador).
- **Kiryat Ident — preço flexível (cofre e mercado):** a rota de preço ganhou a 6ª categoria `vaultPrice` (preço que o contrato do cofre pratica, lido na rede pelo Scan) e `displayPrice` (mercado quando existe; senão o cofre, com o `kind` de origem). O preço do cofre continua fora de `marketPrice`. Testes 205/205. Publicado na VPS pelo responsável no mesmo dia, com `KIRYAT_PRICE_SOURCES=kiryat-scan` e `KIRYAT_SCAN_URL` ligados; conferido por HTTP em produção: `vaultPrice` e `displayPrice` em 0,9998 (`vault_policy`), `marketPrice` `null`.
- **Verum Wallet — API e guia:** `docs/VERUM_WALLET_GLOBAL_PRICE.md` ganhou a seção "Saldo com valor pela API do Kiryat Scan" (rota, campos, regras de exibição). A carteira em si não foi alterada (sem código-fonte aqui).
- **Site — "Seu saldo" nos Ativos nativos:** cada cartão (BDC, VRC, ESCT) tem um bloco que conecta a carteira e mostra o saldo lido na rede × o preço de referência do cartão; sem preço, mostra só a quantidade. Só leitura; nada é assinado. Lógica exercitada com respostas simuladas; **não conferido em navegador** (Playwright não está instalado nesta máquina) e **não publicado**.
- **Kiryat Ident — raiz respondia 404 em produção:** a regra `public/` do `.gitignore` escondia `kiryat-identity-trust/src/public/`, então a página pública (lista de tokens) nunca chegou à VPS. Exceção adicionada e os três arquivos versionados (commit `2381aca`). Aplicado na VPS pelo responsável no mesmo dia; conferido por HTTP: `/`, `/assets/app.js`, `/assets/app.css`, `/admin` e `/api/v1/health` respondem 200 (lista de tokens no navegador não conferida).
- **Comando para atualizar a VPS** (como root; `git pull` direto falha com "detected dubious ownership" porque o repositório é do usuário `kiryat`): `sudo -u kiryat git -C /opt/kiryat/repo pull` e depois `systemctl restart kiryat-ident kiryat-scan`. Registrado em `deploy/vps/README.md`. A atualização de 2026-12-24 foi rodada pelo responsável e chegou à VPS.
- Health do Ident fica em `/api/v1/health` (não em `/health`); painel em `/admin`.

## 2026-12-23
- **Kiryat Ident: supply circulante dinâmico**: o cálculo lê o supply total da rede junto com os saldos; refaz sozinho quando o valor tem mais de 24 h (na consulta do token) e quando um endereço de reserva é verificado; falha de rede mantém o valor anterior. Painel mostra total, circulante, data e endereços descontados. Variável nova `KIRYAT_CIRCULATING_MAX_AGE_HOURS`. Testes 198/198.
- **Kiryat Ident (painel, Tokens)**: removido do painel o formulário "Verificar endereço manualmente (com evidência)", a pedido do responsável. A rota `POST /admin/tokens/:network/:address/addresses/verify-manual` também foi removida da API (responde 404); endereço de reserva agora só é verificado por assinatura. Testes 195/195.
- **Kiryat Ident (painel, seção Tokens)**: mesma organização da seção Emissores. Seta na linha abre os dados do token (cadastro, autoridades lidas da rede, endereços, alertas e o que falta para virar `verified`); abas Cadastrar token / Contrato na rede / Endereços de reserva / Dados e alertas / Suspender-revogar / Consultar; cadastro por campos (sem JSON); os três formulários de endereço de reserva viraram um só, com assinatura pela carteira do navegador ou colada. API: `GET /admin/tokens/:network/:address` passou a trazer também `promotionBlockers` (aditivo). Testes 194/194.
- **Kiryat Ident — sessão do painel passa a durar 8 h** (antes: 15 min sem uso, 4 h no total). Ajustável por `KIRYAT_SESSION_IDLE_MINUTES` e `KIRYAT_SESSION_MAX_HOURS`. Continua presa ao IP do login e as ações críticas continuam pedindo OTP novo. Recarregar a página (F5) não desloga mais; fechar a aba continua pedindo login. Ainda não publicado na VPS.

- **Correção ERR-024:** painel do Kiryat Ident ficava em branco depois do primeiro emissor ou token cadastrado (as tabelas não eram desenhadas). O cadastro era gravado normalmente.
- **Kiryat Ident — verificação de carteira do emissor num formulário só (Solana):** o painel cadastra a carteira, gera a mensagem e confere a assinatura sem redigitar nada; assina com Phantom/Solflare em um clique ou colando a assinatura (base58 ou base64). Saíram do painel "Atestar carteira manualmente (EVM)" e "Cadastrar chave pública Ed25519"; a API não mudou. Novo `npm run sign:challenge` para assinar com arquivo de chave. Assinatura com extensão real ainda não conferida.
- **Kiryat Ident — dados do emissor visíveis no painel:** cartão "Dados do emissor" com domínios (e o registro TXT a publicar), carteiras e o que falta; a lista mostra domínios e carteiras verificados; o emissor escolhido já vem preenchido nos formulários; o seletor de token some das seções que não usam token.
- **Kiryat Ident — escolha da carteira ao assinar, com Verum Wallet:** o botão "Assinar com a carteira do navegador" abre a lista das carteiras encontradas (Verum Wallet, Phantom, Solflare). Corrigido: a assinatura da Verum vem em base64 e era lida como bytes, o que faria a verificação falhar. Não conferido com a Verum Wallet real.
- **Kiryat Ident — seção Emissores reorganizada:** as etapas viraram abas (1 Registrar emissor, 2 Domínio, 3 Carteira, 4 Manifesto, Suspender / revogar, Consultar); os dados do emissor abrem e fecham pela seta na linha da tabela; o cartão "Resultado" é um só e mantém o último resultado ao trocar de aba.

## 2026-12-22
- **Produção:** integração Kiryat publicada em `kiryatbit.com` (41 commits, migrations 0014/0015 aditivas). **Correção ERR-023:** chave do cliente do Ident colada em uma linha é aceita, e chave inválida não derruba mais o site.
- **Deploy na VPS (em andamento):** arquivos prontos em `deploy/vps/` para publicar o Kiryat Ident e o Kiryat Scan (systemd + Traefik). Ainda não conferido em produção.
- **Correção ERR-022** (página `seguranca` oscilando): sessão local recusada pelo servidor (401) agora é apagada em `CMMDAuth.mfaStatus()`, quebrando o laço `seguranca` ↔ `login`. Ainda não publicado em produção.
- **Kiryat Global Price & Supply** (devnet, não publicado em mainnet/produção; resgate sem taxa NÃO feito por decisão do responsável): programa Anchor `kiryat_price` (uma PDA por mint, calculada pelo programa a partir das contas do cofre), atualizador/indexador no backend (`/v1/tokens/{mint}/feed`), leitura da PDA no SDK (`readPriceFeed`), cartão e rota `GET /api/v1/tokens/{mint}/global-price` no Kiryat Scan, guia para a Verum Wallet (carteira não alterada: sem código-fonte). Nenhum token fica `COVERED` porque o cofre cobra 2% na venda. Relatório e limitações: [docs/KIRYAT_GLOBAL_PRICE.md](docs/KIRYAT_GLOBAL_PRICE.md).
- **Kiryat Global Data API** (`/v1`, desligada por padrão, não publicada): API pública de supply, travado, circulante, reserva e cobertura, lida direto das contas do cofre do `verum_protocol` (o programa `kiryat-price` não existe). Chaves de parceiro (só o hash), escopos, limites, CORS só nas leituras, 308/recusa sem TLS, ETag, webhooks com HMAC e novas tentativas, OpenAPI 3.1, portal, SDK TypeScript com conferência on-chain e sandbox em devnet. Migration aditiva `0015`. **Nenhum token chega a `COVERED`**: a venda do cofre cobra 2%, então o valor de resgate fica `null`. Saldo e recebimento para comerciantes não foram implementados. [docs/KIRYAT_GLOBAL_DATA_API.md](docs/KIRYAT_GLOBAL_DATA_API.md).
- **Kiryat Global Data API — BLOQUEADA antes de implementar:** depende das PDAs do programa `kiryat-price`, que não existe (e está bloqueado). Registro e mapa do que o Scan já tem para reaproveitar em [docs/KIRYAT_GLOBAL_PRICE_ANALISE.md](docs/KIRYAT_GLOBAL_PRICE_ANALISE.md) §8. Nenhum código alterado.
- **Kiryat Global Price & Supply — análise inicial, BLOQUEADO antes de implementar:** os 2 cofres da mainnet (módulo `vault`) só pagam na venda com 2% de taxa, então não existe resgate de 1 token = 1 dólar; o módulo `pool`, que tem venda sem taxa, não está em uso na mainnet. Bloqueio, opções de migração e pendências em [docs/KIRYAT_GLOBAL_PRICE_ANALISE.md](docs/KIRYAT_GLOBAL_PRICE_ANALISE.md). Nenhum código alterado.
- **Correção ERR-021** (Ident não recebia o preço do Scan): o Scan devolve o último relatório de preço enquanto recalcula em segundo plano quando a descoberta de pools venceu (`KIRYAT_PRICE_SERVE_STALE_SECONDS`, padrão 240), e a fonte `kiryat-scan` do Ident passa a esperar o próprio prazo (20 s). Ensaio ao vivo do motor de preço volta a passar; Scan 645/645, Ident 177/177.
- **Homologação final** (Fase 14): regressão completa (1.185 testes, 0 falhas), ensaios de integração ao vivo, revisão de segurança independente e seis relatórios em `docs/` — [RELATORIO_FINAL_KIRYAT](docs/RELATORIO_FINAL_KIRYAT.md), [RELATORIO_TESTES](docs/RELATORIO_TESTES.md), [RELATORIO_SEGURANCA](docs/RELATORIO_SEGURANCA.md), [RELATORIO_COMPATIBILIDADE_CARTEIRAS](docs/RELATORIO_COMPATIBILIDADE_CARTEIRAS.md), [MANUAL_DEPLOY](docs/MANUAL_DEPLOY.md), [PLANO_ROLLBACK](docs/PLANO_ROLLBACK.md). **Liberação não recomendada:** staging incompleto, uma falha de integração (ERR-021) e achados de segurança a decidir. Nenhum código de produto alterado; nenhum deploy.
- **Reconhecimento em carteiras e plataformas externas** (Fase 13): levantamento somente leitura dos quatro tokens (BDC, VRC, ESCT, TRC) — metadata lida da rede, mercado conferido pelo Scan e consulta às APIs públicas de Jupiter, DexScreener, Raydium, Solflare e Phantom — mais os procedimentos oficiais de registro, verificação e preço de cada plataforma. Resultado em [docs/MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md](docs/MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md): Jupiter conhece os quatro (preço só para ESCT), nenhum é verificado em plataforma alguma, DexScreener e a lista da Solflare não os têm. Nenhuma submissão feita. Roteiro: `integracao/reconhecimento-externo.ts`; evidência em `integracao/evidencias/`.
- **Kiryat Scan — Universal Token & Market API** (Fase 12): endpoints por token com resposta padronizada sob o prefixo já existente — `GET /api/v1/tokens`, `/tokens/{mint}`, `/identity`, `/price`, `/market`, `/liquidity`, `/reserves`, `/supply`, `/holders`, `/transactions`, `/pools`, e `/network/health` (`/pools/{poolId}` já existia). É uma fachada sobre identidade, motor de preço, pools e índice; nenhuma regra duplicada. Campo sem informação confiável vem `null` (preço nunca vira zero nem US$ 1; `marketPriceUsd` só em `PRICE_AVAILABLE`). Novos no servidor: chave de API opcional (`KIRYAT_API_KEYS_FILE`, só o SHA-256 guardado), métricas restritas (`/api/v1/monitor/metrics`), log de acesso (`KIRYAT_ACCESS_LOG`), `x-request-id`, teto de requisições simultâneas e bloqueio de tentativas de chave. OpenAPI atualizada (`/api/v1/openapi.json`, `/docs`, `kiryat-scan/docs/openapi.json`). Detalhes e relatório de testes: [kiryat-scan/docs/API-UNIVERSAL.md](kiryat-scan/docs/API-UNIVERSAL.md).
- **Kiryat Scan — provedores externos** (Fase 11): um adaptador independente por provedor (Helius RPC, Raydium API V3, Jupiter Token API v2, Jupiter Price API v3, Birdeye, DexScreener) com chave só em cabeçalho, timeout, repetição limitada, limite de taxa, cota do plano, cache, disjuntor, validação e log. Falha de um provedor não afeta os outros; resposta velha nunca substitui uma falha; token que o provedor não precifica fica sem valor. Novos: rota `GET /api/v1/providers/external`, ficha do token na Jupiter (`externalListing`, informação declarada), crédito "Powered by Jupiter", variáveis `KIRYAT_HELIUS_KEY_FILE`, `KIRYAT_JUPITER_KEY_FILE`, `KIRYAT_PROVIDER_LOG`. Jupiter passou de `lite-api.jup.ag` (em desativação) para `api.jup.ag`. Nenhum plano contratado. Relatório por provedor, testes e custos: [kiryat-scan/docs/EXTERNAL-PROVIDERS.md](kiryat-scan/docs/EXTERNAL-PROVIDERS.md).
- **Kiryat Scan — motor de preço** (Fase 10): cinco indicadores independentes por token, cada um com valor em dólar, fonte, mint, pool, horário, método e confiabilidade. **Referência** = política gravada no contrato do cofre (fase 1 preço fixo; fase 2 reserva ÷ circulação). **Mercado** = reservas de pools AMM conferidos na rede × cotação em dólar do outro ativo (mediana de Jupiter, Raydium, DexScreener e, com chave, Birdeye); TWAP de 1 h quando há histórico; taxa, slippage e profundidade; conferência de x·y=k. **Reservas** = saldo do cofre lido na rede. **Liquidez de pool** e **supply em circulação** com critérios publicados. Estados `PRICE_AVAILABLE`, `PRICE_UNAVAILABLE`, `STALE_PRICE`, `LOW_LIQUIDITY`, `PRICE_DISPUTED`; alertas de divergência entre fontes, entre pools e de salto por negociação isolada. Nenhum preço inventado, nenhum ativo presumido igual a US$ 1, lastro não conta como liquidez. Rotas `/api/v1/price/tokens/{mint}` e `/price/info`, cartão "Preço" na página do token, variáveis `KIRYAT_PRICE`, `KIRYAT_BIRDEYE_KEY_FILE`, `KIRYAT_PRICE_MIN_LIQUIDITY_USD`, `KIRYAT_POOL_MAX_PER_TOKEN`. **Kiryat Ident:** nova fonte de mercado `kiryat-scan` no Price Intelligence (aceita só `PRICE_AVAILABLE`). Contrato do cofre e emissão não foram tocados. Detalhes: [kiryat-scan/docs/PRICE.md](kiryat-scan/docs/PRICE.md).
- **Kiryat Scan — pools AMM** (Fase 09): o Scan localiza os pools AMM reais dos tokens registrados no Ident. Raydium, DexScreener e Jupiter só dão **pistas**; cada pool só é listado depois de conferido na rede (conta do pool existe, pertence ao programa AMM esperado, guarda os dois mints e referencia exatamente um cofre de cada). Reservas = saldo on-chain dos cofres, com os decimais de cada mint; compras, vendas, depósitos e retiradas recentes; histórico de reservas e variação de preço. `POOL_NOT_FOUND` só quando todas as fontes responderam; falha de fonte ou de rede é `UNAVAILABLE`. Quadro "onde está o supply" separa liquidez de pool, cofre da plataforma, carteiras e supply total, cada conta contada uma vez. Rotas `/api/v1/pools…`, cartão na página do token, variáveis `KIRYAT_POOLS`, `KIRYAT_POOL_TOKENS`, `KIRYAT_POOL_SYNC_SECONDS`. No índice por token (Fase 08), cada pool ganhou `category` (`amm` / `platform-vault` / `unknown-program`). **Kiryat Ident:** `POST /api/v1/admin/tokens/…/pools/discover` busca os pools na API pública do Scan e confere cada um de novo na rede antes de registrar (`KIRYAT_SCAN_URL`). Nenhum pool é criado, nenhum fundo é movido, nenhum contrato mudou. Detalhes: [kiryat-scan/docs/POOLS.md](kiryat-scan/docs/POOLS.md).
- **Kiryat Scan — indexação da Solana** (Fase 08): índice por token que acompanha um mint transação a transação, só com o que está finalizado: transações, transferências, contas de token, holders, criação, queimas, supply, programas chamados, pools, liquidez e negociações. Retoma de onde parou após interrupção, não duplica e confere supply, saldos e continuidade do histórico com a rede. Rotas `/api/v1/index/tokens…`. Opcional (`KIRYAT_INDEX_TOKENS`); sem ele nada muda.
- **Kiryat Ident → Kiryat Scan** (Fase 07): o Scan passa a identificar os tokens do registro do Ident. Camada de sincronização que lê a listagem oficial, confere cada mint na Solana por conta própria e só então exibe; dados da rede e do Ident em campos separados; histórico de alterações; status `IDENTIFIED`, `INDEXED`, `VERIFIED_BY_KIRYAT`, `UNVERIFIED`, `SUSPENDED`; página `/identified` e cartão de identidade na página do token (nome, símbolo, logo validado, emissor, endereços associados). No Ident: listagem do registro para sincronização. Só existe com o Ident configurado no Scan.
- **Kiryat Bit → Kiryat Ident automático** (Fase 06): ao criar um token na página do contrato, o backend recebe mint + assinatura (`POST /api/factory/created`), espera a transação **finalizar** na Solana, confere na rede (mint, programa do token, nome, símbolo, decimais, metadados, cofre) e só então registra no Kiryat Ident, ligado ao emissor do usuário. Idempotente; Ident fora do ar → evento guardado e reenviado. Registrado ≠ verificado. Desligado por padrão (`IDENT_ENABLED=false`); criação de token, contrato e cofre não foram alterados.
- **Kiryat Universal Token Registry** (Fase 05): contrato versionado único entre Bit, Ident e Scan (`contratos/kutr/v1/`) — identificador canônico `rede:mint`, evento `kiryat.token.issued/2` com campos obrigatórios, registro `kiryat.registry.asset/1` com cinco dimensões de status independentes. Ident: validação e rota do registro. Bit: cliente OAuth, fila de saída `integration_outbox` (migration 0014, aditiva), desligado por padrão. Scan: rota `/registry/assets` somente leitura. Ainda não ligado ao fluxo de criação do site.
- **Ambiente de integração local** (Fase 04): pasta `integracao/` com script que sobe Kiryat Bit, Ident e Scan isolados (banco PGlite, chaves geradas, sem ler `backend/.env`), modelos de variáveis para local e staging. Branch `feat/integracao-kiryat`. Nenhum código dos sistemas alterado.
- **Identity & Trust: rotas de serviço** (Fase 03, etapa 3.4): cadastro de candidato a emissor, vínculo de carteira por assinatura, atestado de identidade, evento `kiryat.token.issued/2`, reconferência e consulta da prova de controle, todas por credencial OAuth com scope e isolamento por cliente. Testes 156/156. Lado do Ident concluído; Bit e Scan ainda não chamam.
- **Identity & Trust: prova de controle por PDA e multisig** (Fase 03, etapa 3.3): além da assinatura de carteira, o controle passa a poder ser provado pela estrutura on-chain do cofre (sem exigir assinatura do PDA) e por multisig nativo do SPL; proveniência declarada conferida na rede; risco de programa atualizável exposto. Testes 151/151; conferido ao vivo em 4 cofres reais (mainnet e devnet).
- **Identity & Trust: quatro papéis separados e histórico de autoridades** (Fase 03, etapa 3.2): criador, emissor oficial (só após verificação), deployer técnico e mint authority atual; plataforma de criação identificada como infraestrutura, nunca como emissor; histórico só de acréscimo de trocas e revogações de autoridade; atestado de identidade sem dado pessoal, aprovado por operador, para pessoa física. Testes 137/137; conferência ao vivo na mainnet sem regressão.
- **Identity & Trust: autenticação servidor-servidor** (Fase 03, etapa 3.1): OAuth 2.0 Client Credentials com JWT EdDSA — clientes com chave própria (só a pública fica no serviço), tokens de 5 min, scopes, rotação, revogação imediata, HTTPS obrigatório em produção, auditoria. Login por chave + TOTP do painel inalterado. Testes 129/129 e E2E com servidor real 17/17. Nenhum sistema usa a credencial ainda.
- **Home: links "Scan" e "Identity" só para administradores** (igual a Contrato/KUSP): escondidos por padrão, aparecem no menu quando quem entrou está em `ADMIN_EMAILS` e o endereço está configurado (`KIRYAT_SCAN_URL`, `KIRYAT_IDENTITY_URL`). Rota nova `GET /api/access/ferramentas`. Suíte 186/186.
- **Kiryat Identity & Trust** (novo, pasta `kiryat-identity-trust/`): registro oficial de tokens com página pública real, painel admin e API; 10 falhas da versão original corrigidas; BDC, VRC e ESCT conferidos na Solana real — **nenhum está "verificado" ainda** (falta domínio e assinatura das carteiras). Precisa de servidor com disco (não roda na Vercel). **Não publicado.** Suíte própria 111/111.
- **Kiryat Scan** (novo, pasta `kiryat-scan/`): explorador de blockchain somente leitura, operando **somente na Solana** (outras 13 redes foram validadas ao vivo e ficaram desligadas); mostra BDC, VRC e ESCT com nome, símbolo e supply lidos da Solana. Projeto Vercel separado — **ainda não publicado**. Suíte própria 490/490.
- **Home (Comprar / Vender pool)**: corrigido o texto invisível (branco sobre branco) na lista aberta do seletor de moedas; o logo do token agora aparece dentro do seletor e do campo de mint.
- **Contrato (Comprar / Vender)**: ao informar o mint, o símbolo aparece ao lado do rótulo "Mint do token" e o logo dentro do campo (lidos do `md/<mint>.json` no Supabase).

## 2026-12-21
- **Título da aba**: home, login, termos, privacidade, segurança, admin Pix, admin KYC e contrato passaram a mostrar só "Kiryat.bit" (antes "… Casa da Moeda Master Digital" / "Mastter.Digital — Terminal do Contrato").
- **Contrato (criar token)**: novo campo "Banner do token (upload)" — envia a imagem ao Supabase Storage e preenche sozinho o "Banner (URL)".
- **Contrato (criar token)**: removida a moldura dourada padrão (DIGITAL · USD) do preview de "Imagem do token (upload)"; o preview agora só aparece quando há imagem, sem moldura.
- **Marca**: logo e favicon de todas as páginas trocados para `icone-kiryatbit.png`; o texto "Master Digital" ao lado da logo virou "KIRYAT-BIT", distribuído na largura de "Casa da Moeda" (home, login, termos, privacidade); os rodapés dessas páginas também passaram a "Casa da Moeda KIRYAT-BIT".
- **Pix: taxa da Mesa OTC 5,8% → 6,9%** (`P2P_FEE_BPS` default 690; estimativa do site igual). Em produção vale o valor gravado na Vercel.
- **Termos de uso v1.1**: seção 17 "Taxas e custos das operações" (Pix 6,9%, spread 1,9%, cofre 2%, taxa de rede).
- **Swap da home**: a linha "Taxa da plataforma" (percentual) virou "Você recebe" (valor líquido); percentuais saíram também da revisão.
- **Correção (ERR-020)**: padrões de segurança de produção (CORS fechado, MFA, conferência da entrega)
  não ligavam na Vercel porque dependiam só de `NODE_ENV`; agora valem também por `VERCEL_ENV`. Suíte 183/183.
- **Página de segurança**: ícone de olho para ver a senha digitada (ativar e desativar o MFA).
- **Blindagem de segurança** (prompt de 12 módulos aplicado ao site): bloqueio de login 3 erros →
  2 h / 9 h / 24 h por origem; MFA obrigatório por padrão em produção, inclusive no KUSP; sessão
  de admin de 12 h; CORS fechado em produção; dupla aprovação ao confirmar pagamento Pix; entrega
  manual conferida na rede; CI com testes e checagem de segredos. Suíte 182/182.
- **Tela de login/cadastro**: link "← Voltar para o início" acima da marca, e a marca também
  leva à página inicial (antes não havia como sair da tela para o site).
- **Painel KUSP**: link "← Página inicial" no topo (e a marca KUSP também leva ao site);
  valores, quantidades, preços e percentuais no padrão dólar (1,234.56), inclusive na digitação.
- **Pix: taxa 5,8% e spread de 1,9% no câmbio** (`P2P_FEE_BPS` 580, `FX_SPREAD_BPS` 190 novo);
  câmbio de reserva do site passa a ser a última cotação real recebida. Suíte 166/166.
- **Resumo da compra Pix sem a linha de taxa**: o quadro mostra só a cotação e o "Você recebe
  (estimado)", já líquido dos 5%. Cálculo e backend inalterados.
- **Correção (ERR-019)**: a remoção do Saque tinha levado junto a seção "Ativos nativos", o
  seletor de ativos do swap e fechamentos de bloco, desconfigurando a home; restaurado.
- **Pix: taxa 5% e validade de 40 min** (defaults do backend e valores fixos do site);
  limites R$ 20–R$ 50.000 mantidos. **Saque removido** do site (aba, painel e JS). Suíte 165/165.
- **Painel do operador de ordens Pix** (`admin-pix.html` + `/api/p2p/admin/orders`): confirmar
  pagamento, registrar entrega manual com a assinatura da transação (ou enviar pela
  tesouraria) e cancelar; tudo restrito a admin e auditado. `PIX_KEY` de produção = CNPJ da
  empresa. Suíte 163/163.

## 2026-12-20
- **Mainnet de ponta a ponta + Pix por chave**: site passa a usar a rede do backend
  (RPC/explorer/USDC/programa de mainnet; fim do bloqueio no `contrato.html`); entrega do
  Pix apontada para mainnet no painel; novo provedor `PIX_CHAVE` (BR Code real por ordem);
  modal mostra a chave lida do próprio QR; `rpcUrl` dos status públicos sem a chave do
  provedor (ERR-017/018). Swap sem entrega bloqueado em mainnet. Suíte 158/158.
- **Limpeza de simulação sem risco**: removido o código morto do antigo "modo Simulação"
  do `contrato.html`; modal Pix deixa de dizer "Transação simulada" quando a entrega é
  real; excluídos 9 scripts de demo/fumaça (`demo-*-devnet`, `smoke-*`,
  `devnet-dispatch-test`, `bank-reserve-bootstrap`) e arquivos locais de demo. Testes e
  simulações em uso (Pix, dispatcher, Swap, mock dos perpétuos) mantidos.
- **KYC no celular — câmera (ERR-016)**: quando o navegador nega a câmera sem perguntar,
  "Tirar foto"/"Tirar selfie" abrem a câmera nativa do aparelho (`<input capture>`), com a
  foto reduzida e convertida para JPEG. No desktop, mensagens de erro específicas
  (bloqueada / inexistente / em uso). Só `frontend/index.html`; ainda não validado em
  aparelho real.

## 2026-12-13
- **Idioma e DDI automáticos por IP**: nova rota `GET /api/geo` (país via
  `x-vercel-ip-country`) + `assets/geo.js` (cache por sessão, fallback
  `navigator.language` em dev). O i18n aplica pt/es/en pelo país SÓ enquanto o usuário
  não escolheu idioma no seletor (a escolha manual continua gravada e vence); os selects
  de DDI (cadastro e formulário de parceria) vêm pré-selecionados pelo país, livres para
  trocar. Teste novo em api.test.ts (44/44).
- **Responsividade mobile (estouro horizontal)**: auditoria completa das 9 páginas e
  correções pontuais — quebra de strings longas (endereços/mints/e-mails/URLs) em
  `.msg`/`.log` do contrato.html, `.mono` da transparencia.html, `td.mono` do kusp.html
  e cards do admin-kyc; toast do kusp limitado à viewport; grid de holders com
  `min-width:0`; funding dos perpétuos e recovery codes em 1 coluna no celular;
  imagem do KYC com `max-w-full`; modal Pix (txid/chave/destino) com `break-all`/
  `min-w-0`. `app.css` recompilado.
- **Cadastro exige CPF/CNPJ válido + e-mail comprovado**: `POST /api/auth/register`
  agora pede `cpfCnpj` (dígitos verificadores, 1 documento por conta → 409
  `CPF_CNPJ_IN_USE`) e `emailCode` de 6 dígitos enviado ao e-mail
  (`REGISTER_EMAIL_CODE_REQUIRED`, default **true**); conta já nasce com
  `emailVerified=true`. Frontend (`login.html`/`auth.js`): campo CPF/CNPJ com máscara e
  cadastro em 2 fases (enviar código → confirmar e criar). Suíte 151/151.

## 2026-12-10
- **Cunhagem (contrato.html) — identidade do token**: logo preenche o círculo da
  moldura (58%→74%); upload agora hospeda a imagem na hora e preenche "Imagem (URL)"
  com a URL pública curta (com limpeza do upload anterior ao trocar); indicador de
  dimensões/proporção do arquivo (ex.: 512×512 · 1:1 ✓) e dicas de padrão (logo 1:1
  512×512; banner 3:1 1500×500).
- **Acesso ao contrato p/ admin**: `CONTRATO_EMAILS` (lista separada da ADMIN_EMAILS)
  atualizada em produção para os 2 e-mails do responsável + redeploy (ERR-015).
- **Docs**: sistema permanente de documentação e governança (README/CLAUDE/
  DOCUMENTACAO/CHANGELOG + docs/01–14), precedido de auditoria completa do código.
- **MFA UI** (`a349113`): página `seguranca` (TOTP com QR, recovery codes, logout-all)
  + passo 2 no login + `GET /api/auth/mfa/status`.
- **Segurança admin no backend** (`708ba4a`): MFA TOTP, trava anti força bruta
  persistida, auditoria `auth_events`, política de senha, logout-all, guarda admin
  central; migration `0013`. Suíte 145/145.
- **Admin de produção**: conta `ceo@verumcrypto.com` provisionada via API de produção;
  `ADMIN_EMAILS` atualizado (painel).
- **create-admin + ícone Pix** (`910eb60`, `1603f53`).
- **MAINNET**: `verum_protocol` deployado em `DDR4r…` (authority fria `ERAo8v…`);
  backend flipável por env (`ed39f9a`) e produção apontando p/ mainnet. UI do contrato
  ainda devnet-default (pendência).
- **Remoção da cunhagem Token-2022 custom** (`bbb57c0`) nas 3 camadas (redeploy 2E4Dw,
  25 instruções); tabelas `token_configs` ficaram órfãs no banco.

## 2026-12-09
- **KUSP** completo (camada aditiva): 22 tabelas, RBAC, tesouraria maker-checker,
  reservas, resgates, PoR, auditoria hash-encadeada, páginas kusp/transparencia;
  auto-registro de tokens da Cunhagem (`877eaee`).

## 2026-12-07/08
- Produção estabilizada em **www.kiryatbit.com**: fix crash uuid@14 (`1133150`,
  override + npm ci), guard same-origin do env.js, reconstrução do banco Supabase
  (poolers corretos), URLs limpas (`7e7a19c`), e-mails kiryatbit (`0b9d1a8`).
- **Metadata Metaplex** no `vault_initialize_pool` (redeploy 2E4Dw).

## 2026-12-06
- **Modelo de taxas 2%** (1% Casa + 1% split) + supply 100% pré-cunhado no vault;
  validado on-chain (10/10).

## 2026-12-04
- **`verum_protocol` unificado** (issuer+hook+pool+vault) deployado em devnet
  `2E4Dw…`; smoke on-chain completo; toolchain 4.4.2 obrigatória identificada.

## 2026-11 (marcos)
- 27/11: swap em modo simulação no painel (motor anti-drenagem validado).
- 22/11: ponte backend→on-chain (dispatcher SPL real; FactoryClient Anchor).
- 18/11: integração ponta a ponta frontend→Express→Supabase; auth própria; verificação
  e-mail/SMS.
- KYC (CPF/CNPJ + documento + selfie, revisão manual) ao longo de nov–dez.

## Fase inicial (out–nov/2026)
- Site estático + API P2P (Pix simulado) + migrations Supabase legadas 001–003.
  Contexto em `AUDIT.md`/`DECISIONS.md` e `docs/PENDENCIAS.md` (históricos).
