# Kiryat Universal Token Registry (KUTR) — contrato v1

Padrão único de identificação e comunicação entre **Kiryat Bit**, **Kiryat Ident** e **Kiryat Scan**.

Não existe um banco novo: o registro é o cadastro de tokens que já vivia no Kiryat Ident. Este contrato define o
identificador, os nomes dos campos, o evento e o registro canônico que os três sistemas usam ao falar entre si.

| Arquivo | Conteúdo |
|---|---|
| `evento-token-issued.schema.json` | JSON Schema do evento `kiryat.token.issued/2` |
| `ativo.schema.json` | JSON Schema do registro `kiryat.registry.asset/1` |
| `vetores.json` | Casos de conformidade executados nas suítes dos três sistemas |

## 1. Identificador canônico

| Conceito | Valor | Exemplo |
|---|---|---|
| `network` | `solana` (mainnet) ou `solana-devnet` | `solana` |
| `chain` | família da rede | `solana` |
| `cluster` | nome do cluster Solana | `mainnet-beta`, `devnet` |
| `mintAddress` | endereço do mint, base58 de 32 bytes, sensível a maiúsculas | `DHSN…PBMK` |
| **`assetId`** | `<network>:<mintAddress>` | `solana:DHSN…PBMK` |
| **`eventId`** (criação) | `kiryat.token.issued:<network>:<mintAddress>` | — |

O mesmo mint em mainnet e em devnet são **dois ativos diferentes**. `FACTORY_CLUSTER` do backend do Bit converte assim:
`mainnet` → `solana`, `devnet` → `solana-devnet`; `testnet` não tem rede no registro.

## 2. Campos padronizados

| Campo pedido | Nome no registro | Fonte |
|---|---|---|
| Network / Cluster | `network`, `chain`, `cluster` | identificador |
| Mint Address | `mintAddress` | identificador |
| Token Program | `tokenProgram`, `tokenStandard`, `tokenStandardSource` | rede (nulo até ser lido) |
| Token Name / Symbol / Decimals | `name`, `symbol`, `decimals` | declarado e conferido com a rede |
| Metadata URI | `metadataUri` | rede |
| Creator | `creator { wallet, source }` | declarado; `onchain` quando assinou a criação |
| Supply | `supply { raw, source, slot }` | rede (`declared` até a leitura) |
| Authorities | `authorities { mint, freeze, update, poolAuthority, programUpgrade, source, slot }` | rede |
| Vault Address | `vaultAddress`, `quoteVaultAddress` | rede (estado do cofre) |
| Pool Address | `poolAddress`, `programId` | rede (PDA derivado) |
| Creation Signature | `creationSignature` | declarado |
| Confirmation Status | `status.confirmation` | rede |
| Identity Status | `status.identityRegistration`, `status.identityVerification` | Ident |
| Indexing Status | `status.indexing` | Scan |

Valores monetários e de supply são sempre **string de inteiro** em unidades mínimas.

## 3. As cinco dimensões de status

Cada uma tem **uma** fonte e nunca é deduzida de outra.

| Dimensão | Campo | Estados | Quem afirma |
|---|---|---|---|
| Token criado | `status.created` | `reported`, `not_reported` | a plataforma (Bit) |
| Transação confirmada | `status.confirmation` | `finalized`, `not_finalized`, `not_checked`, `not_reported`, `rejected` | a rede, conferida pelo Ident |
| Identidade registrada | `status.identityRegistration` | `registered` | Ident |
| Identidade verificada | `status.identityVerification` | `pending_verification`, `verified`, `suspended`, `revoked` | Ident (decisão de operador) |
| Token indexado | `status.indexing` | `not_reported` (no Ident); `indexed`, `live`, `not_found`, `unavailable`, `unsupported_network` (no Scan) | Scan |

Regras:

- **Registrar identidade não confirma nada na rede.** Um ativo pode estar `registered` com `confirmation: not_finalized`.
- **Registrada não é verificada.** Todo ativo entra como `pending_verification`; só um operador do Ident promove.
- **O Bit é plataforma, não emissor.** Quem cadastra aparece em `status.created.reportedBy`.
- Só transação **finalizada** vira evento. `confirmed` e `processed` são recusados.

## 4. Evento `kiryat.token.issued/2`

Enviado pelo Bit ao Ident: `POST /api/v1/service/tokens/issued` (scope `tokens:register`).

Obrigatórios: `schema`, `eventId` (canônico), `occurredAt`, `issuerId`, `token { network, mintAddress, name, symbol, decimals, supplyRaw }`,
`provenance { creatorWallet, creationSignature }`, `confirmation { commitment: "finalized", slot }`.
Opcionais: `provenance.programId`, `provenance.poolAddress`, `provenance.deployer`.

| Resposta | Significado | Reenviar? |
|---|---|---|
| `201` | registrado; corpo traz `asset` (registro canônico) | — |
| `200` + `idempotent: true` | mesmo evento já processado; mesmo registro | — |
| `400 INVALID_EVENT` | campos faltando ou inválidos, listados em `error.details.fields` | não, corrigir |
| `400 UNSUPPORTED_SCHEMA` | versão de evento não aceita nesta rota | não |
| `403 FORBIDDEN_ISSUER` / `INSUFFICIENT_SCOPE` | cliente sem direito | não |
| `409 ASSET_ALREADY_REGISTERED` | o ativo já está no registro por outro caminho | não |
| `422 MINT_NOT_FOUND_ONCHAIN` | o endereço não é um mint nesta rede | não |
| `422` + `registered: false` | cadastro recusado (motivo em `steps`); nada gravado | sim, depois de corrigir |
| `503 CHAIN_UNAVAILABLE` | o Ident não conseguiu ler a rede | sim |
| `503 EVENT_IN_PROGRESS` | o mesmo evento ainda está sendo processado | sim |

Idempotência: o `eventId` é derivado do ativo, então um ativo só pode ter um evento de criação. A fila do Bit tem índice
único por evento; o Ident guarda o resultado por cliente e evento.

## 5. Registro `kiryat.registry.asset/1`

- Ident: `GET /api/v1/service/registry/assets/{network}/{mint}` (scope `tokens:read`). `404 ASSET_NOT_REGISTERED` quando não há identidade.
- Scan: `GET /api/v1/registry/assets/{network}/{mint}` (público, somente leitura). Devolve `identity` (o registro lido do Ident),
  `indexing` (leitura do próprio Scan) e `asset` (o registro com a indexação preenchida, ou `null`).

## 6. Autenticação entre serviços

OAuth 2.0 Client Credentials com assertiva JWT EdDSA (`private_key_jwt`). Token de acesso de 5 minutos.

| Sistema | Cliente | Scopes | Pode |
|---|---|---|---|
| Kiryat Bit | `kiryat-bit` | `issuers:register`, `tokens:register`, `tokens:read` | cadastrar candidato a emissor, enviar evento, ler registro |
| Kiryat Scan | `kiryat-scan` | `tokens:read`, `verification:read` | só ler |

## 7. Versionamento

- O número depois da barra é a versão maior. Campo novo opcional **não** muda a versão; remover ou mudar o sentido de um campo muda.
- Quem envia é estrito (não manda campo fora do contrato); quem recebe tolera campo desconhecido.
- A rota de serviço aceita só `/2`. O evento `/1` continua existindo apenas na rota administrativa antiga do Ident.

## 8. Falha e recuperação

- **Bit:** o evento é gravado na tabela `integration_outbox` antes de qualquer envio. Falha temporária (Ident fora, rede fora,
  credencial recusada, 5xx, 429) mantém o evento `pending` com espera crescente (30 s, dobrando, até 1 h). Recusa definitiva vira
  `rejected`. Após 10 tentativas vira `dead`. `rejected` e `dead` só voltam por decisão explícita.
- **Scan:** se o Ident não responde, a identidade vem como `error` e `asset` como `null`. O Scan nunca substitui a resposta por um palpite.

## 9. Sincronização Ident → Scan (listagem do registro)

O Scan descobre os ativos registrados pela listagem do Ident (escopo `tokens:read`, somente leitura):

| Rota (Ident, `/api/v1/service`) | Devolve |
|---|---|
| `GET /registry/assets?cursor=&limit=` | `kiryat.registry.feed/1`: `{ total, items[], nextCursor }`, em ordem estável de `assetId` (limite 1–200) |
| `GET /registry/assets/:rede/:mint/identity` | um item `kiryat.registry.identity/1`; `404 ASSET_NOT_REGISTERED` |

Cada item: `{ schema, assetId, revision, asset, identity }`. `asset` é o registro `kiryat.registry.asset/1` (seção 5). `identity` é o que só o Ident sabe: `issuer { id, name, subjectType, registeredVia, verification, verifiedDomains[], identityAttestations[] }`, `website`, `logo { uri, sha256 }`, `addresses[] { role, network, address, label, verified }`, `statusReason`. Nenhuma referência do titular nem documento. `revision` (sha256) muda sempre que qualquer parte do item muda.

### Regras do consumidor (Scan)

1. **Nada é copiado sem validação.** Item fora do contrato, rede desconhecida, mint malformado ou `assetId` que não corresponde ao mint é descartado (`rejected`, com o motivo). Para os demais, o Scan lê o mint na Solana por conta própria: existência, programa do token, decimais, nome, símbolo, metadados e autoridades.
2. **Origens separadas.** O que vem da rede (`onchain`, origem `onchain`) e o que vem do Ident (`identity`, origem `kiryat-ident`) ficam em campos distintos. Nome e símbolo de exibição são os da rede; o do Ident só aparece quando a rede não tem, rotulado. Divergência nunca é corrigida em silêncio: aparece em `comparison` e rebaixa o status.
3. **Falha não apaga.** Ident fora do ar: o que já foi sincronizado permanece e a fonte fica `stale`. Rede fora do ar: o status já conferido permanece, com `onchainStale`. Ativo novo que ainda não pôde ser conferido fica `UNVERIFIED`.
4. **Arquivos externos** (JSON de metadados e logo) só são buscados em hosts que o operador do Scan listou; a imagem é aceita pelo tipo real dos bytes (PNG, JPEG, GIF, WebP; até 512 KB), confere com o sha256 declarado quando houver, e é servida pelo próprio Scan.

### Status no Scan

| Status | Quando |
|---|---|
| `VERIFIED_BY_KIRYAT` | identidade `verified` no Ident **e** mint conferido na rede pelo Scan |
| `IDENTIFIED` | identidade registrada no Ident (não verificada) **e** mint conferido na rede |
| `UNVERIFIED` | há registro, mas não foi possível confirmar: mint inexistente, conta que não é token, dados divergentes, rede que este Scan não lê, conferência ainda pendente, ou o ativo saiu da listagem |
| `SUSPENDED` | identidade `suspended` ou `revoked` no Ident |
| `INDEXED` | o Scan lê o ativo na rede e **não há identidade registrada** |

`VERIFIED_BY_KIRYAT` é verificação feita pela própria Kiryat. **Não é certificação, auditoria, endosso ou garantia de terceiros**, e o aviso acompanha toda resposta e a tela.

### Histórico

Cada mudança detectada entre sincronizações vira uma entrada `{ at, origin, field, from, to }`, com `origin` = `onchain` (nome, símbolo, decimais, endereço e conteúdo dos metadados, programa, autoridades), `kiryat-ident` (verificação, emissor, site, logo, presença na listagem) ou `kiryat-scan` (status e resultado da conferência). Falha de leitura não gera entrada.
