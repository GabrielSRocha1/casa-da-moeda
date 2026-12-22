# Verificação ao vivo — Kiryat Scan

Data: **2026-12-22**. Comando: `KIRYAT_NETWORKS_FILE=config/networks.public.json npm run smoke` (saída 0).
O script sobe o mesmo app da produção e consulta **nós reais da mainnet** pelas rotas públicas; alvos em
`config/smoke-targets.json` (endereços e tokens públicos conhecidos).

> **Escopo em operação: somente Solana** (decisão do responsável em 2026-12-22). A tabela abaixo registra a validação das 14 redes feita antes dessa decisão (`config/networks.multichain.json`); com a configuração atual, `npm run smoke` roda só Solana (ok) e as outras redes respondem 404.

## Resultado por rede

Essenciais = identidade da rede, bloco mais recente, bloco por número, transação do bloco e endereço.

| Rede | Essenciais | Identidade | Observações da execução |
|---|---|---|---|
| Solana | ok | conferida (hash de gênese) | transferências por endereço e por token ok; token com nome/símbolo (Token-2022 ou Metaplex) |
| Ethereum | ok | conferida (chainId) | token USDT lido da cadeia; histórico por endereço `unsupported` (exige indexador) |
| BNB Smart Chain | ok | conferida | transferências por endereço: `error` — o nó público exige filtro de contrato |
| Polygon PoS | ok | conferida | idem Ethereum |
| Arbitrum One | ok | conferida | — |
| Base | ok | conferida | transferências por endereço: `error` no nó público |
| OP Mainnet | ok | conferida | — |
| Avalanche C-Chain | ok | conferida | janela de logs limitada a 100 blocos pelo nó |
| Bitcoin (Esplora) | ok | conferida (hash de gênese) | histórico e transferências ok |
| TRON (TronGrid) | ok | **não conferível** (sem identidade esperada) | sem chave, ~2 req/s |
| XRP Ledger | ok | conferida | — |
| TON (toncenter v3) | ok* | **não conferível** | *o bloco não lista transações (limite do adaptador); sem chave, <1 req/s |
| Aptos | ok* | conferida | *o bloco não lista transações; tokens da conta exigem o Indexer |
| Stellar (Horizon) | ok* | conferida | *o bloco (ledger) não lista transações |

Tokens do projeto na Solana conferidos pela rota de token: **BDC** (`AeAQdg…`), **VRC** (`42NcQ9…`) e
**ESCT** (`Ctauy5…`) — nome, símbolo, decimais e supply lidos da cadeia.

Também verificado: a função serverless compilada (`api/index.mjs` sobre `dist/`) atendendo por HTTP local
(interface, `/docs`, OpenAPI, cabeçalhos de segurança/CSP, 405 em POST, 404 em rede desconhecida) e a
interface renderizada em Chrome headless contra esses dados reais (início e página de token).

**Não verificado:** deploy real na Vercel; Sui, Polkadot e Cardano (sem nó público utilizável — seguem
marcados `fixture`); módulo de mercado (`KIRYAT_MARKET`) ao vivo; carga; backend Bitcoin Core.

## Defeitos que só apareceram em rede real (corrigidos, com teste de regressão em `tests/live-regressions.test.ts`)

1. **Solana: transações v1.** A mainnet já produz transações versão 1; com `maxSupportedTransactionVersion: 0`
   o nó recusava o bloco/transação inteiro (erro -32015). Agora pede versão 1 (adaptador e indexador).
2. **Solana: nome e símbolo de SPL clássico.** Só a extensão Token-2022 era lida; tokens clássicos (BDC, VRC,
   ESCT, USDC) apareciam sem nome. Agora lê a conta Metaplex do mint (PDA calculado sem dependências).
3. **Página de token sem transferências.** A consulta só por token era recusada antes de chegar ao adaptador.
   EVM lê os eventos do contrato (janela que encolhe quando o nó recusa); Solana usa as assinaturas do mint;
   onde o adaptador não oferece, a seção vem `unsupported` com o motivo — não mais `error`.
4. **Lista de tokens da carteira (EVM/Aptos/TRON sem indexador)** aparecia como `error`; agora `unsupported`
   com o que habilita.
5. **429 sem `Retry-After`** (nós públicos): não havia nova tentativa. Agora recua 1,2 s e 2,4 s antes de desistir.
6. **Windows:** `fsync` em descritor somente-leitura no índice local (EPERM) e caminhos `/C:/…` em testes.

## Selo de verificação dos adaptadores
`live` (validado em nó real nesta data): EVM (7 redes), Bitcoin/Esplora, Solana, TRON, XRP Ledger, TON, Aptos,
Stellar. `fixture` (só respostas simuladas): Sui, Cardano, Polkadot, Bitcoin Core. A interface mostra "Nó real"
ou "Somente simulação" conforme esse selo. "live" significa que as rotas acima responderam corretamente contra
um nó real nesta data — não é auditoria nem garantia de cobertura de todos os casos.

## Limites que continuam valendo
- Sem diretório de tokens, verificação de código-fonte de contratos nem preços: tokens só são achados por
  endereço e não há valores em dólar (as seções dizem isso).
- Sem lista de detentores (exige indexador completo). Histórico por endereço em EVM exige provedor tipo Etherscan.
- Limite de taxa e cache em memória por instância (em serverless, cada instância conta separado).
- Nomes e símbolos são autodeclarados pelo token; o Scan não afirma que um token é legítimo ou lastreado.
- Sem auditoria ou teste de intrusão independentes.
