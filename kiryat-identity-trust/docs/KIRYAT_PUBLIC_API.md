# API pública v1

Base `/api/v1`. OpenAPI 3.1 em `/api/v1/openapi.json` (gerado da mesma tabela de rotas — não diverge). Chaves públicas de assinatura em `/.well-known/kiryat-keys.json`.

## Endpoints públicos (GET salvo indicação)
`/tokens` · `/tokens/verified` · `POST /tokens/check` · `/tokens/{network}/{address}` · `…/identity` · `…/price` · `…/liquidity` · `…/reserves` · `…/history` · `…/manifest` · `/issuers/{issuerId}` · `/manifests/keys` · `/manifests/{id}` · `POST /manifests/verify` · `/lists/token-list/{network}` · `/platforms` · `/networks` · `/health`.

## Comportamento
- **Paginação**: `page`, `limit` (padrão 50, máx. 100); `meta: {page, limit, total, totalPages}`. Filtro `q`.
- **Cache**: `ETag`, `If-None-Match → 304`, `X-Cache: HIT|MISS`, `Cache-Control: public, max-age`; invalidado a cada escrita.
- **Rate limit**: 120 req/min por IP; chaves de parceiro (`X-Partner-Key`) com limite próprio; admin em balde separado. `429` + `Retry-After`.
- **Erros**: `{error:{code,message,details}}`. Ex.: `TOKEN_NOT_FOUND`, `ADDRESS_NETWORK_MISMATCH`, `INVALID_CHECKSUM`, `UNKNOWN_NETWORK`, `NETWORK_ADAPTER_PENDING`.
- **Segurança**: CORS `*` só em GET público, `nosniff`, corpo JSON ≤ 256 KB, `415` para content-type incorreto.
- Reservas sem relatório publicado respondem `no_published_report` e a mensagem "NÃO estão confirmadas"; sem fonte de preço, `marketPrice: null`.

## Administração (`/api/v1/admin/*`)
`POST /admin/session` (chave de API + TOTP → `kses_…`), depois `Authorization: Bearer`. Sessão: 8 h de inatividade, 8 h máx. (ajustável por `KIRYAT_SESSION_IDLE_MINUTES` / `KIRYAT_SESSION_MAX_HOURS`), presa ao IP. Ações críticas (revogar, suspender, publicar manifesto/reservas, selo, usuários) exigem **OTP novo** em `X-Kiryat-OTP`. Papéis: viewer, operator, publisher, admin. Toda ação é auditada (cadeia de hashes).

## Painel
`GET /admin` — HTML único autocontido (CSP por hash; sem CDN de layout; fontes do Google como melhoria progressiva). A chave de API fica só em memória; o token de sessão fica no `sessionStorage` da aba (continua ao recarregar, some ao fechar a aba).

## Mapeamento para o Explorer
Rotas do Explorer podem delegar para `/api/v1/tokens/{rede}/{endereço}/…` ou montar este serviço sob `basePath`. Integração real: **pendente**.

## Carteiras do emissor nas rotas públicas (2026-12-28)

Por decisão do responsável, o endereço das carteiras cadastradas de um emissor sai **mascarado** em toda resposta pública:
no máximo 6 caracteres do meio, com o começo e o fim ocultos (exemplo: `***8W8UVz***`). Vale para qualquer campo em que o
endereço apareça (`issuer.wallets`, `issuerAddress`, histórico de autoridades, verificação de contrato).

- O endereço completo continua no armazenamento, no painel administrativo e nas rotas de serviço autenticadas.
- Manifestos novos são assinados já com o valor mascarado. Manifestos publicados antes desta data não são alterados na
  saída (mudar o conteúdo invalidaria a assinatura): para tirar o endereço completo deles, publique um manifesto novo.
- A máscara vale só para esta API. O endereço continua público na própria rede.
