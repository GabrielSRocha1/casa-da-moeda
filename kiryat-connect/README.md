# Kiryat Global Connect

API pública, **só de leitura**, dos dados oficiais dos tokens emitidos pela Kiryat Bit, para corretoras, agregadores e
carteiras. Desenho: [docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md](../docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md).

> Estado em 2026-12-28: **Fases 3 (registro), 4 (motores de dados) e 5 (API pública) implementadas e testadas
> localmente. Fase 7 (alertas e área administrativa) idem. Fase 8: testes de liberação feitos
> ([relatório](../docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md)). **Em produção desde 29/12/2026 (UTC): `https://api.kiryatbit.com`.** Fase 6 (integrações externas): matriz em
> [docs/KIRYAT_GLOBAL_CONNECT_INTEGRACOES.md](../docs/KIRYAT_GLOBAL_CONNECT_INTEGRACOES.md); nenhuma submissão feita. A publicação na VPS é da Fase 8 e depende de autorização.

## O que o serviço faz hoje

- Enumera na rede as contas de cofre do programa `verum_protocol` (os dois caminhos de emissão) e confere cada uma:
  dono, layout, mint e endereço derivado. Conta que não passa é rejeitada e nunca aparece na API.
- Guarda o registro em arquivo local. Token novo entra sozinho na varredura seguinte; token nunca é apagado.
- Pergunta ao Kiryat Ident (API pública) se o token está registrado e verificado.
- Serve o registro em JSON, CSV e lista de mints.
- Para cada token do registro, lê direto na rede supply, estoque, reserva, autoridades e extensões, e refaz as contas
  do contrato (preço, valor líquido de resgate, cobertura) com os mesmos inteiros e o mesmo arredondamento.
- Completa com o que o Kiryat Scan e o Kiryat Ident publicam nas APIs públicas deles: valor declarado pelo emissor,
  cotação em dólar, pools de negociação, volume, transações e relatório de reservas.

## O que o serviço não faz

Não assina transação, não guarda chave privada nem seed, não escreve em contrato, no Scan, no Ident ou no backend.
O cliente de rede recusa qualquer método que não seja de leitura. O único segredo é a chave do provedor de RPC.

## Rotas (`/v1`)

| Rota | Conteúdo |
|---|---|
| `GET /tokens` | lista paginada. Filtros: `verification` (`verified`, `unverified`, `unavailable`), `emissionPath` (`vault`, `issuer_pool`), `limit` (1 a 200), `cursor` |
| `GET /tokens/{mint}` | um token |
| `GET /tokens/{mint}/contracts` | programa, cofre, contas de tokens e de reserva, autoridades |
| `GET /tokens/{mint}/price` | valor declarado pelo emissor, valor líquido de resgate, preço do contrato, cobertura e preço de mercado, sempre juntos |
| `GET /tokens/{mint}/supply`, `/circulation` | supply total, estoque no cofre e circulante, com conferência contra o Scan |
| `GET /tokens/{mint}/reserves` | saldo da conta de reserva na rede, cobertura e situação do relatório de reservas |
| `GET /tokens/{mint}/proof-of-reserves` | relatório de reservas publicado pelo emissor no Ident |
| `GET /tokens/{mint}/liquidity`, `/pools` | compra e recompra pelo contrato; pools de negociação conferidos pelo Scan |
| `GET /tokens/{mint}/volume`, `/transactions`, `/market-activity` | o que o Scan observou; `null` com o motivo quando não há |
| `GET /tokens/{mint}/security`, `/authorities` | autoridades do mint, extensões Token-2022, se o programa é atualizável, regras de taxa e pausa |
| `GET /tokens/{mint}/identity` | nome, símbolo, logo e site declarados no Ident, metadado da rede e situação do emissor |
| `GET /tokens/{mint}/supply/circulating`, `/supply/total` | só o número (JSON válido e texto puro), para o endereço de supply que agregadores pedem; `503` sem leitura da rede |
| `GET /tokens/{mint}/price/history` | leituras guardadas pelo serviço (`from`, `to`, `limit`); começa quando o serviço entra no ar |
| `GET /market/prices` | preço do contrato, resgate, cobertura, circulante e reserva de vários tokens, numa leitura só |
| `GET /market/overview` | contagem de tokens, cobertura abaixo de 100% e soma das reservas por moeda |
| `GET /openapi.json`, `GET /docs` | especificação OpenAPI 3.1 e página de documentação (HTML estático, sem script) |
| `GET /registry` | registro completo em JSON |
| `GET /registry.csv` | o mesmo em CSV |
| `GET /registry/mints.txt` | um mint por linha |
| `GET /system/status` | estado do registro, da última varredura e do RPC |
| `GET /health` | o processo está no ar |

Toda resposta JSON traz `meta` com o horário, a origem do dado, o slot da leitura e `stale: true` quando a última
varredura passou da validade. Só `GET`, `HEAD` e `OPTIONS` são aceitos.

### Acesso e limite de uso

- Só `GET`, `HEAD` e `OPTIONS`. Nenhuma rota exige chave.
- **Anônimo:** limite por IP (padrão 60 pedidos por minuto). Os cabeçalhos `RateLimit-Limit`, `RateLimit-Remaining` e
  `RateLimit-Reset` mostram o saldo; acima do limite a resposta é `429` com `Retry-After`.
- **Parceiro:** cabeçalho `x-api-key`. A chave só muda o limite (padrão 600 por minuto, ou o `limit` da chave); não
  abre nenhum dado a mais. Chave inválida é recusada com `401`, nunca tratada como anônimo.
- **Criar chave:** `node scripts/new-api-key.js <id> [limite]`. A chave aparece uma vez, para entregar ao parceiro; no
  servidor fica só o SHA-256, dentro do arquivo de `KIRYAT_CONNECT_API_KEYS_FILE`. Revogar = apagar a entrada e reiniciar.
- **Registro de acesso:** só pedidos com erro, com caminho, status e id do parceiro. Sem IP, sem chave, sem parâmetros.
- O limite é por processo e vive na memória: reiniciar o serviço zera as janelas.

### Alertas e área administrativa (Fase 7)

A cada varredura o serviço avalia o estado e mantém uma lista de alertas. Cada alerta abre quando a condição aparece,
fica aberto enquanto ela durar e é resolvido quando some. Abertura e resolução vão para o log (`journalctl`) e para
`alerts.jsonl`. **O serviço só observa: não corrige nada e não envia aviso para fora** (sem e-mail, sem webhook).

| Alerta | Gravidade | Quando abre |
|---|---|---|
| `RESERVE_DIVERGENCE` | crítico | a reserva não cobre a recompra de todo o circulante; ou, no caminho emissor + pool, o saldo real é menor que o contabilizado pelo contrato |
| `UNEXPECTED_BALANCE_CHANGE` | crítico | a reserva caiu entre duas leituras sem o circulante cair (não foi recompra). Fato pontual: fica aberto 24 h |
| `SUPPLY_INCONSISTENT` | crítico | supply diferente de estoque + circulante (pool); ou supply que cresce depois da emissão encerrada (cofre) |
| `CONTRACT_READ_FAILED` | atenção | a leitura das contas do token falhou |
| `PRICE_STALE` | atenção | a última leitura boa do token passou da validade (3 varreduras) |
| `INDEXING_FAILED` | atenção | a varredura do registro falhou ou está atrasada |
| `API_UNAVAILABLE` | atenção | Scan ou Ident não respondem à consulta de saúde |

A área administrativa mostra: tokens registrados e verificados, fontes funcionando, quantidade de consultas (por rota e
por parceiro, desde o último reinício), situação da indexação, submissões externas, última atualização, falhas de
sincronização, integridade das reservas e os alertas.

- **Só leitura.** Não há nenhuma ação: `GET /admin/v1/overview`, `/admin/v1/alerts`, `/admin/v1/tokens` e a página `/admin`.
- **Porta própria, sempre em `127.0.0.1`**, fora do proxy público. Acesso por túnel SSH.
- **Chave obrigatória** no cabeçalho `x-admin-key`; no servidor fica só o SHA-256. Chave errada: 10 tentativas por minuto.
- **Acesso registrado** no log com o id da chave e o caminho.
- **Submissões externas** vêm de um arquivo mantido à mão (`KIRYAT_CONNECT_INTEGRATIONS_FILE`). Estado sem prova é
  recusado ao subir. "Integrada" só conta com preço ou selo publicado pela plataforma; constar no índice não conta.
- Quem está fora do ar não avisa: se o próprio serviço cair, nenhum alerta sai dele. A disponibilidade de
  `api.kiryatbit.com` precisa de um monitor externo (Fase 8).

### Como ler as rotas de dados

- **`meta.sources`** lista cada fonte usada, com horário, slot e estado (`ok`, `stale`, `unavailable`).
  **`meta.unavailable`** lista cada campo que veio `null` e o motivo. Nenhum número é inventado para preencher.
- **Origem de cada valor:** `onchain` (lido na rede), `computed` (calculado a partir da rede), `declared` (informado
  pelo emissor), `observed` (visto em mercado pelo Scan), `contract_source` (regra lida do código do contrato).
- **Sem a leitura da rede não há resposta** (`503 ONCHAIN_UNAVAILABLE`) nas rotas de preço, supply, reservas, liquidez
  e segurança. O valor declarado pelo emissor nunca é publicado sozinho.
- **Dado antigo:** se o RPC cair, vale a última leitura por até 10 minutos, com `stale: true`. Se a rede mostrar um
  estado incoerente (conta trocada, mint diferente), não se publica nada.
- **Preços e reservas saem na moeda de reserva do próprio token** (`unit`). A conversão para dólar, quando existe, vem
  do Scan e aparece separada, em `usd`.
- **`coverage.percent`** = saldo da conta de reserva ÷ (circulante × preço do contrato). Não inclui reserva fora da rede.
- **`security`** são fatos lidos na rede. Não é auditoria nem nota de risco.
- Scan e Ident só conhecem a mainnet e os tokens do cofre: em devnet, e no caminho `issuer_pool`, os campos que vêm
  deles ficam `null`.

### Como ler os campos do registro

- **`verification`**: `verified` só quando o Ident diz que o token está verificado. `unverified` = não registrado no
  Ident ou registrado sem verificação. `unavailable` = o Ident não respondeu e não há dado anterior.
- **Qualquer pessoa pode criar um token pelo programa.** O registro lista todos os que o programa criou; a
  distinção entre um token da Kiryat e um token qualquer é o campo `verification`. Quem integrar deve filtrar por
  `verification=verified`.
- **`name` e `symbol`** vêm do Ident quando o token está registrado; senão do metadado on-chain, com o aviso de que foi
  o criador quem gravou.
- **`reserve` e `issuancePrice`** são lidos de cada cofre. O serviço não presume USDC nem 1,00.
- **`terms.sellFeeBps`**: 200 no cofre (2% fixos no contrato); 0 no caminho `issuer_pool`, onde a taxa é só na compra.
- **`authorities.mint` / `freeze`** `null` = a autoridade não existe na rede.
- **Carteiras administradoras:** quem administra o contrato e quem pode atualizar o programa aparecem mascarados:
  no máximo 6 caracteres do meio do endereço, com o começo e o fim ocultos (decisão do responsável, 2026-12-28; mesma
  regra do Kiryat Ident). O fato é sempre publicado (`contract.upgradeable`, `authorities.pool.hasAdmin`). Os endereços
  completos continuam públicos na própria rede.

## Rodar

Sem dependências. Node 20 ou mais novo.

```bash
npm test                                   # 71 testes, sem rede
node scripts/consistency-check.js          # Fase 8: compara com o Scan e o Ident (só consulta); sai com 0 se tudo bate
node scripts/external-recognition.js USDV=<mint>   # Fase 6: o que as APIs públicas de fora respondem hoje (só consulta)
npm run openapi                            # regrava docs/openapi.json (obrigatório ao mudar rotas; um teste confere)
KIRYAT_CONNECT_RPC_URLS=https://api.mainnet-beta.solana.com \
KIRYAT_CONNECT_IDENT_URL=https://ident.kiryatbit.com \
  node scripts/discover.js --csv           # uma varredura real, sem servidor e sem gravar
KIRYAT_CONNECT_RPC_URLS=https://api.mainnet-beta.solana.com npm start    # http://127.0.0.1:8792
```

PowerShell: `$env:KIRYAT_CONNECT_RPC_URLS='https://api.mainnet-beta.solana.com'; npm start`.

## Variáveis

| Variável | Para quê |
|---|---|
| `KIRYAT_CONNECT_CLUSTER` | `mainnet-beta` (padrão) ou `devnet`. O serviço recusa subir se o RPC for de outra rede |
| `KIRYAT_CONNECT_HELIUS_KEY_FILE` | arquivo com a chave da Helius. A chave vai em cabeçalho, nunca na URL |
| `KIRYAT_CONNECT_RPC_URLS` | endpoints de reserva, separados por vírgula, sem chave. Um dos dois é obrigatório |
| `KIRYAT_CONNECT_DATA_FILE` | arquivo do registro. Sem ele o registro vive só na memória |
| `KIRYAT_CONNECT_SCAN_SECONDS` | intervalo entre varreduras (padrão 300) |
| `KIRYAT_CONNECT_IDENT_URL` | endereço do Kiryat Ident. Sem ele todo token fica `unavailable` |
| `KIRYAT_CONNECT_SCAN_URL` | endereço do Kiryat Scan, usado só nos links |
| `KIRYAT_CONNECT_PROGRAM` | programa da plataforma (padrão: o da rede escolhida) |
| `KIRYAT_CONNECT_RATE_LIMIT` | pedidos por minuto por IP sem chave (padrão 60) |
| `KIRYAT_CONNECT_KEY_RATE_LIMIT` | padrão para chave sem limite próprio (600) |
| `KIRYAT_CONNECT_API_KEYS_FILE` | lista JSON de chaves de parceiro (`id`, `sha256`, `limit`) |
| `KIRYAT_CONNECT_TRUST_PROXY` | `1` atrás do Traefik: usa o último endereço de `x-forwarded-for` como IP do cliente |
| `KIRYAT_CONNECT_HISTORY_FILE` | arquivo do histórico de preço (padrão: ao lado do registro) |
| `KIRYAT_CONNECT_PUBLIC_URL` | endereço público que aparece no OpenAPI |
| `KIRYAT_CONNECT_ADMIN_PORT`, `KIRYAT_CONNECT_ADMIN_KEYS_FILE` | área administrativa; só liga com as duas |
| `KIRYAT_CONNECT_ALERTS_FILE` | eventos de alerta (padrão: ao lado do registro) |
| `KIRYAT_CONNECT_INTEGRATIONS_FILE` | situação das submissões externas, mantida à mão |
| `HOST`, `PORT` | padrão `127.0.0.1:8792` |

## Estrutura

```
src/solana/keys.js      base58, teste de curva, endereços derivados
src/solana/layouts.js   layout das contas (cofre, pool, mint, conta de tokens, metadados)
src/solana/rpc.js       cliente JSON-RPC, só leitura, com endpoints de reserva
src/registry/           descoberta, registro local, consulta ao Ident, ciclo
src/engines/            contas do contrato, leitura por token, rotas de dados
src/sources/            leitor das APIs públicas do Scan e do Ident (só GET)
src/monitor/            alertas, contadores de consultas e situação das submissões externas
src/admin/              área administrativa (servidor próprio em 127.0.0.1 e página estática)
src/api/                rotas, formato público, limite de uso e chaves, OpenAPI e página de documentação
docs/openapi.json       especificação publicada (gerada por `npm run openapi`)
```

As regras de preço e taxa vêm de `vault/math.rs` e `pool/math.rs`. Os layouts foram copiados de `backed-token-factory/programs/verum_protocol/src/vault/state.rs` e `pool/state.rs`. Se o
contrato mudar o layout, a conta deixa de ser reconhecida e é rejeitada; nenhum número errado é publicado.

## Limites conhecidos

- A descoberta depende de `getProgramAccounts`. Provedor que bloqueie essa chamada deixa o registro parado no último
  estado, marcado como antigo.
- Uma conta `Pool` antiga da devnet, de layout anterior, é rejeitada (`LAYOUT_NOT_RECOGNIZED`). Na mainnet não há nenhuma.
- Token-2022 com metadado dentro do próprio mint não tem o nome lido; só o metadado Metaplex é lido.
- `/transactions` repassa só a primeira página do Scan.
- A cotação em dólar depende do Scan; sem ele os valores saem só na moeda de reserva.
- O histórico de preço guarda um ponto por token a cada varredura (padrão 5 minutos), até 9000 pontos por token.
- `/market/overview` soma no máximo 1000 tokens.
- Com `KIRYAT_CONNECT_TRUST_PROXY=1` o serviço confia no proxy da frente; ligado sem proxy, o limite por IP pode ser burlado.
