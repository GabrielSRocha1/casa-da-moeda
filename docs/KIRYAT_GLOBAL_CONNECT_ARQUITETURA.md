# Kiryat Global Connect — Fase 2: arquitetura (2026-12-28)

> Continuação de [KIRYAT_GLOBAL_CONNECT_AUDITORIA.md](KIRYAT_GLOBAL_CONNECT_AUDITORIA.md). Esta fase é desenho:
> **nenhum código foi escrito e nada foi publicado.** A Fase 3 só começa com autorização do responsável.

## 1. Decisões do responsável (2026-12-28)

| # | Assunto | Decisão |
|---|---|---|
| 1 | Preço de referência de US$ 1,00 | Publicar, rotulado como declarado pelo emissor, **sempre ao lado** do resgate líquido e da cobertura |
| 2 | Forma do módulo | Camada fina de leitura sobre o que já existe |
| 3 | Hospedagem | VPS, em `api.kiryatbit.com` |
| 4 | Ligar por configuração o índice do Scan e o registro automático no Ident | Permitido |
| 5 | Emissões cobertas | Os dois caminhos: cofre (`vault`) e emissor + pool (`issuer` + `pool`) |
| 6 | Texto sobre lastro | Moeda de reserva e preço lidos de cada cofre, por token |

## 2. Fato novo apurado nesta fase

Contagem das contas do `verum_protocol` por tipo, lida na rede em 2026-12-28 (`getProgramAccounts` com filtro pelo
discriminador, RPC público):

| Conta | Caminho | mainnet (`DDR4r…`) | devnet (`2E4Dw…`) |
|---|---|---|---|
| `Pool` | cofre | 2 (USDV e TRC) | 8 |
| `PoolState` | emissor + pool | **0** | 1 |
| `GlobalConfig` / `Config` | configuração do emissor + pool | **0** (não inicializado) | 1 |

Consequências:

- Na mainnet o segundo caminho não tem nenhum token e nem foi configurado. O suporte a ele (decisão 5) será
  construído e testado **só contra a devnet**; em produção fica sem dados até existir emissão por lá.
- Essa mesma consulta enumera todos os tokens criados pelo programa. É a base da detecção automática (seção 6): a
  lista de tokens sai da rede, sem depender de cadastro.

## 3. Princípios

1. **Só leitura.** Nenhuma rota assina transação, movimenta fundos ou altera Scan, Ident, backend ou contrato.
2. **Nenhuma chave privada no serviço.** O único segredo é a chave do provedor de RPC, em arquivo próprio.
3. **Não recalcular o que já existe.** Cada dado vem da fonte que já o calcula; o Global Connect padroniza, junta e
   diz de onde veio. Exceções, por não haver fonte: enumeração de tokens na rede, leitura do segundo caminho de
   emissão e o histórico que o próprio serviço grava.
4. **Fonte fora do ar não vira número.** Campo vira `null` com motivo; dado velho é marcado como velho.
5. **Sem dependências novas.** Mesmo padrão do Scan e do Ident: Node, biblioteca padrão, testes com `node --test`.
6. **Processo e usuário próprios**, sem acesso ao ambiente do backend (onde fica a chave de tesouraria).

## 4. Componentes

```
corretoras, agregadores, carteiras
            │  https://api.kiryatbit.com/v1
            ▼
   Traefik (VPS) ──► kiryat-connect  127.0.0.1:8792   (novo; só leitura)
                          │
        ┌─────────────────┼──────────────────────┐
        ▼                 ▼                      ▼
   Kiryat Scan       Kiryat Ident          Solana RPC
   (dados da rede,   (identidade,          (enumerar tokens;
   preço, pools,     valor declarado,      ler o caminho
   índice)           reservas assinadas)   emissor + pool)
```

| Item | Definição |
|---|---|
| Código | pasta nova `kiryat-connect/` na raiz (módulo independente; não importa código do backend) |
| Execução | serviço systemd `kiryat-connect`, usuário `kiryat`, porta `127.0.0.1:8792`, no padrão de `deploy/vps/kiryat-scan.service` |
| Domínio | `api.kiryatbit.com` → Traefik → 8792, no padrão de `deploy/vps/traefik-kiryat-scan.yml`. **Exige registro DNS criado pelo responsável** |
| Dados locais | `/var/lib/kiryat-connect`: registro de tokens, histórico de leituras, log de auditoria. Arquivos próprios; nenhum banco existente é tocado |
| Configuração | `/etc/kiryat/connect.env` (só nomes no repositório); chave do RPC em `/var/lib/kiryat-connect/` (lição do erro de permissão de 2026-12-28) |

Correspondência com os submódulos do prompt:

| Submódulo | Como fica |
|---|---|
| A. Token Registry | **novo**: enumeração na rede + cruzamento com Ident e Scan |
| B. Identity Publisher | repassa Ident (`/identity`) e Scan (`/tokens/{mint}/identity`) |
| C. Price Reference Engine | repassa Ident (`/price`) e Scan (`/price`); monta o bloco da seção 5.2 |
| D. Supply & Circulation | repassa Scan (`/supply`) |
| E. Reserve Verification | repassa Scan (`/reserves`, leitura na rede) e Ident (`/reserves`, relatório assinado) |
| F. Liquidity Data | repassa Ident (`/liquidity`, cofre) e Scan (`/pools`, AMM), sem somar os dois |
| G. Market Activity Indexer | repassa o índice do Scan (a ligar por configuração) |
| H. Security & Authority | repassa Scan (`/intelligence`); **novo**: rota `contracts` reunindo os endereços |
| I. Public API Gateway | **novo**: o próprio serviço (rotas, limite de uso, cache, CORS) |
| J. Exchange Integration Manager | **novo**, Fase 6: matriz e estado das submissões (dados declarados, guardados localmente) |
| K. API Documentation Center | **novo**: OpenAPI 3 e página de documentação servidos pelo serviço |
| L. Monitoring & Audit Logs | **novo**, Fase 7: saúde das fontes, alertas e painel |

## 5. Contratos de resposta

### 5.1 Envelope comum

```json
{
  "data": { },
  "token": { "network": "solana", "cluster": "mainnet-beta", "mint": "…", "symbol": "…", "emissionPath": "vault" },
  "meta": {
    "generatedAt": "2026-12-28T00:00:00.000Z",
    "verification": "verified | unverified | unavailable",
    "sources": [ { "id": "kiryat-scan", "route": "/api/v1/tokens/{mint}/supply", "asOf": "…", "slot": "…", "state": "ok | stale | unavailable" } ],
    "stale": false,
    "unavailable": [ { "field": "volume24hUsd", "reason": "TOKEN_NOT_INDEXED" } ]
  }
}
```

Valores monetários e quantidades sempre em texto decimal (regra 18 do `CLAUDE.md`). Cada campo carrega a origem:
`onchain` (lido na rede), `computed` (calculado a partir de dados da rede) ou `declared` (informado pelo emissor).

### 5.2 Preço (decisões 1 e 6)

Os números abaixo saem **sempre juntos**; nenhum é publicado sozinho.

| Campo | Origem | Fonte |
|---|---|---|
| `issuerReferencePrice` (`type: issuer_reference_price`) | declarado | valor nominal registrado no Ident |
| `netRedemptionValue` | declarado, com a taxa lida do contrato | valor de resgate do Ident; taxa de venda do cofre |
| `vaultPrice` | lido na rede | preço que o cofre pratica (Scan / Ident) |
| `reserveAsset`, `reserveMint` | lido na rede | moeda de reserva daquele cofre |
| `coverage` | calculado | reserva ÷ circulante (Scan) |
| `marketPrice` | observado | preço de mercado do Scan; `null` sem pool conferido |
| `backingRatioDeclared` | declarado | só aparece se o emissor tiver declarado no Ident |

Sem valor nominal declarado no Ident, `issuerReferencePrice` é `null`: o serviço não assume 1,00 por padrão.

### 5.3 Caminho de emissão

Todo token traz `emissionPath`: `vault` ou `issuer_pool`. As diferenças que a API precisa mostrar:

| | `vault` | `issuer_pool` |
|---|---|---|
| Conta de estado | `["mf_pool", mint]` | `["lp_pool", mint, reserva]` |
| Padrão do token | SPL clássico | Token-2022 |
| Moeda de reserva | livre na criação | lista permitida na configuração |
| Taxa | 2% fixos, compra e venda, paga na hora | taxa de compra definida por pool (até 5%), acumulada em conta própria; **venda sem taxa e sem pausa** (apurado na Fase 4 em `pool/math.rs` e `pool/instructions/swaps.rs`) |
| Quem lê hoje | Scan, Ident, backend, `kiryat_price` | **ninguém**: leitor novo no Global Connect |

O leitor do segundo caminho será escrito a partir de `pool/state.rs`, validando dono, discriminador e endereço
derivado de cada conta, como já faz `backend/src/modules/globaldata/core.ts` para o cofre.

## 6. Registro automático de tokens

1. A cada ciclo (padrão proposto: 5 min), enumerar na rede as contas `Pool` e `PoolState` do programa.
2. Token novo entra no registro local com `emissionPath`, cofre, moeda de reserva e slot em que foi visto.
3. Cruzar com o Ident (identidade, verificação) e com o Scan (dados de mercado). O token aparece na API **desde a
   detecção**, com `verification: unverified` enquanto o Ident não o tiver verificado.
4. Token nunca é removido do registro; se a conta sumir, fica marcado como indisponível.

Configurações a ligar (decisão 4), fora do código do Global Connect:

- **Kiryat Bit → Ident:** `IDENT_ENABLED` e as variáveis de cliente no painel da Vercel, com novo deploy. Registra o
  token no Ident ao ser criado.
- **Índice do Scan:** `KIRYAT_INDEX_TOKENS` em `/etc/kiryat/scan.env`. **Limite conhecido:** é uma lista manual de
  mints. Um token novo entra sozinho no Global Connect, mas só terá volume e transações quando o mint for
  acrescentado a essa lista. Tornar isso automático exigiria mudança de código no Scan, que não está autorizada.

## 7. Endpoints e fontes

| Endpoint (`/v1`) | Fonte | Tipo |
|---|---|---|
| `GET /tokens`, `GET /registry` (JSON e CSV) | registro local + Ident + Scan | novo (agregação) |
| `GET /tokens/{mint}` | resumo das rotas abaixo | agregação |
| `GET /tokens/{mint}/identity` | Ident, Scan | repasse |
| `GET /tokens/{mint}/price` | Ident, Scan | repasse + bloco 5.2 |
| `GET /tokens/{mint}/price/history` | histórico local | novo |
| `GET /market/prices` (lote) | cache das leituras de preço | novo |
| `GET /tokens/{mint}/supply`, `/circulation` | Scan | repasse |
| `GET /tokens/{mint}/reserves` | Scan | repasse |
| `GET /tokens/{mint}/proof-of-reserves` | Ident | repasse |
| `GET /tokens/{mint}/liquidity`, `/pools` | Ident, Scan | repasse |
| `GET /tokens/{mint}/volume`, `/transactions`, `/market-activity` | índice do Scan | repasse; `null` enquanto o índice estiver desligado |
| `GET /tokens/{mint}/security`, `/authorities` | Scan | repasse |
| `GET /tokens/{mint}/contracts` | registro local | novo |
| `GET /market/overview` | registro + cache | novo |
| `GET /system/status` | saúde do serviço e de cada fonte | novo |
| `GET /openapi.json`, `GET /docs` | o próprio serviço | novo |

**Histórico de preço começa na data em que o serviço entrar no ar**; não há série anterior para importar.

## 8. Comportamento e segurança

- **Cache:** por rota, com validade curta (proposta: 15 s para preço e supply, 60 s para identidade). Vencido o
  prazo e com a fonte fora, a resposta sai com `stale: true` e a idade do dado; depois de um limite, vira indisponível.
- **Limite de uso:** por IP para acesso anônimo; maior para chave de parceiro. Chaves guardadas só como SHA-256, no
  formato que o Scan já usa (`KIRYAT_API_KEYS_FILE`).
- **Entrada:** mint validado como endereço antes de qualquer chamada; nenhuma URL é montada com texto do cliente
  além do mint e de parâmetros de paginação com limite.
- **CORS:** leitura liberada (`GET`); sem credenciais.
- **HTTPS:** obrigatório, encerrado no Traefik; o serviço escuta só em `127.0.0.1`.
- **Área administrativa (Fase 7):** rotas separadas, com chave própria, só leitura do estado e registro das
  submissões externas. Não há rota administrativa que altere dado de token.
- **Auditoria:** uma linha por chamada administrativa e por mudança de estado do registro, em arquivo só de acréscimo.
- **Alertas (Fase 7):** divergência entre reserva e circulante, fonte fora do ar, dado vencido, supply diferente
  entre Scan e leitura direta, token novo detectado.

## 9. O que é configuração, o que é código novo

| Item | Tipo | Quem |
|---|---|---|
| Registro DNS `api.kiryatbit.com` | configuração | responsável |
| Serviço systemd, Traefik, `connect.env` | arquivos em `deploy/vps/` + comandos na VPS | preparados no repositório; executados pelo responsável |
| `KIRYAT_INDEX_TOKENS` no Scan | configuração na VPS | responsável |
| `IDENT_ENABLED` no backend | painel da Vercel + deploy autorizado | responsável |
| `kiryat-connect/` (serviço, leitores, OpenAPI, testes) | código novo | Fases 3 a 7 |
| Scan, Ident, backend, contratos | **sem alteração de código** | — |

## 10. Fases seguintes

| Fase | Entrega | Como será verificada |
|---|---|---|
| 3. Token Registry | enumeração, registro local, `GET /tokens`, `/registry`, `/contracts` | testes com contas simuladas; execução real contra mainnet (2 tokens) e devnet (9) |
| 4. Data Engines | repasses de preço, supply, reservas, liquidez, segurança; leitor do segundo caminho | comparação campo a campo com Scan e Ident; segundo caminho só na devnet |
| 5. Public API | envelope, OpenAPI, documentação, limite de uso, chaves, cache | teste de cada rota, de limite e de fonte fora do ar |
| 6. Exchange Integration | matriz por plataforma, a partir da documentação oficial de cada uma | fontes citadas; nada declarado como integrado sem confirmação externa |
| 7. Dashboard | painel administrativo e alertas | teste dos alertas com falha provocada |
| 8. Testes e produção | publicação na VPS e conferência por HTTP | lista de aceite da seção 16 do prompt |

## 11. Riscos e limites

1. **Uma só máquina.** Scan, Ident e Global Connect na mesma VPS: se ela cair, cai tudo.
2. **Sem pool negociável, sem preço de mercado.** Agregadores que só indexam pares negociados não terão o que mostrar,
   com ou sem esta API. A Fase 6 vai dizer isso plataforma por plataforma.
3. **Segundo caminho de emissão sem uso na mainnet.** Não há como conferir esse leitor com dado real de produção.
4. **Índice do Scan depende de lista manual** (seção 6).
5. **O valor de US$ 1,00 é declarado.** A API o mostra como tal; quem integrar pode ignorar o rótulo. O texto da
   documentação pública precisa repetir a distinção.
6. **Dependência das fontes.** Scan ou Ident fora do ar deixam a API parcial. Ela continua respondendo, com os campos
   daquela fonte indisponíveis.
7. **Chamadas internas pela URL pública ou pela porta local** ficam para medir na Fase 5: Scan e Ident exigem TLS e
   podem recusar a chamada direta pela porta local.

## 12. O que foi verificado nesta fase

| Como | O quê |
|---|---|
| Conferido na rede | contagem de contas por tipo na mainnet e na devnet (seção 2) |
| Leitura de código | `pool/state.rs`, `issuer/state.rs` (segundo caminho); `deploy/vps/` (padrão de serviço e Traefik); `package.json` do Scan e do Ident (sem dependências) |
| **Não verificado** | formato exato de cada resposta do Scan e do Ident que será repassada (fica para a Fase 4, campo a campo); comportamento das chamadas pela porta local; IP e DNS da VPS |
