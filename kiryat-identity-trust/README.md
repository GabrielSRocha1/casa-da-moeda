# Kiryat Identity & Trust

Registro oficial dos tokens Kiryat: quem emitiu, se o contrato confere com a rede, manifesto assinado (Ed25519),
preço por categoria, prova de reservas e consulta anti-falsificação. Node ≥ 20, **sem dependências npm**.

Origem: pacote `kiryat-token-identity-trust` v1.0.0, aplicado ao projeto em 2026-12-22 com as correções listadas em
[docs/VERIFICACAO_AO_VIVO.md](docs/VERIFICACAO_AO_VIVO.md).

> **Nada é fictício.** Não há dado embutido: a página pública e a API só mostram o que está no registro e o que foi lido
> da rede. A página de demonstração original (dados inventados) **não** faz parte deste pacote — a página pública em
> `src/public/` tem o mesmo visual e é alimentada pela API. Sem dado, o campo aparece vazio (não existe preço padrão,
> reserva presumida nem "verificado" por digitação).

## Rodar

```bash
npm test                 # 111 testes offline (leitores e fontes simulados)
npm run smoke            # AO VIVO: lê BDC, VRC e ESCT na Solana real + fontes de preço reais (não grava nada)
npm run e2e:live         # AO VIVO: sobe o servidor real e percorre o fluxo admin + público (~1 min)

node scripts/gen-signing-key.js ./data/sign.pem      # chave de assinatura dos manifestos (nunca é impressa)
node scripts/bootstrap-admin.js "Nome"               # 1º administrador: chave de API + segredo TOTP exibidos UMA vez
npm start                                            # http://127.0.0.1:8787 — página pública em /, painel em /admin
```

| Variável | Para quê |
|---|---|
| `KIRYAT_DATA_FILE` | Arquivo JSON do registro. **Sem ela tudo fica só em memória** (o servidor avisa ao subir). |
| `KIRYAT_DATA_KEY` | 32 bytes em hex: cifra os segredos TOTP. Obrigatória em produção. |
| `KIRYAT_SIGNING_KEY_FILE` | Chave privada Ed25519 dos manifestos. Sem ela não há manifesto nem relatório assinado. |
| `KIRYAT_SCAN_URL` | Endereço público do Kiryat Scan (https). Liga `POST /api/v1/admin/tokens/…/pools/discover`: o Ident lê os pools AMM que o Scan localizou e confere cada um de novo na rede antes de registrar. Vazio = desligado. |
| `KIRYAT_RPC_SOLANA` (e `KIRYAT_RPC_<REDE>`) | Endpoints RPC separados por vírgula (com fallback). Sem RPC não há verificação de contrato. |
| `KIRYAT_PRICE_SOURCES` | `geckoterminal,dexscreener,coingecko,kiryat-scan`. Sem fonte não existe preço de mercado. `kiryat-scan` (exige `KIRYAT_SCAN_URL`) lê o motor de preço do Scan — preço calculado em pool conferido na rede — e só o aceita no estado `PRICE_AVAILABLE`. |
| `KIRYAT_TRUST_PROXY=1`, `KIRYAT_PROXY_HOPS` | Atrás de proxy confiável: nº de proxies entre o cliente e o serviço (padrão 1). |
| `KIRYAT_CIRCULATING_MAX_AGE_HOURS` | Validade do supply circulante calculado. Vencida, o serviço recalcula sozinho na próxima consulta do token. Padrão: 24 h. |
| `KIRYAT_SESSION_IDLE_MINUTES`, `KIRYAT_SESSION_MAX_HOURS` | Duração da sessão do painel: tempo sem uso e tempo total desde o login. Padrão: 480 min e 8 h. A sessão continua presa ao IP do login. |
| `KIRYAT_SERVICE_JWT_KEY_FILE` + `KIRYAT_PUBLIC_URL` | Ligam a autenticação servidor-servidor (as duas juntas). A chave é Ed25519, **diferente** da de manifestos; a URL é o endereço público (https em produção). |
| `KIRYAT_REQUIRE_TLS` | Em produção `/oauth/token` e `/api/v1/service/*` só aceitam HTTPS (padrão ligado; `0` desliga). Fora de produção, `1` liga. |
| `KIRYAT_STORAGE_*`, `KIRYAT_IPFS_*`, `KIRYAT_HTTP_PUT_*` | Destinos para publicar logo/metadados (mínimo 2 para redundância). |
| `PORT`, `HOST` | Padrão `127.0.0.1:8787`. |

## Autenticação entre sistemas (servidor-servidor)

Outros sistemas Kiryat (Bit, Scan) falam com este serviço por **OAuth 2.0 Client Credentials com JWT**. O login por chave + TOTP continua sendo só para pessoas, no painel.

1. Cada sistema gera o próprio par de chaves Ed25519 (`node scripts/gen-signing-key.js <arquivo>`) e guarda a privada consigo.
2. Um administrador cadastra o cliente no painel com a chave **pública** e os scopes: `POST /api/v1/admin/service-clients` (exige OTP novo).
3. O sistema assina um JWT curto (`iss` = `sub` = clientId, `aud` = `<URL pública>/oauth/token`, `exp` ≤ 120 s, `jti` único, `kid` no cabeçalho) e troca em `POST /oauth/token` por um access token de **5 minutos**.
4. O access token vai em `Authorization: Bearer` nas rotas `/api/v1/service/*`.

| Scope | Permite |
|---|---|
| `issuers:register` | cadastrar candidato a emissor e vincular carteira |
| `tokens:register` | enviar o evento de token criado |
| `tokens:read` | consultar identidade e status |
| `verification:read` | consultar o detalhe da prova de controle |

Regras: só EdDSA; nenhuma chave privada ou segredo de cliente fica neste serviço; uma assertion vale uma vez; revogar cliente, chave ou scope derruba na hora os tokens já emitidos; credencial de serviço **nunca** promove token, publica manifesto, concede selo, suspende ou revoga. Rotação: cadastre a chave nova (`…/keys`), troque no sistema, revogue a antiga (`…/keys/revoke`) — até 2 chaves ativas.

Rotas de serviço (`/api/v1/service`):

| Rota | Scope | Função |
|---|---|---|
| `GET /whoami` | qualquer | teste de credencial |
| `POST /issuers` | `issuers:register` | cadastra candidato a emissor (idempotente por `externalRef` opaco); nasce não verificado |
| `GET /issuers/:id` | `issuers:register` | situação do candidato |
| `POST /issuers/:id/wallets/challenge` | `issuers:register` | desafio que a carteira deve assinar |
| `POST /issuers/:id/wallets/verify` | `issuers:register` | entrega a assinatura feita pela carteira |
| `POST /issuers/:id/attestations` | `issuers:register` | atestado de identidade sem dado pessoal; fica pendente até operador decidir |
| `GET /registry/assets/:rede/:mint` | `tokens:read` | registro canônico `kiryat.registry.asset/1` |
| `GET /registry/assets?cursor=&limit=` | `tokens:read` | listagem do registro para sincronização (`kiryat.registry.feed/1`): registro + perfil de identidade + revisão de cada ativo |
| `GET /registry/assets/:rede/:mint/identity` | `tokens:read` | perfil de identidade de um ativo (`kiryat.registry.identity/1`) |
| `POST /tokens/issued` | `tokens:register` | evento `kiryat.token.issued/2`; idempotente; tudo reconferido na rede; nunca promove nem publica metadados; cadastro recusado responde 422 e pode ser reenviado |
| `POST /tokens/:rede/:endereço/verify-contract` | `tokens:register` | refaz a conferência on-chain |
| `GET /tokens/:rede/:endereço` | `tokens:read` | identidade, papéis e status |
| `GET /tokens/:rede/:endereço/control` | `verification:read` | prova de controle, histórico de autoridades e proveniência |

Um cliente só enxerga e altera o emissor e os tokens que **ele** cadastrou (`FORBIDDEN_ISSUER` para os demais, inclusive os cadastrados por operador). A plataforma de origem e o provedor do atestado são sempre o cliente autenticado — o corpo da requisição não escolhe outro. Chave pública do emissor dos tokens: `GET /.well-known/jwks.json`.

Limite conhecido: a memória de assertions já usadas não sobrevive a reinício; por isso assertions emitidas antes de o processo subir são recusadas (o cliente gera outra).

## Quem é quem num token (quatro papéis separados)

O detalhe do token (`GET /api/v1/tokens/:rede/:endereço`, campo `roles`) nunca mistura:

| Papel | Significado | Origem |
|---|---|---|
| `creator` | carteira de quem criou | declarada no cadastro (`provenance`), marcada `source: declared` |
| `officialIssuer` | pessoa física ou jurídica **verificada** | só aparece quando o emissor está `technically_verified`; antes disso fica em `issuerCandidate` |
| `technicalDeployer` | quem fez o deploy e com qual programa | declarada em `provenance` |
| `currentMintAuthority` | quem pode cunhar agora | lida da rede na última conferência |

`platform` identifica a infraestrutura de criação (ex.: `kiryat-bit`) com `isIssuer: false` — a plataforma nunca é o emissor.

**Histórico de autoridades** (`authorityHistory`): lista só de acréscimo. A primeira conferência grava a linha de base; cada troca ou revogação vira um registro com o slot observado. Em token já verificado, a mudança abre uma revisão (`authority_changed`).

**Identidade de pessoa física:** quem não tem domínio pode ser verificado por um *atestado de identidade* enviado por um provedor (ex.: KYC de outra plataforma) e **aprovado por um operador** (`POST /api/v1/admin/issuers/:id/attestations/:attestationId/review`). O atestado não carrega dado pessoal — só uma referência opaca; documentos, e-mails e nomes são recusados. Quem envia não aprova.

## Registro universal de tokens (KUTR)

Este serviço é o registro. O contrato com o Kiryat Bit e o Kiryat Scan está em `../contratos/kutr/v1/README.md`: identificador `rede:mint`, evento `kiryat.token.issued/2` e registro `kiryat.registry.asset/1` (`src/registry.js`). A rota de serviço do evento exige a versão `/2`, valida todos os campos, exige `eventId` canônico e só registra mint que existe na rede. `GET /api/v1/service/registry/assets/:rede/:mint` devolve o registro canônico.

## Prova de controle (três métodos, todos conferidos na rede)

O campo `contractVerification.control` diz se o emissor controla o token e **por qual método** (`method`):

| Método | O que é conferido |
|---|---|
| `wallet_signature` | uma autoridade ativa do mint é carteira do emissor que assinou um desafio |
| `pda` | cofre reconhecido: programa na lista, endereço derivado de `["mf_pool", mint]`, conta pertencente ao programa, layout reconhecido, estado apontando para o mint, cunhagem revogada, metadados sob o cofre — **e** o administrador gravado no cofre é carteira assinada do emissor (ou multisig que ele satisfaz). O PDA nunca assina. |
| `multisig` | a autoridade é um multisig nativo do SPL Token e o emissor controla, por assinatura, signatários suficientes para o limiar |

Não valem como prova: carteira atestada manualmente, declaração de quem cadastra, saldo isolado, transação não finalizada. Falha de leitura na rede fica registrada (`STRUCTURAL_PROOF_UNAVAILABLE`) e o controle segue não provado. Layout de conta desconhecido = prova não concluída.

Junto da prova por PDA o serviço expõe o risco: se o programa do cofre é atualizável e quem pode atualizá-lo (`control.pda.programUpgrade`). A proveniência declarada (programa, cofre, transação de criação, criador, deployer) é conferida na rede; o que diverge vira aviso `PROVENANCE_MISMATCH`.

Programas de cofre reconhecidos: `verum_protocol` em mainnet e devnet (`src/chain/control-proofs.js`). Multisig do Squads **não** é suportado ainda.

## Como um token vira "verificado"

1. Emissor cadastrado, com **domínio** verificado (DNS TXT ou `.well-known`) e **carteira verificada por assinatura** de um desafio.
2. Token cadastrado e **conferido na rede**: é um mint, e nome, símbolo e decimais batem. O supply passa a ser o lido da rede.
3. **Controle provado**: uma autoridade ativa do token na rede (mint, freeze ou atualização de metadados) é uma carteira do
   emissor verificada por assinatura. Sem isso o bloqueio `ISSUER_CONTROL_NOT_PROVEN` impede a promoção.
4. Sem alerta de semelhança em aberto. Só então o manifesto assinado pode ser publicado (permissão própria + OTP).

Estado real em 2026-12-22: BDC, VRC e ESCT conferem com a rede, mas **nenhum está verificado** — falta o responsável
verificar o domínio e assinar o desafio com as carteiras que controlam os tokens (ver a verificação ao vivo).

## Passo a passo no painel (rede Solana)

1. **Emissores → Registrar emissor**: nome (e razão social, opcional). A rede é sempre `solana`.
2. **Adicionar domínio oficial** e **Verificar domínio**: publique o TXT `_kiryat.<domínio>` com `kiryat-verify=<challengeToken>` (o token aparece em "Ver emissor").
3. **Verificar carteira do emissor (Solana)** — um formulário só: escolha o emissor, informe o endereço e clique em "Gerar mensagem para assinar". O painel cadastra a carteira e gera a mensagem (vale 15 min). Depois:
   - com Verum Wallet, Phantom ou Solflare no navegador: "Assinar com a carteira do navegador" abre a escolha da carteira (a conta ativa nela precisa ser a carteira informada);
   - sem extensão: assine fora e cole a assinatura (base58 ou base64) em "Verificar assinatura colada".
4. **Tokens → aba 1 Cadastrar token**: emissor, endereço do mint, nome, símbolo, decimais e supply em unidades mínimas (iguais aos da rede). O token cadastrado fica marcado e com os dados abertos; a seta da linha abre e fecha esses dados, que mostram o que falta.
5. **Aba 2 Contrato na rede → Verificar contrato on-chain e tentar promover**: o token só vira `verified` se uma autoridade ativa lida da rede for carteira do emissor verificada por assinatura.
6. **Aba 3 Endereços de reserva** (opcional): um formulário só para reserva, vault, tesouraria ou pool, com a mesma assinatura por carteira do navegador ou colada.

Carteira que só existe como arquivo de chave da Solana (JSON com 64 números): salve a mensagem num arquivo de texto e rode, no computador onde a chave está,
`npm run sign:challenge -- <chave.json> <mensagem.txt>`. O comando não usa rede, confere que a chave é da carteira pedida na mensagem e imprime só a assinatura.

**Supply circulante** (supply total lido da rede menos o saldo dos endereços verificados de reserva, vault e tesouraria): é calculado sozinho para tokens com contrato conferido, quando alguém consulta o token e o valor guardado tem mais de 24 h, e sempre que um endereço de reserva é verificado por assinatura. Se a rede falhar, fica o valor anterior com a data dele e a nova tentativa espera 10 minutos. Os dados do token no painel mostram total, circulante, data e endereços descontados.

A API continua aceitando os passos separados (`/wallets`, `/wallets/challenge`, `/wallets/verify-signature`, `/wallets/attest`, `/keys`); só o painel foi simplificado.

## Hospedagem

Precisa de **processo residente com disco persistente** (VPS, contêiner com volume): o registro é um arquivo JSON regravado a
cada alteração e a chave de assinatura fica em arquivo. **Não serve para a Vercel/serverless como está** (sem disco durável;
exigiria implementar o `Store` sobre Postgres — a interface está em `src/core/store.js`). Uma única instância por arquivo
de dados (não há lock entre processos). Faça backup do arquivo de dados e da chave de assinatura.

## Estrutura

`src/api` rotas/HTTP/OpenAPI · `src/public` página pública · `src/admin` painel · `src/chain` leitores on-chain (Solana, EVM) ·
`src/tokens.js`, `issuers.js`, `manifest.js`, `reserves.js`, `price.js`, `liquidity.js`, `listings.js`, `trust.js`, `lookalike.js`
regras · `src/core` cripto, auditoria encadeada, armazenamento · `docs/` documentação por módulo.
