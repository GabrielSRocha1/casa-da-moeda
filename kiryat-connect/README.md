# Kiryat Global Connect

API pública, **só de leitura**, dos dados oficiais dos tokens emitidos pela Kiryat Bit, para corretoras, agregadores e
carteiras. Desenho: [docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md](../docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md).

> Estado em 2026-12-28: **Fases 3 (registro de tokens) e 4 (motores de dados) implementadas e testadas localmente.
> Não publicado.** Limite de uso, chaves de parceiro, OpenAPI, histórico de preço e rotas em lote são da Fase 5.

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
| `GET /registry` | registro completo em JSON |
| `GET /registry.csv` | o mesmo em CSV |
| `GET /registry/mints.txt` | um mint por linha |
| `GET /system/status` | estado do registro, da última varredura e do RPC |
| `GET /health` | o processo está no ar |

Toda resposta JSON traz `meta` com o horário, a origem do dado, o slot da leitura e `stale: true` quando a última
varredura passou da validade. Só `GET`, `HEAD` e `OPTIONS` são aceitos.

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
- **Carteiras administradoras:** o endereço de quem administra o contrato e de quem pode atualizar o programa não é
  publicado por esta API (decisão do responsável, 2026-12-28). A API publica o fato: `contract.upgradeable`,
  `authorities.pool.hasAdmin`. Esses endereços continuam públicos na própria rede.

## Rodar

Sem dependências. Node 20 ou mais novo.

```bash
npm test                                   # 38 testes, sem rede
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
| `HOST`, `PORT` | padrão `127.0.0.1:8792` |

## Estrutura

```
src/solana/keys.js      base58, teste de curva, endereços derivados
src/solana/layouts.js   layout das contas (cofre, pool, mint, conta de tokens, metadados)
src/solana/rpc.js       cliente JSON-RPC, só leitura, com endpoints de reserva
src/registry/           descoberta, registro local, consulta ao Ident, ciclo
src/engines/            contas do contrato, leitura por token, rotas de dados
src/sources/            leitor das APIs públicas do Scan e do Ident (só GET)
src/api/                rotas e formato público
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
- Limite de uso por IP, chaves de parceiro e OpenAPI são da Fase 5. Não expor na internet antes disso.
