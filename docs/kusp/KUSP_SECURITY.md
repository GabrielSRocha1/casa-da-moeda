# KUSP — Modelo de Segurança

Fontes: `backend/src/modules/kusp/` (rbac.ts, treasury.service.ts, kusp-signer.ts, audit.service.ts, kusp-admin.routes.ts), `backend/src/config/env.ts`, `backend/src/app.ts`, `backend/src/middlewares/security.ts`.

## RBAC — 9 papéis

Definidos em `rbac.ts` (`KUSP_ROLES`), persistidos em `kusp_user_roles`:

1. `SUPERADMIN` — passa em qualquer rota; único que concede/revoga papéis.
2. `FINANCE_ADMIN` — escrita em todos os grupos (registry, treasury, reserve, investments, redemptions, alerts/exceptions).
3. `TREASURY_MANAGER` — contas bancárias, movimentações e aprovações.
4. `RESERVE_MANAGER` — política de reservas, snapshots, oráculo, PoR, supply.
5. `INVESTMENT_MANAGER` — aplicações financeiras.
6. `REDEMPTION_OPERATOR` — fluxo de resgates.
7. `AUDITOR` — leitura ampla (READ_ALL), sem escrita.
8. `ANALYST` — leitura ampla (READ_ALL), sem escrita.
9. `ISSUER_CLIENT` — autentica no KUSP; só passa em rotas `read` (nenhuma rota de escrita o lista).

### Matriz de permissão por grupo de rotas

| Grupo | SUPER | FIN_ADMIN | TREASURY | RESERVE | INVEST | REDEMPTION | AUDITOR/ANALYST/ISSUER |
|---|---|---|---|---|---|---|---|
| Leitura (GETs, dashboard, audit) | RW | R | R | R | R | R | R |
| `/roles/grant`, `/roles/revoke` | W | — | — | — | — | — | — |
| Registry (issuers, assets, chains, rpc, deployments) | W | W | — | — | — | — | — |
| Treasury (contas, movements, approvals) | W | W | W | — | — | — | — |
| Oracle, Reserve policy/compute, PoR, supply sync | W | W | — | W | — | — | — |
| Investments | W | W | — | — | W | — | — |
| Redemptions | W | W | — | — | — | W | — |
| `/alerts/:id/ack` | W | W | W | W | W | W | W (qualquer papel) |
| `/alerts/:id/resolve`, `/exceptions/:id/resolve` | W | W | — | — | — | — | — |

Papel ausente → `403 KUSP_FORBIDDEN`. Token Bearer inválido/ausente → 401 (via `AuthService.userFromToken`).

### Superadmin por ambiente

`KUSP_SUPERADMIN_EMAILS` (CSV). Se vazio, **fallback para `ADMIN_EMAILS`** (confirmado em `index.ts`: `env.KUSP_SUPERADMIN_EMAILS.length ? ... : env.ADMIN_EMAILS`). E-mails listados são superadmins mesmo sem linha em `kusp_user_roles` — bootstrap do primeiro acesso. Comparação case-insensitive, com trim.

## Segregação de funções (SELF_APPROVAL)

Em `treasury.service.ts` (`approve`): quem criou a proposta (`requestedBy`) **não pode** aprová-la — a tentativa falha com `403 SELF_APPROVAL` ("quem propôs não pode aprovar a própria operação"). Aprovar duas vezes falha com `409 ALREADY_APPROVED`. Toda concessão/aprovação é auditada.

## Maker-checker (KUSP_APPROVAL_THRESHOLD_BASE)

Default: `100000000` (unidades-base escala 2 = R$ 1.000.000,00). Fluxo em `createMovement`/`confirmMovement`:

1. Movimentação `OUT` com `amountBase >= threshold` cria automaticamente uma proposta em `kusp_approvals` (`kind: treasury.movement.confirm`, `requiredApprovals: 1`) e responde com `meta.approvalRequired: true`.
2. `POST /treasury/movements/:id/confirm` falha com `403 APPROVAL_REQUIRED` enquanto a proposta não estiver `APPROVED` por **pessoa diferente** do proponente.
3. Threshold `0` desliga o maker-checker (não recomendado em produção).

Outras defesas no mesmo fluxo: conta precisa estar `VERIFIED` (`ACCOUNT_NOT_VERIFIED`), moeda da conta deve bater (`CURRENCY_MISMATCH`), confirmação exige comprovante (`PROOF_REQUIRED`), updates condicionais contra corrida (`MOVEMENT_RACE`, `APPROVAL_RACE`).

## Assinatura Ed25519 (KuspSigner)

`kusp-signer.ts`, mesma stack do oráculo de lastro existente (`@noble/curves`, sem dependência nova).

- Chave: `KUSP_ORACLE_SECRET_KEY` = seed Ed25519 de 32 bytes (hex de 64 chars ou base58). **Sem chave, nada quebra**: publicações de preço e PoR saem como NÃO assinadas (nível "declarado") — nunca se fabrica assinatura.
- Payload: `canonicalJson(objeto)` — JSON com chaves ordenadas recursivamente, garantindo bytes idênticos entre assinatura e verificação.
- Assinatura: `signature = ed25519.sign(sha256(payload_canônico))`, hex; `payloadHash` = sha256 hex; `signerPubkey` = base58.

### Verificação independente (integradores)

1. `GET /api/kusp/public/status` → `oracleSignerPubkey` (esquema `ed25519(sha256(canonical_json))`).
2. `GET /api/kusp/public/assets/:code/price` (ou `/reserves`) → `payloadHash`, `signature`, `signerPubkey`.
3. Reconstrua o JSON canônico, confira `sha256 == payloadHash` e verifique `ed25519.verify(signature, payloadHash_bytes, pubkey)` — equivalente a `KuspSigner.verify(payloadHash, signatureHex, signerPubkeyBase58)`.

## Audit log com hash encadeado

`audit.service.ts` — tabela `kusp_audit_log`, **append-only** (não existe rota de UPDATE/DELETE):

- Cada linha guarda `chainHash = sha256(chainHash_anterior + canonicalJson(payload_da_linha))`; a primeira usa a âncora `KUSP_GENESIS`.
- O payload do hash cobre `actor, action, entity, entityId, before, after, result` em JSON canônico (o jsonb do Postgres reordena chaves; a serialização canônica garante hash estável na releitura).
- Qualquer alteração ou remoção silenciosa de uma linha quebra todas as seguintes.
- Verificação: `GET /api/kusp/audit/verify-chain` reconstrói a cadeia inteira e responde `{ ok, checked, brokenAt? }` com o id da primeira linha quebrada.
- Toda operação sensível (grants, movimentações, aprovações, publicações, resgates) grava evento de auditoria.

## Rate limits e middlewares herdados

O KUSP é montado dentro do app existente (`app.ts`) e herda, na ordem: `requestLogger`, `securityHeaders` (helmet-like), `corsPolicy`, `express.json({ limit: '20kb' })` e `globalRateLimit`.

| Limite | Janela | Máx. | Aplica-se a |
|---|---|---|---|
| Global | 15 min | 600 req | todas as rotas, incl. `/api/kusp/public` |
| Escrita (`guards.write`) | 1 min | 20 req | todo POST/PATCH/PUT do `/api/kusp` |

Resposta ao estourar: `429 { error: { code: 'RATE_LIMITED', ... } }`. Desligável apenas por `RATE_LIMIT_ENABLED=false` (dev/test).

## Validação de entrada

- Todo body/query das rotas admin passa por schema **zod** (`parse()` em `kusp-admin.routes.ts`); falha → `400 INVALID_INPUT` com os campos ofensores.
- Valores monetários só aceitam string de dígitos (`^\d+$`) e são convertidos a `BigInt` — sem float em dinheiro.
- UUIDs de path params são validados (`z.string().uuid()`).
- Body JSON limitado a 20 kB pelo middleware global.

## Flags de ambiente relevantes

| Variável | Default | Papel |
|---|---|---|
| `KUSP_ENABLED` | `true` | desliga o módulo inteiro sem afetar o resto do app |
| `KUSP_ORACLE_SECRET_KEY` | — | seed Ed25519 do assinador (opcional; sem ela, publica "declarado") |
| `KUSP_SUPERADMIN_EMAILS` | vazio → `ADMIN_EMAILS` | bootstrap do RBAC |
| `KUSP_PRICE_MAX_AGE_MINUTES` | `1440` | preço mais velho que isso é exposto como `STALE` |
| `KUSP_APPROVAL_THRESHOLD_BASE` | `100000000` | limiar do maker-checker (unidades-base) |
| `KUSP_REDEMPTION_MAX_PER_REQUEST_BASE` | `0` | limite por solicitação de resgate (0 = sem limite) |
| `KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE` | `0` | limite por titular/dia (0 = sem limite) |

## O que NUNCA se faz

- **Chaves privadas no frontend**: `KUSP_ORACLE_SECRET_KEY` vive só no ambiente do backend; o público recebe apenas a pubkey base58 e assinaturas.
- **Dados fictícios/placeholder em produção**: sem comprovação, os endpoints públicos devolvem campos nulos com `notice` explícito ("a ausência de relatório não significa cobertura"); supply só é `verified` quando `source === 'onchain'`; publicações sem chave saem como não assinadas — nunca se inventa assinatura, cobertura ou nível de verificação.
- **Auto-resolução silenciosa de divergências de reconciliação**: exceções ficam em `/exceptions` até um `FINANCE_ADMIN` registrar `resolution` (mín. 5 chars) explicitamente; alertas exigem ack/resolve nominal; tudo entra no audit log encadeado.
- **Auto-aprovação**: bloqueada por código (`SELF_APPROVAL`), não por convenção.
- **Edição do histórico de auditoria**: tabela append-only; qualquer adulteração é detectável por `verify-chain`.

## Dependências externas

Atestação/auditoria independente de PoR, provedores bancários de conciliação e KYB automatizado de emissores: **Bloqueado por dependência externa**. O código exige os campos (attestor, auditor, documents, proofRef) mas a verificação da contraparte é processo humano/externo.
