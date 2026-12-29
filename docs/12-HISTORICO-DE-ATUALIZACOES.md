# 12 — Histórico de Atualizações

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Mais recente primeiro.
> Projeto **não usa tags/versões git** — referência é data + commit. Entradas anteriores
> a 2026-11-18 estão resumidas no fim (fase inicial).
>
> Modelo de entrada nova no fim do arquivo. CHANGELOG.md (raiz) é o resumo; aqui é o detalhe.

---

## 2026-12-29 — Kiryat Global Connect em produção
- **Quem executou:** o responsável, na VPS, pelo roteiro de `deploy/vps/README.md` (commit `4ef0f48`). O agente passou os comandos e conferiu de fora.
- **Ocorrência:** depois de ligar, `systemctl is-active` respondia `activating`. Causa, lida no `journalctl`: `admin-keys.json` gravado como `"id":...,"sha256":...`, sem chaves nem colchetes. Duas tentativas de correção com comandos longos falharam porque o terminal partiu a linha colada; resolvido com `sed -i '1s/^/[{/; $s/$/}]/'` e conferência com `python3 -m json.tool`. O serviço ainda não estava exposto.
- **Conferência de fora (só consultas):** saúde, certificado Let's Encrypt (até 29/03/2027), redirecionamento de http, documentação, 46 pedidos nas rotas documentadas (todos 200, nenhuma com o endereço completo da carteira administradora), área administrativa 404 no endereço público, `POST`/`DELETE` 405, estado do sistema (Helius em uso, Scan e Ident respondendo) e consistência 12 de 12 contra o endereço público.
- **Arquivos alterados depois da implantação:** `kiryat-connect/src/api/limits.js` e `src/monitor/integrations.js` (mensagem de erro sem conteúdo do arquivo), `test/release.test.js` (teste do caso real), `deploy/vps/README.md` (conferência do arquivo de chaves antes de ligar e a ocorrência), `docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md` (seção 7), `kiryat-connect/README.md`, `CHANGELOG.md`, `docs/09-TESTES.md`; evidência `integracao/evidencias/consistencia-global-connect-producao-2026-12-29.json`.
- **Testes executados:** `npm test` em `kiryat-connect` → 71/71.
- **Não verificado:** área administrativa pelo túnel SSH; limite por IP com dois endereços; a correção do log ainda não está na VPS.
- **Pendente (responsável):** manifesto novo da TRC e texto de resgate no painel do Ident; monitor externo de disponibilidade; canal para os alertas; `git pull` e reinício para a correção do log.

## 2026-12-28 — Kiryat Global Connect: Fase 8 (Testes e produção)
- **Autorização:** o responsável pediu commit e push da Fase 7 (`5f40ac1`, no GitHub) e autorizou a Fase 8.
- **Arquivos novos:** `kiryat-connect/test/release.test.js`, `kiryat-connect/scripts/consistency-check.js`, `docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md`, `integracao/evidencias/consistencia-global-connect-2026-12-28.json`.
- **Arquivos alterados:** `deploy/vps/README.md` (roteiro em seis passos, com conferência antes de expor e volta atrás), `kiryat-connect/README.md`, `DOCUMENTACAO.md`, `CHANGELOG.md`, `docs/09-TESTES.md`. Nenhum código do serviço mudou nesta fase.
- **Testes executados:** Global Connect `npm test` → 70/70 (5 novos; na primeira rodada 4 falharam por erro dos próprios testes: nomes de campos errados, uma expressão que confundia texto em português com rastro de erro e a suposição de que o cliente de RPC tinha uma função genérica de chamada, que ele não tem). Scan → 658/658. Ident → 220/220. Ao vivo, mainnet, serviço local: todas as rotas documentadas para USDV e TRC, 46 pedidos, todos 200; consistência com Scan e Ident, 12 de 12 iguais (na primeira execução a conferência acusou 6 campos sem valor por erro do script, que pedia uma página maior que o limite da rota; corrigido).
- **Produção conferida por HTTP:** DNS de `api.kiryatbit.com` aponta para a VPS; Scan serve `reserveAmount` no `global-price`; Ident mascara a carteira administradora nas rotas públicas, exceto no manifesto assinado da TRC (anterior à mudança).
- **Não feito:** implantação na VPS (é do responsável); criação de um token novo na rede; teste de carga; revisão por terceiros; monitor externo de disponibilidade; comparação do binário da mainnet com o código-fonte.
- **Pendente:** o responsável executar o roteiro de `deploy/vps/README.md`; depois, conferência externa por HTTP.

## 2026-12-28 — Kiryat Global Connect: Fase 7 (Dashboard)
- **Autorização:** o responsável pediu commit e push da Fase 6 (`1e2563e`, no GitHub) e autorizou a Fase 7.
- **Arquivos novos:** `kiryat-connect/src/monitor/alerts.js`, `src/monitor/metrics.js`, `src/monitor/integrations.js`, `src/admin/server.js`, `src/admin/ui.js`, `test/monitor.test.js`; `deploy/vps/integrations.example.json`.
- **Arquivos alterados:** `kiryat-connect/src/main.js` (monitor a cada ciclo, servidor administrativo), `src/config.js` (quatro variáveis), `src/api/server.js` (contador por pedido), `README.md`; `deploy/vps/connect.env.example`, `docs/06-CONFIGURACOES.md`, `docs/09-TESTES.md`, `DOCUMENTACAO.md`, `CHANGELOG.md`.
- **Decisões de implementação:** a área administrativa não tem nenhuma ação (o serviço inteiro é só leitura), por isso há um único papel e não foi criado controle por função sem função a distinguir; ela fica em servidor próprio preso a `127.0.0.1`, fora do Traefik, com acesso por túnel SSH; os alertas não são enviados para fora, porque isso exigiria o serviço fazer chamadas de escrita a terceiros; a situação das submissões vem de arquivo mantido pelo responsável, e estado sem prova impede o serviço de subir; os contadores não guardam IP, chave nem endereço consultado; a página segue as cores e a tipografia do Kiryat Scan, sem tocar no painel da Kiryat Bit.
- **Testes executados:** `node --test` com cinco arquivos → 65/65 (14 novos, cada alerta com a falha provocada: reserva reduzida, RPC fora, fonte fora, supply alterado, arquivo truncado). Teste de mutação: três defeitos injetados (limite de cobertura, condição da alteração de saldo, autenticação desligada) → 5 testes falharam; código restaurado. Ao vivo, mainnet, serviço local: sem chave 401, com chave 200, área administrativa inexistente na porta pública (404); USDV e TRC lidos com cobertura 100,00%; RPC, Scan e Ident funcionando; 0 alertas; acessos registrados com o id da chave.
- **Página administrativa:** o navegador de automação não estava conectado; o script da página foi executado num DOM mínimo contra o serviço local e desenhou os seis indicadores e as cinco tabelas com os dados reais. Nessa conferência apareceu um defeito (a coluna "Último erro" mostrava o nome do ponto de acesso mesmo sem erro), corrigido.
- **Não verificado / não feito:** a aparência da página num navegador de verdade; alerta real em produção; execução na VPS; aviso externo dos alertas; monitor externo de disponibilidade.
- **Pendente:** autorização para a Fase 8 (testes e produção).

## 2026-12-28 — Kiryat Global Connect: Fase 6 (Exchange Integration)
- **Autorização:** o responsável pediu o commit da Fase 5 (`77e363c`, sem push) e autorizou a Fase 6.
- **Arquivos novos:** `docs/KIRYAT_GLOBAL_CONNECT_INTEGRACOES.md` (matriz, adaptadores, processos de submissão, decisões), `kiryat-connect/scripts/external-recognition.js` (levantamento só de consulta, com o USDC como controle), `integracao/evidencias/reconhecimento-externo-global-connect-2026-12-28.json`.
- **Arquivos alterados:** `kiryat-connect/src/engines/data.js` (`supplyFigure`), `src/api/server.js` e `src/api/openapi.js` (rotas `supply/circulating` e `supply/total`), `docs/openapi.json`, `test/public.test.js`, `README.md`; `DOCUMENTACAO.md`, `CHANGELOG.md`, `docs/09-TESTES.md`.
- **Pesquisa:** documentação oficial das nove plataformas do prompt, mais Solflare, lida em 28/12/2026. Páginas de suporte da CoinMarketCap e a base de conhecimento da Solscan recusaram a leitura (HTTP 403): o que veio delas está marcado como não confirmado.
- **Achado principal:** nenhuma plataforma documenta aceitar preço ou reserva servidos pelo emissor. O único dado do emissor pedido por API é o endereço de supply (CoinGecko). Por isso só esse adaptador foi escrito; APIs de mercado nos padrões CoinGecko, CoinMarketCap e GeckoTerminal não foram escritas, porque o cofre não foi aceito como mercado por nenhuma delas.
- **Observado:** o supply total do USDV na rede é 18.000.000.000.000 e o circulante é 1,96; um agregador que use o supply total mostrará avaliação diluída de 18 trilhões de dólares.
- **Testes executados:** `node --test` (4 arquivos) → 51/51 (na primeira rodada 50/51: o teste de OpenAPI não conhecia o tipo de conteúdo novo; ajustado no teste). Ao vivo, mainnet, serviço local: `supply/circulating` do USDV devolveu `1.96` (igual à rota `circulation`), `supply/total` devolveu `18000000000000`, `?format=text` em texto puro. Levantamento externo: seis consultas, todas com o controle (USDC) reconhecido.
- **Não feito:** nenhuma submissão, conta ou pagamento. Estado dos tokens em CoinMarketCap, Birdeye, Solscan, OKX Web3 e dentro das carteiras não verificado.
- **Pendente:** autorização para a Fase 7 (painel e alertas).

## 2026-12-28 — Carteira administradora mascarada (Ident e Global Connect)
- **Pedido do responsável:** deixar a carteira com letras do meio visíveis, no máximo 6, ocultando o início e o fim; depois commit e Fase 6.
- **Ident (código alterado por pedido expresso):** novo `kiryat-identity-trust/src/core/mask.js`; `src/api/http.js` aplica a máscara em toda resposta de rota pública, sobre uma cópia (o armazenamento não é tocado); `src/manifest.js` grava a forma mascarada nos manifestos novos; `test/api.test.js` com teste novo; `docs/KIRYAT_PUBLIC_API.md`.
- **Global Connect:** `src/solana/keys.js` (`maskAddress`), `src/engines/data.js` (`security`, `authorities`), `src/api/openapi.js`, `docs/openapi.json`, `test/engines.test.js`, `README.md`.
- **Onde o endereço aparecia no Ident (conferido por HTTP em produção):** rota do token (7 campos: `issuerAddress`, histórico de autoridades, verificação de contrato), `identity`, `issuers/{id}` e o manifesto assinado da TRC.
- **Limite da máscara:** manifestos já publicados não são alterados na saída, porque isso invalidaria a assinatura. O manifesto atual da TRC continua com o endereço completo até ser publicado um novo.
- **Testes executados:** Ident `node --test test/*.test.js` → 219/219 depois da mudança; `test/api.test.js` com o teste novo → 28/28. Global Connect → 50/50.
- **Scan em produção:** o responsável informou que atualizou; a conferência por HTTP mostrou `global-price` ainda sem `reserveAmount` e `reserveUsd` 4,900000. Causa provável: o `git pull` na VPS foi feito enquanto o push da correção ainda estava travado nesta máquina (só chegou ao GitHub depois). Repetir o `git pull` e o reinício.
- **Não verificado:** produção do Ident (depende de `git pull` e reinício na VPS).

## 2026-12-28 — Kiryat Global Connect: Fase 5 (Public API)
- **Autorização:** o responsável pediu commit e push da Fase 4 e das correções (`c6e0678`) e autorizou a Fase 5.
- **Arquivos novos:** `kiryat-connect/src/api/limits.js` (limite, chaves, IP do cliente), `src/api/openapi.js` (tabela de rotas, OpenAPI, página de documentação), `src/engines/history.js`, `scripts/export-openapi.js`, `scripts/new-api-key.js`, `docs/openapi.json`, `test/public.test.js`.
- **Arquivos alterados:** `kiryat-connect/src/api/server.js` (reescrito: limite, chaves, rotas novas, registro de acesso, tempos-limite do servidor), `src/engines/data.js` (identidade, histórico, lote, visão geral), `src/engines/onchain.js` (`readMany`: vários tokens num pedido), `src/config.js`, `src/main.js`, `package.json`, `README.md`; `deploy/vps/connect.env.example`, `deploy/vps/README.md`, `docs/06-CONFIGURACOES.md`, `docs/09-TESTES.md`, `DOCUMENTACAO.md`, `CHANGELOG.md`.
- **Decisões de implementação:** a chave de parceiro só muda o limite, porque a API inteira é pública e de leitura; chave inválida dá 401 em vez de cair para anônimo; atrás do proxy vale o último endereço de `x-forwarded-for`; o histórico só grava leitura real (dado antigo nunca vira ponto) e começa na data em que o serviço sobe; o lote não publica o valor declarado pelo emissor; `identity` repassa só campos públicos do emissor, sem endereços de carteira; a página de documentação não tem script nem recurso externo.
- **Testes executados:** `node --test` com os quatro arquivos → 50/50 (na primeira rodada 48/50: um defeito real, a resposta em lote não marcava `stale` quando outro token estava indisponível, corrigido no código; e um teste que comparava caminhos no formato do Windows, corrigido no teste). Ao vivo, mainnet: `market/prices` (USDV e TRC), `market/overview` (6,86 USDC de reserva para 6,86 de recompra total), `price/history` (1 ponto gravado em arquivo), `identity`, `docs` e `openapi.json` responderam 200; com limite 12, o 13º pedido deu 429 com `Retry-After`; chave errada deu 401.
- **Observado, sem alteração:** o Kiryat Ident publica, na rota pública de identidade, a carteira verificada do emissor ("Carteira do Contrato"), que é a mesma carteira administradora ocultada no Global Connect. O Global Connect não repassa esse campo; a rota do Ident continua mostrando.
- **Não verificado / não feito:** chave válida ao vivo (só em teste automatizado); comportamento atrás do Traefik real (`KIRYAT_CONNECT_TRUST_PROXY`); carga; execução na VPS. A rota `GET /tokens/{mint}` continua devolvendo os dados de registro, sem agregar as demais rotas.
- **Pendente:** autorização para a Fase 6 (matriz de integração com corretoras, agregadores e carteiras).

## 2026-12-28 — Correções após a Fase 4 (Scan, Global Connect, Ident)
- **Pedido do responsável:** corrigir o texto de resgate do Ident; ocultar a carteira administradora; corrigir a regra do caminho emissor + pool; corrigir a diferença de reserva dentro do Scan.
- **Scan (código alterado por pedido expresso):** `kiryat-scan/src/price/global-price.ts` (campo novo `reserveAmount`; `reserveUsd` só pela cotação, vinda de `UniversalApi.reserves`; no feed `reserveUsd` → `reserveAmount`), `scripts/app.ts` (ligação da cotação), `src/scan/ui/registry.js` (cartão), `src/scan/server.ts` (descrição), `docs/openapi.json` (regerado), `docs/API-UNIVERSAL.md`, `tests/global-price.test.ts` (ajustado + 1 teste novo). Falha na cotação não derruba a leitura da rede: `reserveUsd` fica `null`.
- **Global Connect:** `src/engines/data.js` e `src/api/views.js` não publicam mais endereço de carteira administradora; publicam presença (`hasAdmin`, `hasPauseAuthority`, `hasFeeAuthority`) e `contract.upgradeable`. Os endereços seguem públicos na rede e em outros exploradores; a API só deixa de repeti-los.
- **Emissor + pool:** interpretado como correção de documentação (tabela da arquitetura). O contrato não foi alterado: o prompt mestre proíbe alterar contratos e esse caminho não tem nenhum pool na mainnet. Se a intenção for cobrar taxa ou permitir pausa na venda, é mudança de contrato, a decidir à parte.
- **Ident (não executado: exige login de administrador):** no painel administrativo, ação "Definir condições de resgate" (`PUT /tokens/solana/{mint}/redemption-terms`), para o USDV e para a TRC, com as três primeiras condições iguais e a quarta trocada por: "A pausa do cofre bloqueia apenas novas compras; a recompra continua disponível enquanto houver saldo na reserva."
- **Testes executados:** Scan `node --test tests/global-price.test.ts` → 6/6; Global Connect → 38/38. Suíte completa do Scan: ver `docs/09-TESTES.md`.
- **Não verificado:** produção. O Scan da VPS só muda depois de `git pull` e reinício; `tsc` do Scan não foi rodado (o typecheck nesta máquina, pelo compartilhamento de rede, não termina).

## 2026-12-28 — Kiryat Global Connect: Fase 4 (Data Engines)
- **Autorização:** o responsável pediu o commit das fases 2 e 3 (`01955d3`, sem push) e autorizou a Fase 4.
- **Arquivos novos:** `kiryat-connect/src/engines/{economics,onchain,data}.js`, `src/sources/upstream.js`, `test/engines.test.js`.
- **Arquivos alterados:** `kiryat-connect/src/api/server.js` (rotas de dados; `route` passou a ser assíncrona), `src/main.js`, `src/solana/layouts.js` (campos de contabilidade do `PoolState`, extensões Token-2022, conta do programa), `src/registry/discovery.js` (taxa de venda do segundo caminho: 0), `scripts/discover.js`, `test/registry.test.js`, `README.md`; registros em `CHANGELOG.md`, `docs/09-TESTES.md`. Nenhum código de Scan, Ident, backend, frontend ou contrato foi tocado.
- **Diferença em relação à arquitetura da Fase 2:** supply, reservas e segurança estavam previstos como repasse do Scan. Foram feitos como leitura direta da rede, com o Scan usado para conferência (`crossCheck`) e para a cotação em dólar. Motivo: o Scan não lê o caminho emissor + pool, e a leitura direta mantém as rotas no ar se o Scan cair.
- **Regras apuradas no contrato (leitura de código):** cofre: preço fixo na fase 1, reserva ÷ circulante na fase 2, taxa de 2% na compra e na venda, pausa bloqueia só a compra (`vault/instructions/buy.rs`; `sell.rs` não consulta a pausa). Emissor + pool: preço = reserva contabilizada ÷ circulante contabilizado, taxa só na compra, venda sem taxa e sem pausa (`pool/math.rs`, `pool/instructions/swaps.rs`).
- **Testes executados:** `node --test` com os três arquivos → 37/37. Teste de mutação: três defeitos introduzidos de propósito derrubaram 5 testes; código restaurado. Ao vivo, mainnet, USDV: as 12 rotas responderam 200; preço do contrato 1 USDC, resgate líquido 0,98, circulante 1,96, reserva 1,96, cobertura 100,00%, `crossCheck.matches: true` contra o Scan; mercado, volume e transações `null` com motivo (`POOL_NOT_FOUND`, `NO_VOLUME_REPORTED_BY_ANY_SOURCE`, `TOKEN_NOT_INDEXED`). TRC conferida em `price`, `supply` e `reserves`: circulante 4,9, reserva 4,9 USDC, cobertura 100,00%, `crossCheck.matches: true`. Ao vivo, devnet: token `5Gj5g…` (emissor + pool, Token-2022, extensões `metadata_pointer` e `token_metadata`) e cofre `3bE2R…` com preço 0,001.
- **Achados:** (1) o texto de condições de resgate declarado no Ident para o USDV diz "Se o cofre estiver pausado, não há recompra"; o contrato não bloqueia a venda na pausa. A correção é no cadastro do Ident, decisão do responsável. (2) O programa da mainnet é atualizável e a autoridade de atualização é a mesma carteira que administra os cofres; a rota `security` publica esse fato, que já é público na rede.
- **Observado no Scan, sem alteração:** para a TRC, `/reserves` dá 4,89951 dólares (reserva × cotação do USDC) e `/global-price` dá `reserveUsd` 4,900000 (sem a cotação). O Global Connect publica o saldo na moeda de reserva e a conversão do Scan à parte.
- **Não verificado / não feito:** as outras 9 rotas de dados para a TRC; cofre em fase 2 e pool com circulante real acima de zero em rede real (cobertos só por teste com contas simuladas e pelo token da devnet); dado antigo e fonte fora do ar ao vivo (só em teste); uso com a Helius; execução na VPS.
- **Pendente:** autorização para a Fase 5 (envelope final, OpenAPI, documentação, limite de uso, chaves, cache, histórico de preço, rotas em lote).

## 2026-12-28 — Kiryat Global Connect: Fase 3 (Token Registry)
- **Autorização:** o responsável autorizou a Fase 3 e informou que está criando o registro DNS de `api.kiryatbit.com`.
- **Arquivos novos:** `kiryat-connect/` (`package.json`, `README.md`, `src/solana/{keys,layouts,rpc}.js`, `src/registry/{discovery,store,identity,service}.js`, `src/api/{server,views}.js`, `src/config.js`, `src/main.js`, `scripts/discover.js`, `test/{fixtures,registry.test,api.test}.js`); `deploy/vps/kiryat-connect.service`, `traefik-kiryat-connect.yml`, `connect.env.example`.
- **Arquivos alterados (só texto):** `deploy/vps/README.md`, `docs/06-CONFIGURACOES.md`, `docs/09-TESTES.md`, `DOCUMENTACAO.md`, `CHANGELOG.md`. Nenhum código de Scan, Ident, backend, frontend ou contrato foi tocado.
- **Decisões de implementação:** JavaScript puro sem dependências (padrão do Ident), para não exigir instalação nem build; base58, teste de curva ed25519 e endereços derivados escritos no próprio módulo e conferidos contra os endereços reais do cofre do USDV; cliente RPC com lista fechada de métodos de leitura; chave do provedor só em cabeçalho; gravação atômica do registro; texto vindo da rede neutralizado no CSV.
- **Testes executados:** `node --test test/registry.test.js test/api.test.js` → 19/19 (endereços, descoberta nos dois caminhos, 11 casos de conta falsa, registro idempotente e persistente, três estados do Ident, falha de RPC, RPC sem vazamento de URL/chave, configuração, API com filtros/paginação/CSV/métodos de escrita/dado velho). `scripts/discover.js` contra a mainnet: 2 tokens, 0 rejeitados, slot 487145802. Contra a devnet: 8 tokens (7 `vault`, 1 `issuer_pool` em Token-2022), 1 conta `Pool` de layout antigo rejeitada. `src/main.js` local contra a mainnet, 7 chamadas HTTP: 200 nas rotas, 404 para mint desconhecido, 405 para POST.
- **Problema encontrado durante os testes:** um teste falhou por erro da própria conta sintética (dois pools compartilhando a mesma conta de tokens); corrigido no arquivo de apoio do teste, sem afrouxar a verificação.
- **Achado de segurança:** `vault_initialize_pool` não restringe quem cria; o registro lista todo token criado pelo programa. A API marca `verification` a partir do Ident e a documentação orienta filtrar por `verified`.
- **Não verificado / não feito:** execução na VPS; comandos de `deploy/vps/README.md`; limite de uso, chaves de parceiro e OpenAPI (Fase 5); regra de taxa na venda do caminho emissor + pool; nome de Token-2022 com metadado no próprio mint; comportamento com a Helius (testado só com RPC público).
- **Pendente:** autorização para a Fase 4 (preço, supply, reservas, liquidez, volume e segurança).

## 2026-12-28 — Kiryat Global Connect: Fase 2 (arquitetura)
- **Entrada:** respostas do responsável às seis decisões da auditoria (registradas na seção 1 do documento novo).
- **Entrega:** `docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md` (novo). Alterados só para registro: `CHANGELOG.md`, `DOCUMENTACAO.md` e este arquivo. Nenhum código, nenhuma mudança em produção.
- **Desenho:** serviço `kiryat-connect/` na VPS (`127.0.0.1:8792`, `api.kiryatbit.com` via Traefik), só leitura, sem chave privada, sem dependências; repassa Scan e Ident com envelope único e origem por campo; código próprio só para enumerar tokens na rede, ler o caminho emissor + pool e guardar histórico.
- **Verificado na rede:** `getProgramAccounts` com filtro pelo discriminador Anchor, RPC público, 2026-12-28. Mainnet `DDR4r…`: `Pool` 2, `PoolState` 0, `GlobalConfig` 0, `Config` 0. Devnet `2E4Dw…`: `Pool` 8, `PoolState` 1, `GlobalConfig` 1, `Config` 1.
- **Leitura de código:** `verum_protocol/src/pool/state.rs`, `issuer/state.rs`, `deploy/vps/`, `package.json` do Scan e do Ident.
- **Não verificado:** formato campo a campo das respostas a repassar; chamadas pela porta local; DNS e IP da VPS; regra de taxa na venda do caminho emissor + pool.
- **Pendente:** autorização para a Fase 3 (Token Registry); registro DNS de `api.kiryatbit.com`, a cargo do responsável.

## 2026-12-28 — Kiryat Global Connect: Fase 1 (auditoria técnica)
- **Pedido do responsável:** executar a Fase 1 do prompt mestre "Kiryat Global Connect" (`APIs.docx`): auditoria antes de qualquer código.
- **Entrega:** `docs/KIRYAT_GLOBAL_CONNECT_AUDITORIA.md` (novo). Alterados só para registro: `CHANGELOG.md`, `DOCUMENTACAO.md` e este arquivo. Nenhum código, nenhuma mudança em produção.
- **Método:** leitura de `backed-token-factory/programs/verum_protocol/src/vault/` (`math.rs`, `instructions/initialize_pool.rs`, `buy.rs`, `sell.rs`, `admin.rs`) e de `lib.rs`; inventário das rotas (`kiryat-identity-trust/src/api/routes.js`, `docs/kiryat-global-data.openapi.json`, OpenAPI publicado do Scan, 67 caminhos); 29 chamadas GET a `scan.kiryatbit.com`, `ident.kiryatbit.com` e `www.kiryatbit.com/v1` para o USDV; consulta DNS de `api.kiryatbit.com` (não existe).
- **Achados principais:** 14 de 21 endpoints já respondem em produção, 3 em código desligado, 4 inexistentes; Global Data API desligada (404); índice de transações do Scan desligado (`TOKEN_NOT_INDEXED`, `volume24hUsd: null`); registro automático de token novo implementado e desligado (`IDENT_ENABLED=false`); nenhum relatório de reservas publicado no Ident.
- **Contrato versus prompt:** o cofre aceita qualquer mint SPL clássico como moeda de cotação; o preço inicial é parâmetro livre; taxa total de 2% na compra e na venda (constante sem setter); fase 2 muda o preço para reserva/circulante. Autoridade de cunhagem queimada na criação e token sem autoridade de congelamento: confirmados no código.
- **Decisões pedidas ao responsável (6):** significado do preço de referência de US$ 1; módulo novo ou camada sobre o existente; hospedagem; se ligar configuração de Scan e Ident é permitido; quais caminhos de emissão entram; texto público sobre lastro.
- **Não verificado:** binário da mainnet igual ao código lido; tokens emitidos fora do cofre; Swagger UI; material existente de integrações externas (não relido); TRC rota a rota; achados antigos de segurança.
- **Pendente:** autorização para a Fase 2 (arquitetura), depois das decisões.

## 2026-12-28 — Kiryat Global Price: mainnet preparada (nada publicado)
- **Pedido do responsável:** analisar a configuração do `kiryat_price` e fazer as etapas para a mainnet, frontend e backend.
- **Estado encontrado (conferido):** programa `4eVCgn…63hc` executável na devnet e inexistente na mainnet (`getAccountInfo` → `null`); Scan em produção com `source: kiryat-scan-onchain`, `feed: null`, `feedProgramConfigured: false`; `www.kiryatbit.com/v1/tokens` → 404 (Global Data API desligada). Nenhuma página do frontend consome o feed.
- **Bloqueios para publicar daqui:** a máquina usada não tem WSL, toolchain 4.4.2, chave do programa nem carteira com SOL. Deploy on-chain é do responsável (regra 17).
- **Decisões do responsável:** só preparar; autoridade = carteira fria dele; revisão interna antes do deploy; sem atualizador por enquanto.
- **Revisão de segurança (interna):** leitura integral de `lib.rs` e `compute.rs`. Nenhum achado que impeça. Riscos residuais registrados em `docs/KIRYAT_PRICE_MAINNET.md` §2 (programa do cofre imutável na configuração; upgrade authority controla o feed; layout e taxa do cofre são constantes; reserva = saldo inteiro da conta; `update` aberto; feed vence sem atualizador; programa imutável antes da configuração). `cargo test` e build **não executados** nesta data.
- **Arquivos novos:** `integracao/kiryat-price-mainnet.mts`, `docs/KIRYAT_PRICE_MAINNET.md`. **Alterados (só texto):** `kiryat-price/README.md`, `DOCUMENTACAO.md`, `docs/09-TESTES.md`, `CHANGELOG.md`. Nenhum código de backend, Scan, frontend ou programa foi alterado.
- **Testes executados:** `KIRYAT_MAINNET_RPC=https://api.mainnet-beta.solana.com KIRYAT_PRICE_PROGRAM_ID=4eVC… node --import tsx ../integracao/kiryat-price-mainnet.mts` (em `backend/`) → 9 verificações ok, saída 0; USDV: circulante 1960000, reserva 1960000, 100%, `UNVERIFIED`/`REDEMPTION_NOT_ONE_TO_ONE`; TRC: 4900000/4900000, idem. Com RPC da devnet o script recusa (saída 1). A parte que lê programa, configuração e feeds rodou contra a devnet numa cópia temporária (constantes trocadas, apagada depois): configuração e 2 feeds lidos, ok.
- **Não executado:** simulação e envio na mainnet (o programa não existe lá); comandos de deploy do roteiro; suítes do backend e do Scan (nenhum código delas mudou).
- **Pendente:** autorização e execução do deploy pelo responsável (etapas A a C do roteiro); atualizador; revisão independente; multisig.

## 2026-12-28 — Kiryat Scan: Helius ligada na VPS; Ident → Scan conferido
- **Pedido do responsável:** conferir se `KIRYAT_SCAN_URL` já estava no Ident e se a RPC da Helius já estava cadastrada.
- **Ident → Scan (já estava feito):** conferido por HTTP em `GET https://ident.kiryatbit.com/api/v1/tokens/solana/<mint>/price` para USDV e TRC: `sourcesQueried: ["kiryat-scan"]` e `vaultPrice` com `source: kiryat-scan`. `marketPrice` é `null` com `SCAN_PRICE_UNAVAILABLE`, porque o Scan responde `POOL_NOT_FOUND` (Raydium, DexScreener e Jupiter responderam; nenhum pool AMM existe). O arquivo `/etc/kiryat/ident.env` não foi lido; a conclusão vem do comportamento da rota.
- **Helius no Scan (feito hoje pelo responsável, sem código):** antes, `GET /api/v1/providers/external` trazia `helius: API_KEY_NOT_CONFIGURED`. Chave gravada em arquivo e `KIRYAT_HELIUS_KEY_FILE` acrescentada a `/etc/kiryat/scan.env`. Depois: `helius` com `auth: key-configured`, `health: ok`, 13 de 13 chamadas boas, nenhum erro de chave nem 429, cota 13 de 1.000.000 créditos no mês.
- **Erro e correção:** a instrução inicial mandava criar a chave em `/etc/kiryat/helius.key`. O serviço roda como `kiryat` e falhou ao abrir o arquivo (`EACCES: permission denied`, em `scripts/app.ts`, função `secret`); o systemd reiniciou o Scan em laço e o domínio respondeu 502 por cerca de 15 minutos (das 18:35 às 18:49 UTC, pelo que foi observado). A causa exata da recusa (dono do arquivo ou permissão da pasta `/etc/kiryat`) não foi apurada. Correção: chave movida para `/var/lib/kiryat-scan/helius.key`, dono `kiryat:kiryat`, modo 600, e a variável apontada para lá. O `scan.env` não sofre o mesmo problema porque é lido pelo systemd como root.
- **Prevenção:** arquivo de segredo lido pelo próprio processo fica em `/var/lib/kiryat-scan/` (como já ficava a chave de cliente do Ident); testar a leitura como `kiryat` antes de reiniciar. Registrado em `deploy/vps/README.md`.
- **Ident (confirmado pelo responsável):** o responsável editou `KIRYAT_RPC_SOLANA` em `/etc/kiryat/ident.env`, reiniciou o serviço e confirmou que o RPC é a Helius. Health 200 e preço do cofre de volta. Nenhuma rota pública mostra o RPC em uso, então essa confirmação é a palavra dele, não uma conferência por HTTP.
- **Observado e não explicado:** depois do reinício, `referencePrice.usd` do Scan (e `vaultPrice` no Ident) passou de 0,9998 para 1 para USDV e TRC. O cofre vende a 1 USDC; o que mudou foi `inQuoteAsset.usdPerUnit` (cotação do USDC). `jupiter-price` aparecia como `unused` naquele momento; a fonte que deu o 1 não foi rastreada.
- **Documentação:** corrigidas as notas que ainda diziam que a rota de preço respondia `NO_SOURCES_CONFIGURED` (entrada de 2026-12-24 abaixo e `kiryat-identity-trust/docs/KIRYAT_PRICE_INTELLIGENCE.md`).
- **Pendente:** rever a cotação do USDC usada no preço do cofre; a chave Helius do frontend continua com a pendência antiga de rotação (não é a mesma chave).

## 2026-12-25 — Kiryat Ident: cofre e reservas conferidos em produção; rascunho do USDV calculado
- **Publicação (commits `6dd52b2`, `741e36b`, `2b57b84`):** o responsável rodou pull, restart e is-active na VPS. Conferido por HTTP: `/admin` traz "Ler o cofre na rede agora", "Ler a reserva do cofre na rede agora" e o modelo "Passivos/auditoria (JSON, opcional)"; `/liquidity` do USDV devolve `vaultLiquidity` (reserva 1,96, recompra líquida 0,98, não vencido).
- **Cadastros feitos pelo responsável no painel:** valor nominal 1 e de resgate 0,98 USD no token; condições de resgate (4 itens: recompra pelo cofre a 1 USDC, taxa de 2%, pagamento em USDC sujeito à reserva, sem recompra com o cofre pausado), gravadas em 2026-12-25 22:44 UTC e visíveis na rota pública de liquidez. Mínimo, prazo, elegibilidade e documento ficaram vazios (não informados).
- **Rascunho `krep_af5a095142c1b4f1` (23:28 UTC):** item "Reserva do cofre (usdc)" classificado `onchain_verified`, 1,96 USDC × 0,999793 (Scan) = US$ 1,959594; emitidos 18.000.000.000.000; no cofre 17.999.999.999.998,04; fora do cofre 1,96; obrigação 1,96 × 0,98 = US$ 1,9208; cobertura `10201` (102,01%), base `issued_minus_proven_vault_stock`; sobre todos os emitidos 0. Nível de prova `wallet_balances_only` com o aviso `WALLET_BALANCES_ONLY` (sem banco confirmado nem auditoria).
- **Conferência independente:** contas refeitas à mão; `getTokenSupply`, saldo da conta de reserva e saldo do token no cofre lidos direto na mainnet (`18000000000000000000`, `1960000`, `17999999999998040000`), iguais ao rascunho.
- **Não publicado, por decisão do responsável:** o relatório segue como rascunho; a rota pública de reservas continua `no_published_report`. O rótulo do item saiu em minúsculas ("usdc") porque a sigla foi digitada assim; para corrigir é preciso nova leitura e novo rascunho.
- **Não conferido:** cartão do cofre e aba Reservas da página pública não vistos em navegador.

## 2026-12-25 — Kiryat Ident: cálculo do relatório falhava com o campo vazio do painel
- **Relato do responsável (produção, após publicar `741e36b`):** "Ler o cofre na rede agora" e "Ler a reserva do cofre na rede agora" funcionaram (reserva 1,96 USDC, estoque `17999999999998040000`, total `18000000000000000000`); "Calcular relatório (rascunho)" devolveu `INVALID_DECIMAL: Decimal inválido: ""`.
- **Causa:** o modelo do painel trazia `"eligibleTokens":""` e `computeReserveReport` convertia o texto vazio em número.
- **Correção:** `src/reserves.js` trata `eligibleTokens` vazio como não declarado; `src/admin/panel.html` muda o modelo para `{"liabilities":{"obligations":[]}}` com a explicação de que pode executar como está. Teste em `test/vault-liquidity.test.js` passa a calcular com o campo vazio. Suíte 220/220.
- **Observado nas leituras:** a cotação do USDC veio `0.999797645863` às 23:15:04 UTC e `1` às 23:16:38 UTC; consulta ao Scan às 23:20:54 UTC devolveu `0.999794356527`. O Scan usa a mediana de provedores e não presume US$ 1; a origem do `1` naquele instante não foi confirmada.
- **Não conferido:** correção não publicada na VPS; relatório ainda não calculado nem publicado.

## 2026-12-25 — Kiryat Ident: relatório de reservas entende o cofre
- **Pedido do responsável:** corrigir o relatório de reservas para o modelo do cofre, descontando **só o estoque do cofre** e buscando a cotação do ativo de reserva no Scan em vez de aceitar valor digitado.
- **Problema lido no código (`src/reserves.js`):** saldo on-chain só era "verificado" se o titular fosse endereço com posse provada por assinatura (o cofre é endereço de programa e não assina); a obrigação era todos os emitidos × valor de resgate (18 trilhões para ~US$ 1,96 de reserva); o valor unitário do ativo era digitado.
- **Backend:**
  - `classifyItem`: aceita o cofre provado (`control.pda` da conferência do contrato) como titular, mas só para item que traz a marca da leitura do cofre; item digitado continua sem poder ter origem `chain_reader`.
  - `collectVaultReserve` (novo): usa a leitura conferida da liquidez (`refreshVault`: cofre = PDA provado, conta de reserva do ativo certo e pertencente ao cofre) e lê o total emitido na rede; grava um item com saldo da reserva, cotação do Scan (cortada para baixo em 6 casas; a cotação inteira fica em `valuation`), slot, estoque e total do mesmo momento. Substitui a leitura anterior. Sigla do ativo é opcional e só rotula.
  - `collectOnchainItem`: recusa o cofre como titular (`USE_VAULT_COLLECT`), para o valor unitário digitado nunca valer para o cofre.
  - `computeReserveReport`: com item do cofre verificado e dentro da validade (48 h), obrigação = (emitidos − estoque do cofre) × valor de resgate + outras obrigações; `coverage.basis` = `issued_minus_proven_vault_stock`; novos campos `tokensInProvenVault`, `tokensOutstanding`, `totalOutstandingUsd`, `liabilities.vault`; `confirmedVsIssuedBps` mantém a conta sobre todos os emitidos. Sem tokens fora do cofre nem obrigações: cobertura nula com `NO_TOKENS_OUTSTANDING`. Sem item do cofre (ou vencido): regra antiga.
  - `src/api/routes.js`: `POST /admin/tokens/:rede/:mint/reserves/collect-vault` (permissão `reserves.write`). `src/index.js`: reservas ligadas à leitura do cofre da liquidez.
- **Telas:** painel, seção Reservas, ação "Ler a reserva do cofre na rede agora". Página pública, aba Reservas: passivo e barra de cobertura rotulados "tokens fora do cofre", com uma segunda barra para a conta sobre todos os emitidos.
- **Decisão registrada:** tokens em carteiras do emissor continuam contando como obrigação; só o estoque do cofre provado é descontado.
- **Testes:** 2 novos em `test/vault-liquidity.test.js` (leitura, cotação, cobertura, substituição, validade; item fabricado ou de outra carteira não ganha desconto) e o botão em `test/panel.test.js`; suíte completa 220/220.
- **Conta esperada para o USDV (não executada em produção):** reserva 1,96 USDC × cotação do Scan (~0,9997) ÷ (1,96 USDV fora do cofre × valor de resgate 0,98) ≈ 102%. Depende de o valor de resgate 0,98 estar gravado no token.
- **Não conferido:** não publicado na VPS; nenhum relatório calculado ou publicado em produção; telas não vistas em navegador.

## 2026-12-25 — Kiryat Ident: liquidez do cofre e busca de pools no painel
- **Pedido do responsável:** depois do levantamento da página Liquidez, implementar (1) o cofre na visão de liquidez e (2) o botão da busca automática de pools.
- **Situação lida em produção:** `/liquidity` do USDV devolvia `pools: []`, `discovery: null`, sem condições de resgate e fundos "não confirmados". O Scan lia no cofre uma reserva de ~US$ 1,96 para 1,96 USDV em circulação, dado que o Ident não usava.
- **Backend:**
  - `src/integrations/scan-vault.js` (novo): `createScanVaultFeed` lê `GET /api/v1/price/tokens/<mint>` do Scan e devolve, validados no formato, cofre, programa, fase, pausa, taxa, preço no ativo de reserva, mint e cotação em dólar desse ativo e a conta de reserva. Sem `referencePrice` de cofre → `NO_VAULT`; 404 → `NOT_TRACKED`.
  - `src/liquidity.js`: `refreshVault` exige o PDA provado na conferência do contrato; recusa se o cofre do Scan for outro (`VAULT_MISMATCH`); lê na rede o estoque (saldo do token no PDA) e a conta de reserva, que precisa ser conta de token do ativo indicado **pertencente ao PDA** (`RESERVE_ACCOUNT_MISMATCH`); lê as casas decimais no mint do ativo. `refreshVaultIfStale`: relê após 5 min, um pedido por vez, 10 min de espera após falha, mantendo a leitura anterior. `view()` ganha `vaultLiquidity` e as limitações `VAULT_IS_NOT_TRADING_LIQUIDITY`, `VAULT_PAUSED`, `VAULT_PHASE_NOT_MODELED`, `STALE_VAULT_DATA`. Recompra líquida e capacidade só são calculadas na fase 1 com taxa conhecida. Contas em 12 casas com BigInt.
  - `src/api/routes.js`: rota pública de liquidez passa a reler o cofre quando vencido; nova `POST /admin/tokens/:rede/:mint/vault/refresh`. `src/index.js` e `src/server.js`: `vaultFeed` ligado por `KIRYAT_SCAN_URL` (a mesma variável dos pools; nada novo para configurar na VPS).
- **Telas:** painel (`src/admin/panel.html`) com os botões "Ler o cofre na rede agora" e "Buscar pools no Kiryat Scan"; token único pré-selecionado em todas as seções e trocar o token redesenha qualquer seção. Página pública (`src/public/app.js`): cartão "Cofre do emissor (venda e recompra a preço fixo)".
- **O que é de quem:** endereço do cofre, estoque, saldo e dono da conta de reserva = lidos na rede pelo Ident. Preço, taxa, fase e cotação em dólar do ativo de reserva = contrato/cotações via Scan, rotulados como tal na resposta (`policy.source`, `quoteAsset.usdSource`).
- **Testes:** `test/vault-liquidity.test.js` (4: leitura e contas; recusas sem gravar; fase não modelada; releitura automática, falha e dado antigo) e 1 em `test/panel.test.js`; suíte completa 218/218.
- **Conferência real (só leitura, mainnet + Scan de produção):** cofre `AiqU…ZhFy`, fase 1, taxa 200 bps, preço 1 USDC; conta de reserva `kwWA…Bwhz` é do programa SPL Token, mint USDC, dono = cofre, saldo `1960000` (6 casas); estoque `17999999999998040000`.
- **Não conferido:** não publicado na VPS; cartão da página pública e botões não vistos em navegador. Condições de resgate e relatório de reservas continuam não publicados (cadastro do responsável).

## 2026-12-25 — Kiryat Ident: publicações do dia conferidas em produção
- **Preço nas telas (commit `414fad1`):** `/admin` e `/assets/app.js` servem o código novo; `displayPrice` do USDV = cofre (`vault_policy`). Cartão "Preço atual do token" visto pelo responsável.
- **Resultado lateral, copiar, rolagem das abas e ícone K (commit `7633217`):** `/assets/logo.svg` devolve 200 com as cores verdes; `<link rel="icon">` presente em `/` e `/admin`; hash do script do painel igual ao autorizado na CSP. O responsável testou no navegador a cópia, a rolagem das abas e a página Preço: os três OK.
- **Guia da carteira (commit `10f0828`):** só documentação; nada a publicar.

## 2026-12-25 — Kiryat Ident: ícone "K" na aba do navegador
- **Pedido do responsável:** o Ident aparecia com o ícone genérico (globo) na aba; usar o mesmo "K" do Scan, trocando só a cor para verde dólar.
- **Mudança:** `kiryat-identity-trust/src/public/logo.svg` (mesmo desenho de `kiryat-scan/src/scan/ui/logo.svg`, gradiente `#B9E0A3` → `#5FA143`, em torno do verde dólar `#85BB65`). Rota pública `GET /assets/logo.svg` (cache de 24 h, CSP `sandbox`), registrada mesmo sem a página pública, porque o painel também usa. `<link rel="icon">` em `src/public/index.html` e `src/admin/panel.html`.
- **Testes:** `test/hardening.test.js` confere a rota, o tipo, a CSP e o `<link>` nas duas páginas; suíte completa 213/213.
- **Conferência visual:** os dois ícones renderizados lado a lado no Edge sem interface, em 128, 32 e 16 px.
- **Não conferido:** não publicado na VPS; ícone não visto numa aba real do navegador.

## 2026-12-25 — Kiryat Ident: painel com Resultado lateral, copiar e rolagem das abas
- **Pedido do responsável:** pôr o cartão Resultado na lateral direita na versão web, com ícone de copiar; ao clicar nas abas, o cartão escolhido deve ficar à vista; valer para todas as páginas.
- **Mudança (`kiryat-identity-trust/src/admin/panel.html`):**
  - Estrutura `nav` + `.content` (`main` + `aside#side`). O Resultado é criado uma vez por tela em `aside#side`, não mais no fim de cada seção. A partir de 1180 px de largura fica fixo à direita com altura da janela; abaixo disso fica preso ao rodapé, como antes.
  - Botão "Copiar" (`#res-copy`, ícone SVG) no cabeçalho do Resultado: copia o texto exibido pela área de transferência do navegador, com alternativa `execCommand`; desabilitado sem resultado; mostra "Copiado" ou "Não copiou".
  - `renderSection(focus)`: clique em aba rola a barra de abas para o topo (`scrollIntoView({block:'start'})`); nos demais redesenhos a rolagem anterior é devolvida; troca de seção vai ao topo.
- **Alcance:** o Resultado é compartilhado pelas 13 seções do painel. A página pública do Ident e as telas do Scan não têm cartão Resultado e não foram alteradas.
- **Testes:** 2 novos em `test/panel.test.js` (Resultado único no painel lateral em todas as seções e cópia do texto exato; rolagem de abas, de redesenho e de troca de seção); suíte completa 213/213.
- **Conferência visual:** painel servido localmente com dados de teste em memória e aberto no Edge sem interface. Capturas em 1900×940 (Resultado à direita) e 1000×900 (Resultado no rodapé). Medição após clique em aba em 3 tamanhos de janela: o primeiro cartão da aba ficou sempre dentro da janela; a barra chega ao topo quando a página tem altura para rolar.
- **Não conferido:** não publicado na VPS; cópia para a área de transferência não testada em navegador real (só no teste automatizado); Firefox e Safari não testados.

## 2026-12-25 — Kiryat Ident: preço visível no painel e na página pública
- **Pedido do responsável:** o preço do token deve aparecer; só dados reais.
- **Situação:** a API `/price` já devolvia o preço do cofre do USDV (~0,9998, `vault_policy`), mas o painel mostrava apenas JSON na caixa "Resultado" e a Visão geral da página pública não tinha preço. Na tabela de fontes, `kiryat-scan` aparecia como "descartada: SCAN_PRICE_UNAVAILABLE", o que parecia erro.
- **Painel (`src/admin/panel.html`):** cartão "Preço atual do token" no topo da seção Preço, lido da API pública: preço exibido com a origem (mercado ou cofre), tabela das 6 categorias com valor ou motivo da ausência, fontes consultadas. Trocar o token no seletor redesenha a seção; com um único token ele já vem selecionado. Os três botões antigos continuam.
- **Página pública (`src/public/app.js`):** cartão de preço na Visão geral (`displayPrice`, rotulado "Preço de mercado" ou "Preço do cofre"); tabela "Fontes consultadas" ganha a linha do cofre e o texto "sem cotação de mercado nesta fonte".
- **Testes:** 2 novos em `test/panel.test.js` (com fonte de cofre; sem fonte alguma); suíte completa 211/211. O harness do painel passou a emitir `MaxListenersExceededWarning` (um ouvinte por teste), sem efeito no resultado.
- **Não conferido:** não publicado na VPS; nenhuma das duas telas foi aberta em navegador. Nominal e resgate do USDV seguem não declarados (dependem de cadastro pelo responsável).

## 2026-12-25 — Kiryat Ident: supply circulante desconta o cofre provado
- **Pedido do responsável:** supply do USDV é 18 trilhões; os tokens saem do cofre conforme entra USDC/USDT. Ajustar a exibição com dados reais, sem números fictícios.
- **Situação lida em produção:** `getTokenSupply` na mainnet = `18000000000000000000` (6 decimais); o cofre PDA `AiqU…ZhFy` guarda 17.999.999.999.998,04 USDV; o Ident devolvia `circulatingSupply.raw` = supply total, com `excludedBalances: []`. Não havia caminho no painel para descontar o cofre: endereço de vault só é verificado por assinatura, e PDA não assina.
- **Mudança (`kiryat-identity-trust/src/tokens.js`, `computeCirculatingSupply`):** além dos endereços verificados de reserva/vault/tesouraria, desconta o saldo do cofre quando a conferência do contrato está `verified` e `control.pda` está `applicable` e `ok`. Cada item descontado leva `basis` (`verified_address` ou `onchain_pda_proof`) e, no caso do PDA, `programId`. O mesmo endereço não é contado duas vezes. Saldo e total vêm da rede no momento do cálculo.
- **Telas:** `src/public/app.js` mostra "Supply circulante" no cartão de identidade (valor, data do cálculo, endereços descontados; valor apenas declarado aparece rotulado como tal). `src/admin/panel.html`: texto do botão "Atualizar supply circulante agora".
- **Testes:** 1 novo em `test/control-proofs.test.js` (sem prova nada é descontado; com prova desconta; sem contagem dupla); suíte completa 209/209.
- **Produção (2026-12-25 17:21 UTC, conferido por HTTP):** após deploy do commit `eb61617` e do botão "Atualizar supply circulante agora", `circulatingSupply.raw` = `1960000`, `excludedBalances` = cofre `AiqU…ZhFy` com `17999999999998040000` (`onchain_pda_proof`); `getTokenAccountsByOwner` na mainnet devolveu o mesmo saldo.
- **Não conferido:** página pública não aberta em navegador. O Portfólio do Scan continua multiplicando o saldo de qualquer endereço consultado pelo preço do cofre, inclusive o do próprio cofre.

## 2026-12-25 — Kiryat Ident: registros de produção (metadados e verificação)
- **Metadados do USDV:** `GET /files/58bdee7b…2e0a.json` e `/files/44673c0e…349b.svg` devolvem 200; SHA-256 do conteúdo baixado igual ao nome nos dois; `metadata.verification.status: ok`. Os CIDs `bafkrei…` decodificam para os mesmos hashes. Gateways públicos (`ipfs.io`, `dweb.link`, `w3s.link`) responderam 429: alcance externo do nó não confirmado.
- **Verificação de contrato refeita em 2026-12-25 14:39 UTC:** sem divergências; `SUPPLY_DIVERGES` (comparação antiga com os 18 milhões digitados no cadastro) deixou de aparecer. Novo aviso `ONCHAIN_METADATA_URI_DIFFERS`: a URI on-chain é um arquivo em `supabase.co`, não o JSON publicado pelo Ident.
- **Preço em produção:** `/price` devolve só `vaultPrice`/`displayPrice` (~0,9998, `vault_policy`); nominal, resgate, mercado, referência e estimado vazios.

## 2026-12-24 — Kiryat Ident: destinos de armazenamento dos metadados
- **Pedido do responsável:** preparar os dois destinos na VPS para publicar os metadados do USDV antes do manifesto.
- **Situação:** `GET /api/v1/health` em produção devolvia `"storages": []`; a publicação exige dois destinos.
- **Mudança (`kiryat-identity-trust/src/api/routes.js`):** rota `GET /files/:name`, registrada só quando há destino de pasta (`KIRYAT_STORAGE_CDN_DIR`). Aceita apenas `<64 hex>.svg|json`, lê pelo nome-base (não sai da pasta), confere o SHA-256 do conteúdo contra o nome (divergência → 500) e envia o SVG com CSP `sandbox`, porque a origem é a mesma do painel.
- **Deploy (`deploy/vps/`):** `ident-storage.env.example` e seção nova no `README.md`: destino 1 = `/var/lib/kiryat-ident/cdn` servido em `https://ident.kiryatbit.com/files`; destino 2 = Kubo em Docker (`ipfs/kubo`, API 5001 e gateway 8081 só em `127.0.0.1`).
- **Testes:** 2 novos em `test/api.test.js` (publicar, servir, hash, nomes inválidos, arquivo adulterado, rota ausente sem destino); `npm test` 207/207.
- **Produção (2026-12-24, conferido por HTTP):** o responsável executou os passos na VPS. `GET /api/v1/health` devolve `"storages":["cdn","ipfs"]`; `GET /files/<64 zeros>.json` e `.svg` devolvem 404 `STORAGE_NOT_FOUND` (rota ativa, arquivo ausente); nome fora do padrão devolve 404 `NOT_FOUND`.
- **Não conferido:** publicação real de metadados (gravação na pasta e no nó IPFS). Os dois destinos ficam na mesma máquina.

## 2026-12-24 — Kiryat Scan: saldo com valor no portfólio
- **Pedido do responsável:** mostrar o saldo com valor dos tokens criados (USDV já `verified` no Ident), no portfólio do Scan, no site e na Verum Wallet, usando o preço de referência do cofre.
- **Causa:** `scripts/app.ts` criava o `PortfolioService` sem `prices`, mesmo com o motor de preço ligado; em produção `GET /api/v1/portfolio/info` devolvia `prices: null`.
- **Mudança (só `kiryat-scan/`):** novo `src/portfolio/engine-prices.ts` (`enginePriceSource`): preço de mercado só com `PRICE_AVAILABLE`; senão o `referencePrice` do relatório (política do cofre lida na rede), desde que tenha valor, horário, não esteja pausado e a confiabilidade não seja `none`. Mint não acompanhado, outra rede e ativo nativo não consultam o motor. `PriceSource.usd` pode devolver `source` e `kind`; `Holding` ganhou `priceKind` (`market` / `reference` / `null`) — aditivo na API. `PortfolioService` acrescenta um aviso quando há posição avaliada por referência. Tela: rótulo "ref. cofre" ao lado do preço.
- **Não mudou:** nenhum contrato, nenhum fundo movido; o Ident continua aceitando só preço de mercado na fonte `kiryat-scan`.
- **Testes:** `tests/portfolio-engine-prices.test.ts` (7 novos); suíte completa do Scan sem falhas; `tsc --noEmit` limpo. Ao vivo: servidor local contra a mainnet, `GET /api/v1/portfolio?items=solana:<cofre>:<mint USDV>` devolveu preço 0,9997 `reference` `onchain:vault-policy` e valor calculado. **Não conferido no navegador.**
- **Limites conhecidos:** o símbolo do token vem `null` no portfólio da Solana (a tela mostra "token sem símbolo" + endereço); SOL continua sem preço (não há fonte para o ativo nativo).
- **Identidade no portfólio:** `PortfolioService` aceita `known(network, id)`; `Holding` ganhou `name` e `identityStatus`, e o símbolo do registro Kiryat preenche a posição quando a rede não informa (Solana). Casa só pelo endereço do mint, nunca pelo símbolo.
- **Pendente:** publicar na VPS (`sudo -u kiryat git -C /opt/kiryat/repo pull` + `systemctl restart kiryat-ident kiryat-scan`).

## 2026-12-24 — Kiryat Ident: preço do cofre além do mercado
- **Pedido do responsável:** deixar o Ident flexível — buscar o preço pelo cofre e pelo mercado.
- **Mudança (só `kiryat-identity-trust/`):** a fonte `kiryat-scan` (`src/integrations/scan-price.js`) ganhou `vaultQuote`, que lê `referencePrice` do mesmo relatório do Scan (uma chamada só para mercado e cofre); recusa token sem cofre, cofre pausado e dado malformado. `PriceService` grava o preço do cofre no snapshot e devolve `vaultPrice` (`kind: vault_policy`, valor em texto decimal, cofre, programa, fase, `sellFeeBps`) e `displayPrice` (mercado se houver; senão cofre). `marketPrice`, `referencePrice` e `confidence` não mudaram: o preço do cofre não entra neles. Página pública mostra "6. Preço do cofre"; OpenAPI atualizado.
- **Testes:** 7 novos em `test/scan-price-source.test.js`; `npm test` 205/205. Só respostas simuladas do Scan.
- **Pendente:** definir `KIRYAT_PRICE_SOURCES=kiryat-scan` e `KIRYAT_SCAN_URL=https://scan.kiryatbit.com` no ambiente do Ident na VPS (na data, a rota respondia `NO_SOURCES_CONFIGURED`) e publicar. **Resolvido:** publicado no mesmo dia com as duas variáveis; conferido de novo por HTTP em 2026-12-28.

## 2026-12-24 — Site: saldo da carteira nos Ativos nativos; guia da Verum Wallet
- **Pedido do responsável:** saldo com valor no site, na seção "Ativos nativos"; para a Verum Wallet, API do Scan pronta e guia atualizado.
- **Site (`frontend/index.html`, `frontend/assets/i18n.js`):** módulo `WalletBalance` e bloco `data-balance` em cada cartão do carrossel. Conecta pela `WalletActions.connect()`, lê `getTokenAccountsByOwner` na RPC pública da Solana (soma exata em `BigInt`) e mostra quantidade e valor = saldo × `priceUsd` do cartão. Estados: desconectado, lendo, erro com "tentar de novo", sem preço. Visitante deslogado que clica é levado ao login (regra geral dos botões). Textos em pt/es/en.
- **Guia (`docs/VERUM_WALLET_GLOBAL_PRICE.md`):** rota `GET /api/v1/portfolio?items=solana:<endereço>`, campos por posição e regras de exibição por `priceKind`.
- **Testes:** sintaxe dos scripts da página conferida; lógica do `WalletBalance` exercitada em Node com RPC simulada (soma de contas, sem preço, erro de RPC, sem carteira). **Não rodou em navegador:** os testes do site usam Playwright, que não está instalado nesta máquina.
- **Limite conhecido:** a RPC pública pode recusar ou limitar pedidos do navegador; nesse caso o bloco mostra o erro com "tentar de novo". O USDV não está no carrossel (ele lista BDC, VRC e ESCT).

## 2026-12-23 — Kiryat Ident: sessão do painel de 8 h
- **Pedido do responsável:** a sessão do painel caía no mesmo dia do login ("Sessão ausente ou expirada" ao registrar emissor); deve durar pelo menos 8 h.
- **Causa:** limites fixos no código — 15 min sem uso e 4 h no total (`src/auth.js`), sem variável de ambiente.
- **Mudança (só `kiryat-identity-trust/`):** padrão do `AuthService` passa a 8 h sem uso e 8 h no total; `createKiryat` aceita `authConfig`; `src/server.js` lê `KIRYAT_SESSION_IDLE_MINUTES` e `KIRYAT_SESSION_MAX_HOURS` (valor inválido impede a subida); `expiresInSeconds` do login devolve o menor dos dois limites. `README.md` e `docs/KIRYAT_PUBLIC_API.md` atualizados.
- **Recarregar a página não desloga mais (pedido do responsável):** `src/admin/panel.html` guarda o token de sessão no `sessionStorage` (junto com a seção e o token selecionado) e, ao carregar, confere em `GET /admin/me`; se o servidor recusar, apaga e mostra o login. Fechar a aba continua exigindo login; "Sair" apaga o token guardado. A chave de API nunca é guardada.
- **Não mudou:** sessão presa ao IP do login, OTP novo nas ações críticas.
- **Testes:** `npm test` 178/178; o teste de expiração agora confere que a sessão vale após 7 h sem uso e cai após 8 h; o teste do painel confere que só o token vai para o `sessionStorage` e que não há `localStorage`. A retomada após F5 **não foi exercitada em navegador**.
- **Correção ERR-024 (mesmo dia):** painel ficava em branco depois do primeiro emissor cadastrado (a função `h()` não aceitava lista de filhos, usada pelas tabelas). Corrigido; novo `test/panel.test.js` executa o script real do painel com um DOM mínimo e cobre também F5, aba nova e Sair. `npm test` 181/181. Sem navegador real.
- **Publicação:** commit `ede9f07` enviado ao GitHub; a correção do ERR-024 vai em commit seguinte. A aplicação na VPS (`git pull` + `systemctl restart kiryat-ident`) é feita pelo responsável.

## 2026-12-23 — Kiryat Ident: verificação de carteira do emissor simplificada (só Solana)
- **Pedido do responsável:** uma única verificação, só Solana, sem redigitar emissor/rede/endereço em três formulários. Plano aprovado antes da implementação.
- **Painel (`kiryat-identity-trust/src/admin/panel.html`):** os formulários "Adicionar carteira institucional", "Criar desafio de assinatura" e "Verificar carteira por assinatura" viraram o cartão único "Verificar carteira do emissor (Solana)" (`walletCard()`); "Atestar carteira manualmente (EVM)" e "Cadastrar chave pública Ed25519" saíram do painel. "Registrar emissor" não pergunta mais as redes (envia `["solana"]`). A tabela de emissores mostra "Carteiras verificadas".
- **O que NÃO foi eliminado:** a assinatura da carteira e o desafio com validade (o painel só passou a gerá-lo sozinho); verificação de domínio; regra do token `verified`.
- **Servidor:** `verifySolanaSignature` aceita assinatura em base58 além de base64 (`src/core/crypto.js`); `GET /admin/issuers` passa a trazer `wallets` resumidas (aditivo). Nenhuma rota removida.
- **Novo:** `scripts/sign-wallet-challenge.js` (`npm run sign:challenge`) — assina o desafio com arquivo de chave da Solana, offline, sem imprimir a chave.
- **Testes:** `npm test` 187/187 (6 novos: formulário único, colar assinatura nos dois formatos, assinatura de outra carteira recusada, carteira de navegador simulada, script, base58).
- **Não testado:** extensão real (Phantom/Solflare) e navegador real — só com carteira simulada; fica para a conferência do responsável em produção.

## 2026-12-23 — Kiryat Ident: dados do emissor visíveis no painel
- **Relato do responsável:** depois de recarregar, não havia onde ver os dados já cadastrados do emissor (domínio verificado, carteira), e o seletor do topo aparecia vazio. Nenhum dado foi perdido: o seletor é de tokens (nenhum cadastrado) e os dados só apareciam em "Ver emissor (interno)", no fim da página.
- **Painel:** cartão "Dados do emissor" (`issuerDetail()`) com domínios, registro TXT a publicar, carteiras, prova de cada uma e o que falta; aparece sozinho quando há um único emissor ou ao clicar na linha da tabela, e a escolha sobrevive ao F5. A tabela ganhou "Domínios verificados". O emissor escolhido vem preenchido nos formulários. O seletor de token só aparece nas seções que usam token e avisa quando não há token cadastrado. Depois de cada ação na seção Emissores a tela é redesenhada com os dados novos.
- **Servidor:** `GET /admin/issuers` traz `domains` resumidos (aditivo).
- **Testes:** `npm test` 189/189 (2 novos em `test/panel.test.js`). Sem navegador real.

## 2026-12-23 — Kiryat Ident: escolha da carteira ao assinar (Verum Wallet)
- **Pedido do responsável:** ao clicar para assinar, poder escolher a carteira; a dele é a Verum Wallet (guia de integração de 18/12/2026 fornecido).
- **Painel (`walletList()` em `src/admin/panel.html`):** "Assinar com a carteira do navegador" passa a abrir a lista das carteiras encontradas — Verum Wallet (`window.verum.isVerum`), Phantom (`window.phantom.solana`), Solflare (`window.solflare`) e outra em `window.solana` — sem repetir quando `window.solana` é apelido da Verum. Nada é assinado antes da escolha.
- **Defeito corrigido antes de chegar ao uso:** `signMessage` da Verum devolve a assinatura em base64 (texto), não em bytes como Phantom/Solflare; o painel convertia como bytes e a verificação falharia com `INVALID_SIGNATURE`. Agora texto segue como está.
- **Também:** erros da carteira mostram `code` e `detail`; sem carteira no navegador aparece o link `verumwallet://browse?url=…` para abrir o painel no navegador da Verum no celular (exige novo login lá).
- **Testes:** `npm test` 191/191 (2 novos: lista sem repetição + Verum simulada verifica a carteira; recusa do usuário não verifica nada).
- **Não testado:** Verum Wallet real (extensão ou celular) — só carteira simulada conforme o guia.

## 2026-12-23 — Kiryat Ident: supply circulante dinâmico (validade de 24 h)
- **Pedido do responsável:** deixar o supply circulante dinâmico, com recálculo automático a cada 24 h.
- **Serviço (`src/tokens.js`):** `computeCirculatingSupply` lê o supply total do mint na mesma chamada (grava `totalSupplyRaw`, `totalSource: onchain`, `totalRef` dentro de `circulatingSupply`); em token com contrato conferido o `totalSupplyRaw` do registro acompanha a leitura. Novos `circulatingIsFresh` e `refreshCirculatingIfStale`: só para contrato `verified`, uma execução por vez por token, falha registrada na auditoria (`token.circulating_auto_failed`) sem alterar o valor anterior, nova tentativa após 10 min. Validade configurável (`circulatingMaxAgeMs`, env `KIRYAT_CIRCULATING_MAX_AGE_HOURS`, padrão 24 h).
- **API (`src/api/routes.js`):** o recálculo automático roda antes de responder em `GET /tokens/:network/:address` (pública), na rota de serviço equivalente e em `GET /admin/tokens/:network/:address` (que ganhou `circulatingMaxAgeHours` e `circulatingFresh`). `POST …/addresses/verify-signature` recalcula na hora para reserva, vault e tesouraria; se a rede falhar, a verificação do endereço vale e o circulante anterior fica. Tudo aditivo.
- **Painel:** dados do token mostram supply total, circulante, origem, data, situação (em dia / vencido) e endereços descontados, em números legíveis; o botão virou "Atualizar supply circulante agora".
- **Não é temporizador:** o recálculo acontece quando alguém consulta o token. Token que ninguém consulta fica com o valor antigo até a próxima consulta.
- **Testes:** `npm test` 198/198 (3 novos: validade de 24 h, cunhagem refletida, consultas simultâneas, falha de rede e espera de 10 min; token pendente não calcula; API pública e verificação de endereço; e asserções novas no teste do painel).

## 2026-12-23 — Kiryat Ident: verificação manual de endereço removida do painel e da API
- **Pedido do responsável:** remover "Verificar endereço manualmente (com evidência)" da aba Endereços de reserva.
- **Painel:** a aba fica só com o formulário único de assinatura.
- **API (remoção autorizada pelo responsável: "já trate frontend e backend"):** a rota `POST /admin/tokens/:network/:address/addresses/verify-manual` foi removida de `src/api/routes.js` e some do OpenAPI. Nenhum consumidor no repositório (backend, frontend, scripts) a chamava.
- **Serviço:** a função `verifyAddressManually` de `src/tokens.js` também foi removida (o responsável confirmou que não há registros antigos com esse método). A regra de `src/reserves.js` que não aceita `manual_evidence` como prova de posse continua, com o teste de regressão montando esse estado direto no registro. Testes que usavam a função só como preparo passaram a verificar o endereço por assinatura.
- **Testes:** `npm test` 195/195 (painel: o formulário não aparece em nenhuma aba; API: a rota responde 404, não está no OpenAPI e a assinatura continua verificando).

## 2026-12-23 — Kiryat Ident: seção Tokens em abas, dados do token recolhíveis
- **Pedido do responsável:** estilizar a página de Tokens igual à de Emissores.
- **Painel (`src/admin/panel.html`):** `SECTIONS.tokens.tabs` (reg, con, end, dad, sit, ver); tabela de tokens com seta e linha expansível (`tokenDetail`: o que falta, cadastro, autoridades lidas da rede, divergências, endereços, alertas abertos); estado novo `S.tokenOpen` (guardado no sessionStorage junto do resto); token único vem marcado; o token recém-cadastrado fica marcado e aberto. "Cadastrar token" virou formulário de campos (rede fixa `solana`). O cartão de assinatura da carteira do emissor foi generalizado (`signCard`) e reaproveitado em `addressCard`, que substitui no painel "Cadastrar endereço", "Desafio de assinatura do endereço" e "Verificar endereço por assinatura"; a verificação manual saiu do painel em seguida (entrada acima). Cabeçalhos de tabela não quebram mais no meio da palavra.
- **API (`src/api/routes.js`):** `GET /admin/tokens/:network/:address` devolve também `promotionBlockers` (aditivo). Nenhuma rota removida nesta entrada; as rotas separadas de endereço continuam (a de verificação manual saiu na entrada acima).
- **Regra de verificação:** inalterada. O token só vira `verified` com autoridade ativa na rede sendo carteira do emissor verificada por assinatura.
- **Testes:** `npm test` em `kiryat-identity-trust/` 194/194 (3 novos em `test/panel.test.js`: cadastro + abas + seta + F5; pendência "controle não provado"; formulário único de endereço com assinatura errada e certa). A asserção do formato do sessionStorage em `test/api.test.js` foi atualizada para incluir `tokenOpen`.
- **Conferência visual:** capturas no Edge sem interface (servidor local com dados de exemplo em memória) nas abas Cadastrar token e Endereços de reserva. Cliques reais e carteira real não foram testados.

## 2026-12-23 — Kiryat Ident: seção Emissores em abas, dados do emissor recolhíveis
- **Pedido do responsável:** estilizar a página; dados do emissor abrindo pela seta da linha; cada etapa do cadastro numa aba de um menu horizontal; resultado reaproveitado em todas as abas.
- **Painel (`src/admin/panel.html`):** `SECTIONS.issuers.tabs` + `tab` em cada ação (mecanismo genérico; outras seções continuam sem abas); `renderTable` aceita linha expansível (`opt.expand`, `opt.rowClass`), usada para abrir `issuerDetail()` logo abaixo da linha, recolhido por padrão; resultado guardado em `S.result` (`paintRes`), mantido ao trocar de aba e limpo ao trocar de seção; aba e emissor aberto sobrevivem ao F5. Estilo: abas numeradas, seta, cabeçalhos de tabela, faixa "Falta: …", etiqueta `pending`, cartão de resultado fixo no rodapé.
- **Servidor:** nada mudou.
- **Testes:** `npm test` 191/191 (testes do painel adaptados: abas, resultado mantido, abrir/fechar pela seta).
- **Ajuste após uso real:** o registro TXT aparecia como "nome → valor" numa célula só e foi copiado inteiro para o campo de valor do DNS (registro criado em `usdv` em vez de `_kiryat.usdv`). Nome e valor passaram a colunas separadas, com instrução de preenchimento.
- **Conferência visual:** painel aberto no Edge sem interface (servidor local com dados de exemplo em memória) e capturas conferidas nas abas Registrar e Carteira. Cliques e carteira real não foram exercitados em navegador.

## 2026-12-22 — Fase 03 (integração Bit–Ident–Scan), etapas 3.0 e 3.1
- **Decisões do responsável:** OAuth 2.0 Client Credentials com JWT; emissor = criador verificado pelo Ident (Bit é plataforma, não emissor); prova de controle criptográfica e on-chain (carteira, PDA, multisig). Arquitetura aprovada em 2026-12-22 (documentos em `Downloads/auditoria-kiryat/`, fora do repositório).
- **3.0:** commit local de `kiryat-scan/`, `kiryat-identity-trust/`, CI e `.vercelignore` (sem push).
- **3.1 (só `kiryat-identity-trust/`):** novo `src/service-auth.js` (clientes, emissão e validação de JWT); rotas `POST /oauth/token`, `GET /.well-known/jwks.json`, `GET /api/v1/service/whoami` e gestão em `/api/v1/admin/service-clients*`; `src/api/http.js` passa a aceitar corpo de formulário no endpoint de token, autenticar rotas de serviço por access token e exigir HTTPS nelas; variáveis `KIRYAT_SERVICE_JWT_KEY_FILE`, `KIRYAT_PUBLIC_URL`, `KIRYAT_REQUIRE_TLS`.
- **Compatibilidade:** aditivo. Sem as variáveis novas o serviço responde 503 no endpoint de token e todo o resto funciona como antes; o login do painel não mudou.
- **Testes:** `npm test` 129/129 (111 anteriores + 18); `npm run e2e:service` 17/17 com processo real. Bug achado e corrigido na própria etapa: token emitido no mesmo segundo de uma revogação sobrevivia (teste de regressão incluído).
- **Não feito:** nenhuma mudança no backend do site, no Scan, no banco ou em contratos; nada publicado.
- **Correções da revisão das etapas 3.0–3.4:** (1) evento de token recusado no cadastro ficava gravado como processado e o reenvio corrigido devolvia a falha antiga — agora responde 422 e não grava; (2) a rota de serviço do evento podia publicar metadados quando há armazenamento configurado, ato que no painel exige permissão própria — agora nunca publica. `npm test` 158/158.
- **3.4 (só `kiryat-identity-trust/`):** rotas `/api/v1/service/*` em `routes.js`; `issuers.js` guarda `origin` (cliente + referência opaca) e expõe `registeredVia`; `products.js` repassa `provenance` ao cadastro. Regras: isolamento por cliente (`FORBIDDEN_ISSUER`), plataforma e provedor do atestado = cliente autenticado, idempotência do evento por cliente. `npm test` 156/156; `npm run e2e:service` 17/17. `docs/03` corrigido (há 2 pools na mainnet).
- **3.3 (só `kiryat-identity-trust/`):** novo `src/chain/control-proofs.js` (`verifyVaultPda`, `readSplMultisig`, `verifyCreationTx`, `readProgramUpgradeAuthority`); `readers.js` ganhou `readAccountRaw` e `readTransaction` (nível *finalized*); `tokens.js` — `control.method` = `wallet_signature` | `pda` | `multisig`, proveniência conferida, histórico acompanha administrador do cofre e autoridade de atualização do programa. `npm test` 151/151; `npm run smoke:proofs` ao vivo em 4 cofres reais, saída 0. **Achado:** há 2 pools na mainnet (TRC, USDV) — `docs/03` dizia que não havia; corrigir a documentação.
- **3.2 (só `kiryat-identity-trust/`):** `tokens.js` — campo `provenance` (declarado, validado), `authorityHistory` (linha de base + trocas/revogações, com auditoria `token.authority_changed` e revisão `authority_changed` em token verificado) e `roles()`; `issuers.js` — `addIdentityAttestation`/`reviewIdentityAttestation` e emissor verificado por domínio **ou** atestado aprovado, sempre com carteira assinada; `routes.js` — `roles`, `provenance`, `authorityHistory` no detalhe público e rota administrativa de revisão do atestado. Aditivo: registros antigos sem os campos novos continuam válidos. `npm test` 137/137; `npm run smoke` na mainnet saída 0.

## 2026-12-22 — Home: links do Kiryat Scan e do Identity & Trust só para administradores
- **Pedido do responsável:** colocar os dois caminhos na página inicial, visíveis só quando o admin entra, como Contrato e KUSP.
- **Backend:** `GET /api/access/ferramentas` (`access.routes.ts`) — exige sessão e e-mail em `ADMIN_EMAILS`; devolve os endereços de `KIRYAT_SCAN_URL` e `KIRYAT_IDENTITY_URL` (novas, opcionais; só http/https, senão `null`). Conta comum recebe 403 sem os endereços.
- **Frontend:** `index.html` — links "Scan" e "Identity" (`data-scan-link`, `data-identity-link`, classe `hidden`) no menu do topo e no menu móvel, abrindo em nova aba; `assets/auth.js` — `revealAdminToolLinks()` preenche o `href` com o endereço vindo do servidor e revela. Sem endereço configurado o link continua escondido.
- **Testes:** typecheck limpo; `npm test` 186/186 (3 casos novos: admin/comum/sem login, sem endereço, validação de URL). **Não aberto no navegador com login real de administrador.**
- **Produção:** os links só aparecem depois de publicar os dois serviços e gravar as duas variáveis na Vercel. Esconder o link não protege o serviço: o Scan é público por natureza e o Identity tem login próprio no painel.

## 2026-12-22 — Kiryat Identity & Trust aplicado ao repositório (pasta `kiryat-identity-trust/`)
- **Pedido do responsável:** aplicar o pacote `kiryat-identity-trust` e a página de demonstração, sem quebrar código e sem nada fictício.
- **O que entrou:** o serviço completo (Node sem dependências, fora dos workspaces; não toca backend, banco nem frontend do site). A página de demonstração (dados inventados) NÃO entrou: virou página pública real em `src/public/`, alimentada pela API.
- **Correções:** 10 falhas da versão original (vínculo token↔emissor, reserva fabricável, cobertura inflável, desvio de permissão, queda com URL malformada, não subia no Windows, IP forjável, veredito ignorava emissor, leitura Metaplex, aviso de memória). Lista em `kiryat-identity-trust/docs/VERIFICACAO_AO_VIVO.md`.
- **Testes:** `npm test` 111/111; `npm run smoke` e `npm run e2e:live` contra Solana mainnet e fontes de preço reais (21/21 passos); página pública aberta em Chrome headless.
- **Estado real:** BDC/VRC/ESCT conferem com a rede e seguem `pending_verification` — promoção depende de o responsável verificar o domínio e assinar com as carteiras que controlam os tokens.
- **Pendente:** hospedagem com disco persistente (não roda na Vercel como está), verificação do emissor, fontes/RPC de produção. **Não publicado.**

## 2026-12-22 — Kiryat Scan aplicado ao repositório (pasta `kiryat-scan/`)
- **Pedido do responsável:** aplicar o Kiryat Scan (pacote `kiryat-chain-intel` v0.13.0) ao projeto, testando sem nada fictício.
- **O que entrou:** só o recorte usado pelo Scan (adaptadores de 17 redes, Scan, análise de tokens, portfólio, mercado). Mint/Pool/Vault/Reserve/Admin do pacote **não** entraram. Pacote independente (sem dependências de execução, fora dos workspaces); não toca backend, banco nem frontend do site.
- **Verificação ao vivo:** `npm run smoke` contra nós públicos reais — 14/14 redes ok nos essenciais; BDC/VRC/ESCT conferidos. Detalhe e limites em `kiryat-scan/docs/VERIFICACAO_AO_VIVO.md`.
- **Defeitos achados só em rede real e corrigidos:** transações v1 da Solana, metadados Metaplex, transferências por token, 429 sem Retry-After, fsync no Windows.
- **Só Solana (pedido do responsável no mesmo dia):** `config/networks.public.json` ficou só com Solana; a interface/busca/API passaram a mostrar apenas redes configuradas (`onlyConfigured`; `KIRYAT_SCAN_SHOW_ALL_NETWORKS=1` desfaz). As 14 redes validadas ficaram em `config/networks.multichain.json`, fora do deploy.
- **Busca por mint:** colar o mint de um token na busca abria a página de endereço; agora, quando a conta lida da rede é um mint (SPL Token/Token-2022), a busca abre a página do token. Conferido no navegador com o mint do VRC.
- **Testes:** `npm test` 490/490; `npm run typecheck` limpo; `npm run build` ok; função serverless exercitada por HTTP local; interface aberta em Chrome headless com dados reais.
- **Pendente:** criar o projeto na Vercel (Root Directory `kiryat-scan`), domínio e `KIRYAT_NETWORKS` com RPC próprio da Solana; link no site. **Não publicado.**

## 2026-12-22 — Home: seletor de moedas legível e logo do token no Comprar / Vender (pool)
No painel "Comprar / Vender (pool)" da home, as opções do `<select id="bcPoolList">` herdavam `color:#fff` de `.swp-search` e ficavam invisíveis na lista aberta (fundo branco do navegador); entrou a regra `select.swp-search option{color:#0b1b3a;background:#fff}` em `frontend/index.html`. Em `frontend/assets/otc-panels.js`, os metadados já buscados por `loadPools()` ficam num cache `IDENT` e o logo do token aparece à esquerda dentro do seletor (`#bcPoolImg`, moeda escolhida) e do campo de mint (`#bcWantImg`; mint colado à mão busca `md/<mint>.json`). Um `<select>` nativo não aceita imagem em cada opção, então a lista aberta continua só com texto. Só HTML/CSS/JS; `node --check` OK; sem teste automatizado (não conferido no navegador).

## 2026-12-22 — Contrato: símbolo e logo no campo de mint do Comprar / Vender
Em `frontend/contrato.html`, o campo `#tvMint` (card "Comprar / Vender") passou a mostrar o símbolo do token ao lado do rótulo (`#tvIdentSym`) e o logo dentro do campo, à direita (`#tvIdentImg`). Ao digitar/colar um mint base58 válido (debounce de 300 ms), reusa `loadPoolIdentity(mint)`, que lê `md/<mint>.json` do bucket `token-assets`. Só há identidade para tokens criados pela aba Cunhagem (que grava esse JSON); para os demais, nada aparece. Não consulta o Metaplex on-chain. Só HTML/JS da página; sem teste automatizado (não conferido no navegador).

## 2026-12-21 — Título da aba "Kiryat.bit" em todas as páginas
O `<title>` de `index`, `login`, `termos`, `privacidade`, `seguranca`, `admin-pix`, `admin-kyc` e `contrato` (em `frontend/`) passou a ser só "Kiryat.bit" — saíram "Casa da Moeda Master Digital" e o nome da página (ex.: "Entrar —"), então as abas ficam com o mesmo título. `kusp.html` e `transparencia.html` não mudaram (já traziam "Kiryat Bit"). Só HTML; sem teste automatizado.

## 2026-12-21 — Contrato: upload do banner do token
Em `frontend/contrato.html`, abaixo do upload do logo, entrou o campo "Banner do token (upload)" (`#c-bannerfile`, PNG/JPG/WebP/GIF, máx. 2 MB). O arquivo vai para o bucket `token-assets` em `img/banner-<ts>-<rand>.<ext>` pelos mesmos `poolSupaPut`/`poolSupaDel` do logo, e a URL pública preenche `#c-banner` (que já entrava em `extensions.banner` do JSON). Mostra preview 3:1 e avisa quando a proporção não é 3:1. Diferente do logo, não há hospedagem automática na criação: se o upload falhar, aparece erro e o campo fica vazio. Só HTML/CSS/JS da página; sem teste automatizado (não conferido no navegador).

## 2026-12-21 — Contrato: moldura padrão da moeda removida do preview
Em `frontend/contrato.html`, o preview de "Imagem do token (upload)" deixou de mostrar a moldura dourada `assets/moldura-moeda.png` (DIGITAL · USD). O `<img id="c-imgprev">` ficou sozinho (classe `.coin-prev`, círculo de 84px) e continua oculto até haver upload ou URL de imagem. O arquivo `moldura-moeda.png` permanece em `assets/`, sem uso. Só HTML/CSS; sem teste automatizado (não conferido no navegador).

## 2026-12-21 — Marca: logo/favicon Kiryat-Bit e texto "KIRYAT-BIT"
Logo e favicon (`icon` e `apple-touch-icon`) das 10 páginas do `frontend/` passaram de `logo-128px-MD.png` para `icone-kiryatbit.png`. Na marca do cabeçalho (index, login, termos, privacidade) "Master Digital" virou "KIRYAT-BIT", uma letra por `span` em flex `space-between` para ocupar a largura de "Casa da Moeda". Os rodapés dessas quatro páginas também trocaram "Master Digital" por "KIRYAT-BIT". Só HTML/CSS inline; sem teste automatizado (não conferido no navegador).

## 2026-12-21 — Login/cadastro: volta à página inicial
- **Objetivo (pedido do responsável):** quem chega do site à tela de entrar/criar conta não tinha como voltar à página inicial por ela.
- **Frontend:** `login.html` — link "← Voltar para o início" (`#backHome`, `href="index"`) acima da marca; a marca virou link para `index`. Só classes já presentes no `assets/app.css` (sem rebuild do Tailwind). Nenhuma lógica de autenticação alterada.
- **Testes:** página aberta em Chrome headless (arquivo local): link visível, `href` correto, nenhum erro de script; os testes do site (`test_site.py`) não cobrem `login.html` e não foram rodados. Não conferido em produção.

## 2026-12-21 — Pix a 6,9% e swap mostrando o valor a receber
- **Pedido do responsável:** taxa da Mesa OTC (Pix) em 6,9%; no swap da home, sem percentual de taxa — só quanto o usuário recebe.
- **Backend:** default de `P2P_FEE_BPS` 580→690 (`env.ts`, `.env.example`). **Produção:** a variável está gravada na Vercel e VENCE o default — regravar como 690.
- **Frontend:** `P2P_FEE` 0.069 em `index.html`; linha "Taxa da plataforma" → "Você recebe" (valor líquido estimado) em `index.html`/`assets/otc-panels.js`; linhas de percentual removidas da revisão do swap. As taxas continuam sendo cobradas iguais (2% do cofre on-chain).
- **Transparência:** como os percentuais saíram das telas, `frontend/termos.html` (v1.1) ganhou a seção 17 com todas as taxas; o rodapé do swap aponta para o valor líquido.
- **Testes:** typecheck limpo; `npm test` 183/183 (caso de produção: R$ 500 → taxa R$ 34,50, líquido R$ 465,50). Página não foi aberta no navegador.

## 2026-12-21 — Correção: padrões de segurança não ligavam na Vercel (ERR-020)
- Consulta à produção depois do deploy da blindagem mostrou o CORS ainda aberto. Os padrões dependiam só de `NODE_ENV`; passam a valer também com `VERCEL_ENV=production` (campo `HARDENED`). Testes isolados do `.env` local. `npm test` **183/183**. Detalhe em [ERR-020](11-ERROS-E-SOLUCOES.md). Validação em produção pendente do deploy.

## 2026-12-21 — Página de segurança: ver a senha digitada
- **Frontend:** `seguranca.html` — botão de olho nos campos `enrollPass` e `disablePass`, com o mesmo componente e script do `login.html`. Sintaxe do script conferida com `node`; não conferido no navegador.

## 2026-12-21 — Blindagem de segurança (comparação com o prompt de 12 módulos)
- **Objetivo (pedido do responsável):** aplicar ao site as correções apontadas na comparação com o "Master Prompt — Operação de Segurança Máxima" (já aplicado no bit-cashback em 19/12).
- **Bloqueio de login:** `throttle.service.ts` reescrito — 3 erros seguidos bloqueiam a origem (conta + rede /24 ou /64) por 2 h, depois 9 h, depois 24 h; 10 erros na conta em 1 h, de quaisquer redes → 15 min. Sem migration: o ciclo usa a coluna `failures` existente. Reset de senha libera; titular avisado por e-mail; evento `login.lock_applied`.
- **MFA:** `MFA_REQUIRED_FOR_ADMIN` passa a ser `true` por padrão em produção; `KuspRbac.require()` agora exige sessão verificada por MFA (antes o KUSP não conferia o segundo fator).
- **Sessão de admin:** 12 h (`ADMIN_SESSION_HOURS`) para contas das listas administrativas; demais continuam 30 dias.
- **CORS:** em produção `*` vira `PUBLIC_ORIGINS`. A consulta de 21/12 mostrava a API aceitando qualquer origem.
- **Pix:** dupla aprovação na confirmação de pagamento (`P2P_FOUR_EYES`, `auto` = 2+ admins; estado em `auth_events`); entrega manual conferida na rede (`SolanaDeliveryVerifier`, `P2P_VERIFY_MANUAL_DELIVERY`). `admin-pix.html` mostra quem pediu a confirmação.
- **CI:** `.github/workflows/ci.yml` (typecheck, testes, segredos versionados, `npm audit` crítico).
- **Produção:** nada disso vale antes do deploy. Conferir no painel da Vercel que `MFA_REQUIRED_FOR_ADMIN` não está gravado como `false` e que `MFA_TOTP_KEY` existe; `SOLANA_DISPATCH_RPC_URL` precisa apontar para a rede onde a entrega manual é feita, senão toda entrega manual é recusada.
- **Testes:** `npm run typecheck` limpo; `npm test` **182/182** (16 casos novos em `tests/security-hardening.test.ts`; o teste antigo da trava foi ajustado de 5 para 3 erros). Não testado: produção, RPC real, envio real do e-mail de aviso, painel `admin-pix` no navegador.
- **Não feito (segue aberto em docs/08):** cookie HttpOnly, Argon2id, papéis de admin no banco, correção das dependências do `npm audit`, multisig da tesouraria, vínculo da ordem Pix a uma conta.

## 2026-12-21 — Painel KUSP: volta à página inicial e valores no padrão dólar
- **Objetivo (pedido do responsável):** caminho de volta para a página inicial e todos os valores monetários com vírgula no milhar e ponto no decimal.
- **Frontend:** `kusp.html` — link "← Página inicial" na barra do topo (visível também no celular) e a marca KUSP da lateral virou link para `index`. `fmtMoney`, `fmtUnits` e `fmtBps` passam a formatar como 1,234.56; `fmtPrice` novo agrupa o milhar dos preços de referência/oráculo. Os campos de valor dos modais se reformatam ao sair do campo.
- **Mudança de comportamento na digitação:** `parseMoney`/`parseUnits` agora leem SÓ o padrão dólar. `1.000,50` e `1,5` são recusados com aviso (antes eram aceitos no padrão brasileiro) — recusar evita gravar um valor 100× ou 1000× errado. Nada muda na API: continua indo em centavos/unidades-base.
- **Testes:** funções de formatação/leitura exercitadas com `node` (15 casos) e sintaxe do script da página conferida; não conferido no navegador.

## 2026-12-21 — Pix: taxa 5,8%, spread de 1,9% no câmbio e câmbio de reserva = última cotação
- **Objetivo (pedido do responsável):** taxa de 5,8%, spread de 1,9% e trocar o câmbio fixo de reserva (R$ 5,40) pela última cotação.
- **Verificado:** a ordem Pix fecha com `tokens.price` do BANCO (gravado pelo `LivePriceFeed` do backend), lido em `P2PService.createOrder` e travado em `p2p_orders.unit_price` na criação. O preço calculado no navegador é só estimativa.
- **Backend:** default de `P2P_FEE_BPS` 500→580; env nova `FX_SPREAD_BPS` (default 190) aplicada em `applyFxSpread()` sobre o câmbio antes de `preço US$ × câmbio`; `server.ts` e `api/index.mjs` repassam o valor ao feed. `priceUsd` não muda — só o preço em reais.
- **Frontend:** `index.html` — `P2P_FEE` 0,058; `FX_SPREAD` 0,019 nos dois pontos que convertem para reais; `FX_FALLBACK` lê a última cotação real salva em `localStorage` (`cmmd_fx_last`), com 5,67 (cotação de 2026-12-21) só para a primeira visita sem rede.
- **Produção:** `P2P_FEE_BPS` está definido no painel da Vercel e VENCE o default — regravar como 580 junto do deploy. `FX_SPREAD_BPS` não precisa ser criado (default 190).
- **Testes:** `npm run typecheck` limpo; `npm test` **166/166** (caso de produção ajustado para 5,8%: R$ 500 → taxa R$ 29,00; caso novo de `applyFxSpread`). Site não conferido no navegador.

## 2026-12-21 — Resumo da compra Pix sem a linha de taxa
- **Objetivo (pedido do responsável):** não exibir a linha "Taxa da Mesa OTC (5%)" no resumo da compra; mostrar só o valor final, já calculado enquanto o usuário preenche.
- **Frontend:** `index.html` — removidos o par `dt/dd` `#sumFee` e a linha que o preenchia em `P2P.updateSummary()`. "Você recebe (estimado)" continua sendo `(valor − 5%) / preço`, recalculado a cada digitação. `P2P_FEE`, backend e contrato de API inalterados. A chave `'Taxa da Mesa OTC (5%)'` ficou sem uso no `i18n.js`.
- **Testes:** mudança só de exibição; nenhuma suíte executada. Não conferido no navegador.

## 2026-12-21 — Correção: home desconfigurada pela remoção do Saque (ERR-019)
- O corte do painel de Saque no commit `5c36b3d` removeu 49 linhas a mais (fechamentos do bloco da Mesa OTC, seção `#ativos`, modal `#swpModal`). Restauradas do commit `20c6046`; arquivo conferido byte a byte contra o esperado, tags balanceadas e home capturada em Chrome headless. Ficou no ar quebrado entre os dois deploys de 2026-12-21. Detalhe em [ERR-019](11-ERROS-E-SOLUCOES.md).

## 2026-12-21 — Pix: taxa 5% e validade de 40 min; fluxo de Saque removido
- **Objetivo (pedido do responsável):** ordem Pix válida por 40 minutos, taxa de 5%, limites R$ 20–R$ 50.000 mantidos; retirar o Saque do site.
- **Backend:** defaults de `P2P_FEE_BPS` 150→500 e `ORDER_TTL_MINUTES` 15→40 em `config/env.ts`; `.env.example` alinhado. Limites não mudaram (20 / 50000).
- **Frontend:** `index.html` — `P2P_FEE` 0,05, `PAY_EXPIRY_SECONDS` 40 min, rótulo "Taxa da Mesa OTC (5%)", contador inicial 40:00; `i18n.js` com a chave nova. Aba "Saque", painel `#saque` e o bloco de JS do saque em `otc-panels.js` removidos.
- **Produção:** os quatro valores estão definidos no painel da Vercel e VENCEM os defaults — precisam ser regravados (`P2P_FEE_BPS=500`, `ORDER_TTL_MINUTES=40`, `P2P_MIN_FIAT=20`, `P2P_MAX_FIAT=50000`) junto do deploy.
- **Testes:** `npm run typecheck` limpo; `npm test` **165/165**. Os testes agora fixam taxa/validade (150/15) no `helpers.ts` para não depender do `.env` local; dois casos novos cobrem 5% + 40 min e os limites por ordem. Sintaxe dos scripts do site conferida com `node`.
- **Não feito:** compra por Pix de moedas de pool (pedido no mesmo dia) — depende de decisões de preço/listagem e de migration; ver pendências.

## 2026-12-21 — Painel do operador de ordens Pix + entrega manual + chave Pix (CNPJ)
- **Objetivo:** dar tela para confirmar pagamentos Pix (antes só por chamada à API com segredo) e permitir entrega manual dos tokens; definir a chave Pix de produção.
- **Backend:** rotas admin em `/api/p2p/admin/orders` (guarda central: Bearer + `ADMIN_EMAILS` + MFA quando exigido), auditadas em `auth_events` (`p2p.payment_confirmed`, `p2p.delivered`, `p2p.cancelled`): listar (`?status=&limit=`), `confirm-payment` (PENDING→PAID), `deliver` (PAID→COMPLETED) e `cancel` (PENDING→CANCELLED). `P2PService.listOrders` e `UpdateStatusInput.manualTxHash`: com o hash informado a ordem conclui SEM acionar o dispatcher; valida formato por rede (400 `INVALID_TX_HASH`) e recusa hash já usado em outra ordem (409 `TX_HASH_ALREADY_USED`). O webhook `PATCH` não aceita `manualTxHash` (contrato inalterado).
- **Frontend:** nova `admin-pix.html` (filtros por status, valor, txid, carteira com copiar, referência do extrato, confirmação em dois cliques, atualização a cada 30 s); link cruzado com `admin-kyc.html`; página adicionada ao `content` do Tailwind e `app.css` recompilado.
- **Env de produção:** `PIX_KEY` = CNPJ da empresa (14 dígitos; dígitos verificadores conferidos).
- **Testes:** `npm run typecheck` limpo; `npm test` **163/163** (novo `p2p-admin.test.ts`, 5 casos: 401/403, listagem e filtro, confirmar + entrega manual + hash inválido + hash repetido, entrega automática, cancelamento). Tela exercitada em Chrome headless contra API local em memória: login, confirmar, hash inválido, entrega manual, cancelar, entrega automática — zero erros de JS.
- **Limites conhecidos:** o hash da entrega manual não é conferido on-chain; cobrança vencida (EXPIRED) não pode ser confirmada — se o cliente pagou após o prazo, o Pix precisa ser devolvido.

## 2026-12-20 — Mainnet de ponta a ponta + Pix por chave
- **Objetivo:** conferir a configuração de mainnet e deixar produção coerente; Pix dinâmico por chave.
- **Conferência (antes):** programa `DDR4r…` executável na mainnet; `/api/factory/status` = mainnet, signer `D9GJjY…`, USDC `EPjF…`, casa `ERAo8v…`; `/api/factory/pools` = `[]` (nenhum pool). Tesouraria: 0,33 SOL e nenhum token SPL. Problemas: entrega do Pix em devnet sem mints (ERR-018), site com devnet fixo (ERR-018), chave da RPC exposta (ERR-017).
- **Site:** rede vem do backend via `env.js` (`SOLANA_CLUSTER`, `VERUM_PROGRAM_ID`, `QUOTE_MINT`, `SOLANA_PUBLIC_RPC_URL` opcional). `wallet-actions.js` escolhe RPC/explorer/USDC pela rede e preenche os rótulos `[data-net]`; `contrato.html` abre na rede do backend, sem bloqueio de mainnet (a outra rede fica desabilitada); `payCasa` recusa em mainnet.
- **Pix:** novo `PixKeyProvider` (`PIX_CHAVE`, `simulated:false`) quando `PIX_KEY` ≠ sandbox; aviso no log se produção subir com a chave de sandbox; `/api/custody` ganhou `pixProvider`. O modal lê a chave do próprio BR Code da ordem (antes era um e-mail fixo no HTML).
- **Segurança:** `rpcUrl` dos status públicos sai só com o host (ERR-017).
- **Env de produção (painel Vercel):** `SOLANA_DISPATCH_CLUSTER=mainnet` (Preview segue devnet) e `SOLANA_DISPATCH_RPC_URL` = RPC de mainnet.
- **Testes:** `npm run typecheck` limpo; `npm test` **158/158** (novos: redactRpcUrl, provedores de Pix, ordem com chave real, `pixProvider`). Sintaxe dos scripts do site conferida com `node`. Nenhuma transação real de mainnet foi executada.
- **Pendências:** fundar a tesouraria com BDC/VRC/ESCT; tela/rotina de confirmação do Pix; rotacionar a chave Helius exposta; confirmar que `PIX_KEY` de produção é a chave certa (valor é Sensitive, não legível).

## 2026-12-20 — Limpeza de simulação sem risco (código morto, rótulo e scripts de demo)
- **Objetivo:** remover o que era simulação/demonstração e não afeta o funcionamento, a pedido do responsável. Pix simulado, dispatcher simulado, painel de Swap, ativos mock dos perpétuos e fallback de preços NÃO foram tocados (dependem de decisão de produto ou de PSP real).
- **`contrato.html`:** removidas as sobras do antigo "modo Simulação" — variável `MODE` (sempre `'real'`) e suas 4 checagens, variável `SIM`, placeholder e texto `(simulação)`. Comportamento idêntico.
- **`index.html` + `i18n.js`:** o modal de pagamento dizia "Transação simulada:" sempre. Agora mostra "Transação:" e só usa "Transação simulada:" quando o evento COMPLETED da linha do tempo traz a nota padrão "— simulado". Limite conhecido: se quem concluir a ordem enviar uma nota própria, a marca de simulado não aparece (o DTO não expõe o campo; não mexi no contrato da API).
- **Arquivos excluídos do git:** `backed-token-factory/scripts/demo-all-devnet.mjs`, `demo-fees-devnet.mjs`, `demo-reflection-devnet.mjs`, `smoke-custom-devnet.mjs`; `backend/smoke-verum.mjs`, `smoke-verum-3.mjs`, `smoke-verum-4.mjs`; `backend/scripts/devnet-dispatch-test.ts`, `bank-reserve-bootstrap.ts` (este importava o módulo `bank-reserve`, que não existe em `src/modules`). Nenhum era referenciado por package.json, código ou docs.
- **Arquivos locais excluídos (fora do git):** `backend/.bank-demo/` (chaves de oráculo da demo localnet), `backed-token-factory/.test-dist/` (saída de build dos testes, regenerável), `mastter-factory/_test_out.log`, `_warm.log`.
- **Mantidos:** todas as suítes de teste e os scripts que as rodam (`_wsl_test*.sh`, `localnet-test.sh`, `localnet-e2e.*`).
- **Testes:** sintaxe dos scripts inline de `index.html` (4) e `contrato.html` (2) e do `i18n.js` conferida com `node` — 0 erros; `npm run typecheck` do backend limpo. Sem teste em navegador.

## 2026-12-20 — KYC: câmera nativa do aparelho como alternativa no celular (ERR-016)
- **Objetivo:** no celular, "Tirar foto"/"Tirar selfie" mostrava só o erro em vermelho, sem o navegador pedir a permissão da câmera.
- **Frontend (`index.html`):** `P2P.startCamera` continua tentando `getUserMedia` (o prompt aparece quando o navegador permite); se falhar ou não existir, em celular abre a câmera nativa por dois inputs ocultos novos (`#p2pDocCap` `capture="environment"`, `#p2pSelfieCap` `capture="user"`). Depois da primeira falha, os toques seguintes abrem a câmera nativa direto, dentro do gesto do usuário. A foto nativa é reduzida (máx. 1600px) e convertida para JPEG 0,85 antes de ir para a pré-visualização — cabe no limite de 8 MB do `/api/kyc`.
- **Desktop:** mesmo fluxo de antes; a mensagem de erro agora diferencia câmera bloqueada, inexistente e em uso.
- **Testes:** sintaxe dos scripts inline conferida com `node` (0 erros). Sem teste em aparelho real nem suíte automatizada para este trecho — validar no celular após o deploy (`?v=ts`, o CDN cacheia HTML).
- **Impacto:** aditivo, só frontend; sem mudança de API ou banco. Detalhe em [ERR-016](11-ERROS-E-SOLUCOES.md).

## 2026-12-13 — Idioma automático e DDI pré-selecionado pelo país do IP
- **Objetivo:** visitante estrangeiro vê o site no idioma certo e o DDI do telefone já vem do seu país — sempre podendo trocar manualmente.
- **Backend:** `GET /api/geo` em `app.ts` devolve `{ country }` lido do header `x-vercel-ip-country` (injetado/sobrescrito pela borda da Vercel; valida `^[A-Z]{2}$`, senão `null`; `Cache-Control: no-store`). Registrado no índice do `GET /api`.
- **Frontend:** novo `assets/geo.js` (`window.CMMDGeo`): consulta `/api/geo` uma vez por sessão (cache em `sessionStorage`, marcador `??` para "sem país"), fallback `navigator.language` fora da Vercel; mapas país→idioma (lusófonos→pt, hispanófonos→es, resto→en) e país→DDI (BR/PY/AR/UY/US/CA/PT — os países dos selects); `presetDdiSelect()` só aplica se o usuário ainda não mexeu no campo.
- **i18n.js:** detecção automática aplicada SÓ quando não há escolha manual no `localStorage` (`cmmd_lang`); a detecção não persiste — quem grava é o clique no seletor, que continua mandando.
- **Páginas:** `index.html` (geo.js antes do i18n; preset nos `.pf-ddi` do formulário de parceria, mantendo o ajuste por fuso de Assunção) e `login.html` (preset no `regDdi` do cadastro).
- **Testes:** typecheck limpo; `api.test.ts` 44/44 com caso novo (sem header → null; `br` → `BR`; header inválido → null).
- **Impacto:** aditivo; sem header (dev/local) tudo cai nos defaults atuais. Nunca usar o país do IP para autorização.

## 2026-12-13 — Responsividade mobile: fim do estouro horizontal nas páginas
- **Objetivo:** no celular (360–390px) algumas páginas vazavam para fora da tela (scroll horizontal), escondendo conteúdo.
- **Método:** auditoria exaustiva das 9 páginas (4 varreduras paralelas cobrindo HTML, `<style>` e templates JS de `innerHTML`), caçando: tabelas sem wrapper rolável, strings sem quebra (base58/mint/e-mail/URL em mono), larguras fixas, grids sem variante responsiva, `truncate` sem `min-width:0`, `position:fixed` além da viewport.
- **Correções (causa raiz, mínimas):**
  - `contrato.html`: `.msg` e `.log/.log2 div` com `overflow-wrap:anywhere` (mensagens com mint base58/URLs eram o principal vazamento de página); grid de holders com `min-width:0` + ellipsis no endereço; funding dos perpétuos em 1 coluna ≤400px.
  - `kusp.html`: `#toasts` limitado a `min(360px, 100vw-32px)` (vazava ~16px em 360px); `td.mono` com quebra; `.kv` com `minmax(0,…)`.
  - `admin-kyc.html`: `min-w-0`/`break-all` no nome/e-mail do card; imagem do documento com `max-w-full h-auto`.
  - `transparencia.html`: `.mono` com `overflow-wrap:anywhere` (pubkey do assinador); badges longas quebram ≤480px.
  - `index.html`: cabeçalho do modal Pix (`min-w-0` + `break-all` no txid), chave Pix `break-all`, `#payStatus` com `break-words`, `#payWallet` com `min-w-0`.
  - `seguranca.html`: recovery codes `grid-cols-1 sm:grid-cols-2`.
  - `login.html`, `termos.html`, `privacidade.html`: auditadas — sem problemas (já corretas).
- **Build:** `assets/app.css` recompilado via `npm run build:css` (único jeito permitido — arquivo é gerado).
- **Testes:** `npm test` do frontend indisponível na máquina (exige Python no PATH); mudanças são só CSS/classes, auditadas linha a linha. Viewport meta conferido nas 9 páginas. Pós-deploy: conferir no celular com `?v=ts` (CDN cacheia HTML — ERR do docs/11).

## 2026-12-13 — Cadastro exige CPF/CNPJ válido e e-mail comprovado por código
- **Objetivo:** só criar conta com CPF/CNPJ real (dígitos verificadores) e e-mail de fato acessível pelo titular.
- **Backend:** `POST /api/auth/register` ganhou `cpfCnpj` (obrigatório; reusa `modules/kyc/cpf-cnpj.ts`; normalizado para dígitos; 409 `CPF_CNPJ_IN_USE` se já houver conta com o documento) e `emailCode` (6 dígitos de `/api/verification/email/send`; obrigatório quando `REGISTER_EMAIL_CODE_REQUIRED=true`, o default — 400 `EMAIL_CODE_REQUIRED` sem ele). Duplicidades de e-mail/CPF são checadas ANTES de consumir o código; conta criada com `email_verified=true` e `cpf_cnpj` preenchido (coluna já existia — sem migration).
- **Frontend:** `login.html` com campo CPF/CNPJ (máscara dinâmica CPF/CNPJ) e cadastro em 2 fases (valida formulário → envia código ao e-mail → confirma e cria; reenvio com cooldown; trocar o e-mail reinicia a fase); `auth.js` com `isValidCpfCnpj`, `sendRegisterEmailCode` e `register()` enviando `cpfCnpj`+`emailCode`.
- **Env:** `REGISTER_EMAIL_CODE_REQUIRED` (bool, default true; testes desligam em `buildTestApp`, com suíte própria ligando).
- **Testes:** `npm run typecheck` limpo; suíte completa **151/151** (`npm test`) — novos casos: CPF inválido/repetido → 400, máscara aceita + duplicado → 409, gate do e-mail (sem código → 400 e conta não criada; código errado → 400; certo → 201 `emailVerified=true`; e-mail em uso → 409 sem queimar código).
- **Impacto/compat:** mudança casada de contrato (frontend atualizado junto). Contas existentes não mudam (`cpf_cnpj` segue null até KYC). Deploy em produção exige SMTP ativo (já é obrigatório lá). Para desligar o gate em emergência: `REGISTER_EMAIL_CODE_REQUIRED=false` + redeploy.

## 2026-12-10 — Documentação e governança técnica (este trabalho)
- **Objetivo:** base permanente de documentação (18 arquivos) + regras no CLAUDE.md.
- **Adicionado:** README/CLAUDE/DOCUMENTACAO/CHANGELOG + docs/01–14; auditoria completa de código executada antes (3 varreduras independentes).
- **Testes:** nenhuma mudança de comportamento do sistema (docs + .env.example).
- **Impacto:** nenhum em runtime.

## 2026-12-10 — UI do MFA (commit `a349113`)
- **Adicionado:** `seguranca.html` (cadastro TOTP com QR local, recovery codes copiar/baixar, desativar, logout-all); passo 2 no `login.html`; métodos MFA no `auth.js`; rota `GET /api/auth/mfa/status`; links de acesso (chip do header, botão no admin-kyc).
- **Modificado:** `tailwind.config.js` (content + rebuild app.css).
- **Testes:** vitest `admin-security` 7/7; E2E real local (enroll→confirm com código TOTP verdadeiro→login 2 passos) com screenshots.
- **Deploy:** produção via `vercel --prod`; verificado no ar (página 200, rota 401 sem token, migration ativa).
- **Impacto:** nenhum para usuários sem MFA.

## 2026-12-10 — Segurança administrativa no backend (commit `708ba4a`)
- **Objetivo:** controles de autenticação/autorização aplicados no backend (negar por padrão).
- **Adicionado:** MFA TOTP completo (AES-256-GCM, recovery codes, sessão pendente 5 min com rotação); `MFA_REQUIRED_FOR_ADMIN`; throttle anti força bruta persistido (`auth_throttle`); auditoria `auth_events`; política de senhas comuns; `POST /logout-all`; guarda admin central (`middlewares/admin-guard.ts`) com auditoria; relatório `docs/security/admin-auth-review.md`.
- **Banco:** migration `0013_admin_auth_security` (4 tabelas + 2 colunas + RLS; preserva órfãs token_configs — ver ERR-010).
- **APIs:** novas rotas `/api/auth/mfa/*`, `/logout-all`; login pode responder `{mfaRequired,pendingToken}`.
- **Testes:** suíte completa **145/145**; 7 novos em `admin-security.test.ts`; typecheck limpo.
- **Impacto:** flags default seguros (nada muda sem opt-in); frontend precisou da etapa MFA (entregue no commit seguinte).

## 2026-12-10 — Admin de produção provisionado
- Conta `ceo@verumcrypto.com` criada **pela API de produção** (ERR-009 documenta o caminho errado anterior); `ADMIN_EMAILS` atualizado (local + painel Vercel pelo responsável); acesso admin validado (`/api/kyc/admin/pending` 200). Conta residual do banco local removida.

## 2026-12-10 — Ícone Pix + script create-admin (commits `1603f53`, `910eb60`)
- Ícone oficial do Pix (#32BCAD) no botão "Comprar com Pix" e no card da Mesa OTC; `backend/scripts/create-admin.ts` (provisioning idempotente via env). Incidente de deploy (Redeploy reusa commit antigo) documentado em ERR-008; resolvido com `vercel --prod`.

## 2026-12-10 — Backend flipável p/ mainnet + DEPLOY MAINNET (commit `ed39f9a` + ops)
- **On-chain:** `verum_protocol` deployado na **mainnet** `DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn` (authority fria `ERAo8v…`; build 4.4.2 byte-idêntico ao devnet; ~1,91 SOL). Programa-lixo 9BNW… fechado, 1,905 SOL recuperados (ERR-005).
- **Backend:** FACTORY_* por env (default devnet); produção configurada para mainnet (status verificado via `/api/factory/status`).
- **Pendência registrada:** UI do contrato.html segue devnet-default com mainnet bloqueada.

## 2026-12-10 — Remoção da cunhagem Token-2022 custom (commit `bbb57c0`)
- Módulo `custom` removido das 3 camadas (programa — redeploy 2E4Dw com 25 instruções; backend token-config; frontend aba). **Efeito colateral:** tabelas `token_configs` órfãs no banco (ERR-010).

## 2026-12-09 — KUSP (Kiryat Universal Stablecoin Protocol)
- Camada ADITIVA completa no backend: 22 tabelas `kusp_*` (migrations 0011/0012), RBAC 9 papéis, tesouraria maker-checker, reservas/cobertura, resgates (máquina de estados; nunca queima tokens), PoR, auditoria hash-encadeada, rotas admin+públicas; páginas `kusp.html` e `transparencia.html`. Testes: 23 novos (suíte 149/149 na época). Auto-registro de tokens da Cunhagem como DRAFT (commit `877eaee`).

## 2026-12-07/08 — Produção estabilizada no domínio novo
- Domínio **www.kiryatbit.com** (antigo ativo.mastter.digital morto); guard same-origin definitivo no env.mjs (ERR-007); crash uuid@14 resolvido com override+npm ci (ERR-001, commit `1133150`); reconstrução de banco Supabase com poolers corretos e envs de acesso (ERR-002/003); URLs limpas sem .html (commit `7e7a19c`); e-mails @kiryatbit.com (commit `0b9d1a8`).
- **Metadata Metaplex no pool** (redeploy 2E4Dw em 2026-12-07): `vault_initialize_pool` grava name/symbol/uri on-chain antes de queimar a mint authority (IDL mudou — params no início da struct).

## 2026-12-06 — Modelo de taxas 2% + supply pré-cunhado (redeploy 2E4Dw)
- Vault reescrito: taxa TOTAL 2% fixa (1% Casa imutável + 1% split até 2 carteiras), supply 100% pré-cunhado com mint authority queimada no init, 2 fases de preço. `cargo test` 44/44; validação on-chain `validate-2pct.mjs` 10/10. Backend/frontet/IDL atualizados em conjunto.

## 2026-12-04 — Programa unificado `verum_protocol` (devnet `2E4Dw…`)
- Fusão dos 5 programas em um único `#[program]` (issuer/hook/pool/vault; seeds e instruções colididas renomeadas; CPIs viram self-CPI). Smoke on-chain completo passou (inclusive transfer hook via fallback e self-CPI de criação de pool). Toolchain 4.4.2 descoberta como obrigatória (ERR-004).

## 2026-11-27 — Swap em modo simulação no painel
- Motor anti-drenagem BigInt validado por testes de propriedade (2791 checagens); UI completa. On-chain do swap segue pendente.

## 2026-11-22 — Ponte backend→on-chain
- `SolanaTokenDispatcher` (entrega SPL real na liquidação P2P, por env) e `FactoryClient` Anchor (status/leitura + compra custodial gated). Armadilha CJS do Anchor sob ESM resolvida via `createRequire`.

## 2026-11-18 — Integração ponta a ponta
- Frontend → backend Express → Supabase; auth própria (scrypt+Bearer); confirmação e-mail (Zoho) e telefone (Twilio); tabelas antigas renomeadas `*_legacy`; RLS habilitado em tudo.

## Fase inicial (antes de 2026-11-18, resumo)
- Site estático + API P2P simulada + migrations Supabase 001–003; KYC (dez: colunas, documentos, selfie, gate por flag); dispatcher/factory evoluíram conforme acima. Detalhes em git log e memórias do projeto.

---

## Modelo de entrada

```markdown
## AAAA-MM-DD — <título> (commit <hash>)
- **Objetivo:** …
- **Adicionado / Modificado / Corrigido:** …
- **Arquivos:** … · **Banco:** migrations/efeitos · **APIs:** contratos alterados
- **Segurança:** mudanças relevantes
- **Testes executados:** comando + resultado REAL
- **Impacto em outros módulos:** …
```

## 2026-12-22 — Fase 04: preparação do ambiente de integração

- **Backup** fora do repositório (bundle Git de todas as branches + patch das alterações não commitadas), em `Downloads/auditoria-kiryat/backups/2026-12-22-pre-fase-04/`.
- **Branch** `feat/integracao-kiryat` criada a partir do estado atual; alterações não commitadas preservadas.
- **Criado** `integracao/`: `ambiente.mjs` (check/start), modelos `*.env.example` (local e staging), `README.md`; `integracao` adicionado ao `.vercelignore`.
- **Verificado:** `node integracao/ambiente.mjs check` — os três respondem (backend com driver pglite); travas contra banco remoto e mainnet recusam com saída 2; nenhum processo restante; nenhum segredo nos logs.
- **Achados:** `backend/.env` local aponta para o banco Supabase remoto (`npm run dev` grava nele); não há staging provisionado; o Scan não tem rede devnet.
- **Não feito:** nenhuma migration, deploy, alteração de contrato ou de código dos três sistemas.

## 2026-12-22 — Fase 05: Kiryat Universal Token Registry

- **Análise prévia:** o registro já existia no Ident (chave `rede:mint`); nenhum registro novo foi criado, só o contrato sobre ele.
- **Contrato:** `contratos/kutr/v1/` (README, dois JSON Schemas, `vetores.json` com 31 casos inválidos rodados nas três suítes).
- **Ident:** `src/registry.js` (`validateTokenIssuedV2`, `assetRecord`); rota de serviço `POST /tokens/issued` passou a exigir `/2` com validação completa, `eventId` canônico e mint existente na rede; nova `GET /service/registry/assets/:rede/:mint`.
- **Bit (backend):** `src/modules/registry/` (`kutr.ts`, `ident-client.ts`, `outbox.service.ts`), `src/db/integration-schema.ts`, **migration 0014** (`integration_outbox`, só CREATE + RLS, gerada preservando as tabelas órfãs), variáveis `IDENT_ENABLED`/`IDENT_API_URL`/`IDENT_CLIENT_ID`/`IDENT_CLIENT_PRIVATE_KEY`. Nenhuma rota nova; nada chama a fila ainda.
- **Scan:** `src/registry/`, rota `GET /api/v1/registry/assets/{network}/{mint}`, `scripts/ident-signer.ts`. A regra permanente 10 (sem chaves na biblioteca) barrou a primeira versão; a chave passou a ser carregada só em `scripts/`, sem alterar o teste da regra.
- **Verificado:** Ident 163/163 · backend typecheck limpo e 232/232 · Scan 503/503 e tipos limpos · `integracao/registro-ao-vivo.mts` com a mainnet real, saída 0.
- **Atenção:** a migration 0014 é aplicada no boot do backend; `npm run dev:api` com o `backend/.env` atual a aplicaria no banco remoto.
- **Não feito:** ligação ao fluxo de criação (`contrato.html`/rota), processamento periódico da fila, deploy, alteração de contratos.
- **Correções da revisão da Fase 05:** (1) o Scan aceitava URL do Ident em http fora da máquina local — agora exige https e recusa credencial na URL; (2) entrega simultânea do mesmo evento podia ser tratada como recusa definitiva — o Ident responde 503 `EVENT_IN_PROGRESS` e o Bit reenvia; (3) tempo de espera do cliente do Bit subiu de 10 s para 20 s.

## 2026-12-22 — Fase 06: Kiryat Bit → Kiryat Ident (encaminhamento automático)
- **O que mudou (aditivo):** `backend/src/modules/registry/creation-inspector.ts` (leitura on-chain em `finalized`), `registration.routes.ts` (`POST /api/factory/created`, `GET /api/factory/created/:mint`, `POST /api/factory/registry/process`), etapa de confirmação na fila (`outbox.service.ts`: `captureCreation`, espera sem gastar tentativa, prazo de 30 min), ligação em `app.ts`, laço de reprocessamento em `server.ts` (15 s, só com a integração ligada) e chamada best-effort em `frontend/contrato.html` depois da criação.
- **Não mudou:** rotas existentes de `/api/factory`, contrato, mint, regras de emissão, cofre, banco (usa a tabela `integration_outbox` da migration 0014; nenhuma migration nova).
- **Regras:** nada do navegador é tomado como verdade — nome, símbolo, decimais, supply, programa do token, metadados e cofre vêm da rede; o declarado só é comparado. Token sem nome/símbolo on-chain, transação com erro, transação que não criou o mint ou que não passou pelo programa do cofre → `rejected`, nunca enviado. Nenhum dado pessoal sai do Bit (emissor = referência opaca + tipo de pessoa).
- **Verificado:** backend typecheck limpo e suíte completa (`tests/registry-creation.test.ts` novo, com o Ident real em HTTP local); Ident 164/164; Scan 504/504; demonstração ao vivo na **devnet** (`integracao/fluxo-criacao-devnet.mts`) com token real do contrato: conferência on-chain, Ident fora do ar → guardado → entregue, reenvio sem duplicar, mint errado recusado — saída 0.
- **Pendente de verificação:** criação de token NOVO na demonstração (a carteira de teste da devnet está sem saldo; o faucet por RPC está fechado) e o trecho da página no navegador com carteira real.
- **Atenção:** em ambiente serverless não há laço em segundo plano — a fila anda pelo acompanhamento da página e por `POST /api/factory/registry/process` (protegido por `x-webhook-secret`); agendar essa chamada é decisão de deploy.
- **Correção da revisão da Fase 06:** a tolerância a nome/símbolo cortado pelo contrato valia para qualquer valor de 10+ caracteres; agora só quando o valor da rede está no limite do contrato (32/10). Teste de regressão incluído.

## 2026-12-22 — Fase 07: Kiryat Ident → Kiryat Scan (identificação automática)
- **Ident (aditivo):** `GET /api/v1/service/registry/assets` (listagem paginada, `kiryat.registry.feed/1`) e `…/assets/:rede/:mint/identity` (`src/registry.js`, `src/api/routes.js`). Só campos já públicos; sem referência do titular.
- **Scan (aditivo):** `src/registry/sync.ts` (sincronização, validação on-chain, histórico, status, armazenamento em memória/arquivo), métodos novos no cliente de leitura do Ident, rotas `/registry/identified`, `/registry/sync`, `…/history`, `…/logo`, tela `src/scan/ui/registry.js` (página `/identified` + cartão na página do token), `scripts/file-source.ts` (busca de arquivos só em hosts listados) e variáveis `KIRYAT_REGISTRY_SYNC_SECONDS`, `KIRYAT_REGISTRY_FILE`, `KIRYAT_LOGO_HOSTS`.
- **Regras:** nada do Ident é exibido sem o Scan conferir o mint na rede; origens separadas (`onchain` × `kiryat-ident`); divergência rebaixa para `UNVERIFIED`; falha não apaga o que já foi conferido; `VERIFIED_BY_KIRYAT` sempre acompanhado do aviso de que não é certificação de terceiros.
- **Não mudou:** contratos, backend do Bit, banco, regras permanentes do Scan (teste das regras intacto; o Scan segue somente leitura).
- **Verificado:** Ident 165/165 · Scan tipos limpos, 516/516 e build · demonstração ao vivo na **mainnet** (`integracao/identidade-no-scan.ts`) com token real (Terra Verde Coin): identificado, conferido na rede, logo real validado e servido, mint inexistente recusado, USDC como `INDEXED`, suspensão refletida, Ident fora do ar e recuperação — saída 0.
- **Pendente de verificação:** conferência visual da tela num navegador (a extensão do navegador não estava conectada; a montagem da tela é testada na suíte com DOM mínimo) e detecção de mudança de metadados ao vivo (não há como alterar metadados na mainnet; coberto na suíte).

## 2026-12-22 — Fase 08: Kiryat Scan Solana Indexer
- **Levantamento:** o Scan já tinha motor de blocos (finalização, reorganização, recuperação, reconciliação por bloco), failover de RPC e armazenamento durável, mas nada o executava e faltavam saldos, holders, criação, supply, pools e negociações. Inventário em `kiryat-scan/docs/INDEXER.md`.
- **Scan (aditivo):** `src/indexer/token-derive.ts` (saldos por conta, criação/autoridade de mint, trocas, liquidez), `follow.ts` (índice por token + reconciliação), `token-query.ts` (consultas), `programs.ts` (catálogo de programas), `records.ts` (gravação por altura, extraída do motor sem mudar o comportamento); rotas `/index/tokens…`; variáveis `KIRYAT_INDEX_TOKENS`, `KIRYAT_INDEX_POLL_SECONDS`, `KIRYAT_INDEX_RECONCILE_MINUTES`.
- **Regras cumpridas:** só `finalized`; chaves determinísticas e slot regravado por inteiro (idempotente); pendências gravadas junto com o ponto de leitura (não perde após interrupção); nenhum webhook como fonte de dado; reconciliação de supply, saldos e continuidade.
- **Ajuste em teste existente:** `tests/indexer-fixture.ts` passou a informar a quantidade nos saldos de token, como a rede faz (o derivador novo recusa saldo sem quantidade). Nenhuma asserção foi removida ou afrouxada.
- **Não mudou:** contratos, backend do Bit, Ident, banco, interface do Scan, regras permanentes do Scan.
- **Verificado:** Scan tipos limpos, 528/528 e build · demonstração ao vivo na **mainnet** (`integracao/indexador-token.ts`) com o token real Terra Verde Coin: 2 transações, criação, emissão, renúncia da autoridade, 1 compra pelo cofre, 2 contas, supply e saldos iguais aos da rede, endereços inválidos recusados — saída 0.
- **Não implementado (avaliado):** cliente WebSocket, recebimento de webhooks e Enhanced Transactions da Helius. **Pendente:** tela para as rotas novas; RPC contratado (a demonstração usou o público); recuperação após interrupção foi provada na suíte, não ao vivo (o token real tem só 2 transações).

## 2026-12-22 — Fase 09: Kiryat AMM Pool Discovery
- **Levantamento:** o Scan tinha a interface de mercado on-chain sem implementação e o índice por token inferia "pools" só pelas transações do mint (inclusive o cofre da plataforma). O Ident tinha serviço de liquidez com cadastro manual de pool. Não havia descoberta nem conferência de pools AMM reais.
- **Scan (aditivo):** `src/pools/` — `sources.ts` (Raydium, DexScreener, Jupiter), `discovery.ts` (conferência on-chain, reservas, operações, histórico, quadro do supply, estado em arquivo), `view.ts`; rotas `/api/v1/pools…`; cartão "Pools AMM" na página do token; `KIRYAT_POOLS`, `KIRYAT_POOL_TOKENS`, `KIRYAT_POOL_SYNC_SECONDS`. `IndexedPool.category` no índice da Fase 08 (o cofre da plataforma deixa de parecer pool AMM).
- **Ident (aditivo):** `src/integrations/scan-pools.js`, `LiquidityService.syncDiscovered`, rota `POST …/pools/discover`, `KIRYAT_SCAN_URL`. O Ident busca e confere por conta própria; o Scan segue somente leitura e sem credencial de escrita.
- **Regras cumpridas:** Pool ID conferido contra o programa AMM esperado; reservas lidas dos cofres em `finalized`, com decimais do mint; liquidez de pool, cofre, carteiras e supply separados e sem dupla contagem; depósito em cofre nunca conta como liquidez de negociação; `POOL_NOT_FOUND` informado; nada é criado, movido ou assinado.
- **Não mudou:** contratos, backend do Bit, banco, contrato KUTR, permissões de serviço.
- **Verificado:** Scan tipos limpos, 547/547 e build · Ident 172/172 · backend 245/245 · demonstração ao vivo na **mainnet** (`integracao/pools-amm.ts`): BodeCoin → pool Raydium AMM v4 `Gsf3ryndWyt6txGg1donwJVR1cDnirbDwAf8F8sdbA5u` (BDC/SOL), programa e saldos dos cofres iguais aos lidos direto no nó, operações e variação de preço; Terra Verde Coin → `POOL_NOT_FOUND`, com o saldo do cofre classificado como cofre; Ident registrou o pool após a própria conferência.
- **Limites conhecidos:** preço pelas reservas só em pools de produto constante (em liquidez concentrada vale o preço da fonte, rotulado); valor em dólar vem só de fonte externa; operações = as mais recentes de cada pool (não é o histórico completo); o quadro do supply examina as maiores contas; DexScreener e Jupiter não listaram os tokens da plataforma (responderam "sem dado"), então na prática a pista veio da Raydium. **Pendente:** conferência visual do cartão num navegador; RPC contratado; agendar a busca no Ident (hoje é sob comando do operador).

## 2026-12-22 — Fase 10: Kiryat Universal Price Engine & Oracle
- **Levantamento:** o Ident já agregava cotações de provedores (mediana, idade, liquidez mínima, outliers) e guardava valor nominal/de resgate declarados; o Scan tinha os pools conferidos da Fase 09. Não havia preço calculado das reservas on-chain, leitura da política do cofre, TWAP, profundidade nem detecção de manipulação.
- **Scan (aditivo):** `src/price/` — `math.ts` (inteiros de 30 casas, x·y=k, TWAP), `quotes.ts` (Jupiter, Raydium, DexScreener, Birdeye), `vault.ts` (política do cofre lida da conta `Pool` do verum_protocol), `engine.ts` (cinco indicadores, estados, alertas); rotas `/api/v1/price…`; cartão "Preço"; variáveis `KIRYAT_PRICE`, `KIRYAT_BIRDEYE_KEY_FILE`, `KIRYAT_PRICE_MIN_LIQUIDITY_USD`, `KIRYAT_POOL_MAX_PER_TOKEN`. Na descoberta de pools: taxa informada pela fonte, teto configurável (maior liquidez primeiro) e leitura compartilhada.
- **Ident (aditivo):** `src/integrations/scan-price.js` (fonte `kiryat-scan`), ligada por `KIRYAT_PRICE_SOURCES`.
- **Regras cumpridas:** nenhum preço sem pool conferido; nenhum ativo presumido US$ 1 (USDC é cotado); lastro separado de liquidez; pool raso → `LOW_LIQUIDITY`; leitura velha → `STALE_PRICE`; salto isolado não define o valor (TWAP publicado ou `PRICE_DISPUTED`); divergência entre fontes e entre pools sinalizada.
- **Ajuste em teste existente:** a rede simulada de `tests/pools.test.ts` foi movida para `tests/pools-fixture.ts` para ser reutilizada; nenhuma asserção mudou.
- **Não mudou:** contrato do cofre, mecanismo de emissão, backend do Bit, banco, permissões de serviço.
- **Verificado:** Scan tipos limpos, 566/566 e build · Ident 176/176 · backend 245/245 · demonstração ao vivo na **mainnet** (`integracao/motor-de-preco.ts`), cada número conferido contra leitura direta do nó: BodeCoin → mercado US$ 0,002817 pelo pool Raydium AMM v4 (razão dos cofres idêntica à lida direto), sem referência; Terra Verde Coin → referência US$ 0,9996 (1 USDC gravado no contrato × cotação do USDC), reserva verificada 4,9 USDC, mercado indisponível, liquidez de pool zero; RAY → cálculo on-chain a −0,1% do Jupiter e −0,56% do DexScreener; Ident recebeu o preço de mercado do Scan.
- **Limites conhecidos:** TWAP amostrado pelas leituras do servidor (sem TWAP logo após iniciar); pools de liquidez concentrada não geram preço on-chain; Birdeye testada só com respostas simuladas (sem chave); RPC contratado (Helius) não disponível neste ambiente; referência on-chain só para o cofre `Pool`; nenhum token da plataforma tem cofre e pool ao mesmo tempo, então a separação referência × mercado foi demonstrada com dois tokens (e, num mesmo token, na suíte). **Pendente:** conferência visual do cartão num navegador.

## 2026-12-22 — Fase 11: integração das APIs externas
- **Antes de implementar:** documentação oficial de Helius, Raydium, Jupiter (Token v2, Price v3), Birdeye e DexScreener consultada em 22/12/2026 (endpoints, versões, autenticação, limites, planos, termos). Achados que mudaram o código: `lite-api.jup.ag` em desativação (passamos a `api.jup.ag`, conferido ao vivo); Jupiter omite da resposta o token sem preço confiável; lote da Birdeye fora do plano gratuito; Helius recomenda a chave em cabeçalho.
- **Scan (aditivo):** `src/external/` — `adapter.ts` (adaptador: autenticação, timeout, repetição, limite, cota, cache, disjuntor, validação, log), `providers.ts` (os sete adaptadores, roteados por host, e os fatos de cada plano), `jupiter-tokens.ts` (ficha do token). As fontes de pools e de cotação e o RPC passaram a usar esse transporte. Rota `/api/v1/providers/external`; campos `externalListing` e `attribution` no relatório de preço; crédito no cartão "Preço".
- **Reaproveitado:** limitador, cota e disjuntor de `src/providers/resilience.ts` (nada duplicado).
- **Ajuste em teste existente:** `tests/market-fixture.ts` respondia pelo host antigo da Jupiter; passou a responder pelo novo. Nenhuma asserção mudou.
- **Não mudou:** contratos, backend do Bit, Ident, banco. Nenhum plano contratado, nenhum pagamento.
- **Verificado:** Scan tipos limpos, 619/619 e build · Ident 176/176 · backend 245/245 · ensaio ao vivo `integracao/provedores-externos.ts` com 19 conferências aprovadas.
- **Não verificado:** Helius e Birdeye com chave válida (não há chave no ambiente; só a recusa de chave inválida foi vista ao vivo); estouro de limite ao vivo (só simulado); cartão "Preço" num navegador.
- **Alertas de termos de uso:** Birdeye proíbe exibir/armazenar os dados para terceiros sem consentimento escrito (manter desligada até obtê-lo); a licença da Jupiter é restritiva quanto a compartilhar o conteúdo e exige "Powered by Jupiter"; Raydium não publica termos nem limite numérico.

## 2026-12-22 — Fase 12: Kiryat Universal Token & Market API
- **Levantamento (antes de implementar):** o Scan já tinha API versionada (`/api/v1`), OpenAPI 3.1 + `/docs`, validação, limite por IP, cache HTTP com ETag, erro padronizado e as rotas de pools, preço, índice e registro. Não havia endpoints por token com resposta única, nem chave de API, métricas ou log de acesso.
- **Scan (aditivo):** `src/api/universal.ts` (fachada: resumo padrão e sub-recursos) e 13 rotas novas em `src/scan/server.ts`; no servidor, chave de API opcional com escopos, métricas por rota, log de acesso, `x-request-id`, teto de simultâneas, bloqueio de tentativas de chave, teto de query. `PriceEngine.report` ganhou `{ refresh: false }` para listagens. `scripts/export-openapi.ts` gera `docs/openapi.json`.
- **Decisões:** caminhos sob `/api/v1` (padrão existente) em vez de `/v1`; `/pools/{poolId}` reaproveitada; `marketPriceUsd` preenchido só em `PRICE_AVAILABLE`; volume 24h vem de fonte externa e é rotulado como tal.
- **Não mudou:** contratos, backend do Bit, Ident, banco; nenhuma rota anterior foi alterada ou removida.
- **Verificado:** Scan tipos limpos, 641/641 e build · Ident 176/176 · backend 245/245 · ensaio ao vivo `integracao/api-universal.ts` na mainnet com 28 conferências aprovadas.
- **Não verificado / limites:** holders e transações ao vivo responderam `available: false` (o servidor do ensaio não mantinha o índice); identidade ao vivo sem o Ident configurado; limites e métricas em memória (por instância); primeira consulta a frio levou ~22 s no nó público; página `/docs` não conferida visualmente num navegador.

## 2026-12-22 — Fase 13: reconhecimento em carteiras e plataformas externas
- **Feito:** consulta à documentação oficial de Phantom, Solflare, OKX Wallet, Jupiter, Birdeye e DexScreener; roteiro `integracao/reconhecimento-externo.ts` (metadata direto do nó, mercado pelo Scan, APIs públicas dos provedores); evidência em `integracao/evidencias/reconhecimento-externo-2026-12-22.json`; entrega `docs/MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md`.
- **Resultado comprovado:** metadata dos quatro tokens completa e coerente (Metaplex + JSON + logo PNG). Jupiter: os quatro indexados, sem selo, *organic score* 0; preço só para ESCT. DexScreener: nenhum par na API. Lista pública da Solflare: nenhum. Página pública da Phantom: 404 para os quatro. Nenhum token verificado em plataforma alguma.
- **Achados:** VRC mantém autoridade de emissão e de congelamento; metadata mutável nos quatro; TRC sem pool (sem preço externo possível); liquidez de cerca de US$ 1.000 por pool.
- **Não feito, de propósito:** nenhuma submissão, nenhuma conta criada, nenhum pagamento, nenhuma alteração em token ou autoridade.
- **Não verificado:** Birdeye (sem chave), OKX Wallet (sem consulta pública), exibição dentro das carteiras (teste manual pendente), causa da ausência na DexScreener.
- **Código de produto:** nenhuma mudança nos três sistemas nesta fase.

## 2026-12-22 — Fase 14: homologação final e liberação controlada
- **Regressão:** backend typecheck limpo e 245/245; Ident 176/176; Scan tsc limpo, 641/641 e build; Supabase 86/86 + 37/37; `ambiente.mjs check` OK. Não executados: testes Python do site (sem Python na máquina), `cargo test` (contratos não alterados), site no navegador.
- **Integração ao vivo:** registro 15/15, identidade no Scan 17/17, indexador 22/22, pools 20/20, provedores 19/19, API universal 28/28, fluxo de criação na devnet 16/16 (com token já existente). **Motor de preço 27 ok e 1 FALHA** → ERR-021 (Ident não recebe o preço do Scan; aberto).
- **Segurança:** revisão independente do código, achados altos e médios reconferidos. Nenhum crítico; 2 altos pré-existentes (segredo do webhook), 4 médios, 8 baixos. Nada corrigido nesta fase.
- **Staging:** incompleto. Não há staging provisionado; carteira de teste da devnet sem SOL (torneira do RPC fechada); o Scan não lê a devnet. Passos 1–3 com token de teste da devnet; 4–9 com tokens reais da mainnet.
- **Parecer:** liberação para produção NÃO recomendada. Nenhum deploy, nenhum push, nenhum código de produto alterado.
- **Entregas:** seis relatórios em `docs/` (final, testes, segurança, carteiras, manual de deploy, plano de rollback).

## 2026-12-22 — Correção do ERR-021 (preço Scan → Ident)
- **Mudança:** `kiryat-scan/src/price/engine.ts` (`serveStaleMs` + recálculo em segundo plano), `src/pools/discovery.ts` (`isFresh`), `scripts/app.ts` (`KIRYAT_PRICE_SERVE_STALE_SECONDS`, padrão 240); `kiryat-identity-trust/src/price.js` (prazo por fonte) e `src/integrations/scan-price.js`.
- **Testes:** Scan tsc limpo, 645/645 (4 novos), build OK; Ident 177/177 (1 novo). Ao vivo: `integracao/motor-de-preco.ts` sem falha, o Ident recebeu o preço de mercado do BDC.
- **Nenhum teste existente foi alterado.** Duas variantes da correção foram descartadas por quebrarem testes existentes (ver ERR-021).
- **Limite que continua:** a primeira consulta de um mint após o início do Scan ainda espera o cálculo completo.

## 2026-12-22 — Kiryat Global Price & Supply: análise inicial e bloqueio
- **Feito:** leitura do contrato `verum_protocol` (módulos `vault` e `pool`) e contagem das contas na rede: mainnet 2 cofres `Pool`, 0 `PoolState`, 0 `GlobalConfig`; devnet 8, 1 e 1.
- **Bloqueio:** a venda do cofre desconta 2% (taxa imutável) e não há resgate sem taxa; a regra "1,00 só com resgate 1:1 testado" não pode ser cumprida nos cofres da mainnet.
- **Proposta:** usar o módulo `pool` (venda sem taxa) para tokens de 1 dólar e/ou publicar os cofres atuais sem valor de resgate. Aguardando decisão.
- **Faltando:** anexos `kiryat-supply.js`, "Regras Permanentes de Desenvolvimento Kiryat" e "processo A–H".
- **Nada implementado; nenhum contrato alterado.** Detalhe em `docs/KIRYAT_GLOBAL_PRICE_ANALISE.md`.

## 2026-12-22 — Kiryat Global Data API: bloqueio registrado
- O prompt condiciona a API ao Kiryat Global Price pronto. O programa `kiryat-price` não existe no repositório nem na rede. **Nada implementado.** Mapa de reaproveitamento do Scan e ordem de dependência em `docs/KIRYAT_GLOBAL_PRICE_ANALISE.md` §8.

## 2026-12-22 — Kiryat Global Data API (`/v1`)
- **Decisão do responsável:** deixar de lado a venda sem taxa e aplicar o prompt da API. Fonte: contas do cofre lidas direto da rede (não há `kiryat-price`).
- **Criado:** `backend/src/modules/globaldata/` (core, service, partners, routes, openapi, portal, index), `backend/src/db/globaldata-schema.ts`, migration `0015_globaldata` (5 tabelas `gd_*`, RLS, sem DROP; `token_configs` preservada no snapshot), `backend/scripts/global-data-key.ts`, `sdk/kiryat-global-data/`, `integracao/global-data-devnet.mts`, `docs/KIRYAT_GLOBAL_DATA_API.md`, `docs/kiryat-global-data.openapi.json`.
- **Alterado (aditivo):** `backend/src/app.ts` (monta `/v1` antes dos middlewares de `/api`, só com a flag), `backend/src/config/env.ts` (variáveis `GLOBAL_DATA_*`), `backend/src/server.ts` (ciclo em segundo plano), `backend/drizzle.config.ts`, `vercel.json` (reescrita `/v1/:path*`).
- **Testes executados:** backend typecheck sem erros; `npm test` 293/293 (245 anteriores + 48 novos, nenhum teste existente alterado); build ok; SDK tsc sem erros e 7/7; sandbox devnet 26 verificações ok; script de chaves exercitado em banco temporário.
- **Leitura real:** devnet 7 cofres (5 sem circulação, 2 com reserva em mint não oficial); mainnet TRC e USDV com cobertura de 100,00% e status `UNVERIFIED` / `REDEMPTION_NOT_ONE_TO_ONE`.
- **Não feito:** saldo e recebimento para comerciantes; evento de recebimento; programa `kiryat-price`; publicação. Limitações completas no §8 do documento.
- **Impacto no que existia:** nenhum com a flag desligada (padrão). Nenhum contrato on-chain alterado. Nenhum deploy.

## 2026-12-22 — Kiryat Global Price & Supply (programa, atualizador, SDK, Scan)
- **Decisão do responsável:** fazer o restante do prompt, sem a compra/venda sem taxa. Contrato do cofre intocado.
- **Criado:** `kiryat-price/` (programa Anchor, IDL, script WSL, README); `backend/src/modules/globaldata/{feed.ts, price-feed.ts}`; `backend/tests/globaldata-feed.test.ts` + fixture com conta real da devnet; `sdk/kiryat-global-data/src/feed.ts` (cópia idêntica, com teste de divergência) e `readPriceFeed`; `kiryat-scan/src/price/global-price.ts` + `tests/global-price.test.ts`; `integracao/kiryat-price-devnet.mts` + evidência; `docs/KIRYAT_GLOBAL_PRICE.md`, `docs/VERUM_WALLET_GLOBAL_PRICE.md`; `.gitattributes`.
- **Alterado (aditivo):** backend `config/env.ts` (`KIRYAT_PRICE_PROGRAM_ID`, `KIRYAT_PRICE_UPDATER_SECRET_KEY`), `globaldata/{index,routes,openapi}.ts` (rota `/v1/tokens/{mint}/feed`), `server.ts` (ciclo do atualizador); Scan `scan/server.ts` (rota), `scripts/app.ts` (ligação), `ui/registry.js` e `ui/app.js` (cartão), `docs/openapi.json`.
- **On-chain:** deploy do `kiryat_price` na **devnet** (`4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc`), 7 feeds registrados. Nenhum deploy em mainnet. Nenhum buffer pendente.
- **Testes executados:** Rust 13/13; build SBF v3 ok; ensaio devnet 33 verificações ok (29 transações reais na última execução); backend typecheck sem erros, `npm test` 306/306, build ok; SDK 8/8; Scan tsc sem erros e 650/650. Um teste existente ajustado (lista de rotas do OpenAPI ganhou a rota nova).
- **Não feito:** Verum Wallet (sem código-fonte); resgate 1:1; mainnet; revisão de segurança independente. Limitações completas em `docs/KIRYAT_GLOBAL_PRICE.md` §5.
- **Impacto no que existia:** nenhum com as variáveis novas ausentes (padrão).

## 2026-12-22 — Correção ERR-022 (laço seguranca ↔ login)
- **Alterado:** `frontend/assets/auth.js` (`mfaStatus` apaga a sessão local em 401). Detalhes em docs/11 ERR-022.
- **Testes executados:** `node --check` do arquivo; causa confirmada por leitura da API de produção. Não testado em navegador; testes Python do frontend não executados (sem Python).
- **Produção:** não publicado.

## 2026-12-22 — Arquivos de deploy na VPS (Ident e Scan)
- **Criado:** `deploy/vps/` (dois serviços systemd, duas rotas do Traefik, modelo de ambiente do Scan, README). Sem segredos. `deploy` excluído do deploy do site (`.vercelignore`).
- **Estado:** deploy em andamento pelo responsável na VPS; ainda não conferido. Nenhum teste automatizado se aplica.

## 2026-12-22 — Ident: cadastro de cliente de serviço pelo console
- **Motivo:** o painel do Ident não tem tela para clientes de serviço; pela API exige sessão + OTP novo, difícil de fazer à mão no servidor.
- **Criado:** `kiryat-identity-trust/scripts/add-service-client.js` (serviço parado; só chave pública; auditoria com autor `server-console`) + `test/add-service-client.test.js`.
- **Testes executados:** `npm test` no Ident: 178/178 (177 anteriores + 1 novo).
- **Deploy:** Kiryat Ident no ar em `https://ident.kiryatbit.com` (VPS, systemd + Traefik), conferido pelo responsável: health 200 e login no painel aceito.

## 2026-12-22 — Deploy de produção da integração Kiryat + correção ERR-023
- **Autorização:** do responsável, nesta data ("pode publicar em produção").
- **Deploy 1:** `feat/backend-onchain-bridge` avançada de `efb218c` para `11b18e6` (fast-forward) e `vercel --prod`, com a integração desligada. Conferido: `/health` 200 (banco ok), `/api/factory/status` 200, login inválido 401 em JSON, páginas 200, correção ERR-022 presente em `assets/auth.js`. **Backup do banco não foi feito por mim** (sem `pg_dump` neste ambiente); as migrations 0014/0015 só criam tabelas.
- **Deploy 2 (integração ligada):** feito sem domínio e testado antes de promover; falhou ao iniciar (ERR-023) e **não foi promovido**. `IDENT_ENABLED` removida do painel em seguida.
- **Alterado:** `backend/src/modules/registry/ident-client.ts` (`normalizePrivateKeyPem`), `backend/src/app.ts` (chave inválida desliga a integração, não o site), teste de regressão.
- **Ponto de retorno:** deploy `casa-da-moeda-80kjnwbma` (commit `efb218c`).
- **Deploy 3 (integração ligada, commit `2186426`):** `IDENT_ENABLED=true`, feito sem domínio, conferido (`/health` 200; log "encaminhamento ao Kiryat Ident ativo") e **promovido**. Pós-promoção: `/health` 200, `/api/factory/status` 200, login inválido 401, páginas 200. **Não conferido:** criação real de um token até `registered` no Ident (depende de o responsável criar um token).
