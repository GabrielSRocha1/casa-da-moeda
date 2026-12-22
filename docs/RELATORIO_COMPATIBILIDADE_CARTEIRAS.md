# Relatório de compatibilidade com carteiras — homologação final (Fase 14)

Resumo, para a decisão de liberação, do levantamento feito na Fase 13. O detalhe, as provas e os procedimentos oficiais de cada plataforma estão em [MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md](MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md).

- **Data do levantamento:** 22/12/2026, Solana mainnet, somente leitura.
- **Tokens:** BodeCoin (BDC), Verum (VRC), Escoteiros (ESCT), Terra Verde Coin (TRC).
- **Nenhuma submissão foi feita** a nenhuma plataforma.

## 1. Quais carteiras reconheceram os tokens

**Nenhuma, com comprovação.**

| Carteira | Resultado | Como foi conferido |
|---|---|---|
| Phantom | sem evidência de reconhecimento | a página pública do token devolve 404 para os quatro. O teste dentro da carteira **não foi executado** |
| Solflare | não reconhecidos | nenhum dos quatro está na lista pública de tokens da Solflare. O teste dentro da carteira **não foi executado** |
| OKX Wallet | **não verificado** | não há consulta pública sem credencial; o teste dentro da carteira **não foi executado** |

O que é esperado, mas **não comprovado**: como os quatro tokens têm metadata Metaplex completa (nome, símbolo, logo), Phantom e Solflare devem exibir nome e logo para quem tiver saldo, possivelmente com a marca "não verificado". Só o teste manual dentro de cada carteira confirma isso.

## 2. Quais plataformas exibiram preço

| Plataforma | BDC | VRC | ESCT | TRC |
|---|---|---|---|---|
| Jupiter (API de preço) | não | não | **sim** (US$ 0,000355) | não |
| Raydium (apoio, fora da lista pedida) | sim | sim | sim | não |
| DexScreener | não | não | não | não |
| Birdeye | não verificado | não verificado | não verificado | não verificado |
| Phantom, Solflare, OKX Wallet | não verificado | não verificado | não verificado | não verificado |

**Uma única combinação comprovada entre as plataformas pedidas: ESCT na Jupiter.**

## 3. Estado por plataforma

| Plataforma | BDC | VRC | ESCT | TRC |
|---|---|---|---|---|
| Jupiter | `INDEXED` | `INDEXED` | `PRICE_AVAILABLE` | `INDEXED` |
| DexScreener | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| Birdeye | `NOT_STARTED` (não verificado) | idem | idem | idem |
| Phantom | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| Solflare | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` | `NOT_STARTED` |
| OKX Wallet | `NOT_STARTED` (não verificado) | idem | idem | idem |

Nenhum `VERIFIED_BY_PROVIDER`, `SUBMITTED` ou `REJECTED`.

## 4. O que isso significa para a liberação

- O reconhecimento externo **não depende do nosso deploy**. Publicar a integração não muda nenhuma célula desta matriz: as carteiras leem a rede e as fontes de preço delas, não a API da Kiryat.
- A verificação interna do Kiryat Ident **não é** aprovação de Jupiter, Phantom ou Solflare, e a interface não pode sugerir o contrário.
- Não é falha crítica da integração. É uma pendência de mercado e de decisão do responsável.

## 5. O que impede o reconhecimento hoje

1. **Liquidez e atividade baixas:** cerca de US$ 1.000 por pool, volume diário de poucos dólares, pontuação orgânica 0 na Jupiter.
2. **TRC sem pool:** sem pool não há preço em plataforma alguma.
3. **VRC com autoridade de emissão e de congelamento ativas:** tende a gerar alerta de segurança.
4. **Concentração:** 94% a 99,9% do supply nos maiores detentores.
5. **Sem presença social dos projetos**, que é o critério mais importante da verificação da Jupiter.
6. **DexScreener não lista os pools** e a causa não foi determinada.

## 6. Pendências

- Teste manual dentro de Phantom, Solflare e OKX Wallet (roteiro de cinco perguntas na matriz).
- Consulta à Birdeye (exige chave).
- Decisões do responsável: autoridades do VRC, pedido de verificação na Jupiter, liquidez, pool do TRC.
- Refazer o levantamento depois de cada mudança: `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/reconhecimento-externo.ts`.
