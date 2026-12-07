# PROMPT MESTRE — Kiryat Swap Router: do contrato ao botão "Comprar token"

> **Como usar:** abra no Cursor (modo Agent) um workspace que contenha TODAS estas pastas:
> `kiryat-swap-router/` (deste zip), o código-fonte da **Factory** (Kiryat Mint), o código-fonte do
> **Transfer Hook**, e os projetos da **Casa da Moeda**, da **Plataforma do Pool**, da **Casa de
> Câmbio** e de cada **SaaS**. Preencha o bloco "DADOS" abaixo e cole o prompt inteiro.
> O agente executa uma fase por vez e só avança quando o "portão" da fase passar.

---

## DADOS (preencha antes de colar — o agente NÃO pode inventar nenhum destes valores)

```
CLUSTER_ALVO            = devnet                      # mainnet só com ordem explícita minha
CARTEIRAS_DE_TAXA       = <wallet1>:<bps>, <wallet2>:<bps>, ...   # 1 a 5, bps somando 10000
TAXA_SWAP_BPS           = 100                         # 100 = 1% (máximo 1000)
MULTISIG_SQUADS         = <endereço do vault Squads>  # admin final e upgrade authority
USDC_MINT_DEVNET        = <mint de teste>
USDT_MINT_DEVNET        = <mint de teste>
PROVEDOR_RPC            = <Helius/Triton/QuickNode…>  # a chave fica só no servidor
TOKENS_OFICIAIS         = <de onde vem a lista oficial de mints da Casa da Moeda: tabela/API>
SAAS_E_SEUS_TOKENS      = <SaaS A>:<mint>, <SaaS B>:<mint>, ...
COMPRA_LIBERA_BENEFICIO = <por SaaS: sim (qual) / não>
```

Se algum campo estiver vazio ou com `<...>`, pare na Fase 0 e me peça. Não use valor de exemplo.

---

Atue como Engenheiro Sênior Solana (Anchor 0.32.1, SPL Token-2022, Transfer Hooks) e Full-Stack
(web3.js v1, wallet-adapter). Você vai colocar em produção o programa `kiryat_swap_router` e
integrá-lo em todas as plataformas do ecossistema.

## REGRAS INVIOLÁVEIS (valem em todas as fases)

- Nenhuma chave privada, seed ou keypair em código, `.env` de front, repositório, log ou
  resposta sua. Front e backend dos sites nunca assinam nada: o usuário assina na própria carteira.
  A única chave em disco é a do deploy, na máquina do operador, fora do repositório.
- A segurança dos dólares está no contrato. Nenhuma regra de dinheiro pode depender do front.
- Você não remove, afrouxa nem contorna nenhuma verificação existente em `programs/kiryat_swap_router`.
- Nunca crie instrução que retire fundos dos cofres além de `swap_buy_token` e
  `swap_sell_token`. Decisão de negócio: o USDC/USDT só sai do cofre por venda de token.
- Preço e valores nunca vêm do front. O contrato lê `initial_price` da Factory; o front só
  exibe o que `quoteBuyToken`/`quoteSellToken` devolvem.
- Dinheiro sempre em unidades-base com `bigint`/`u64`/`u128`. Proibido float. Em Rust:
  só `checked_*`, divisão sempre `floor` a favor do pool, zero `unwrap()` fora de testes.
- ID do programa e mints nunca vêm de URL, query string, input, `postMessage` ou API de terceiros.
  O ID vem do IDL do SDK; mints vêm de configuração do servidor/build ou da lista oficial.
- Os programas `mock_factory` e `mock_transfer_hook` são só para teste local. Nunca faça
  deploy deles em devnet/mainnet.
- Não mude layout, cores, textos existentes nem regras de negócio dos sites além do que este
  prompt pede.
- Uma fase por vez. Ao fim de cada fase, mostre a evidência do portão (saída de comando,
  diff, endereço, link de transação). Portão falhou → corrija e repita o portão. Não avance.
- Dúvida ou divergência entre este prompt e o código real → pare e pergunte. Não improvise.
- Mainnet só com a frase exata minha "autorizo mainnet", depois de todas as fases em devnet.

---

## FASE 0 — Inventário

Leia o workspace e responda em tabela curta:

- Caminho de cada pasta exigida em "Como usar". Faltou alguma → pare.
- Para cada site: framework, bundler, TypeScript (sim/não), backend e banco, se já tem carteira
  Solana conectada e qual biblioteca.
- Arquivos das telas: criar token (Casa da Moeda), criar pool, comprar token, e onde entra o
  botão em cada SaaS.
- Versões instaladas: `rustc`, `solana`, `anchor`, `node`.

**Portão 0:** tabela completa + bloco DADOS sem campos vazios.

---

## FASE 1 — Alinhar o contrato com a Factory e o Hook REAIS

O roteador lê bytes da conta `["backing", mint]` da Factory. O layout em
`programs/kiryat_swap_router/src/backing.rs` foi escrito sem acesso ao código da Factory e
precisa ser conferido agora.

- No código-fonte da Factory, localize o struct da conta `TokenBacking` e a instrução que a cria.
  Mostre-me o struct completo.
- Confirme e, se preciso, corrija em `backing.rs`:
  - o nome do struct (define o discriminator `sha256("account:<Nome>")[..8]`);
  - as seeds do PDA (`["backing", mint]`) e o `declare_id!` da Factory
    (`9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix`);
  - `BACKING_MINT_OFFSET` e `BACKING_INITIAL_PRICE_OFFSET`, calculados campo a campo
    (8 bytes de discriminator + tamanho Borsh de cada campo anterior). Mostre a conta.
  - a unidade de `initial_price`: tem de ser "unidades-base de cotação com 6 casas por 1 token
    inteiro" (`1_000_000` = 1,00). Se a Factory usar outra unidade, pare e me avise.
- Se `TokenBacking` não guardar o `mint`, remova a checagem do mint em `parse_initial_price`
  (o PDA já amarra o mint pelas seeds) e ajuste os testes unitários.
- Anti-sequestro de pool: se `TokenBacking` tiver um campo com o criador/autoridade do token,
  leia-o em `backing.rs` e exija, em `create_and_fund_pool`, que `creator.key()` seja igual a ele
  (erro `Unauthorized`). Adicione teste on-chain: outra carteira com tokens tenta criar a pool e
  falha. Se não houver esse campo, não invente: registre no relatório que a criação continua
  aberta e que a Fase 6 (criar pool na mesma transação do mint) é a proteção.
- Atualize `programs/mock_factory/src/lib.rs` para ter exatamente o mesmo struct da Factory
  real, para os testes continuarem fiéis.
- No código do Hook real, confirme: `declare_id!` (`6DDT5sqxJRMg8DPZ9Wo6nEp8LnaGzQWuAgztubm1MhqN`),
  seeds de `["extra-account-metas", mint]` e `["policy", mint]`, o nome e os parâmetros de
  `set_exempt_wallets`, e a janela anti-bot. Se o hook exigir contas extras além da `policy`,
  nada muda no contrato (o SDK resolve dinamicamente) — só registre quais são.
- Não altere mais nada no contrato.

**Portão 1:**

```bash
cd kiryat-swap-router
npm install
anchor build
cargo test -p kiryat_swap_router --lib      # todos passando
anchor test                                  # ou ./scripts/test-manual-validator.sh
```

Mínimo: os 40 testes TypeScript e os 8 Rust existentes passando, mais os que você adicionou.
Mostre a contagem. Copie `target/idl/kiryat_swap_router.json` e
`target/types/kiryat_swap_router.ts` para `sdk/idl/`.

---

## FASE 2 — Deploy e inicialização em DEVNET

- Compile só o roteador: `anchor build -p kiryat_swap_router`.
- Deploy (o operador roda; você fornece o comando e confere a saída):

  ```bash
  solana program deploy target/deploy/kiryat_swap_router.so \
    --program-id target/deploy/kiryat_swap_router-keypair.json -u devnet
  ```

- O Program ID resultante tem de ser igual ao `declare_id!` e ao `address` do IDL.
- Inicialize com a carteira do deploy (ela é a upgrade authority, única que pode):
  `client.initializeRouter(TAXA_SWAP_BPS, CARTEIRAS_DE_TAXA)`. Escreva um script
  `scripts/init-router.ts` que lê a carteira de `ANCHOR_WALLET`, valida que os bps somam 10000
  e imprime a config gravada.
- Crie as contas de token (ATA) de USDC e USDT para cada carteira de taxa.
- Teste real em devnet com um token criado pela Casa da Moeda de verdade (não o mock):
  criar pool, comprar, vender, pausar. Guarde os links das transações.
- Passe o admin para o multisig em duas etapas: `proposeAdmin(MULTISIG_SQUADS)` pela carteira
  do deploy e `acceptAdmin` assinado pelo Squads. Confira `routerConfig.admin`.
- Passe a upgrade authority para o multisig:

  ```bash
  solana program set-upgrade-authority <PROGRAM_ID> \
    --new-upgrade-authority <MULTISIG_SQUADS> --skip-new-upgrade-authority-signer-check -u devnet
  ```

  Confira com `solana program show <PROGRAM_ID> -u devnet`.

**Portão 2:** Program ID, endereço do `router_config`, config impressa, links das transações de
teste, e prova de que admin e upgrade authority são o multisig.

---

## FASE 3 — Proxy de RPC (uma vez, usado por todos os sites)

Crie um endpoint no backend (ex.: `/api/rpc`) que repassa JSON-RPC ao `PROVEDOR_RPC`:

- a chave do provedor fica só em variável de ambiente do servidor;
- CORS restrito aos domínios dos nossos sites;
- rate limit por IP;
- lista de métodos permitidos (leitura + `sendTransaction` + `simulateTransaction`); o resto é 403;
- limite de tamanho do corpo.

**Portão 3:** `getLatestBlockhash` pelo proxy funciona; a chave não aparece em nenhum arquivo do
front nem no bundle (`grep` no build).

---

## FASE 4 — SDK em cada site (Casa da Moeda, Plataforma do Pool, Casa de Câmbio, SaaS)

Em cada projeto:

- Copie `kiryat-swap-router/sdk/` (com `idl/` atualizado na Fase 1) para `src/lib/kiryat/`.
  Não edite esses arquivos.
- Instale exatamente:

  ```bash
  npm install @coral-xyz/anchor@0.32.1 @solana/web3.js@^1.98.4 @solana/spl-token@^0.4.13
  npm install @solana/wallet-adapter-base @solana/wallet-adapter-react @solana/wallet-adapter-react-ui @solana/wallet-adapter-wallets
  ```

  Não use `@solana/web3.js` v2 nem `@solana/kit`.
- `tsconfig.json`: `"resolveJsonModule": true`, `"esModuleInterop": true`, `"target": "es2020"`+.
- Polyfill de `Buffer` só se o bundler exigir. Projeto em HTML puro sem bundler: proponha Vite
  apenas para o módulo de swap e espere meu ok.
- `src/lib/kiryat/config.ts`: lê `RPC_URL` (o proxy), `CLUSTER`, e os mints de cotação do
  cluster (`ALLOWED_QUOTE_MINTS`); valida que são endereços válidos; falha o build se faltar.
  Em mainnet use as constantes `USDC_MINT`/`USDT_MINT` do SDK.
- `useKiryatClient`: devolve `KiryatSwapClient` com
  `new AnchorProvider(connection, anchorWallet, { commitment: "confirmed" })`, ou `null` sem
  carteira. Para leitura sem carteira, cliente com carteira "dummy" que lança erro ao assinar.
- `src/lib/kiryat/errors.ts` (igual em todos os sites) — procure o código em
  `e.error.errorCode.code`, `e.message` e `e.logs`:

  | Código | Mensagem |
  |---|---|
  | `SlippageExceeded` | O valor mudou durante a operação. Tente novamente. |
  | `InsufficientPoolLiquidity` | O pool não tem saldo suficiente para esta operação. |
  | `ZeroOutput` / `ZeroAmount` | Valor muito baixo. |
  | `RouterPaused` / `PoolPaused` | Negociações temporariamente pausadas. |
  | `SellBackDisabled` | Este token não permite venda de volta ao pool. |
  | `InvalidBackingAccount` / `InvalidAnchorPrice` | Token não reconhecido pela Casa da Moeda. |
  | `InvalidTransferHook` | Token incompatível com o pool. |
  | `Unauthorized` / `NoPendingAdmin` | Esta carteira não tem permissão. |
  | rejeição na carteira | Operação cancelada. |
  | saldo insuficiente (token ou SOL da taxa de rede) | Saldo insuficiente. |
  | qualquer outro | Não foi possível concluir. Nada foi debitado. |

  Nunca mostre stack trace ao usuário; erro completo só no console.
- API do SDK (não invente outras):

  ```ts
  new KiryatSwapClient(provider, { defaultQuoteMint })
  client.addresses(tokenMint, quoteMint)
  client.fetchRouterConfig() · fetchPoolOrNull(tokenMint, quoteMint) · fetchAllPools()
  client.quoteBuyToken(tokenMint, quoteAmountIn, quoteMint)
  client.quoteSellToken(tokenMint, tokenAmountIn, quoteMint)
  client.buyToken(tokenMint, quoteAmountIn, { quoteMint, slippageBps })
  client.sellToken(tokenMint, tokenAmountIn, { quoteMint, slippageBps })
  client.buildCreateAndFundPool(tokenMint, deposit, allowSellBack, quoteMint)   // builder
  client.createAndFundPool(tokenMint, deposit, allowSellBack, quoteMint)        // envia
  client.setPoolPause(tokenMint, paused, quoteMint)
  ```

  O SDK já monta as contas do Transfer Hook e cria as contas de token que faltarem.
  Nunca monte `remainingAccounts` manualmente.

**Portão 4 (por site):** `npx tsc --noEmit` e build de produção sem erros; `git diff` provando
que os arquivos do SDK estão idênticos aos originais.

---

## FASE 5 — Casa da Moeda: criar a pool junto com o token

- Logo após a criação do token, crie a pool na mesma transação em que o token é criado
  (use `buildCreateAndFundPool(...).instruction()` e anexe à transação do mint). Se não couber
  em uma transação (limite de 1.232 bytes), use duas transações enviadas em sequência imediata
  pelo mesmo fluxo, sem etapa manual entre elas, e não distribua nenhum token antes de a pool
  existir. Diga qual dos dois caminhos usou e por quê.
- `allowSellBack = true` por padrão: como o dólar só sai do cofre por venda de token, uma pool
  sem recompra trava a cotação para sempre. Só use `false` se eu pedir para aquele token.
- Depois de criada a pool, chame `set_exempt_wallets` do Hook incluindo a `poolAuthority`
  devolvida, no mesmo fluxo. Sem isso, compras falham durante a janela anti-bot.
- Mostre ao criador: endereço da pool, `poolAuthority`, preço âncora e link da transação.

**Portão 5:** em devnet, criar um token pela Casa da Moeda resulta em pool existente
(`fetchPoolOrNull` ≠ null), `poolAuthority` isenta no hook, e uma compra funciona em seguida.

---

## FASE 6 — Plataforma do Pool

- Usuário conecta a carteira, escolhe o token e a moeda de cotação (só `ALLOWED_QUOTE_MINTS`).
- `fetchPoolOrNull`: se existir, mostre o painel; não ofereça criar de novo.
- Se não existir (token antigo, sem pool): formulário com quantidade a depositar e a opção de
  recompra, com texto fixo: "A opção de recompra não pode ser alterada depois. Tokens e dólares
  do cofre só saem por compra e venda." Valide carteira, depósito > 0 e saldo; chame
  `createAndFundPool`; mostre `poolAuthority` com botão copiar e o aviso do `set_exempt_wallets`.
- Painel (leitura): preço âncora, saldo dos dois cofres, total vendido, total arrecadado,
  status, recompra. Botão Pausar/Reativar só se a carteira for `pool.creator` ou
  `routerConfig.admin`.
- Nenhum botão de saque. O contrato não tem essa função.

**Portão 6:** criar pool de token sem pool; tentar de novo mostra o painel; pausar bloqueia a
Casa de Câmbio; carteira estranha não vê o botão de pausa (e, forçando a chamada, recebe erro).

---

## FASE 7 — Casa de Câmbio

- Dropdown: `fetchAllPools()` filtrado por `quoteMint ∈ ALLOWED_QUOTE_MINTS` e
  `tokenMint ∈ TOKENS_OFICIAIS`. Pools pausadas aparecem desabilitadas.
- Cotação ao digitar (debounce ~300 ms) com `quoteBuyToken`. Mostre: você paga, taxa do
  swap (`routerFee`), taxa de transferência (`transferFee`) e, em destaque, você recebe
  (`netTokensOut`). `hasLiquidity === false` → "Liquidez insuficiente no pool".
  `netTokensOut === 0n` → "Valor muito baixo". Nos dois casos, botão desabilitado.
- Comprar: `buyToken(tokenMint, valor, { quoteMint, slippageBps: 50 })`.
- Vender: aba só se `pool.allowSellBack`. `quoteSellToken` + `sellToken`, exibindo `netQuoteOut`.
- Envio: botão "Confirmando…", sem duplo clique. Sucesso: link da transação, saldos e cotação
  atualizados.
- `routerConfig.paused` ou `pool.paused`: banner "Negociações temporariamente pausadas".
- Converta o texto do input para `bigint` por manipulação de string, respeitando as casas
  decimais. Mantenha o aviso legal de utility token que o projeto já usa.

**Portão 7:** em devnet, o saldo recebido é exatamente o `netTokensOut` exibido; 1
unidade-base → bloqueado, nada debitado; cancelar na carteira → "Operação cancelada".

---

## FASE 8 — Botão "Comprar token" em cada SaaS

- O SaaS só compra. Não importe `createAndFundPool`, `setPoolPause`, `setRouterPause`,
  `updateFeeConfig`, `initializeRouter`, `proposeAdmin`, `acceptAdmin` nesses projetos.
- `TOKEN_MINT` do SaaS vem de `SAAS_E_SEUS_TOKENS`, fixo na configuração do servidor/build.
- Componente `ComprarTokenButton`, carregado sob demanda (lazy import). Modal: conectar carteira
  → escolher USDC/USDT → valor → cotação (mesmas regras da Fase 7) → confirmar → sucesso.
  Pool inexistente → "Compra indisponível para esta moeda."
- Se a compra libera benefício (`COMPRA_LIBERA_BENEFICIO`), o front envia só a
  `signature` para `POST /api/token-purchases/verify` (autenticado; usuário vem da sessão).
  O endpoint, nesta ordem:
  - valida o formato e aplica rate limit por usuário;
  - `getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 })`;
  - não finalizou → "pendente" (front tenta de novo por até ~60 s);
  - rejeita se `meta.err !== null`;
  - exige instrução para `KIRYAT_SWAP_ROUTER_PROGRAM_ID` e log `Instruction: SwapBuyToken`;
  - comprador = signatário pagador; se a conta do SaaS tem carteira vinculada, tem de ser a
    mesma. Se o SaaS não vincula carteira, pare e me pergunte como amarrar compra e usuário;
  - valor creditado = `postTokenBalances − preTokenBalances` para `mint === TOKEN_MINT` e
    `owner === comprador`. Ignore qualquer valor vindo do front;
  - confirma que a moeda paga está em `ALLOWED_QUOTE_MINTS`;
  - idempotência: `signature` como chave única; gravação e liberação do benefício na mesma
    transação de banco; repetida → devolve o resultado anterior sem liberar de novo.
- Tabela `token_purchases`: `signature` (unique), `user_id`, `wallet`, `token_mint`,
  `quote_mint`, `quote_paid`, `tokens_received`, `slot`, `created_at`. Valores como texto ou
  `numeric`, nunca float.
- Se a compra não libera nada, não crie endpoint.

**Portão 8 (por SaaS):** compra em devnet bate com `netTokensOut`; mesma `signature` duas vezes
libera uma vez só; `signature` que não é do roteador é rejeitada; `signature` de outra carteira
não credita este usuário; endpoint sem sessão → 401.

---

## FASE 9 — Auditoria final de todos os projetos

Execute e mostre a saída:

- Busca por `secretKey`, `fromSecretKey`, `PRIVATE_KEY`, `mnemonic`, `Keypair.generate` em
  todos os fronts e backends: zero ocorrências fora de testes e da carteira dummy.
- Busca por `parseFloat`, `Number(`, `toFixed` nos arquivos novos: nenhuma em cálculo de valor.
- Busca pela chave do provedor de RPC em todos os bundles de produção: zero.
- Busca nos SaaS pelas funções administrativas proibidas (Fase 8): zero.
- `git diff` dos arquivos do SDK em cada site: idênticos entre si e ao original.
- No contrato: `grep -rn "unwrap()" programs/kiryat_swap_router/src` só em blocos de teste;
  lista de instruções do IDL exatamente: `acceptAdmin`, `createAndFundPool`, `initializeRouter`,
  `proposeAdmin`, `setPoolPause`, `setRouterPause`, `swapBuyToken`, `swapSellToken`,
  `updateFeeConfig`.
- Roteiro ponta a ponta em devnet, com links: criar token na Casa da Moeda → pool criada →
  comprar na Casa de Câmbio → comprar pelo botão de um SaaS → benefício liberado uma vez →
  vender → pausar → reativar.

### RELATÓRIO FINAL

Entregue um único relatório com: endereços (programa, `router_config`, multisig), contagem de
testes, links das transações de devnet, arquivos criados/alterados por projeto, o que mudou em
`backing.rs` e por quê, e uma lista "pendências para mainnet" (auditoria externa do contrato,
conferência dos mints USDC/USDT de mainnet, ATAs das carteiras de taxa em mainnet, compute units
medidos com o hook real — se passar de 200.000, adicionar
`ComputeBudgetProgram.setComputeUnitLimit` nas transações de swap).

Não diga "concluído" com portão pendente. Não vá para mainnet sem a frase "autorizo mainnet".
