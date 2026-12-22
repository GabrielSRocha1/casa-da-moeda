# Kiryat Global Price & Supply — o que foi entregue (2026-12-22)

> Estado: **devnet**. Nada publicado em mainnet nem em produção. Nenhum contrato existente foi alterado.
> A parte de compra/venda sem taxa (resgate 1:1) **não foi feita**, por decisão do responsável.
> Histórico da análise e do bloqueio original: [KIRYAT_GLOBAL_PRICE_ANALISE.md](KIRYAT_GLOBAL_PRICE_ANALISE.md).

## 1. Resumo das sete entregas

| # | Entrega | Situação | Onde |
|---|---|---|---|
| 1 | Programa `kiryat-price` com testes | **feito, em devnet** | `kiryat-price/` · `4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc` |
| 2 | Serviço atualizador e indexador próprio | **feito** (desligado por padrão) | `backend/src/modules/globaldata/price-feed.ts` |
| 3 | API `/v1/tokens`, `/{mint}`, `/{mint}/history` + OpenAPI | **feito** (já existia; ganhou `/v1/tokens/{mint}/feed`) | [KIRYAT_GLOBAL_DATA_API.md](KIRYAT_GLOBAL_DATA_API.md) |
| 4 | Webhooks quando o status muda | **feito** (já existia: `token.status_changed`) | idem §4 |
| 5 | SDK TypeScript lendo a PDA direto da Solana | **feito** | `sdk/kiryat-global-data` (`readPriceFeed`) |
| 6 | Página no Kiryat Scan | **feito** | cartão "Kiryat Global Price" na página do token + `GET /api/v1/tokens/{mint}/global-price` |
| 7 | Verum Wallet mostrando o valor pela Kiryat | **NÃO FEITO** | não há código-fonte da carteira neste repositório; guia em [VERUM_WALLET_GLOBAL_PRICE.md](VERUM_WALLET_GLOBAL_PRICE.md) |

## 2. Como funciona

- **Programa** (`kiryat-price/README.md`): uma PDA `["feed", mint]` por token. `update` não recebe número nenhum; o
  programa lê mint, cofre, conta de tokens travados e conta de reserva, confere dono, mint e endereço derivado de cada
  conta e grava `totalSupply`, `lockedInPool`, `availableForSale`, `circulating = totalSupply − lockedInPool`,
  `reserveUsd`, `coverage` (arredondada para baixo), `redemptionValueUsd`, `status`, `slot`, `updatedAt`.
- **Status**: `COVERED`, `UNDERCOVERED`, `NO_CIRCULATION`, `UNVERIFIED`, `UNAVAILABLE` gravados; `STALE` é derivado por quem
  lê (slot atual − slot do feed > idade máxima gravada no próprio feed; devnet: 300 slots ≈ 2 min).
- **Atualizador** (backend): lê o feed e as contas do cofre no mesmo slot; envia `update` quando o cofre mudou (emissão,
  venda, resgate) ou quando o feed passou de metade da validade; no máximo um envio a cada 30 s por mint. A chave que ele
  usa (`KIRYAT_PRICE_UPDATER_SECRET_KEY`) **só paga taxa**: não é autoridade de nada e não consegue alterar valores.
  Sem essa variável o serviço só lê.
- **Scan**: lê as contas do cofre por conta própria (não consulta o Kiryat Bit) e mostra o feed ao lado, dizendo se bate.
- **Saldo bancário (Pluggy)**: fora. Não entra na cobertura on-chain em nenhum ponto.

Variáveis novas no backend (só nomes): `KIRYAT_PRICE_PROGRAM_ID`, `KIRYAT_PRICE_UPDATER_SECRET_KEY`. No Scan:
`KIRYAT_GLOBAL_PRICE_PROGRAM`, `KIRYAT_VAULT_PROGRAM`. Todas opcionais.

## 3. Testes executados (2026-12-22)

| O quê | Comando | Resultado |
|---|---|---|
| Programa (Rust) | `bash kiryat-price/_wsl.sh test` | 13/13 |
| Build SBF v3 (toolchain 4.4.2) | `bash kiryat-price/_wsl.sh build` | ok, 257.232 bytes |
| Ensaio ao vivo na devnet | `integracao/kiryat-price-devnet.mts` | 33 verificações ok, 29 transações reais na última execução (evidência em `integracao/evidencias/kiryat-price-devnet-2026-12-22.json`) |
| Backend | `npm run typecheck` · `npm test` · `npm run build` | sem erros · 306/306 (293 anteriores + 13 novos) · ok |
| SDK | `tsc --noEmit` · vitest | sem erros · 8/8 |
| Kiryat Scan | `npx tsc --noEmit` · `npm test` | sem erros · 650/650 (645 anteriores + 5 novos) |
| Leitura real pelo leitor do Scan | script avulso, RPC público | mainnet TRC e USDV: cobertura 100,00%, `UNVERIFIED`/`REDEMPTION_NOT_ONE_TO_ONE`, sem valor de resgate; devnet: feed lido e igual à leitura do Scan |

Um único teste existente foi alterado: a lista exata de rotas do OpenAPI em `globaldata.test.ts` ganhou a rota nova (não foi afrouxado).

Cenários pedidos no aceite:

| Cenário | Rust | Backend/SDK | Scan | Ao vivo (devnet) |
|---|---|---|---|---|
| Cobertura de 100% | sim | sim | sim | não (ver limitação 4) |
| Abaixo de 100% | sim | sim | sim | não |
| Zero circulante | sim | sim | sim | sim (5 cofres) |
| Cofre congelado | sim | sim | não (o simulador de rede do Scan não congela contas) | não |
| Conta falsa | sim | sim | sim | sim (rejeitada no registro e na atualização) |
| Autoridade errada | — | — | — | sim (4 instruções) |
| Dado vencido | — | sim | sim | sim |
| RPC fora | — | sim | sim | — |

## 4. Revisão de segurança (feita por mim; não substitui revisão independente)

- Toda conta é validada por dono, mint e endereço derivado, no registro e em cada atualização.
- `initialize_config` só pela autoridade de upgrade do programa (conferida na conta ProgramData): ninguém "toma" a configuração após o deploy.
- Troca de autoridade em duas etapas; alterações administrativas emitem evento.
- Aritmética com verificação de estouro; decimais limitados a 12; cobertura sempre arredondada para baixo.
- Nenhuma chave privada no repositório. A única chave que o servidor pode ter é a de taxa, sem poder algum sobre os dados.
- A API e o Scan não expõem a URL do RPC em erro (testado).

## 5. Limitações e desvios (ler antes de decidir a mainnet)

1. **Nenhum token fica `COVERED` hoje.** O cofre cobra 2% na venda; sem resgate 1:1 a regra de 1 dólar não é satisfeita, então o valor de resgate não é publicado. `COVERED` só foi exercitado em teste de unidade.
2. **Desvio do prompt:** o prompt diz que só a multisig "publica atualizações". Implementei `update` aberto a qualquer um (`open_updates = true`), porque quem chama não informa número algum. A autoridade pode fechar com `update_config`; nesse caso o atualizador precisaria da chave da autoridade no servidor, o que considero pior. Decisão sua.
3. **A autoridade na devnet é uma carteira de teste, não a multisig.** A multisig da Kiryat ainda não foi definida.
4. **Cobertura ≥/< 100% e cofre congelado não foram vistos ao vivo:** nenhum cofre da devnet tem circulação lastreada no dólar de teste aceito pelo programa. Cobertos só por testes de unidade.
5. **Mainnet: nada publicado.** O Scan (mainnet) mostra a leitura direta do cofre e avisa que o feed ainda não existe nessa rede.
6. **Verum Wallet não foi alterada** (sem código-fonte aqui). Ela continua usando as fontes de preço que já usa.
7. **Feeds da devnet estão `STALE` agora:** não deixei nenhum atualizador rodando.
8. **Sem revisão de segurança independente** do programa.
9. O histórico (`/history`) vem do indexador do backend (contas do cofre), não de eventos do programa.
10. Não executados nesta entrega: testes Python do frontend, `cargo test` dos outros programas, conferência visual do cartão do Scan em navegador.
11. Os documentos "Regras Permanentes de Desenvolvimento Kiryat" e "processo A–H" citados no prompt não foram encontrados; segui o `CLAUDE.md`.
