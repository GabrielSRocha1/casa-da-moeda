# Kiryat Global Price na mainnet — preparação e passo a passo

> Estado em 2026-12-28: **preparado, não publicado.** O programa `kiryat_price` continua só na devnet. Nenhuma transação
> foi enviada à mainnet e nenhuma variável de produção foi alterada. O deploy depende de autorização do responsável.
> Contexto do programa: [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md) e [kiryat-price/README.md](../kiryat-price/README.md).

## 1. Decisões do responsável (2026-12-28)

| Assunto | Decisão |
|---|---|
| Deploy | Só preparar agora; publicar depois |
| Autoridade do programa | Carteira fria do responsável (a mesma que publica). Pode ir para uma multisig depois, em duas etapas (`propose_authority` / `accept_authority`) |
| Revisão de segurança | Revisão interna antes do deploy (seção 2). Não é revisão independente |
| Atualizador | Sem atualizador por enquanto: o feed existe, mas aparece `STALE` entre atualizações manuais |

## 2. Revisão de segurança (interna, por leitura do código)

Lidos por inteiro `programs/kiryat_price/src/lib.rs` e `compute.rs`. **Não foi executado `cargo test` nem build nesta
revisão** (a máquina usada não tem a toolchain); os 13 testes citados em KIRYAT_GLOBAL_PRICE.md são de 2026-12-22.
Nenhum achado que impeça a publicação. O programa não guarda nem movimenta ativos.

Conferido e sem problema:

- Nenhuma instrução recebe número: `update` e `register_mint` só leem contas. Mint, cofre, conta de tokens e conta de
  reserva são validados por programa dono, layout, mint e endereço derivado (com o bump gravado no cofre).
- `initialize_config` só pelo upgrade authority, lido da conta ProgramData derivada do próprio programa. Não pode ser
  repetida (a conta já existe).
- Instruções administrativas exigem a assinatura da autoridade (`has_one`). Troca de autoridade em duas etapas.
- Conta de outro feed ou de outro cofre é recusada em `update` (as três contas precisam ser as gravadas no registro).
- Aritmética: subtração do circulante protegida; cobertura em `u128` com verificação de estouro e arredondada para baixo.
- Qualquer conta inválida derruba a instrução; o dado anterior envelhece e vence. Falha para o lado seguro.

Riscos que ficam, para o responsável conhecer:

1. **O programa do cofre gravado na configuração não pode ser trocado.** Não existe instrução para isso. Um endereço
   errado em `initialize_config` só se corrige com upgrade do programa. O script fixa `DDR4r…` e confere antes de enviar.
2. **Quem tem o upgrade authority controla o feed.** Pode publicar um binário novo que grave qualquer coisa. Com a
   carteira fria única, a confiança no feed é a confiança nessa chave. Uma multisig reduz isso.
3. **Layout do cofre e taxa de venda são constantes de código.** Se o `verum_protocol` mudar o layout da conta `Pool`
   ou a taxa de 2%, o `kiryat_price` precisa de upgrade. Até lá ele recusa a leitura ou segue sem publicar valor de
   resgate; não publica valor indevido.
4. **A reserva é o saldo inteiro da conta de reserva do cofre.** Qualquer pessoa pode depositar dólar nela e aumentar
   a cobertura mostrada (custa dinheiro real a quem fizer). O programa não distingue reserva de outros valores que o
   contrato do cofre venha a guardar na mesma conta.
5. **`update` aberto a qualquer carteira** (`open_updates = true`, fixo na criação; a autoridade pode fechar). Quem
   chama só paga a taxa e não informa valores.
6. **Sem atualizador, o feed vence.** Quem lê precisa tratar `STALE` (o backend, o SDK e o Scan já tratam).
7. Programa tornado imutável (sem upgrade authority) antes de `initialize_config` ficaria sem configuração para sempre.

## 3. Conferência já feita na mainnet (sem enviar nada)

`integracao/kiryat-price-mainnet.mts`, modo conferência, em 2026-12-28, RPC público:

| Verificação | USDV | TRC |
|---|---|---|
| Cofre validado (dono, layout, mint, endereços derivados) | ok | ok |
| Bumps gravados no cofre são os canônicos (o programa depende deles; o leitor em TypeScript não confere) | ok | ok |
| Casas decimais dentro do limite | ok | ok |
| Reserva em USDC oficial da mainnet | ok | ok |
| O que o feed gravaria | circulante 1,96 · reserva 1,96 · 100% · `UNVERIFIED` | circulante 4,90 · reserva 4,90 · 100% · `UNVERIFIED` |

`UNVERIFIED` com `REDEMPTION_NOT_ONE_TO_ONE` é o esperado enquanto o cofre cobrar 2% na venda.

O que **não** foi exercitado: a simulação e o envio das instruções na mainnet (o programa não existe lá). A parte do
script que lê programa, configuração e feeds foi exercitada contra a devnet numa cópia temporária, com resultado ok.

## 4. Passo a passo

Os comandos das etapas A e B **não foram executados**; seguem o procedimento de [07-DEPLOY.md §8](07-DEPLOY.md).

### A. Publicar o programa (máquina com WSL Ubuntu-24.04 e a chave do programa)

O endereço na mainnet precisa ser o mesmo do `declare_id!` (`4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc`), senão o
programa recusa toda chamada. Para isso o primeiro deploy usa a chave do programa guardada em `/root/kiryat-price-keys/`.

```bash
bash kiryat-price/_wsl.sh test     # esperado: 13 testes ok
bash kiryat-price/_wsl.sh build    # esperado: Flags 0x3
export PATH="$HOME/.local/share/solana/install/releases/4.4.2/solana-release/bin:$PATH"
solana program deploy /root/kiryat-price/target/deploy/kiryat_price.so \
  --program-id /root/kiryat-price-keys/<arquivo-da-chave-do-programa>.json \
  --keypair <arquivo-da-carteira-fria>.json \
  --url <RPC da mainnet>
```

- Custo estimado pelo tamanho do binário (257.232 bytes), não medido: cerca de 1,8 SOL de depósito do programa, mais
  taxas. Durante o deploy o buffer segura valor parecido; ter cerca de 4 SOL na carteira.
- Deploy falhou: recuperar o depósito do buffer com `solana program close <BUFFER> --bypass-warning` (regra 17).
- A carteira usada em `--keypair` vira o upgrade authority. É ela que precisa assinar a etapa B.

### B. Criar a configuração e registrar USDV e TRC

```bash
cd backend
export KIRYAT_MAINNET_RPC=<RPC dedicado da mainnet>
export KIRYAT_PRICE_PROGRAM_ID=4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc
# 1) conferir e simular, sem enviar (só o endereço público da carteira):
KIRYAT_PRICE_AUTHORITY=<endereço da carteira fria> node --import tsx ../integracao/kiryat-price-mainnet.mts
# 2) enviar (3 transações: configuração + 2 registros):
KIRYAT_MAINNET_AUTHORITY_KEYPAIR=<arquivo-da-carteira-fria>.json node --import tsx ../integracao/kiryat-price-mainnet.mts --enviar
```

O script recusa RPC que não seja da mainnet, envia uma instrução por vez e confere o resultado na rede antes da
seguinte. Grava as assinaturas em `integracao/evidencias/kiryat-price-mainnet-<data>.json` (sem chave nenhuma).
`KIRYAT_PRICE_MAX_AGE_SLOTS` define a validade do dado (padrão 300 slots ≈ 2 min; até 216000 ≈ 1 dia). Sem
atualizador, qualquer valor vence; um valor maior só adia o `STALE` e deixa dado antigo valer como atual por mais tempo.

Atualização manual de um feed, enquanto não houver atualizador: instrução `update`, que qualquer carteira pode enviar
(`updateInstruction` em `backend/src/modules/globaldata/feed.ts`). Não há script pronto para isso.

### C. Kiryat Scan (VPS)

```bash
echo 'KIRYAT_GLOBAL_PRICE_PROGRAM=4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc' >> /etc/kiryat/scan.env
systemctl restart kiryat-scan
curl -s https://scan.kiryatbit.com/api/v1/tokens/tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC/global-price
```

Esperado: `"feedProgramConfigured":true` e o bloco `feed` preenchido. O cartão "Kiryat Global Price" passa a mostrar o
feed ao lado da leitura direta e a dizer se batem. Só fazer depois da etapa B.

### D. Backend (Vercel) — opcional

O feed on-chain e o cartão do Scan não dependem do backend. Ligar a Global Data API (`/v1/tokens/...`, hoje 404 em
produção) é uma publicação à parte, descrita em [KIRYAT_GLOBAL_DATA_API.md](KIRYAT_GLOBAL_DATA_API.md): migration
`0015_globaldata`, variáveis no painel e deploy autorizado. Variáveis (só nomes): `GLOBAL_DATA_ENABLED`,
`GLOBAL_DATA_MINTS`, `GLOBAL_DATA_RPC_URL`, `TRUST_PROXY`, `KIRYAT_PRICE_PROGRAM_ID`. `GLOBAL_DATA_USD_MINTS` fica
vazia (dólar de teste é recusado em mainnet). `KIRYAT_PRICE_UPDATER_SECRET_KEY` fica sem valor: sem ela o serviço só lê.
Na Vercel não há processo residente; o atualizador não rodaria lá mesmo com a chave.

### E. Frontend

Nenhuma página do frontend da Casa da Moeda consome o feed ou a Global Data API; não há o que configurar. A única tela
é o cartão do Kiryat Scan (etapa C). A Verum Wallet não tem código neste repositório
([VERUM_WALLET_GLOBAL_PRICE.md](VERUM_WALLET_GLOBAL_PRICE.md)).

### F. Depois de publicar

Atualizar `kiryat-price/README.md` (tabela de redes), `Anchor.toml` (`[programs.mainnet]`), o comentário de
`KIRYAT_PRICE_DEVNET` em `feed.ts`, [06-CONFIGURACOES.md](06-CONFIGURACOES.md), CHANGELOG e histórico, com as assinaturas.
