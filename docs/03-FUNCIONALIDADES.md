# 03 — Funcionalidades (estado REAL)

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10
>
> Regra desta página: uma funcionalidade só é "Real" se a implementação foi verificada
> no backend/on-chain — botão na tela não conta. Estados: **Real** · **Parcial** ·
> **Simulado** · **Pendente** · **Removido**.

## Autenticação e conta

| Funcionalidade | Estado | Detalhe verificado |
|---|---|---|
| Cadastro/login (scrypt + sessão Bearer 30d) | **Real** | `backend/src/modules/auth/`; token opaco, só sha256 no banco; cadastro exige CPF/CNPJ válido (dígitos verificadores, 1 doc/conta) + código de e-mail (`REGISTER_EMAIL_CODE_REQUIRED`) |
| Confirmação de e-mail (código 6 díg.) | **Real**¹ | SMTP Zoho; sem credenciais → código no console (dev); exigida ANTES de criar a conta (padrão) |
| Confirmação de telefone (SMS) | **Real**¹ | Twilio Verify; opcional (`PHONE_VERIFICATION_REQUIRED`) |
| Recuperação de senha | **Real** | Código por e-mail; revoga todas as sessões |
| MFA TOTP (app autenticador) | **Real** | RFC 6238 sem libs; segredo AES-256-GCM; recovery codes uso único; login 2 passos; UI em `seguranca.html` + `login.html` |
| MFA obrigatório p/ admin | **Real (desligado)** | `MFA_REQUIRED_FOR_ADMIN=false` até admins cadastrarem TOTP |
| Anti força bruta no login | **Real** | `auth_throttle` no banco (vale entre instâncias serverless) |
| Auditoria de auth/admin | **Real** | `auth_events` (login, MFA, admin granted/denied, KYC views) |
| Logout de todos os dispositivos | **Real** | `POST /api/auth/logout-all` + botão em `seguranca.html` |

¹ Em produção o boot EXIGE as credenciais SMTP+Twilio (env.ts valida).

## Mesa OTC — Compra com Pix (P2P)

| Etapa | Estado | Detalhe |
|---|---|---|
| Ordem com cotação travada, TTL 40 min, taxa 6,9%, câmbio com spread de 1,9%, idempotência | **Real** | `p2p_orders` + eventos append-only |
| Gate de KYC aprovado | **Real (flag)** | `KYC_REQUIRED_FOR_P2P` (confirmar valor em prod — PENDENTE DE VALIDAÇÃO) |
| QR/copia-e-cola Pix | **Real (por chave)** | `PixKeyProvider` (`PIX_CHAVE`) quando `PIX_KEY` é real: BR Code com chave + valor + txid por ordem, pago direto na conta da chave. Sandbox (`SIMULATED_PIX`) só em dev/test. Sem PSP: não há aviso automático de recebimento |
| Confirmação de pagamento | **Real (manual, com tela)** | Painel do operador `admin-pix.html` (admin): confere o Pix no extrato e confirma; `PATCH /api/p2p/orders/:id/status` com `x-webhook-secret` continua valendo |
| Entrega manual | **Real** | No painel, o operador envia os tokens por fora e registra a assinatura da transação (ordem conclui sem acionar a tesouraria); a opção "Enviar pela tesouraria" usa o dispatcher. O hash informado é validado só no formato e contra reuso — não é conferido on-chain |
| Entrega do token na carteira | **Condicional** | `SolanaTokenDispatcher` (transferência SPL REAL) só com keypair da tesouraria; sem ela, `Simulated` (hash falso). Produção: tesouraria `D9GJjY…`, rede de entrega **mainnet** desde 2026-12-20 (estava devnet). ⚠️ Em 2026-12-20 a tesouraria tinha 0,33 SOL e **nenhum** BDC/VRC/ESCT — sem saldo a entrega falha e a ordem fica PAID |
| Rótulos da UI | **Corrigido (2026-12-20)** | Modal mostra "Transação:"; só diz "Transação simulada:" quando a linha do tempo da ordem registra a entrega como simulada (nota padrão do backend) |

## Cofre de cunhagem (vault/verum_protocol)

| Funcionalidade | Estado | Detalhe |
|---|---|---|
| Criar token+pool (supply 100% pré-cunhado, mint authority queimada, metadata Metaplex) | **Real (devnet)** | `contrato.html` → `/api/factory/pool-tx` → usuário assina; validado on-chain |
| Comprar/vender no cofre (2 fases; taxa 2% = 1% Casa + 1% split) | **Real (devnet)** | `buy-tx`/`sell-tx` não-custodial; `validate-2pct.mjs` 10/10 |
| Histórico do pool / holders / distribuição | **Real** | `GET /api/factory/pool/:mint/history` (EventParser) e `GET /api/holders/:mint` |
| Compra custodial (hot wallet compra p/ usuário) | **Real (gated)** | `POST /api/factory/buy` com webhook secret |
| Operação em **mainnet** pela UI | **Real (2026-12-20)** | Site segue a rede do backend (`SOLANA_CLUSTER` no `env.js`): RPC, explorer, USDC e id do programa de mainnet em `wallet-actions.js`, `otc-panels.js` e `contrato.html`; o bloqueio de mainnet saiu. Em 2026-12-22 há 2 pools na mainnet (TRC e USDV), lidos da rede, administrados pela carteira de deploy |
| Taxas do cofre (config off/única/evolutiva por mint) | **Real** | `/api/cofre-fees` (write-once por mint) |

## Swap (painel da home)

| Parte | Estado | Detalhe |
|---|---|---|
| Cotação/regra anti-drenagem | **Simulado** | Tabela de ativos hardcoded em `otc-panels.js` (rotulado "SIMULAÇÃO"); motor BigInt validado por testes de propriedade |
| Execução p/ moedas de pool | **Real (devnet)** | Usa `buyToken/sellToken` atômicos do cofre |
| Execução p/ demais ativos | **Bloqueado em mainnet** | Em devnet só a perna de pagamento (`payCasa`) é real e a entrega é "demo". Em mainnet `payCasa` recusa: cobraria dinheiro real sem entregar nada |
| Programa on-chain de swap (allowlist, tetos, depeg, pausa) | **Pendente** | Especificado nos prompts; não implementado |

## KYC

| Funcionalidade | Estado | Detalhe |
|---|---|---|
| Envio (CPF/CNPJ + doc RG/CNH + selfie) | **Real** | Validação de dígitos + magic bytes + dimensões; imagens em `kyc_documents` só enquanto pending |
| Revisão manual (admin) | **Real** | `admin-kyc.html` + rotas `adminGuard` auditadas; documento apagado após decisão |
| Provedor automático | **Pendente** | `HttpKycProvider` plugável via `KYC_API_URL`/`KEY` (não contratado) |

## KUSP (stablecoins)

| Funcionalidade | Estado | Detalhe |
|---|---|---|
| Registry, tesouraria (maker-checker), reservas, investimentos, resgates (máquina de estados), PoR, alertas, auditoria hash-encadeada | **Real** | 22 tabelas `kusp_*`; RBAC 9 papéis; honestidade DECLARED/ATTESTED/AUDITED |
| Transparência pública | **Real** | `transparencia.html` + `/api/kusp/public/*` (sem auth) |
| Assinatura Ed25519 das publicações | **Condicional** | Só com `KUSP_ORACLE_SECRET_KEY`; sem ela sai NÃO assinado |
| Supply on-chain | **Real** | `sync-supply` lê o mint; demais números são DECLARADOS pelo operador |
| Resgate nunca queima tokens | **Real (regra)** | Tokens voltam ao cofre (alinhado ao on-chain) |

## Demais

| Funcionalidade | Estado | Detalhe |
|---|---|---|
| Preços ao vivo + atividade on-chain dos nativos | **Real** | Jupiter→DexScreener; FX AwesomeAPI/er-api; RPC p/ movimentação; fallback simulado rotulado quando APIs caem |
| Saque (SOL/SPL da carteira do usuário) | **Removido (2026-12-21)** | Aba e painel "Saque" retirados da home a pedido do responsável; `WalletActions.transferSol/transferToken` continuam no código porque o swap de devnet (`payCasa`) os usa |
| B2B: solicitação de token / parceria | **Real** | Grava `business_token_requests`/`business_applications`; emissão é manual |
| Página do contrato restrita | **Real** | Gate `GET /api/access/contrato` + links ocultos |
| i18n PT/ES/EN | **Real** | `i18n.js` |
| Lastro bancário (release por saldo em conta, atestação M-de-N) | **Parcial (não wired)** | Código on-chain no `verum_protocol::pool`; **módulo backend `bank-reserve` NÃO está em `src/modules`** (o script de bootstrap da demo localnet, que dependia dele, foi removido em 2026-12-20). Não é funcionalidade de produção |
| Cunhagem Token-2022 customizável (aba antiga) | **Removido** | Commit `bbb57c0` removeu as 3 camadas; tabelas `token_configs` órfãs no banco |

## Kiryat Global Data API (`/v1`)

| Item | Estado |
|---|---|
| Supply, travado, circulante, reserva e cobertura lidos das contas do cofre | **REAL** (lê a Solana); **desligado por padrão e não publicado** |
| Valor de resgate de 1 dólar (`COVERED`) | **inalcançável hoje**: a venda do cofre cobra 2%; a API devolve `null` e `UNVERIFIED` |
| Chaves de parceiro, limites, webhooks assinados | **REAL** (testado localmente e em devnet) |
| Eventos de emissão e resgate | **inferidos** da variação do circulante entre leituras |
| Saldo em dólar e confirmação de recebimento para comerciantes; evento de recebimento | **NÃO implementado** |
| Programa `kiryat-price` (PDA de preço por multisig) | **NÃO existe** |

## Kiryat Scan (explorador — pasta `kiryat-scan/`)

| Item | Estado |
|---|---|
| Explorador somente leitura (bloco, transação, endereço, token, contrato) | **REAL** — lê nós reais; **opera só na Solana**; outras 13 redes validadas ao vivo em 2026-12-22 e desligadas (`kiryat-scan/docs/VERIFICACAO_AO_VIVO.md`) |
| Preços em dólar, lista de detentores, código verificado de contratos | **indisponível** (sem fonte configurada; a interface declara) |
| Publicação | **PENDENTE** — projeto Vercel separado ainda não criado |

## Kiryat Identity & Trust (registro de tokens — pasta `kiryat-identity-trust/`)

| Item | Estado |
|---|---|
| Registro, conferência do contrato na rede, anti-falsificação, API e página pública | **REAL** — conferido na Solana mainnet em 2026-12-22 |
| Tokens BDC/VRC/ESCT "verificados" | **PENDENTE** — falta verificar domínio e assinar com as carteiras de controle |
| Preço de mercado | **PARCIAL** — só BDC tem cotação utilizável (1 fonte, liquidez baixa) |
| Prova de reservas, manifestos assinados, selos | implementados e testados offline; **sem dados reais publicados** |
| Kiryat Bit → Ident: token criado na página do contrato é registrado automaticamente após finalizar na rede | **IMPLEMENTADO, DESLIGADO** (`IDENT_ENABLED=false`) — testado com o Ident real e demonstrado na devnet com token existente em 2026-12-22; criação nova ao vivo e uso em produção **pendentes** |
| Reconhecimento dos tokens em Phantom, Solflare, OKX Wallet, Jupiter, Birdeye e DexScreener | **LEVANTADO, nenhuma submissão feita** (Fase 13) — estados comprovados em [MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md](MATRIZ_DE_COMPATIBILIDADE_CARTEIRAS.md); nenhum token verificado externamente |
| Scan expõe a API padronizada por token (`/api/v1/tokens…`, `/network/health`) com OpenAPI, chave opcional, métricas e log | **IMPLEMENTADO, não publicado** (Fase 12) — ligada junto com o motor de preço; conferida ao vivo na mainnet em servidor local |
| Scan fala com Helius, Raydium, Jupiter (Token e Price), Birdeye e DexScreener por adaptadores independentes (limite, cota, cache, disjuntor, fallback) | **IMPLEMENTADO, não publicado** (Fase 11) — Raydium, Jupiter e DexScreener conferidos ao vivo; Helius e Birdeye só com chave inválida (não há chave válida no ambiente) |
| Scan calcula preço: referência (contrato do cofre), mercado (pools conferidos, à vista e TWAP), reservas verificadas, liquidez de pool e supply em circulação, com estados e alertas de divergência | **IMPLEMENTADO, não publicado** (Fase 10) — ligado só com `KIRYAT_PRICE` (+ `KIRYAT_POOLS`) no Scan; fonte Birdeye não testada ao vivo (sem chave) |
| Scan localiza pools AMM reais (Raydium/DexScreener/Jupiter como pista + conferência on-chain), reservas, operações, `POOL_NOT_FOUND`; Ident registra o pool após conferir | **IMPLEMENTADO, não publicado** (Fase 09) — ligado só com `KIRYAT_POOLS` no Scan e `KIRYAT_SCAN_URL` no Ident |
| Scan indexa um token transação a transação (holders, supply, criação, queimas, negociações, pools, reconciliação com a rede) | **IMPLEMENTADO, não publicado** — só API (sem tela); demonstrado na mainnet (só leitura) em 2026-12-22. Trocas/pools são inferidos pela variação de saldo. WebSocket, webhooks e Enhanced Transactions: avaliados, não implementados |
| Scan identifica os tokens do registro do Ident (sincronização, validação on-chain, status, histórico, tela) | **IMPLEMENTADO, não publicado** — demonstrado na mainnet (só leitura) em 2026-12-22 com Ident local e identidade de teste; nenhum token tem identidade real publicada |
| Demais integrações (Pool/Vault) | **não conectadas** |
| Publicação | **PENDENTE** — exige servidor com disco; não roda na Vercel como está |

## Pendências consolidadas (o que falta para "tudo real")

1. **Aviso automático do Pix**: a confirmação é manual pelo painel `admin-pix`; um PSP com webhook eliminaria a conferência de extrato.
2. **Entrega dos tokens é manual** (decisão do responsável, 2026-12-21): a tesouraria `D9GJjY…` não precisa de saldo; se um dia a entrega for automática, ela precisa de BDC/VRC/ESCT.
3. **Programa on-chain do swap** + cotação real (substituir tabela fixa).
4. **Provedor KYC automático** (quando contratado).
5. ~~Rótulos "simulado" desatualizados no modal P2P~~ — resolvido em 2026-12-20.
6. Ativar MFA obrigatório p/ admin (checklist em [07-DEPLOY](07-DEPLOY.md#ativar-mfa-admin)).
7. `FACTORY_RPC_URL` dedicado de mainnet (hoje PENDENTE DE VALIDAÇÃO qual RPC está no painel).

## Kiryat Global Price & Supply (programa `kiryat_price`)

**Real, em devnet apenas.** PDA por mint calculada pelo programa a partir das contas do cofre; atualizador no backend (desligado sem `KIRYAT_PRICE_PROGRAM_ID`); cartão no Kiryat Scan (leitura própria do cofre; na mainnet o feed ainda não existe). **Não existe:** valor de resgate publicado (nenhum token `COVERED`: o cofre cobra 2% na venda), integração na Verum Wallet, deploy em mainnet. Ver [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md).
