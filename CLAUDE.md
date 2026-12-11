# CLAUDE.md — Regras permanentes do projeto

Este arquivo rege QUALQUER sessão de trabalho (humana ou de IA) neste repositório.
A documentação oficial está indexada em [DOCUMENTACAO.md](DOCUMENTACAO.md).

## Contexto mínimo (leia antes de tudo)

- Produto: plataforma de utility tokens na Solana (auto-custódia). Produção:
  **www.kiryatbit.com** (Vercel). **Branch de produção: `feat/backend-onchain-bridge`**
  (não a `main`).
- Stack: frontend HTML+JS nativo+Tailwind · backend Express+TS (ESM)+Drizzle ·
  Supabase Postgres (prod) / PGlite (dev/test) · programas Anchor
  (`verum_protocol`: devnet `2E4Dw…`, mainnet `DDR4r…`).
- O que é real vs simulado está em [docs/03-FUNCIONALIDADES.md](docs/03-FUNCIONALIDADES.md)
  — NÃO presuma pelo que a UI mostra.

## Regras obrigatórias

1. **Antes de qualquer tarefa**: ler este arquivo e o(s) documento(s) pertinentes de
   `docs/` (tabela "comece por aqui" no DOCUMENTACAO.md).
2. **Antes de modificar um módulo**: entender suas dependências (consumidores das
   rotas estão mapeados em [docs/05](docs/05-APIS-E-INTEGRACOES.md); wiring em
   `backend/src/app.ts`).
3. **Consultar o histórico de erros** ([docs/11](docs/11-ERROS-E-SOLUCOES.md)) antes de
   corrigir problema novo; não reaplicar soluções já descartadas.
4. **Não remover funcionalidade existente sem autorização** do responsável.
5. **Não modificar contrato de API** sem avaliar compatibilidade com os consumidores
   (frontend chama as rotas diretamente) — mudanças casadas e documentadas.
6. **Não alterar estrutura de banco** sem migration aditiva + avaliação de integridade
   ([docs/04](docs/04-BANCO-DE-DADOS.md)); NUNCA aceitar DROP das tabelas órfãs
   `token_configs`/enums `token_*` em migrations geradas (ERR-010).
7. **Não duplicar funcionalidade existente** — procure antes (ex.: validações em
   `shared/`, guards em `middlewares/`, dinheiro em `shared/money.ts`).
8. **Não criar integrações fictícias** nem apresentar simulação como real; o projeto
   rotula explicitamente o que é simulado (padrão KUSP: DECLARED ≠ verificado).
9. **Não substituir implementação funcional por simulação** (ex.: nunca trocar o
   dispatcher real por mock em produção para "resolver" um erro).
10. **Preservar compatibilidade** com módulos existentes; mudanças aditivas por padrão
    (princípio Open/Closed — o KUSP inteiro foi construído assim).
11. **Criar/atualizar testes** para toda alteração ([docs/09](docs/09-TESTES.md));
    bug corrigido ganha teste de regressão. Nunca apagar/afrouxar teste para passar;
    nunca desativar validação de segurança para contornar erro.
12. **Atualizar a documentação após cada alteração relevante**: doc(s) afetado(s) +
    [docs/12-HISTORICO](docs/12-HISTORICO-DE-ATUALIZACOES.md) + [CHANGELOG.md](CHANGELOG.md);
    erro novo → entrada ERR-xxx no docs/11.
13. **Nunca declarar tarefa concluída sem executar as verificações possíveis**
    (suíte vitest, typecheck, probe de produção pós-deploy — [docs/07 §7](docs/07-DEPLOY.md)).
14. **Nunca registrar teste como aprovado sem tê-lo executado** — anote comando e
    resultado reais.
15. **Nunca inserir credenciais reais** em código, docs, testes, logs ou Git. Apenas
    NOMES de variáveis; `.env` real é gitignored; segredos de produção no painel
    Vercel (Sensitive). Nunca senhas, tokens, seeds, chaves privadas.
16. **Git**: commits pequenos com mensagem descritiva em PT (padrão do repo, sem
    prefixo rígido); NUNCA push/force-push/reset destrutivo sem autorização do
    responsável; produção só via `vercel --prod` autorizado (o botão Redeploy reusa
    commit antigo — ERR-008).
17. **On-chain**: build só com toolchain 4.4.2/SBPFv3; upgrade SEMPRE pelo ENDEREÇO do
    programa; buffer de deploy falho sempre fechado; chave fria fica com o responsável
    ([docs/07 §8](docs/07-DEPLOY.md), ERR-004/005).
18. **Dinheiro**: NUMERIC/BigInt sempre; nunca float em valores monetários.

## Armadilhas que mais causaram perda de tempo (resumo; detalhes no docs/11)

- Vercel: Redeploy ≠ deploy do código novo · env só vale após novo deploy · CDN cacheia
  HTML (use `?v=ts`) · var Sensitive é write-only (`vercel env pull` → `[SENSITIVE]`).
- Banco: pooler 6543 para runtime, 5432 para migrar; host direto não resolve (IPv6);
  `ADMIN_EMAILS`/`CONTRATO_EMAILS` vazios negam todo mundo; banco local ≠ banco de prod
  (provisionar admin pela API de produção).
- WSL/shell: `$VAR` não sobrevive `wsl.exe bash -lc`; `/tmp` do WSL evapora; PowerShell
  5.1 sem `&&`; curl do Git Bash corrompe acentos em `-d` inline.
- Frontend: `assets/env.js` e `assets/app.css` são GERADOS (nunca editar à mão); página
  nova entra no `content` do tailwind.config.js; carteira Verum exige o caminho
  `_rawFromSigned` para assinar.

## Fluxo padrão de uma tarefa

Ler docs pertinentes → verificar comportamento atual (testes existentes) → implementar
aditivo → `npm run typecheck` + `npm test` (backend) → atualizar docs/CHANGELOG/histórico
→ commit (sem push até autorização) → se for a produção: deploy autorizado + verificação
pós-deploy + registro.
