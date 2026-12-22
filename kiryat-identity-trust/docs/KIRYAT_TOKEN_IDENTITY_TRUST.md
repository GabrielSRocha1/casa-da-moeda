# Kiryat Token Identity & Trust

Infraestrutura de identificação e transparência dos tokens emitidos pela Kiryat Casa da Moeda. Serviço autônomo, modular, sem dependências npm (Node ≥ 20, ESM).

## Princípio central
Um token é identificado por **(rede, endereço do contrato/mint)** — nunca por nome ou símbolo. Tudo que o sistema afirma publicamente é derivado de verificações registradas; nada é presumido.

## Módulos (código em `src/`)
| # | Módulo | Arquivo |
|---|---|---|
| 1 | Registro de emissores | `issuers.js` |
| 2 | Registro universal + anti-falsificação | `tokens.js`, `lookalike.js`, `core/networks.js` |
| 3 | Metadados e armazenamento redundante | `metadata.js`, `storage.js` |
| 4 | Identidade criptográfica (manifestos Ed25519) | `manifest.js` |
| 5 | Price Intelligence | `price.js` |
| 6 | Prova de Reservas e Passivos | `reserves.js` |
| 7 | Liquidez e resgate | `liquidity.js` |
| 8 | Publicação/descoberta internacional | `listings.js` |
| 9 | API pública versionada + OpenAPI | `api/` |
| 10 | Painel administrativo + auditoria | `admin/panel.html`, `auth.js`, `core/audit.js` |
| 11 | Integrações com produtos Kiryat | `integrations/products.js` |
| 12 | Testes e documentação | `test/`, `docs/` |

## Estados
- **Emissor**: `unverified` → `technically_verified` (domínio + carteira) · `suspended` · `revoked`.
- **Token**: `pending_verification` → `verified` · `suspended` · `revoked`. O estado efetivo é o pior entre token e emissor.
- **Promoção a `verified`** exige: emissor tecnicamente verificado, rede autorizada para o emissor, contrato conferido on-chain contra o registro e nenhum alerta de semelhança aberto.

## O que "verificado" significa (e não significa)
Verificação **técnica**: o emissor demonstrou controle do domínio (DNS TXT `_kiryat.<dominio>` ou `/.well-known/kiryat-issuer.json`) e da carteira (assinatura Ed25519 de desafio, em Solana; EVM por evidência manual registrada como `manual_evidence`). **Não é certificação jurídica** da empresa (`legalCertification: not_assessed`), não é auditoria e não é recomendação de investimento. Essa ressalva é devolvida em toda resposta de identidade.

## Anti-falsificação
`checkCandidate` e o cadastro comparam nome, símbolo e logo com todos os registros: dobra de homóglifos (i/l/1/|/!, rn→m, vv→w, cirílico/grego), Levenshtein e hash do logo. Semelhança com token de outro emissor abre `reviewFlag` que bloqueia a promoção até resolução humana. Veredictos: `official_verified`, `registered_unverified`, `suspended`, `revoked`, `suspected_impersonation`, `unknown_no_match` (**não significa seguro**).

## Selos
`identity_verified`, `metadata_published`, `reserves_attested`, `independent_audit` são **derivados** do estado atual. `backing_seal` só por concessão administrativa (OTP novo), revalidada contra relatório publicado, atual, com cobertura disponível ≥ 100%; cai automaticamente se as condições deixarem de valer. Auditoria independente só aparece com evidência completa do auditor.

## Integração com o Explorer existente
O código do Kiryat Explorer não estava disponível neste ambiente; por isso **não foi integrado nem duplicado**. O serviço expõe `options.basePath` e a API pública para ser montado atrás do Explorer, ou consumido por ele via `/api/v1/tokens/{network}/{address}[/identity|price|liquidity|reserves|history]`. Pendência explícita: ligar o Explorer a esses endpoints.

## Operação
`npm test` · `npm start` · `node scripts/gen-signing-key.js <arquivo.pem>` · `node scripts/bootstrap-admin.js` · `node scripts/export-openapi.js`. Variáveis: ver `KIRYAT_SECURITY_REPORT.md`.
