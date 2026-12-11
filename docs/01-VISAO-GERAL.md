# 01 — Visão Geral

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## O que é

**Casa da Moeda Master Digital** (marca pública: **Kiryat Bit**) é uma plataforma de
*utility tokens* comunitários na Solana, com auto-custódia como princípio: os ativos vão
para a carteira do próprio usuário (Verum Wallet/Phantom); a plataforma e o backend não
movem fundos do usuário.

- **Produção:** https://www.kiryatbit.com (Vercel; site estático + API no mesmo domínio)
- **Repositório:** https://github.com/GabrielSRocha1/casa-da-moeda

## Blocos de negócio

| Bloco | O que entrega | Estado real (ver [03-FUNCIONALIDADES](03-FUNCIONALIDADES.md)) |
|---|---|---|
| **Ativos nativos** | BDC (Bode Coin), VRC (Verum Coin), ESCT (Escoteiros Coin) — SPL tokens reais na mainnet, preços ao vivo (Jupiter→DexScreener) | Real |
| **Mesa OTC / Compra com Pix** | Ordem P2P com cotação travada, QR Pix, entrega na carteira do comprador | Ordem/cotação reais; **provedor Pix simulado**; entrega on-chain condicional a keypair da tesouraria |
| **Cofre de cunhagem (vault)** | Criação de token + pool com supply 100% pré-cunhado, 2 fases de preço, taxa fixa 2% (1% Casa + 1% até 2 carteiras) | On-chain real em **devnet** (programa `verum_protocol`); mainnet deployada mas UI de escrita ainda bloqueada |
| **Swap no painel** | Troca token↔stable com regra anti-drenagem | Cotação **simulada** (dados fixos); execução real só para moedas de pool |
| **KUSP** | Protocolo de stablecoins (registry, tesouraria, reservas, resgates, Proof-of-Reserves, transparência pública) | Real no backend (dados declarados pelo operador; assinatura Ed25519 opcional) |
| **KYC** | CPF/CNPJ + documento + selfie, revisão manual por admin | Real (manual por default; provedor automático plugável) |
| **Autenticação/segurança** | Conta própria (scrypt), sessões Bearer, MFA TOTP, anti força bruta, auditoria | Real (ver [08-SEGURANCA](08-SEGURANCA.md)) |
| **B2B / Parcerias** | Formulário de solicitação de token institucional | Real (grava solicitação; emissão é processo manual) |

## Identidade on-chain (resumo)

| Programa | ID | Rede | Papel |
|---|---|---|---|
| `verum_protocol` | `2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG` | devnet | Programa unificado em uso (issuer+hook+pool+vault) |
| `verum_protocol` | `DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn` | **mainnet** | Mesmo binário, deployado 2026-12-10; backend de produção já aponta p/ ele |
| `mastter_factory` | `BC3WUYCqQiBPW2MiBeJjQrRrHBjfZsQfdGzvvEbKy5p7` | devnet | Versão antiga do cofre (superada pelo verum_protocol) |

Tokens nativos (mainnet): BDC `AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9`, VRC
`42NcQ9VEaWe8WaKFdbDxqLXsJTqPj2gMArAk7c5ZkgxY`, ESCT
`Ctauy54NbyabVqGXHuY5wwVEAh29mGhh5KGfif5jppZt` (fonte da verdade:
`backend/src/config/constants.ts`).

## Estado atual (2026-12-10)

- Produção publica da branch **`feat/backend-onchain-bridge`** (não da `main` — ver [07-DEPLOY](07-DEPLOY.md)).
- Backend de produção opera **factory em mainnet** (`/api/factory/status` → DDR4r…), mas o
  `contrato.html` ainda tem `NETWORK='devnet'` como default e bloqueia escrita em mainnet
  (`mainnetBlocked()`) — **pendência registrada** em [03-FUNCIONALIDADES](03-FUNCIONALIDADES.md).
- MFA implementado ponta a ponta; obrigatoriedade para admin desligada até os admins
  cadastrarem autenticador (`MFA_REQUIRED_FOR_ADMIN=false`).

## Público e acesso

- Páginas públicas: home (`index`), `transparencia`, `termos`, `privacidade`, `login`.
- Logado: ações da Mesa OTC/swap/saque, `seguranca` (MFA).
- Restritas por e-mail (env): `contrato` (`CONTRATO_EMAILS`), admin KYC (`ADMIN_EMAILS`),
  KUSP (RBAC por papel; superadmin por `KUSP_SUPERADMIN_EMAILS`→fallback `ADMIN_EMAILS`).

## Documentos irmãos

Arquitetura: [02](02-ARQUITETURA.md) · Funcionalidades: [03](03-FUNCIONALIDADES.md) ·
Banco: [04](04-BANCO-DE-DADOS.md) · APIs: [05](05-APIS-E-INTEGRACOES.md) · Config:
[06](06-CONFIGURACOES.md) · Deploy: [07](07-DEPLOY.md) · Segurança: [08](08-SEGURANCA.md)
· Testes: [09](09-TESTES.md) · Operação: [10](10-OPERACAO-E-MANUTENCAO.md) · Erros:
[11](11-ERROS-E-SOLUCOES.md) · Histórico: [12](12-HISTORICO-DE-ATUALIZACOES.md) ·
Decisões: [13](13-DECISOES-TECNICAS.md) · Rollback: [14](14-RECUPERACAO-E-ROLLBACK.md)
