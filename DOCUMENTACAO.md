# DOCUMENTAÇÃO — Casa da Moeda Master Digital (Kiryat Bit)

> **Fonte oficial de conhecimento técnico do projeto.** Nenhuma atualização relevante
> está concluída sem atualizar o documento correspondente (regras no [CLAUDE.md](CLAUDE.md)).
> Última revisão completa: **2026-12-10** (auditoria de código em 3 varreduras).

## Comece por aqui

| Se você quer… | Leia |
|---|---|
| Entender o que o sistema é e o que é REAL vs simulado | [01-VISAO-GERAL](docs/01-VISAO-GERAL.md) → [03-FUNCIONALIDADES](docs/03-FUNCIONALIDADES.md) |
| Entender como as peças se encaixam | [02-ARQUITETURA](docs/02-ARQUITETURA.md) |
| Rodar localmente / publicar | [07-DEPLOY](docs/07-DEPLOY.md) |
| Corrigir um problema | **primeiro** [11-ERROS-E-SOLUCOES](docs/11-ERROS-E-SOLUCOES.md), depois [14-RECUPERACAO-E-ROLLBACK](docs/14-RECUPERACAO-E-ROLLBACK.md) |
| Mexer no banco | [04-BANCO-DE-DADOS](docs/04-BANCO-DE-DADOS.md) |
| Consumir/alterar APIs | [05-APIS-E-INTEGRACOES](docs/05-APIS-E-INTEGRACOES.md) |
| Configurar ambientes | [06-CONFIGURACOES](docs/06-CONFIGURACOES.md) |
| Segurança/credenciais | [08-SEGURANCA](docs/08-SEGURANCA.md) (+ [relatório técnico](docs/security/admin-auth-review.md)) |
| Rodar/criar testes | [09-TESTES](docs/09-TESTES.md) |
| Operar o dia a dia | [10-OPERACAO-E-MANUTENCAO](docs/10-OPERACAO-E-MANUTENCAO.md) |
| Saber o que mudou e por quê | [12-HISTORICO](docs/12-HISTORICO-DE-ATUALIZACOES.md) · [13-DECISOES](docs/13-DECISOES-TECNICAS.md) · [CHANGELOG](CHANGELOG.md) |

## Mapa completo

```
CLAUDE.md                      Regras permanentes de trabalho (OBRIGATÓRIO ler antes de qualquer tarefa)
README.md                      Visão rápida + quickstart
CHANGELOG.md                   Resumo cronológico de mudanças
DOCUMENTACAO.md                (este arquivo) índice central
docs/
  01-VISAO-GERAL.md            Produto, blocos de negócio, IDs on-chain, estado atual
  02-ARQUITETURA.md            Diagrama, monorepo, boot, limites de confiança
  03-FUNCIONALIDADES.md        Estado REAL por funcionalidade + pendências consolidadas
  04-BANCO-DE-DADOS.md         Esquemas, migrations, poolers, RLS, órfãs, storage
  05-APIS-E-INTEGRACOES.md     Todas as rotas + integrações externas + programas on-chain
  06-CONFIGURACOES.md          Todas as envs (fonte: env.ts) + arquivos de config
  07-DEPLOY.md                 Local, produção Vercel, banco, on-chain, verificação, rollback
  08-SEGURANCA.md              Auth/MFA/autorização/segredos/rotação
  09-TESTES.md                 Suítes, como rodar, política de testes
  10-OPERACAO-E-MANUTENCAO.md  Runbook do dia a dia
  11-ERROS-E-SOLUCOES.md       Base histórica de problemas (ERR-001…) — consultar ANTES de corrigir
  12-HISTORICO-DE-ATUALIZACOES.md  Linha do tempo detalhada
  13-DECISOES-TECNICAS.md      ADRs (D-01…) + decisões pendentes do responsável
  14-RECUPERACAO-E-ROLLBACK.md Runbook de reversão e incidentes
  MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md  Situação comprovada dos tokens em carteiras e plataformas externas
  RELATORIO_FINAL_KIRYAT.md        Homologação final da integração Kiryat (parecer, pendências, riscos, custos)
  RELATORIO_TESTES.md              Regressão, integração ao vivo e teste de staging (resultados reais)
  RELATORIO_SEGURANCA.md           Achados de segurança da homologação
  RELATORIO_COMPATIBILIDADE_CARTEIRAS.md  Resumo do reconhecimento em carteiras
  MANUAL_DEPLOY.md                 Como publicar a integração (não ensaiado)
  PLANO_ROLLBACK.md                Como desfazer cada passo da liberação
  KIRYAT_GLOBAL_PRICE_ANALISE.md   Análise inicial e bloqueio original do Kiryat Global Price & Supply (histórico; ver KIRYAT_GLOBAL_PRICE.md)
  KIRYAT_GLOBAL_PRICE.md           Kiryat Global Price & Supply: entregas, testes, revisão de segurança e limitações (programa kiryat_price em devnet)
  KIRYAT_GLOBAL_CONNECT_ARQUITETURA.md  Kiryat Global Connect, Fase 2: decisões do responsável, componentes, contratos de resposta, fontes por endpoint e fases seguintes (sem código)
  KIRYAT_GLOBAL_CONNECT_AUDITORIA.md  Kiryat Global Connect, Fase 1: auditoria do que já existe contra o prompt mestre, conflitos e decisões pendentes (sem código)
  KIRYAT_PRICE_MAINNET.md          kiryat_price na mainnet: decisões, revisão interna, conferência já feita e passo a passo (preparado, não publicado)
  VERUM_WALLET_GLOBAL_PRICE.md     Guia para a Verum Wallet ler o valor pela Kiryat (NÃO implementado na carteira)
  KIRYAT_GLOBAL_DATA_API.md        Kiryat Global Data API (/v1): fontes, regras, segurança, configuração, relatório e limitações
  kiryat-global-data.openapi.json  OpenAPI 3.1 da Global Data API (igual ao servido em /v1/openapi.json)
  kusp/                        Documentação específica do protocolo KUSP (14 arquivos)
  security/admin-auth-review.md  Relatório de segurança administrativa (achados A1–A10)
  PENDENCIAS.md                (histórico da fase inicial — parcialmente superado pelo 03)
AUDIT.md / DECISIONS.md        Registros da fase inicial (contexto histórico)
kiryat-identity-trust/README.md  Kiryat Identity & Trust (registro oficial de tokens; servidor residente)
kiryat-connect/README.md       Kiryat Global Connect (API pública só de leitura; fases 3 a 5; não publicado)
kiryat-connect/docs/openapi.json   especificação OpenAPI 3.1 do Global Connect
deploy/vps/integrations.example.json   modelo do arquivo de submissões externas do Global Connect (Fase 7)
docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md   Fase 8: testes de liberação, revisão de segurança e critérios de aceitação (não implantado)
docs/KIRYAT_GLOBAL_CONNECT_INTEGRACOES.md   Fase 6: matriz de integração com corretoras, agregadores e carteiras (nenhuma submissão feita)
kiryat-scan/README.md          Kiryat Scan (explorador somente leitura; projeto Vercel separado)
backend/README.md · mastter-factory/README.md · backed-token-factory/README.md
```

## Convenções desta documentação

- **PENDENTE DE VALIDAÇÃO** marca informação que não pôde ser confirmada no código/infra
  — não tratar como fato até validar.
- Datas absolutas (AAAA-MM-DD). Sem versões semânticas (projeto sem tags git).
- Nunca valores de segredos — apenas NOMES de variáveis.
- Cada documento referencia os IDs de erro (ERR-xxx) e decisão (D-xx) relevantes.
