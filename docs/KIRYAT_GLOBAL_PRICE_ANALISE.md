# Kiryat Global Price & Supply — análise inicial e bloqueio

Análise feita em 22/12/2026, antes de qualquer implementação, como manda o prompt mestre ("analise antes de modificar"; "se faltar algo no contrato, pare, registre o bloqueio e proponha a migração").

- **Situação: BLOQUEADO antes de implementar.** O contrato de cofre que está em produção não tem resgate de 1 token por 1 dólar.
- **Nada foi implementado.** Nenhum contrato foi alterado, nada foi publicado.
- Faltam dois anexos citados no prompt (seção 5).

## 1. O que existe hoje

O programa `verum_protocol` (mainnet `DDR4rGVy…nwqn`, devnet `2E4Dw57M…5VRG`) tem dois modelos de pool no mesmo código:

| | Módulo `vault` (cofre) | Módulo `pool` (pool de lastro) |
|---|---|---|
| Conta | `Pool`, PDA `["mf_pool", mint]` | `PoolState`, PDA `["lp_pool", mint, reserva]` |
| Supply | 100% pré-cunhado e travado no cofre; autoridade de cunhagem queimada | supply fixo travado em `locked_token_vault` |
| Saída de tokens | só com entrada de dólares (`buy`) | só com entrada de dólares (`buy_tokens`) |
| Taxa | **2% na compra e 2% na venda**, imutável | só na compra, retida em conta separada do lastro |
| Venda / resgate | `sell`: paga o preço **menos 2%** | `sell_tokens`: paga `lastro ÷ circulante`, **sem taxa** |
| Lastros aceitos | um `quote_mint` por cofre | lista permitida (USDC, USDT…) na configuração global |
| **Em uso na mainnet** | **sim: 2 cofres** | **não: 0 pools, configuração global não criada** |
| Em uso na devnet | 8 cofres | 1 pool, configuração criada |

Contagem lida da rede em 22/12/2026 (`getProgramAccounts` por tipo de conta).

Os tokens BDC, VRC e ESCT **não têm cofre**: são tokens comuns negociados em pools da Raydium. Para eles o Kiryat Global Price não teria lastro on-chain a publicar.

## 2. O que dá para calcular sem tocar no contrato

Tudo a partir de contas on-chain, sem ninguém digitar valor:

| Campo pedido | De onde sai |
|---|---|
| `totalSupply` | `supply` do mint |
| `lockedInPool` | saldo da conta de tokens do cofre |
| `availableForSale` | o mesmo saldo, se a conta não estiver congelada e o cofre não estiver pausado |
| `circulating` | `totalSupply − lockedInPool` (é a conta que o próprio contrato faz) |
| `reserveUsd` | saldo da conta de dólares do cofre, se o mint for USDC ou USDT oficial |
| `coveragePercent` | `reserveUsd ÷ circulating`, arredondando para baixo |
| `slot`, `updatedAt` | do relógio da rede no momento da atualização |

No cofre atual a cobertura se mantém em 100% por construção enquanto o preço for o inicial: na compra, o que fica no cofre é exatamente o valor dos tokens entregues; na venda, sai do cofre exatamente o valor bruto dos tokens devolvidos.

## 3. O bloqueio

**A regra de 1 dólar não pode ser cumprida com os cofres que estão na mainnet.**

A regra pede: `redemptionValueUsd = 1.00` somente com cobertura ≥ 100% **e resgate de 1 token = 1 USDC/USDT testado**.

No módulo `vault`, a única saída de dólares é `sell`, e ela desconta 2%:

- quem devolve 1 token com preço de 1 USDC recebe **0,98 USDC**; os outros 0,02 vão para as carteiras de taxa;
- a taxa é constante de código, sem instrução para alterá-la;
- não existe instrução de resgate sem taxa.

Publicar 1,00 seria informar um valor que o detentor não consegue receber. Pela própria regra do prompt, o status desses tokens teria de ser outro que não `COVERED`, e nenhum valor seria publicado.

Dois agravantes do mesmo módulo:

- o preço inicial é livre, escolhido na criação: um cofre pode ter preço inicial diferente de 1 dólar;
- quando o estoque esgota, o preço passa a ser `reserva ÷ circulante` e deixa de ser fixo.

## 4. Proposta de migração

| Opção | O que é | Altera o contrato? | Avaliação |
|---|---|---|---|
| **A. Usar o módulo `pool` para os tokens de 1 dólar** | Emitir os tokens com lastro pelo módulo que já existe no código: venda sem taxa a `lastro ÷ circulante`, lastros USDC/USDT por lista permitida | **Não**, se o binário da mainnet já contiver o módulo (a conferir) | **Recomendada.** Exige criar a configuração global na mainnet (transação da autoridade) e testar o resgate 1:1 na devnet primeiro |
| B. Publicar o que os cofres atuais realmente entregam | Kiryat Global Price cobre os cofres existentes, com supply, travado, reserva e cobertura, mas **sem** valor de resgate de 1,00 (status próprio, ex.: `UNVERIFIED`) | Não | Viável já; não atende à regra de 1 dólar para TRC e USDV |
| C. Acrescentar resgate sem taxa ao módulo `vault` | Nova instrução no contrato do cofre | **Sim** | Contraria "não altere o contrato do pool" e a promessa de taxa imutável; só com decisão expressa |

Na opção A, os tokens que já existem em cofres (`vault`) **não migram sozinhos**: não há como mover a reserva de um cofre, porque ele só paga contra a entrega de tokens. Os detentores teriam de vender no cofre antigo e comprar no pool novo.

As opções A e B se combinam: B para os cofres existentes, A para os tokens novos de 1 dólar.

## 5. O que falta receber

- **`kiryat-supply.js`**: citado como anexo; não está no repositório nem na pasta de downloads.
- **"Regras Permanentes de Desenvolvimento Kiryat" e o "processo A–H"**: não encontrei nenhum documento com esses nomes. Segui as regras do `CLAUDE.md` do projeto.
- O "código do contrato" usado foi o do repositório (`backed-token-factory/programs/verum_protocol`).

## 6. Outros pontos que precisam de decisão

1. **Autoridade multisig.** O prompt exige que só o multisig da Kiryat registre mints e cofres. Hoje a administração dos cofres é uma carteira única. O programa novo pode nascer com um multisig como autoridade, mas é preciso dizer qual (endereço, signatários, quórum).
2. **Dólar por unidade.** `reserveUsd` contaria cada USDC ou USDT como 1 dólar, sem oráculo, como o prompt pede. Se a stablecoin perder a paridade, o número não reflete isso. É uma limitação a declarar.
3. **Atualização.** Sem alterar o contrato do pool, ele não avisa o programa de preço. A atualização teria de ser uma instrução aberta que lê as contas e recalcula, chamada pelo serviço atualizador depois de cada operação, com idade máxima para virar `STALE`.
4. **Sobreposição com o que já existe.** O Kiryat Scan já lê o cofre na rede e já tem `/api/v1/tokens`. O motor de preço atual do Scan usa Jupiter, Raydium e DexScreener para converter em dólar, o que a regra de soberania proíbe para esta fonte: o Kiryat Global Price teria de ficar separado desses provedores.
5. **Ambiente.** O programa Anchor só compila no WSL com a toolchain 4.4.2. Publicar na devnet exige SOL de teste, e na mainnet exige SOL real e autorização.
6. **Saldo bancário (Pluggy).** Fica fora da cobertura on-chain, como pedido; já existe um trabalho anterior de atestação bancária no módulo `pool`, a reavaliar.

## 7. Não verificado

- Se o binário publicado na mainnet contém o módulo `pool` igual ao do repositório.
- Quem é a autoridade atual de cada cofre da mainnet e se alguma é multisig.
- Se as contas de tokens dos cofres podem ser congeladas (autoridade de congelamento dos mints).
- O resgate 1:1 do módulo `pool` em execução real: nesta análise só li o código.
