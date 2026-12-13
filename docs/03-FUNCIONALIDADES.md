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
| Ordem com cotação travada, TTL 15 min, idempotência | **Real** | `p2p_orders` + eventos append-only |
| Gate de KYC aprovado | **Real (flag)** | `KYC_REQUIRED_FOR_P2P` (confirmar valor em prod — PENDENTE DE VALIDAÇÃO) |
| QR/copia-e-cola Pix | **Simulado** | `SimulatedPixProvider` é o ÚNICO provider — BR Code sandbox; **nenhum PSP real integrado** |
| Confirmação de pagamento | **Manual/externa** | `PATCH /api/p2p/orders/:id/status` com `x-webhook-secret` |
| Entrega do token na carteira | **Condicional** | `SolanaTokenDispatcher` (transferência SPL REAL) só com keypair da tesouraria; sem ela, `Simulated` (hash falso). Em produção a tesouraria `D9GJjY…` está configurada (mainnet) |
| Rótulos da UI | **Inconsistente** | Modal ainda diz "Transação simulada" mesmo quando o hash é real — corrigir rótulo (pendência de UI) |

## Cofre de cunhagem (vault/verum_protocol)

| Funcionalidade | Estado | Detalhe |
|---|---|---|
| Criar token+pool (supply 100% pré-cunhado, mint authority queimada, metadata Metaplex) | **Real (devnet)** | `contrato.html` → `/api/factory/pool-tx` → usuário assina; validado on-chain |
| Comprar/vender no cofre (2 fases; taxa 2% = 1% Casa + 1% split) | **Real (devnet)** | `buy-tx`/`sell-tx` não-custodial; `validate-2pct.mjs` 10/10 |
| Histórico do pool / holders / distribuição | **Real** | `GET /api/factory/pool/:mint/history` (EventParser) e `GET /api/holders/:mint` |
| Compra custodial (hot wallet compra p/ usuário) | **Real (gated)** | `POST /api/factory/buy` com webhook secret |
| Operação em **mainnet** pela UI | **Pendente** | Programa DDR4r… LIVE e backend prod aponta p/ ele, mas `contrato.html` mantém default devnet + `mainnetBlocked()` — atualizar UI é a pendência |
| Taxas do cofre (config off/única/evolutiva por mint) | **Real** | `/api/cofre-fees` (write-once por mint) |

## Swap (painel da home)

| Parte | Estado | Detalhe |
|---|---|---|
| Cotação/regra anti-drenagem | **Simulado** | Tabela de ativos hardcoded em `otc-panels.js` (rotulado "SIMULAÇÃO"); motor BigInt validado por testes de propriedade |
| Execução p/ moedas de pool | **Real (devnet)** | Usa `buyToken/sellToken` atômicos do cofre |
| Execução p/ demais ativos | **Parcial** | Só a perna de pagamento (`payCasa`) é real; entrega é "demo" declarada |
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
| Saque (SOL/SPL da carteira do usuário) | **Real (devnet)** | `WalletActions.transferSol/transferToken` |
| B2B: solicitação de token / parceria | **Real** | Grava `business_token_requests`/`business_applications`; emissão é manual |
| Página do contrato restrita | **Real** | Gate `GET /api/access/contrato` + links ocultos |
| i18n PT/ES/EN | **Real** | `i18n.js` |
| Lastro bancário (release por saldo em conta, atestação M-de-N) | **Parcial (não wired)** | Código on-chain no `verum_protocol::pool` + demo localnet; **módulo backend `bank-reserve` NÃO está em `src/modules`** (só scripts). Não é funcionalidade de produção |
| Cunhagem Token-2022 customizável (aba antiga) | **Removido** | Commit `bbb57c0` removeu as 3 camadas; tabelas `token_configs` órfãs no banco |

## Pendências consolidadas (o que falta para "tudo real")

1. **PSP Pix real** (Asaas/Efí/MP…) — interface pronta (`PaymentProvider`), falta integração + webhook assinado.
2. **UI mainnet** no `contrato.html` (default + desbloquear escrita) — backend já está em mainnet.
3. **Programa on-chain do swap** + cotação real (substituir tabela fixa).
4. **Provedor KYC automático** (quando contratado).
5. **Rótulos "simulado"** desatualizados no modal P2P.
6. Ativar MFA obrigatório p/ admin (checklist em [07-DEPLOY](07-DEPLOY.md#ativar-mfa-admin)).
7. `FACTORY_RPC_URL` dedicado de mainnet (hoje PENDENTE DE VALIDAÇÃO qual RPC está no painel).
