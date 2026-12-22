# Kiryat Scan — indexação da Solana

Este documento descreve o que o Scan indexa, como garante que nada se perde ou duplica, e a avaliação da
infraestrutura (Fase 08, 2026-12-22). Tudo aqui é **somente leitura**: nenhuma transação é enviada.

## 1. O que já existia

| Recurso | Onde | Situação |
|---|---|---|
| Motor de blocos (ingestão por slot, `confirmed` → `finalized`) | `src/indexer/engine.ts` | existente, testado |
| Reorganização (fork): desfaz só o não finalizado; bloco finalizado divergente **bloqueia** | `engine.ts` | existente |
| Slots pulados, blocos tardios, recuperação após queda, reprocessamento, reconciliação por bloco | `engine.ts` | existente |
| Vários endpoints RPC com saúde, atraso, failover e quórum | `src/indexer/rpc-manager.ts` | existente |
| Armazenamento durável (journal atômico com checksum + snapshot) | `src/indexer/store.ts` | existente |
| Transações, transferências (SOL, SPL transfer/mint/burn), eventos Anchor, tokens vistos, histórico por conta | `src/indexer/solana.ts` | existente |
| Quem executa o motor | — | **não existia**: o Scan só lia um índice pronto em `<KIRYAT_DATA_DIR>/index` |

Não existiam: saldos por conta de token, holders, criação de mint, histórico de supply, pools, liquidez,
negociações, reconciliação de saldos com a rede e um jeito barato de indexar **um token**.

## 2. O que a Fase 08 acrescentou

1. **Derivação de atividade de token** (`token-derive.ts`), aplicada às mesmas transações, nos dois caminhos:
   saldo antes/depois de cada conta de token, abertura e fechamento de conta, criação de mint, troca de
   autoridade, trocas, depósitos e retiradas de liquidez.
2. **Índice por token** (`follow.ts`, classe `TokenFollower`): em vez de ler todos os blocos da rede, descobre as
   transações pelas assinaturas do mint e de **cada conta de token** do mint e lê cada uma em `finalized`.
3. **Reconciliação com a rede** (`TokenFollower.reconcile`): supply, saldo de cada conta e continuidade do histórico.
4. **Consultas e API** (`token-query.ts`, rotas `/api/v1/index/tokens…`).
5. **Catálogo de programas** (`programs.ts`): dá nome aos programas que o índice viu serem chamados.

O motor de blocos continua igual; a gravação por altura foi extraída para `records.ts` e é usada pelos dois.

### Cobertura dos 12 itens

| # | Item | Como |
|---|---|---|
| 1 | Transações | todas as que tocaram o mint ou suas contas, **inclusive as que falharam** (`success=false`, sem movimento) |
| 2 | Transferências | `spl-transfer`, com dono de origem e destino |
| 3 | Token Accounts | saldo antes/depois por transação, abertura e fechamento |
| 4 | Holders | soma por dono das contas com saldo |
| 5 | Criação de tokens | `initializeMint`/`initializeMint2` (transação, casas decimais, autoridades) + trocas de autoridade |
| 6 | Queimas | `spl-burn` |
| 7 | Alterações de supply | cada emissão/queima com o supply acumulado; conferido com `getTokenSupply` |
| 8 | Smart contracts | programas chamados por transação + nome/tipo quando está no catálogo |
| 9 | Pools AMM | par de cofres de um mesmo dono que negocia o token; `venue` só para AMM do catálogo |
| 10 | Depósitos e retiradas de liquidez | os dois cofres sobem/descem juntos (com AMM conhecido ou token de participação emitido/queimado) |
| 11 | Histórico de negociação | trocas com lado (compra/venda), preço e contraparte |
| 12 | Saldos e reservas | último saldo indexado de cada conta/cofre, conferido com a rede |

**Trocas e pools são inferidos pela variação de saldo**, não pela decodificação de cada AMM: um dono que não
assinou a transação recebeu um token e pagou outro, numa transação que chama um programa. Isso também captura a
compra pelo cofre da própria plataforma. O que foge do caso inequívoco (exatamente dois cofres, tokens
diferentes) **não é registrado** — por exemplo, uma rota que passa por dois pools com a mesma autoridade.

## 3. Garantias

| Regra | Como é cumprida |
|---|---|
| Enviada ≠ confirmada | o índice por token só lê `finalized`. Transação não finalizada não existe para ele. O motor de blocos distingue `confirmed` de `finalized` e desfaz o `confirmed` num fork |
| Sem duplicados | chaves determinísticas (`slot:assinatura:instrução`); cada slot é **regravado por inteiro** |
| Idempotente | rodar de novo o mesmo ciclo, slot ou histórico não altera nada (testado byte a byte) |
| Não perder eventos após interrupção | a lista do que falta processar é gravada **na mesma gravação atômica** que avança o ponto de leitura; a varredura de histórico é retomável página a página |
| Nada parcial | se uma transação listada ainda não é servida pelo nó, o slot inteiro fica pendente |
| Ordem dentro do slot | posição real no bloco (`transactionIndex`; se o nó não informa, lista de assinaturas do bloco) |
| Não confiar só em webhooks | não há webhook como fonte de dado; um aviso externo só adianta o próximo ciclo (`nudge`) |
| Reconciliação com a blockchain | ver seção 4 |
| Forks e não finalizados | índice por token: não se aplica (só `finalized`). Motor de blocos: detecção por hash do pai, rollback do não finalizado, bloqueio se um bloco finalizado divergir |

Por que seguir cada conta de token: uma transferência simples (`transfer`, sem `Checked`) **não inclui o mint**
nas contas da transação, então não aparece nas assinaturas do mint. Ela aparece nas assinaturas das contas de
origem e destino. Toda conta nova é descoberta nos saldos das transações já lidas.

## 4. Reconciliação

`reconcile(mint)` lê da rede, em `finalized`, o supply (`getTokenSupply`) e todas as contas de token do mint
(`getProgramAccounts`; se o nó não oferece, confere as contas conhecidas com `getMultipleAccounts`) e compara com
o que o índice diz **para o mesmo slot**:

- `mismatches`: saldo do índice ≠ saldo da rede;
- `missingInIndex`: conta que existe na rede e o índice não conhecia (passa a ser seguida);
- `gaps`: o saldo "antes" de um movimento não é o saldo "depois" do anterior — falta uma transação no meio
  (o histórico da conta é varrido de novo);
- `supply`: emissões − queimas do índice × supply da rede.

Resultado: `consistent`, `mismatch` ou `incomplete` (o índice ainda não alcançou o slot da leitura). O índice
**nunca é "corrigido" copiando o valor da rede**: a diferença fica registrada e o histórico é relido.

## 5. Avaliação da infraestrutura

| Opção | Avaliação | Decisão |
|---|---|---|
| **RPC** | Só JSON-RPC padrão da Solana (`getSignaturesForAddress`, `getTransaction`, `getBlock`, `getTokenSupply`, `getProgramAccounts`, `getMultipleAccounts`). Funciona com Helius ou qualquer provedor trocando o endpoint. No ambiente local não há chave de provedor contratado: a demonstração usou o RPC público (2 chamadas/s) | implementado |
| **Backfill histórico** | Por endereço, retomável, do mais novo ao mais antigo. Depende de o nó guardar o histórico completo; a reconciliação denuncia histórico incompleto | implementado |
| **Reconciliação on-chain** | Seção 4 | implementado |
| **Controle de slots** | Ponto de leitura por endereço + slot finalizado observado a cada ciclo; motor de blocos com cursor e cursor finalizado | implementado |
| **Forks / não finalizados** | Seção 3 | implementado |
| **WebSockets** (`logsSubscribe`) | Reduz a latência de ~30 s para ~1 s, mas a conexão cai e perde mensagens sem avisar: serve só como gatilho. O ponto de entrada (`nudge`) existe; **o cliente WebSocket não foi escrito** | avaliado, não implementado |
| **Webhooks** (Helius) | Mesmo papel do WebSocket, com entrega "ao menos uma vez" e sem garantia de ordem. Exige uma rota que **recebe** dados, e o Scan hoje só responde a leituras (GET). Recomendo, se for adotado, receber no backend do Bit e repassar apenas o aviso | avaliado, não implementado |
| **Enhanced Transactions** (Helius) | Entrega a transação já interpretada (tipo, trocas). É proprietário, cobra por chamada e classifica segundo regras do provedor. Útil como **segunda opinião** para conferir a inferência de trocas; não como fonte | avaliado, não implementado |

Custo, para comparação: seguir a rede inteira pelo motor de blocos são ~216 mil `getBlock` por dia. Seguir um
token custa 1 chamada por conta seguida por ciclo, mais 1 por transação nova.

## 6. Limites conhecidos

- Pensado para os tokens da plataforma. Um token de altíssimo volume cresce sem limite no armazenamento atual
  (arquivo + memória); para isso, implemente `IndexStore` sobre PostgreSQL.
- `maxAccountsPerMint` (padrão 500): acima disso o histórico por conta fica **parcial** (sinalizado), e os saldos
  das contas não seguidas vêm da última leitura direta da rede.
- Só instruções de token em formato interpretado pelo RPC (`jsonParsed`). Taxas retidas do Token-2022 não entram
  no saldo, e por isso a soma das contas pode ser menor que o supply nesses tokens.
- Em trocas e liquidez, o "negociador" é quem pagou a taxa da transação; se um intermediário pagou por outra pessoa, é ele que aparece.
- Nome de AMM vem de um catálogo fixo conferido em 2026-12-22 (conta executável na mainnet); é informativo.
- O laço contínuo roda no servidor residente (`scripts/serve-scan.ts`). Em serverless não há laço: os mints
  aparecem como `unchecked`.
- Devnet: o seguidor aceita qualquer rede Solana, mas o servidor do Scan só o liga à rede `solana` (mainnet).
