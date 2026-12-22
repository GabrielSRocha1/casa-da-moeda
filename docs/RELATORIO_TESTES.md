# Relatório de testes — homologação final (Fase 14)

Tudo o que foi executado em 22/12/2026 sobre a branch `feat/integracao-kiryat` (commit `bd1a5aa` mais os relatórios desta fase), com o resultado real de cada execução.

- **Resultado:** regressão sem falhas. Integração ao vivo com **uma falha real** (o Ident não recebe o preço do Scan quando o Scan precisa recalcular). **Teste real em staging incompleto.**
- Só constam como aprovados testes que foram executados. O que não rodou está marcado como tal.

## 1. Regressão (etapa 1)

| Suíte | Comando | Resultado |
|---|---|---|
| Kiryat Bit — tipos | `cd backend && npm run typecheck` | sem erros |
| Kiryat Bit — testes | `cd backend && npm test` | **245 de 245** (14 arquivos) |
| Kiryat Bit — build | `npm run build --workspace cmmd-backend` | concluído |
| Kiryat Ident | `cd kiryat-identity-trust && npm test` | **176 de 176** |
| Kiryat Scan — tipos | `cd kiryat-scan && npx tsc --noEmit` | sem erros |
| Kiryat Scan — testes | `cd kiryat-scan && npm test` | **641 de 641** |
| Kiryat Scan — build | `cd kiryat-scan && npm run build` | concluído |
| Supabase legado | `npm --prefix supabase test` | **86 de 86** e **37 de 37** (depois de instalar a dependência de teste, que faltava nesta máquina) |
| Os três sistemas juntos | `node integracao/ambiente.mjs check` | os três iniciam e respondem 200 |
| Site — testes Python | `npm --prefix frontend test` | **NÃO EXECUTADO**: Python não está instalado nesta máquina. Já estava "pendente de validação" em [09-TESTES.md](09-TESTES.md) |
| Programas on-chain | `cargo test` | **NÃO EXECUTADO**: nenhum contrato foi alterado; última execução registrada em 06/12/2026 |
| Site no navegador | — | **NÃO EXECUTADO** nesta fase |

Total automatizado executado: **1.185 testes, 0 falhas**.

## 2. Integração ao vivo (etapa 2)

Ensaios com os sistemas reais e a rede Solana de verdade (mainnet somente leitura; devnet onde indicado). O Ident e o banco sobem em memória só para a execução.

| Item pedido | Ensaio | Resultado |
|---|---|---|
| Criação de tokens | `integracao/fluxo-criacao-devnet.mts` (devnet) | **16 de 16**, porém com token **já existente**: a criação de um token novo não foi executada (carteira de teste sem SOL) |
| Registro de identidade | `integracao/registro-ao-vivo.mts` | **15 de 15** |
| Identidade no Scan | `integracao/identidade-no-scan.ts` | **17 de 17** |
| Indexação | `integracao/indexador-token.ts` | **22 de 22** |
| Descoberta de pools | `integracao/pools-amm.ts` | **20 de 20** |
| Consulta de reservas e precificação | `integracao/motor-de-preco.ts` | **27 de 28 — 1 FALHA** (ver 2.1) |
| Integrações externas | `integracao/provedores-externos.ts` | **19 de 19** |
| APIs | `integracao/api-universal.ts` | **28 de 28** |
| Reconhecimento externo | `integracao/reconhecimento-externo.ts` | levantamento concluído ([relatório](RELATORIO_COMPATIBILIDADE_CARTEIRAS.md)) |

### 2.1 Falha encontrada: o Ident não recebe o preço do Scan (ERR-021)

> **Atualização, 22/12/2026:** corrigida depois deste relatório. O ensaio ao vivo voltou a passar sem falha e as suítes ficaram em Scan 645/645 e Ident 177/177. Detalhe em [11-ERROS-E-SOLUCOES.md](11-ERROS-E-SOLUCOES.md). O texto abaixo descreve a situação encontrada na homologação.

- **Verificação que falhou:** "Kiryat Ident recebe do Scan o preço de mercado (só quando PRICE_AVAILABLE)". O Ident registrou `SOURCE_TIMEOUT` para a fonte `kiryat-scan`.
- **Reproduzida:** duas vezes, a segunda com o ensaio rodando sozinho.
- **Medido:** com o cálculo já pronto, a rota `/api/v1/price/tokens/{mint}` do Scan responde em 0,3 s ou menos.
- **Causa provável (não comprovada):** quando o Scan precisa recalcular, a resposta passa dos 8 s que o Ident espera por fonte. Com RPC público, o primeiro cálculo já tinha sido medido em cerca de 20 s na Fase 12. Na Fase 10 a mesma verificação passava; a Fase 11 acrescentou limites de taxa por provedor, o que alongou o cálculo.
- **Efeito:** o Ident fica **sem** preço de mercado para o token. Ele não inventa valor, então o comportamento é seguro, mas a integração de preço Scan → Ident não é confiável nas condições atuais (RPC público, sem chaves).
- **Gravidade:** média. Não é crítica: nenhum dado errado é publicado e os demais indicadores seguem funcionando.
- **Não corrigido nesta fase.** Opções: o Scan responder com o último cálculo enquanto atualiza; aumentar o tempo de espera do Ident para essa fonte; RPC dedicado.

### 2.2 Evidências principais

- Registro: evento com identificador canônico aceito pelo Ident com OAuth; reenvio não duplica; mint inexistente recusado (`MINT_NOT_FOUND_ONCHAIN`); com o Ident fora do ar o Scan segue respondendo sem inventar identidade.
- Pools: BDC com um pool Raydium AMM v4 (`Gsf3ry…bA5u`), conferido direto no nó.
- Preço: BDC `PRICE_AVAILABLE` a US$ 0,00284, calculado das reservas reais; TRC com referência de 1 USDC pelo contrato e **sem** preço de mercado (`PRICE_UNAVAILABLE`, não zero nem US$ 1).
- Reservas: cofre do TRC com 4,9 USDC, igual ao saldo lido no nó; liquidez de pool US$ 0 (lastro não é liquidez).
- Provedores: Raydium, DexScreener e Jupiter respondendo; chave inválida recusada com 401 e reconhecida como tal; token sem preço é omitido, sem valor substituto.

## 3. Segurança (etapa 3)

Detalhe em [RELATORIO_SEGURANCA.md](RELATORIO_SEGURANCA.md). Nenhum achado crítico; dois altos que já existem em produção; `npm audit` do Scan sem avisos; backend com 6 altos e 4 moderados já conhecidos; a auditoria de dependências do Ident não roda por falta de arquivo de trava (ele não tem dependências de execução declaradas).

## 4. Teste real em staging (etapa 4) — INCOMPLETO

Não existe ambiente de staging provisionado. O teste foi feito no ambiente local isolado, e **não com um único token de teste do começo ao fim**: os passos 1 a 3 usaram um token de teste da devnet, e os passos 4 a 9 usaram tokens reais da mainnet com identidade de teste.

| # | Passo | Situação | Evidência |
|---|---|---|---|
| 1 | Token criado | **PARCIAL** | token de teste "Teste SPL (TSPL)", mint `9YkE1k…C9T1`, criado na devnet em 07/12/2026 pelo contrato da plataforma. **Não foi criado um token novo nesta fase** |
| 2 | Transação confirmada | **OK** | finalizada no slot 530571236; nove conferências on-chain aprovadas |
| 3 | Token registrado no Ident | **OK** | `registered`, verificação pendente; com o Ident fora do ar o evento ficou guardado e foi entregue na volta; reenvio sem duplicar |
| 4 | Token indexado no Scan | **NÃO DEMONSTRADO com o token de teste** | o Scan não lê a devnet. Demonstrado com token real da mainnet (TRC): `IDENTIFIED` |
| 5 | Pool identificada | **NÃO DEMONSTRADO com o token de teste** (ele não tem pool) | demonstrado com BDC na mainnet |
| 6 | Preço consultado | **NÃO DEMONSTRADO com o token de teste** | demonstrado com BDC e TRC na mainnet |
| 7 | Liquidez validada | **NÃO DEMONSTRADO com o token de teste** | demonstrado com BDC na mainnet (US$ 1.443) |
| 8 | API respondendo | **OK** (mainnet) | 28 de 28 |
| 9 | Integrações externas verificadas | **OK** | 19 de 19; sem chave para Helius e Birdeye |

**O que falta para completar:**

1. SOL de teste na carteira da devnet (a torneira do RPC fechou; o pedido é manual em faucet.solana.com).
2. Decidir como o Scan enxerga o token de teste: acrescentar a devnet ao Scan, ou usar um token de teste na mainnet.
3. Provisionar o staging (servidor do Ident, projeto do Scan, banco próprio).
4. Um pool de teste, se a intenção for demonstrar pool, preço e liquidez com o próprio token de teste. Criar pool exige autorização e fundos.

## 5. Não verificado

- Testes Python do site e o site no navegador.
- Helius e Birdeye com chave válida; resposta 429 real de um provedor.
- Índice de detentores e transações ao vivo pela API padronizada.
- Deploy real de qualquer um dos três sistemas.
- Carga e concorrência em ambiente publicado.
- Exibição dos tokens dentro das carteiras.

## 6. Parecer

- Regressão: **aprovada**.
- Integração: **aprovada com uma falha média** (ERR-021).
- Staging: **incompleto**.
- Por isso a homologação **não está concluída** e a liberação para produção **não é recomendada** neste momento.
