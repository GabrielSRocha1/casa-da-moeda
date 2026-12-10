# KUSP — Proof of Reserves (PoR)

Relatórios de comprovação de reservas das stablecoins KUSP. Código-fonte:
`backend/src/modules/kusp/por.service.ts` (classe `KuspPorService`),
assinatura em `backend/src/modules/kusp/kusp-signer.ts`, tabela
`kusp_por_reports` em `backend/src/db/kusp-schema.ts`, rotas públicas em
`backend/src/modules/kusp/kusp-public.routes.ts`.

Princípio do protocolo: dado declarado ≠ atestado ≠ auditado. Dados declarados
jamais são exibidos como auditados; sem comprovação suficiente, o nível
permanece DECLARED.

## Níveis de verificação

Enum `kusp_verification_level` (`DECLARED` | `ATTESTED` | `AUDITED`),
default `DECLARED`. Requisitos impostos em `KuspPorService.generate()`:

| Nível | Significado | Requisitos no código |
| --- | --- | --- |
| `DECLARED` | Números autodeclarados pela Kiryat, sem atestação. | Nenhum campo extra. |
| `ATTESTED` | Um responsável identificado atesta os números. | `attestor` obrigatório — senão erro `ATTESTOR_REQUIRED`. Não é auditoria independente. |
| `AUDITED` | Auditoria independente. | `attestor` E `auditor` obrigatórios (`AUDITOR_REQUIRED`) E ao menos um documento comprobatório em `documents` (`DOCUMENTS_REQUIRED`). |

Auditoria independente real (auditor externo contratado emitindo parecer):
**Bloqueado por dependência externa** — o código apenas exige e armazena
`auditor` + `documents`; não há integração com firma de auditoria.

## Congelamento (snapshot imutável)

Cada relatório CONGELA os dados que o embasaram:

- `reserve_snapshot_id` → snapshot de reservas mais recente (`kusp_reserve_snapshots`,
  via `reserve.latestSnapshot`);
- `supply_snapshot_id` → último snapshot de supply CONSOLIDADO
  (`kusp_supply_snapshots` com `deployment_id is null`). Sem consolidado,
  a geração falha com `NO_SUPPLY_SNAPSHOT` ("sincronize o supply antes").

Os números são copiados para colunas próprias do relatório
(`circulating_supply`, `redemption_obligations_base`, `eligible_reserves_base`,
`immediate_liquidity_base`, `investments_base` = resgatáveis + a vencer,
`in_transit_base`, `currency`, `coverage_bps`): mesmo que novos snapshots sejam
gerados depois, o relatório não muda. Não há rota de UPDATE além de `publish`
(que só vira `published = true`). A geração é registrada no `kusp_audit_log`
(ação `por.generate`), que é append-only com hash encadeado.

## Assinatura Ed25519 (canonical JSON)

Quando `KUSP_ORACLE_SECRET_KEY` está configurada, o relatório é assinado
(`KuspSigner`, stack `@noble/curves` + `bs58`):

1. Monta-se o payload com `canonicalJson(...)` — JSON com chaves ordenadas
   recursivamente, garantindo bytes idênticos na verificação. Campos do payload:
   `assetCode`, `reportedAt` (ISO), `circulatingSupply`,
   `redemptionObligationsBase`, `eligibleReservesBase`,
   `immediateLiquidityBase`, `investmentsBase`, `inTransitBase`, `currency`,
   `coverageBps`, `verificationLevel`, `attestor`, `auditor`.
2. `payloadHash = sha256(payload)` em hex.
3. `signature = ed25519.sign(bytes(payloadHash), seed)` em hex;
   `signerPubkey` = chave pública em base58.

Esquema publicado em `GET /api/kusp/public/status`:
`"signatureScheme": "ed25519(sha256(canonical_json))"`.

Sem chave configurada, `payload_hash` ainda é gravado (`KuspSigner.hash`),
mas `signature`/`signer_pubkey` ficam `null` — nunca se fabrica assinatura.

### Verificação pública independente

Qualquer integrador pode verificar, sem confiar no backend:

1. `GET /api/kusp/public/status` → `oracleSignerPubkey` (base58).
2. `GET /api/kusp/public/assets/:code/reserves` → números + `payloadHash`,
   `signature`, `signerPubkey`.
3. Reconstruir o canonical JSON com os campos acima, conferir
   `sha256 == payloadHash` e validar `ed25519.verify(signature, payloadHash, pubkey)`
   (equivalente a `KuspSigner.verify(payloadHash, signatureHex, signerPubkeyBase58)`).

## Rotas administrativas (`/api/kusp`, Bearer + papel)

| Rota | Papel | Descrição |
| --- | --- | --- |
| `POST /api/kusp/por/generate` | FINANCE_ADMIN ou RESERVE_MANAGER | Gera relatório: `{ asset, verificationLevel?, attestor?, auditor?, documents?, publish? }`. |
| `POST /api/kusp/por/:id/publish` | FINANCE_ADMIN ou RESERVE_MANAGER | Publica (torna visível nas rotas públicas). |
| `GET /api/kusp/por/:asset` | qualquer papel KUSP | Lista relatórios (publicados ou não, até 100). |

### Exemplo — gerar relatório ATTESTED

```
POST /api/kusp/por/generate
Authorization: Bearer <token>
{ "asset": "KUSD-001", "verificationLevel": "ATTESTED", "attestor": "Fulano de Tal — Diretor Financeiro", "publish": true }
```

```json
{
  "data": {
    "id": "5d2a...",
    "assetId": "a91b...",
    "circulatingSupply": "92000000000000",
    "redemptionObligationsBase": "9200000000",
    "eligibleReservesBase": "9400000000",
    "immediateLiquidityBase": "2100000000",
    "investmentsBase": "7300000000",
    "inTransitBase": "0",
    "currency": "BRL",
    "coverageBps": 10217,
    "verificationLevel": "ATTESTED",
    "attestor": "Fulano de Tal — Diretor Financeiro",
    "auditor": null,
    "payloadHash": "9f3c...64 hex...",
    "signature": "a1b2...128 hex...",
    "signerPubkey": "7Gk...base58...",
    "published": true,
    "reportedAt": "2026-12-09T12:00:00.000Z"
  }
}
```

Valores monetários (`*_base`) são strings inteiras em unidades-base da moeda
(centavos para BRL — escala 2). Erro segue o envelope
`{ "error": { "code": "ATTESTOR_REQUIRED", "message": "Relatório atestado/auditado exige o responsável pela atestação (attestor)." } }`.

## Transparência pública (`/api/kusp/public`)

Somente leitura, sem autenticação (rate limit global). Apenas relatórios
PUBLICADOS aparecem (`latestPublished` / `list(asset, onlyPublished=true)`).

| Rota | Conteúdo |
| --- | --- |
| `GET /api/kusp/public/assets` | Índice de ativos ACTIVE com redes oficiais. |
| `GET /api/kusp/public/assets/:code` | Ficha completa (preço de referência, supply, resumo do último PoR publicado). |
| `GET /api/kusp/public/assets/:code/reserves` | Último PoR publicado, com assinatura e `notice` honesto por nível. |
| `GET /api/kusp/public/assets/:code/por-history` | Histórico de relatórios publicados. |
| `GET /api/kusp/public/status` | Pubkey do assinador + esquema de assinatura. |

Sem relatório publicado, `/reserves` responde `reserves: null` com o aviso:
"A ausência de relatório não significa cobertura — significa que não há
comprovação publicada." Os `notice` por nível são explícitos: AUDITED =
"Relatório com auditoria independente."; ATTESTED = "... não é auditoria
independente."; DECLARED = "Dados DECLARADOS pela Kiryat Bit, sem atestação ou
auditoria independente."

## Página transparencia.html

A página pública `frontend/transparencia.html` consome `/api/kusp/public`:
sem querystring lista os ativos ativos; com `?ativo=<assetCode>` mostra a ficha
completa (preço de referência com disclaimer, redes oficiais, supply verificado
vs declarado, cobertura com selo do nível de verificação, históricos e a chave
pública do assinador para verificação independente). O painel administrativo é
`frontend/kusp.html` (módulo Proof of Reserves: gerar/publicar relatórios).
