# 11 — Erros e Soluções (base histórica)

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> **Antes de corrigir qualquer problema novo, procure aqui um caso semelhante.**
> Nunca registrar hipótese como causa confirmada — marque `[HIPÓTESE]` quando for o caso.
> Nunca reaplicar solução já identificada como incorreta (elas ficam anotadas na entrada).
>
> Modelo de entrada nova no fim do arquivo.

---

## ERR-001 — Crash total do backend na Vercel (uuid@14 ESM)
- **Data:** 2026-12-07 · **Componente:** backend serverless (boot)
- **Erro:** todas as rotas respondem página `FUNCTION_INVOCATION_FAILED` (plataforma, não JSON); local funciona.
- **Causa raiz (confirmada):** `@solana/web3.js` → `rpc-websockets@9.3.9` declara `uuid ^14`; uuid@14 é ESM puro e o `index.cjs` do rpc-websockets faz `require('uuid')` → `ERR_REQUIRE_ESM` no load (bundler da Vercel carrega tudo no init; local é lazy).
- **Solução:** `package.json` raiz: `"overrides": {"rpc-websockets": {"uuid": "^9.0.1"}}`; `installCommand` → `npm ci --include=dev`; lockfile regenerado. (commit `1133150`)
- **Validação:** `node -e "require('./node_modules/rpc-websockets/dist/index.cjs')"` carrega; nenhum uuid 14.x na árvore; produção voltou.
- **Prevenção:** manter o override + `npm ci`; ao subir versão de web3.js, revalidar a árvore de uuid.

## ERR-002 — Migrations nunca aplicavam em produção (serverless congela)
- **Data:** dez/2026 · **Componente:** banco/boot serverless
- **Erro:** 500 em `/api/auth/login` com `column users.cpf_cnpj does not exist` (log da função).
- **Causa raiz (confirmada):** `api/index.mjs` rodava `migrate()` em background não-aguardado; a instância serverless CONGELA após responder → migração começava e nunca terminava. Agravante posterior: `pg_advisory_lock` bloqueante deixava lock órfão no pooler (travava cold starts).
- **Solução:** migrate aguardado no bootstrap + `pg_TRY_advisory_lock` (nunca espera; instância que não pega o lock pula) — `backend/src/db/client.ts`. Hotfix pontual da época: `drizzle/_fix_prod_kyc_columns.sql` (obsoleto).
- **Validação:** boots seguintes aplicaram 0013 sozinhos (probe: login falho → 401 limpo exercitando tabela nova).
- **Prevenção:** mudanças grandes de schema → `db:migrate` manual antes do deploy (pooler 5432).

## ERR-003 — Banco de produção: pooler errado e envs vazias
- **Data:** dez/2026 · **Componente:** banco/env de produção
- **Erros:** `ENOTFOUND db.<ref>.supabase.co` (host direto é IPv6-only) · `EMAXCONNSESSION max clients reached` (runtime no pooler 5432) · gate do contrato negando todos.
- **Causa raiz (confirmada):** runtime serverless precisa do pooler **Transaction 6543**; migrator precisa do **Session 5432**; `CONTRATO_EMAILS`/`ADMIN_EMAILS` ausentes = Set vazio = nega todo mundo; senha com `@` exige `%40`.
- **Solução:** Vercel `DATABASE_URL`=6543; migração manual via 5432; envs de e-mail definidas; redeploy (env só vale com deploy novo).
- **Prevenção:** checklist de banco novo em [14](14-RECUPERACAO-E-ROLLBACK.md#reconstrucao-do-banco).

## ERR-004 — Deploy on-chain rejeitado: `sbpf_version ... not enabled`
- **Data:** 2026-12-04 · **Componente:** toolchain Solana (WSL)
- **Causa raiz (confirmada):** CLI/tools 2.3.13 gera binário que devnet (Agave 4.5)/mainnet (4.4) rejeitam. NÃO é bug de código nem de `--arch`.
- **Solução:** `agave-install init 4.4.2` → `cargo build-sbf --arch v3` (SBPFv3, `Flags 0x3`).
- **Validação:** deploys 2E4Dw (devnet) e DDR4r (mainnet) aceitos; `readelf -h`=0x3.
- **Prevenção:** §8 do [07-DEPLOY](07-DEPLOY.md). Em deploy falho, SEMPRE `solana program close <buffer> --bypass-warning` (senão ~5 SOL ficam presos).

## ERR-005 — "Upgrade" criou programa novo e queimou SOL (keypair mismatch)
- **Data:** 2026-12-10 · **Componente:** deploy on-chain
- **Erro:** passar `--program-id target/deploy/<keypair>.json` cujo pubkey (9BNW…) ≠ programa real (2E4Dw…) criou um programa NOVO (~2,34 SOL).
- **Causa raiz (confirmada):** para UPGRADE o parâmetro correto é o ENDEREÇO do programa; keypair local do workspace não corresponde ao programa deployado.
- **Solução:** `solana program deploy <so> --program-id <ENDEREÇO> --upgrade-authority <id.json>`; o programa-lixo 9BNW foi fechado e 1,905 SOL recuperados.
- **Prevenção:** nunca usar keypair local em upgrade; conferir `solana program show <id>` antes.

## ERR-006 — Holders com erro 429 (RPC pública)
- **Data:** dez/2026 · **Componente:** `/api/holders` / RPC
- **Causa raiz (confirmada):** `api.mainnet-beta.solana.com` estrangula `getTokenLargestAccounts`.
- **Solução:** `SOLANA_RPC_URL` → RPC dedicada (Helius). Mensagem de erro da rota já orienta (`HOLDERS_RPC_LIMITED`).
- **Prevenção:** nunca apontar produção para RPC pública.

## ERR-007 — Produção chamando `localhost`/domínio morto (API_URL)
- **Data:** 2026-11-20 e 2026-12-07 · **Componente:** frontend env.js
- **Erro:** "Servidor indisponível" no site; `env.js` publicado com `API_URL=http://localhost:3333` (depois: domínio antigo morto).
- **Causa raiz (confirmada):** `.env` local copiado ao painel/`public/` velho publicado; depois troca de domínio com env antiga.
- **Solução:** guard no `frontend/scripts/env.mjs` — na Vercel QUALQUER `API_URL` absoluta é forçada a `''` (same-origin). Site imune a troca de domínio. (commit `ab4619a`)
- **Prevenção:** nunca publicar `public/` pré-buildado; não definir API_URL absoluta no painel.

## ERR-008 — Deploy "não subiu" (dois sintomas distintos)
- **Data:** dez/2026 · **Componente:** Vercel
- **Causas raiz (confirmadas):** (a) **Redeploy** do painel/CLI reusa o COMMIT antigo — não publica o último push (aconteceu com o ícone Pix e com `FACTORY_PROGRAM_ID`); (b) CDN serve HTML cacheado logo após deploy (`X-Vercel-Cache: HIT`).
- **Solução:** (a) `vercel --prod` (deploya o código atual) ou Promote no deploy do commit certo; (b) cache-buster `?v=<ts>` ao conferir.
- **Prevenção:** verificação pós-deploy do [07-DEPLOY §7](07-DEPLOY.md) procura o artefato novo no HTML.

## ERR-009 — Login de produção 401 para conta recém-criada (banco errado)
- **Data:** 2026-12-10 · **Componente:** provisioning de admin
- **Causa raiz (confirmada):** o script `create-admin` rodou com o `DATABASE_URL` do `.env` LOCAL (projeto Supabase de dev) — produção usa OUTRO banco; e o `DATABASE_URL` de prod é **Sensitive** (ilegível via `vercel env pull`, vem literal `[SENSITIVE]`).
- **Solução:** criar a conta pela PRÓPRIA API pública de produção (`POST /api/auth/register`) e dar privilégio via `ADMIN_EMAILS`. Conta fantasma do banco local apagada.
- **Prevenção:** provisioning de produção via API de produção; nunca presumir que o env local = prod.

## ERR-010 — drizzle-kit generate exige TTY e propõe DROPs perigosos
- **Data:** 2026-12-10 · **Componente:** migrations
- **Erro:** `Interactive prompts require a TTY`; e o diff propunha `DROP TYPE token_*` (enums das tabelas órfãs) que QUEBRARIA produção (tabela `token_configs` ainda usa).
- **Causa raiz (confirmada):** módulo token-config foi removido do código (commit `bbb57c0`) sem migration de drop; o snapshot diverge do schema e o resolver pede prompt.
- **Solução:** migration 0013 gerada via API programática (`drizzle-kit/api`) preservando `token_configs`+enums no snapshot; DROPs removidos.
- **Prevenção:** ver regra em [04-BANCO §gerar nova](04-BANCO-DE-DADOS.md); decidir o destino definitivo das órfãs com o responsável.

## ERR-011 — `SOLANA_TREASURY_SECRET_KEY` em formato errado derruba /api/factory
- **Data:** 2026-12-10 · **Componente:** env Vercel
- **Causa raiz (confirmada):** colar o keypair como ARRAY JSON na Vercel → `Non-base58 character`. Array é só para `--keypair` do CLI; a env exige **base58**.
- **Prevenção:** anotado em [06-CONFIGURACOES](06-CONFIGURACOES.md#custódia-p2p-dispatcher).

## ERR-012 — Assinatura falha com Verum Wallet ("signature verification")
- **Data:** nov–dez/2026 · **Componente:** frontend wallet-actions/contrato.html
- **Causa raiz (confirmada):** `signTransaction` da Verum devolve a tx serializada (bytes) e DESCARTA assinaturas parciais de co-signers (ex.: keypair do mint).
- **Solução:** `_rawFromSigned` (tag v8-resign): reconstruir `Transaction.from(bytes)`, re-aplicar `partialSign` dos signers extras, serializar sem verificação local; cobre formatos Transaction/bytes/assinaturas-base58.
- **Prevenção:** qualquer fluxo novo de assinatura DEVE usar `WalletActions.signBackendTx/_rawFromSigned`, nunca `signTransaction` cru.

## ERR-013 — Armadilhas de shell/WSL que já custaram horas
- **Data:** nov–dez/2026 · **Componente:** tooling
- **Confirmados:** `$VAR` e `~` não expandem de forma confiável em `wsl.exe bash -lc` (usar caminhos absolutos inline ou scripts .sh); WSL hiberna e limpa `/tmp` (artefatos em `/root/…`); `anchor idl -o` não escreve em `/mnt/c` (gerar em `/root` e `cp`); valores de `.env` com `#` precisam de aspas; curl no Git Bash corrompe acentos em `-d` inline (usar `--data-binary @arquivo.json`); PowerShell 5.1 não tem `&&`; `Start-Process npx` no Windows falha silencioso (usar o shell certo).
- **Prevenção:** reutilizar os padrões documentados aqui; não "tentar de novo igual".

## ERR-014 — `.vercelignore`/EACCES e build travando com workspaces Anchor
- **Data:** dez/2026 · **Componente:** deploy Vercel
- **Causa raiz (confirmada):** a CLI tentava ler `backed-token-factory/.anchor/test-ledger/validator.log` (EACCES).
- **Solução:** workspaces Anchor adicionados ao `.vercelignore` (on-chain não participa do deploy web).

## ERR-015 — Admin não consegue acessar a página do contrato
- **Data:** 2026-12-10 · **Componente:** gate de acesso (`/api/access/contrato`)
- **Erro:** conta presente em `ADMIN_EMAILS` (painel KYC ok) recebe `403 CONTRATO_FORBIDDEN` no contrato.
- **Causa raiz (confirmada):** o contrato usa allowlist **SEPARADA** (`CONTRATO_EMAILS`); ser admin NÃO concede acesso ao contrato. O e-mail novo só tinha sido adicionado à `ADMIN_EMAILS`.
- **Solução:** `CONTRATO_EMAILS` regravada na Vercel (`vercel env add CONTRATO_EMAILS production --force`, lista definida pelo responsável) + `vercel --prod` (env só vale com deploy novo); `.env` local ganhou a variável p/ paridade.
- **Testes/validação:** probe negativo — conta de teste fora da lista nova → 403 (prova que a lista nova está ativa); positivo validado pelo responsável via navegador.
- **Prevenção:** ao conceder acesso a alguém, conferir AS DUAS listas ([06-CONFIGURACOES](06-CONFIGURACOES.md#kyc--admin--acesso)); lembrar que env Sensitive não é legível de volta — manter a lista anotada no gerenciador de senhas do responsável.

## ERR-016 — KYC no celular: câmera falha sem pedir permissão
- **Data:** 2026-12-20 · **Componente:** modal de KYC (`frontend/index.html`, `P2P.startCamera`)
- **Erro:** no desktop o navegador pergunta a permissão normalmente; no celular aparece direto `Não foi possível acessar a câmera (permissão negada?)`, sem pergunta.
- **Causa raiz:** [HIPÓTESE] `getUserMedia` rejeita na hora, sem prompt, quando a permissão do site já está bloqueada, quando o app do navegador não tem permissão de câmera no sistema, ou em navegador embutido de outro app (WebView). O código tratava qualquer rejeição com a mesma mensagem e não tinha alternativa. Não foi possível reproduzir no aparelho do responsável (sem acesso ao dispositivo).
- **Solução:** no celular, qualquer falha do `getUserMedia` (ou a ausência dele) abre a câmera NATIVA do aparelho via `<input type="file" capture>` (`#p2pDocCap` traseira, `#p2pSelfieCap` frontal), que não depende da permissão do navegador; a foto é reduzida para no máx. 1600px e convertida em JPEG antes de guardar. No desktop a mensagem passou a distinguir bloqueio, câmera ausente e câmera em uso.
- **Arquivos:** `frontend/index.html`
- **Testes/validação:** checagem de sintaxe dos scripts inline com `node` (4 scripts, 0 erros). NÃO testado em celular real — validar após o deploy.
- **Prevenção:** todo uso de `getUserMedia` precisa de alternativa por `<input capture>` no celular; nunca presumir que a rejeição significa "usuário negou".

## ERR-017 — Chave da RPC exposta em endpoint público
- **Data:** 2026-12-20 · **Componente:** `GET /api/factory/status` e `GET /api/custody`
- **Erro:** as duas rotas (sem autenticação) devolviam `rpcUrl` completo, com o `api-key` do provedor (Helius) na query string.
- **Causa raiz:** (confirmada) `status()` do `FactoryClient` e do `SolanaTokenDispatcher` repassavam `cfg.rpcUrl` sem tratar.
- **Solução:** `shared/redact.ts` → `redactRpcUrl()` devolve só protocolo + host; usado nos dois `status()`.
- **Arquivos:** `backend/src/shared/redact.ts`, `factory-client.ts`, `solana-dispatcher.ts`
- **Testes/validação:** `unit.test.ts` (redactRpcUrl); probe pós-deploy das duas rotas.
- **Prevenção:** nenhuma URL com credencial sai em resposta de API; a chave exposta deve ser ROTACIONADA no provedor (ficou pública por ~10 dias).

## ERR-018 — Site em devnet com backend em mainnet
- **Data:** 2026-12-20 · **Componente:** `wallet-actions.js`, `otc-panels.js`, `contrato.html`; env de produção
- **Erro:** em produção o backend montava transações de mainnet (`FACTORY_CLUSTER=mainnet`), mas o site tinha RPC/explorer/USDC de devnet fixos no código e o `contrato.html` bloqueava a mainnet — nenhuma operação on-chain do site podia concluir. A entrega do Pix (`SOLANA_DISPATCH_CLUSTER`) também estava em devnet, sem mints configurados.
- **Causa raiz:** (confirmada) a rede do site era constante no código, sem ligação com a do backend; o env do dispatcher nunca foi migrado.
- **Solução:** `env.mjs` publica `SOLANA_CLUSTER`/`VERUM_PROGRAM_ID`/`QUOTE_MINT` a partir dos `FACTORY_*`; o site lê daí. `SOLANA_DISPATCH_CLUSTER=mainnet` e `SOLANA_DISPATCH_RPC_URL` de mainnet no painel (Production). `payCasa` (swap sem entrega) recusa em mainnet.
- **Arquivos:** `frontend/scripts/env.mjs`, `frontend/assets/wallet-actions.js`, `otc-panels.js`, `contrato.html`, `index.html`
- **Testes/validação:** geração do `env.js` com `FACTORY_CLUSTER=mainnet` conferida; probes pós-deploy (`env.js`, `/api/custody`). Sem transação real de mainnet executada.
- **Prevenção:** a rede do site vem de UMA fonte (env do backend); não fixar cluster/RPC no código.

## ERR-019 — Home desconfigurada após remover o painel de Saque
- **Data:** 2026-12-21 · **Componente:** `frontend/index.html`
- **Erro:** em produção a seção "Parcerias" aparecia espremida dentro da coluna da Mesa OTC, a seção "Ativos nativos" sumiu e o seletor de ativos do swap deixou de existir.
- **Causa raiz:** (confirmada) a remoção do painel de Saque foi feita cortando o texto "do comentário do painel até o próximo modal", supondo que o modal vinha logo depois. Entre os dois havia os fechamentos do bloco da Mesa OTC, a seção `#ativos` inteira e o modal `#swpModal` — 49 linhas removidas a mais, deixando `<div>`/`<section>` abertos.
- **Solução:** as 49 linhas foram restauradas a partir do commit `20c6046`; o arquivo resultante é idêntico ao anterior menos a aba e o painel do Saque (comparação byte a byte).
- **Arquivos:** `frontend/index.html`
- **Testes/validação:** contagem de `<div>`/`</div>` (167/167) e `<section>` (5/5); captura da home em Chrome headless com as três seções no lugar; conferência pós-deploy.
- **Prevenção:** ao remover um bloco de HTML, cortar pelos limites do PRÓPRIO bloco (abertura e fechamento), conferir o diff antes do commit e olhar a página renderizada — checar só a sintaxe dos scripts não pega HTML desbalanceado.

## ERR-020 — Padrões de segurança de produção não ligavam na Vercel
- **Data:** 2026-12-21 · **Componente:** `backend/src/config/env.ts`, `middlewares/security.ts`
- **Erro:** depois do deploy da blindagem, a API em produção continuava respondendo `Access-Control-Allow-Origin` para qualquer origem.
- **Causa raiz:** (provável — o valor é oculto no painel) os padrões dependiam só de `NODE_ENV === 'production'`, e `NODE_ENV` está gravado no painel da Vercel com outro valor. O código de CORS está correto e o deploy tinha o commit novo (o ícone de olho da mesma entrega estava no ar).
- **Solução:** o ambiente passa a ser tratado como produção também quando `VERCEL_ENV === 'production'` (variável que a própria Vercel define). Campo calculado `HARDENED` usado no CORS e nos padrões de `MFA_REQUIRED_FOR_ADMIN` e `P2P_VERIFY_MANUAL_DELIVERY`.
- **Arquivos:** `backend/src/config/env.ts`, `backend/src/middlewares/security.ts`, `backend/src/app.ts`, `backend/tests/helpers.ts`, `backend/tests/security-hardening.test.ts`
- **Testes/validação:** caso de regressão (NODE_ENV=development + VERCEL_ENV=production → CORS fechado e padrões ligados; preview não). Suíte 183/183. Validação em produção: pendente do deploy.
- **Prevenção:** conferir em produção depois do deploy (`curl -H "Origin: https://evil.example"` não pode devolver `Access-Control-Allow-Origin`). Os testes fixam os padrões de segurança no `helpers.ts` — o `.env` local com `MFA_REQUIRED_FOR_ADMIN=true`/`MFA_TOTP_KEY` fazia 16 testes falharem.

---

## ERR-021 — Ident não recebe o preço do Scan (SOURCE_TIMEOUT)
- **Data:** 2026-12-22 · **Componente:** Kiryat Ident (fonte de preço `kiryat-scan`) ↔ Kiryat Scan (motor de preço)
- **Erro:** no ensaio `integracao/motor-de-preco.ts`, a verificação "Kiryat Ident recebe do Scan o preço de mercado" falha; o Ident registra `SOURCE_ERROR / SOURCE_TIMEOUT` para a fonte `kiryat-scan`. Reproduzido 2 vezes.
- **Causa raiz:** (confirmada pela correção) quando o Scan precisa recalcular o relatório (`/api/v1/price/tokens/{mint}`), a resposta passa dos 8 s de `sourceTimeoutMs` do Ident (`kiryat-identity-trust/src/price.js`). Com o cálculo pronto a rota responde em ≤ 0,3 s (medido). RPC público e limites de taxa por provedor (Fase 11) alongam o cálculo.
- **Solução:** (1) Scan: com a descoberta de pools vencida, o motor devolve o último relatório (com o `generatedAt` original) e recalcula em segundo plano, por até `KIRYAT_PRICE_SERVE_STALE_SECONDS` (padrão 240 s no servidor, abaixo do limite de 5 min de idade das cotações; 0 desliga; no motor o padrão é desligado). (2) Ident: uma fonte pode declarar o próprio prazo (`timeoutMs`); a `kiryat-scan` usa os 20 s que já tinha no `fetch`, em vez dos 8 s gerais.
- **Arquivos:** `kiryat-identity-trust/src/price.js`, `kiryat-identity-trust/src/integrations/scan-price.js`, `kiryat-scan/src/price/engine.ts`, `kiryat-scan/src/pools/discovery.ts`, `kiryat-scan/scripts/app.ts`
- **Testes/validação:** `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/motor-de-preco.ts` → antes: 27 ok, 1 FALHA; depois da correção: todas ok, o Ident recebe o preço (2026-12-22). Testes novos: 4 em `kiryat-scan/tests/price.test.ts` (`serveStaleMs`) e 1 em `kiryat-identity-trust/test/scan-price-source.test.js`. Scan 645/645, Ident 177/177.
- **Prevenção:** rodar os ensaios ao vivo em toda homologação, não só as suítes offline. **Limite que continua:** a PRIMEIRA consulta de um mint depois de o Scan iniciar ainda espera o cálculo completo (cerca de 20 s em RPC público).
- **Soluções tentadas e DESCARTADAS:** devolver o relatório anterior sempre que houvesse um guardado quebrou 7 testes existentes (que exigem recálculo quando a descoberta está em dia); ligar por padrão dentro do motor quebrou 3. Ficou restrito à descoberta vencida e ligado só pela configuração do servidor.

## ERR-023 — API não inicia com `IDENT_ENABLED=true` (chave do cliente ilegível)

- **Data:** 2026-12-22 · **Componente:** backend, cliente do Kiryat Ident
- **Sintoma:** deploy com a integração ligada responde "Falha ao iniciar a API" em todas as rotas. Log: `error:1E08010C:DECODER routines::unsupported` em `createPrivateKey` (`IdentClient`).
- **Causa:** `IDENT_CLIENT_PRIVATE_KEY` colada no painel da Vercel num campo de uma linha: as quebras de linha do PEM viraram espaços. O código só aceitava PEM com quebras reais ou `\n` literais, e a exceção no construtor derrubava a aplicação inteira.
- **Como foi pego:** deploy de produção **sem domínio** (`vercel deploy --prod --skip-domain`) testado com `vercel curl` antes de promover. O site no ar não foi afetado.
- **Correção:** `normalizePrivateKeyPem` remonta o PEM (aceita espaços, CRLF, aspas, `\n` literais ou só o base64); chave que continue ilegível **desliga a integração com log de erro** em vez de derrubar o site (`buildRegistryOutbox` em `app.ts`).
- **Teste de regressão:** `backend/tests/registry-ident.test.ts` ("chave colada num campo de uma linha só…").
- **Prevenção:** todo deploy que liga variável nova vai primeiro sem domínio e só é promovido depois de conferido.

## ERR-024 — Painel do Ident fica em branco depois do primeiro cadastro

- **Data:** 2026-12-23 · **Componente:** `kiryat-identity-trust/src/admin/panel.html`
- **Sintoma:** depois de registrar o primeiro emissor, a seção mostra só o título e o seletor de token; tabela, formulários e o cartão "Resultado" somem. O cadastro em si é gravado.
- **Causa:** a função `h()` que monta os elementos não aceitava lista de filhos; `renderTable` passa as células como lista (`cols.map(...)`), `appendChild` lançava erro e o desenho da seção parava ali. Só aparecia com pelo menos um registro: com a lista vazia a tabela não é desenhada. O teste antigo do painel conferia só o HTML servido, nunca executava o script.
- **Correção:** `h()` aceita filhos soltos ou em lista.
- **Teste de regressão:** `kiryat-identity-trust/test/panel.test.js` — executa o script real do painel contra a API real com um DOM mínimo (cadastro de emissor pelo formulário, tabela desenhada, F5 e Sair).
- **Prevenção:** mudança no painel passa por `test/panel.test.js`, que executa o script.

## Modelo para novas entradas

```markdown
## ERR-0XX — <título curto>
- **Data:** AAAA-MM-DD · **Componente:** <área>
- **Erro:** <sintoma + mensagem original se houver>
- **Causa raiz:** (confirmada) <…>  — ou —  [HIPÓTESE] <…>
- **Solução:** <o que foi feito> (commit/arquivos)
- **Arquivos:** <paths>
- **Testes/validação:** <comando e resultado REAL>
- **Prevenção:** <como não volta>
- **Soluções tentadas e DESCARTADAS:** <se houver — para ninguém repetir>
```

## ERR-022 — Página `seguranca` oscila entre "Carregando…" e o login (laço de redirecionamento)

- **Sintoma:** `kiryatbit.com/seguranca` pisca em "Carregando…" sem parar.
- **Causa:** a sessão guardada no navegador foi recusada pelo servidor (401: token vencido ou invalidado). `seguranca` mandava para `login?next=seguranca` **sem apagar a sessão local**; o `login` via a sessão antiga e devolvia para `seguranca`, que recebia 401 de novo.
- **Correção (2026-12-22):** `CMMDAuth.mfaStatus()` em `frontend/assets/auth.js` apaga a sessão local ao receber 401, como `refreshUser()` já fazia. O login então abre normalmente.
- **Contorno sem deploy:** sair da conta ou limpar os dados do site no navegador e entrar de novo.
- **Verificação:** causa confirmada em produção por leitura (`/api/auth/mfa/status` responde 401 para token inválido). A correção **não foi testada em navegador** e só vale em produção após deploy autorizado.
