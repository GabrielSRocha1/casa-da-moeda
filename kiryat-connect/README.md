# Kiryat Global Connect

API pública, **só de leitura**, dos dados oficiais dos tokens emitidos pela Kiryat Bit, para corretoras, agregadores e
carteiras. Desenho: [docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md](../docs/KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md).

> Estado em 2026-12-28: **Fase 3 (registro de tokens) implementada e testada localmente. Não publicado.**
> Preço, supply, reservas, liquidez, volume e segurança são da Fase 4.

## O que o serviço faz hoje

- Enumera na rede as contas de cofre do programa `verum_protocol` (os dois caminhos de emissão) e confere cada uma:
  dono, layout, mint e endereço derivado. Conta que não passa é rejeitada e nunca aparece na API.
- Guarda o registro em arquivo local. Token novo entra sozinho na varredura seguinte; token nunca é apagado.
- Pergunta ao Kiryat Ident (API pública) se o token está registrado e verificado.
- Serve o registro em JSON, CSV e lista de mints.

## O que o serviço não faz

Não assina transação, não guarda chave privada nem seed, não escreve em contrato, no Scan, no Ident ou no backend.
O cliente de rede recusa qualquer método que não seja de leitura. O único segredo é a chave do provedor de RPC.

## Rotas (`/v1`)

| Rota | Conteúdo |
|---|---|
| `GET /tokens` | lista paginada. Filtros: `verification` (`verified`, `unverified`, `unavailable`), `emissionPath` (`vault`, `issuer_pool`), `limit` (1 a 200), `cursor` |
| `GET /tokens/{mint}` | um token |
| `GET /tokens/{mint}/contracts` | programa, cofre, contas de tokens e de reserva, autoridades |
| `GET /registry` | registro completo em JSON |
| `GET /registry.csv` | o mesmo em CSV |
| `GET /registry/mints.txt` | um mint por linha |
| `GET /system/status` | estado do registro, da última varredura e do RPC |
| `GET /health` | o processo está no ar |

Toda resposta JSON traz `meta` com o horário, a origem do dado, o slot da leitura e `stale: true` quando a última
varredura passou da validade. Só `GET`, `HEAD` e `OPTIONS` são aceitos.

### Como ler os campos

- **`verification`**: `verified` só quando o Ident diz que o token está verificado. `unverified` = não registrado no
  Ident ou registrado sem verificação. `unavailable` = o Ident não respondeu e não há dado anterior.
- **Qualquer pessoa pode criar um token pelo programa.** O registro lista todos os que o programa criou; a
  distinção entre um token da Kiryat e um token qualquer é o campo `verification`. Quem integrar deve filtrar por
  `verification=verified`.
- **`name` e `symbol`** vêm do Ident quando o token está registrado; senão do metadado on-chain, com o aviso de que foi
  o criador quem gravou.
- **`reserve` e `issuancePrice`** são lidos de cada cofre. O serviço não presume USDC nem 1,00.
- **`terms.sellFeeBps`** é `null` no caminho `issuer_pool`: a regra de venda desse caminho ainda não foi apurada.
- **`authorities.mint` / `freeze`** `null` = a autoridade não existe na rede.

## Rodar

Sem dependências. Node 20 ou mais novo.

```bash
npm test                                   # 19 testes, sem rede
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
src/api/                rotas e formato público
```

Os layouts foram copiados de `backed-token-factory/programs/verum_protocol/src/vault/state.rs` e `pool/state.rs`. Se o
contrato mudar o layout, a conta deixa de ser reconhecida e é rejeitada; nenhum número errado é publicado.

## Limites conhecidos

- A descoberta depende de `getProgramAccounts`. Provedor que bloqueie essa chamada deixa o registro parado no último
  estado, marcado como antigo.
- Uma conta `Pool` antiga da devnet, de layout anterior, é rejeitada (`LAYOUT_NOT_RECOGNIZED`). Na mainnet não há nenhuma.
- Token-2022 com metadado dentro do próprio mint não tem o nome lido; só o metadado Metaplex é lido.
- Limite de uso por IP, chaves de parceiro e OpenAPI são da Fase 5. Não expor na internet antes disso.
