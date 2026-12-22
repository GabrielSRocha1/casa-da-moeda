# Relatório final — integração Kiryat (Fase 14)

Homologação final da integração Kiryat Bit + Kiryat Ident + Kiryat Scan + inteligência de mercado + API universal, em 22/12/2026.

## Parecer

> **Atualização, 22/12/2026:** a falha ERR-021 (item 2 abaixo) foi corrigida depois deste relatório e o ensaio ao vivo voltou a passar. Os itens 1 e 3 continuam valendo; o parecer não muda.

**Liberação para produção: NÃO RECOMENDADA neste momento.** Não há falha crítica, mas a homologação está incompleta:

1. **O teste real em staging não foi concluído.** Não existe staging, e não foi possível percorrer os nove passos com um único token de teste.
2. **Uma falha real de integração** apareceu nos ensaios: o Ident não recebe o preço do Scan quando o Scan precisa recalcular (ERR-021).
3. **Há achados de segurança a decidir**, dois deles altos e já presentes em produção hoje.

Nada foi publicado. Tudo está na branch local `feat/integracao-kiryat`, sem push e sem deploy.

Relatórios desta fase: [testes](RELATORIO_TESTES.md) · [segurança](RELATORIO_SEGURANCA.md) · [carteiras](RELATORIO_COMPATIBILIDADE_CARTEIRAS.md) · [manual de deploy](MANUAL_DEPLOY.md) · [plano de rollback](PLANO_ROLLBACK.md).

## 1. O que está funcionando

Comprovado por teste automatizado e por ensaio ao vivo com a rede real:

- **Regressão:** 1.185 testes automatizados, 0 falhas (Bit 245, Ident 176, Scan 641, Supabase 123). Os três sistemas sobem juntos no ambiente isolado.
- **Bit → Ident:** token criado pela plataforma é conferido na rede (nove verificações), só depois de finalizado, e registrado no Ident. Se o Ident estiver fora do ar, o evento fica na fila e é entregue depois. Reenvio não duplica.
- **Ident:** autenticação entre sistemas por OAuth 2.0 com JWT, credencial e escopos por sistema; o Scan só consegue ler. Registrado não é verificado.
- **Ident → Scan:** o Scan consome o registro, confere cada mint na rede e mostra identidade e dados on-chain com as origens separadas.
- **Indexação, pools, reservas e preço:** pools conferidos direto no nó; preço de mercado calculado das reservas reais; preço de referência lido do contrato do cofre; cinco estados de preço. Sem fonte confiável o valor é `null`, nunca zero nem US$ 1.
- **Provedores externos:** Raydium, DexScreener e Jupiter por adaptadores independentes, com limite de taxa, cache, disjuntor e origem registrada.
- **API universal:** 28 de 28 verificações ao vivo; OpenAPI com 66 caminhos.

## 2. O que foi implementado (fases 01 a 14)

| Fase | Entrega |
|---|---|
| 01–04 | Análise, arquitetura aprovada, autenticação entre sistemas, ambiente de integração local isolado |
| 05 | Registro universal de tokens: contrato de evento, validação no Ident, cliente e fila no Bit, leitura no Scan |
| 06 | Encaminhamento automático do token criado ao Ident, com conferência on-chain |
| 07 | Scan identifica os tokens do registro do Ident |
| 08 | Índice por token no Scan (transações, contas, detentores, supply) |
| 09 | Descoberta de pools AMM com conferência on-chain |
| 10 | Motor de preço com cinco indicadores independentes |
| 11 | Adaptadores para Helius, Raydium, Jupiter, Birdeye e DexScreener |
| 12 | API padronizada por token, chaves de API opcionais, métricas, log de acesso, OpenAPI |
| 13 | Matriz de compatibilidade com carteiras e plataformas externas |
| 14 | Esta homologação: regressão, integração, segurança, staging parcial e seis relatórios |

Nenhum contrato inteligente foi alterado. No banco, uma única migration aditiva (`0014`, tabela `integration_outbox`). Nenhuma funcionalidade anterior foi removida.

## 3. O que permanece pendente

**Impede a liberação:**

- Provisionar o staging e completar o teste real com um token de teste (falta SOL de teste; o Scan não lê a devnet).
- Corrigir ou aceitar a falha ERR-021 (preço Scan → Ident).
- Conferir no painel da Vercel `WEBHOOK_SECRET` e `NODE_ENV` (achado A2) e decidir os achados M1 e M2.
- Ensaiar em staging o manual de deploy e o plano de rollback, que nunca foram executados.

**Não impede, mas está em aberto:**

- Testes Python do site e conferência do site no navegador (não executados).
- Helius e Birdeye com chave válida; índice de detentores e transações ao vivo.
- Teste manual dos tokens dentro de Phantom, Solflare e OKX Wallet.
- Decisões do responsável: nome do emissor para pessoa física; vincular token e emissor a uma carteira comprovada; devnet no Scan; agendar o processamento da fila em produção; contratar RPC dedicado; criar chave gratuita da Jupiter e avaliar a licença; pedir consentimento por escrito à Birdeye ou mantê-la desligada; autoridades do VRC; pedido de verificação na Jupiter; pool para o TRC.
- Integrações do site que continuam simuladas e são anteriores a este projeto (Pix real, webhook com assinatura do provedor): ver [PENDENCIAS.md](PENDENCIAS.md).

## 4. Quais carteiras reconheceram os tokens

**Nenhuma, com comprovação.** Phantom: página pública do token devolve 404 para os quatro. Solflare: nenhum dos quatro na lista pública. OKX Wallet: não verificável. O teste dentro das carteiras não foi executado.

## 5. Quais plataformas exibiram preço

**Só a Jupiter, e só para o ESCT** (US$ 0,000355). BDC, VRC e TRC são omitidos pela API de preço da Jupiter. DexScreener não tem nenhum dos quatro. Birdeye não foi verificada. A Raydium, fora da lista pedida, tem preço para BDC, VRC e ESCT.

## 6. Quais riscos permanecem

| Risco | Gravidade | Observação |
|---|---|---|
| Segredo fixo do webhook libera entrega de tokens sem dupla aprovação | alta | já existe em produção; independe da integração |
| Produção pode iniciar com o segredo de exemplo se `NODE_ENV` estiver errado | alta | conferir o painel antes de qualquer deploy |
| Deploy e rollback nunca ensaiados | alta | não há staging |
| Ident sem preço do Scan quando o cálculo demora (ERR-021) | média | não publica valor errado; fica sem valor |
| Usuário autorizado pode registrar o mint de outro criador | média | não alcança o status verificado |
| Log de auditoria do Ident pode ser inundado por chamadas anônimas | média | indisponibilidade |
| Ident guarda tudo em um arquivo, em uma única instância | média | exige backup; não roda em serverless |
| RPC público: lento (cerca de 20 s na primeira consulta) e com bloqueios | média | resolve com RPC dedicado |
| Termos dos provedores: Birdeye proíbe repassar dados; Jupiter exige atribuição; Raydium não publica termos | média | Birdeye fica desligada |
| Dependências com aviso alto no backend | média | conhecido e aceito |
| Tokens sem reconhecimento externo, com liquidez baixa e concentração alta | de negócio | não depende do deploy |
| Nome "Casa da Moeda" e Pix simulado | de negócio | anteriores a este projeto |

## 7. Quais custos recorrentes existem

Valores publicados pelos provedores, lidos na Fase 11. **Nada foi contratado.**

| Item | Custo mensal | Observação |
|---|---|---|
| Hoje (ensaio, RPC público, sem chaves) | US$ 0 | lento e sujeito a bloqueio |
| Produção inicial, até cerca de 50 tokens | **US$ 49** | Helius Developer; Jupiter, Raydium e DexScreener gratuitos |
| O mesmo, com Birdeye | US$ 88 | só depois de consentimento por escrito |
| Centenas de tokens | US$ 563 | Helius Business + Jupiter Developer + Birdeye Lite |
| Servidor do Kiryat Ident | **não orçado** | precisa de máquina com disco durável e backup |
| Projeto do Scan na Vercel | **não orçado** | depende do plano atual da conta |
| Vercel e Supabase do site | já existentes | sem mudança por causa da integração |

Custos eventuais, não recorrentes e não contratados: verificação expressa na Jupiter (1.000 JUP), atualização de dados na Birdeye (US$ 200 a 300), informações na DexScreener (US$ 299 a 499).

## 8. Próximo passo

Aguardar a decisão do responsável. A produção **não será tocada** sem aprovação expressa.
