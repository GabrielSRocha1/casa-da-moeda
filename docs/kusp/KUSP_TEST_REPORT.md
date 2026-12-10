# KUSP — Relatório de Testes

Release v1.0.0 — 2026-12-09.

## Resultado geral

| Verificação | Resultado |
| --- | --- |
| Suíte completa do backend | 149/149 testes passando |
| Testes pré-existentes | 126, sem regressão |
| Testes novos do KUSP (`backend/tests/kusp.test.ts`) | 23, todos passando |
| Typecheck (TypeScript) | OK |
| Build | OK |

Os 23 testes do KUSP rodam contra a aplicação completa (`buildTestApp` + supertest), exercitando as rotas HTTP reais com autenticação e RBAC — não são testes unitários isolados. Configuração de teste: `KUSP_SUPERADMIN_EMAILS` com dois superadmins, `KUSP_ORACLE_SECRET_KEY` (seed Ed25519 fixa de teste) e `KUSP_APPROVAL_THRESHOLD_BASE = "50000000"` (500.000,00 em escala 2).

## Cenários cobertos pelos 23 testes (describes e its reais)

### KUSP — RBAC (2)

1. sem token → 401; usuário sem papel → 403
2. superadmin (via env) acessa e concede papel AUDITOR a outro usuário — e o AUDITOR lê, mas não escreve (POST /issuers → 403)

### KUSP — Registry e multichain (cadastro) (1)

3. cria emissor, ativo e deployment na rede devnet seedada — inclui: assetCode duplicado → 409; deployment duplicado (mesmo ativo + mesma rede) → 409; supply manual com `source: "manual"`; ativação do ativo

### KUSP — Oráculo de preço de referência (3)

4. publica preço assinado (Ed25519) e verifica a assinatura de forma independente (assinatura adulterada → inválida)
5. publicação com validade curta vira STALE (nunca entregue como válida)
6. API pública expõe preço com aviso de que não é cotação de mercado

### KUSP — Tesouraria (verificação de titularidade, idempotência, maker-checker) (3)

7. conta não verificada não aceita movimentação (erro `ACCOUNT_NOT_VERIFIED`)
8. verifica a conta (exige nota), registra depósito e confirma com comprovante — inclui idempotência por `Idempotency-Key` e confirmação sem comprovante → 400
9. saída grande exige aprovação de pessoa DIFERENTE (sem auto-aprovação) — `APPROVAL_REQUIRED` e `SELF_APPROVAL` → 403

### KUSP — Cobertura (Reserve Manager) (3)

10. calcula cobertura separando obrigações, caixa, investimentos e trânsito (coverageBps = 10000, supply manual anotado)
11. política bloqueia investimento que derruba a liquidez mínima (`POLICY_BLOCKED`)
12. investimento dentro da política é aceito; rendimento estimado ≠ recebido (recebido exige comprovante)

### KUSP — Resgates (máquina de estados) (4)

13. solicita resgate com preço travado e detecta duplicidade (duplicata em <10min sem Idempotency-Key → 409)
14. transição inválida é rejeitada; fluxo review → aprovação reserva recursos (`reservedMovementId`)
15. pagamento exige comprovante; tokens retornam ao cofre (nunca burn); PAID é estado final
16. resgate acima da liquidez vai para AWAITING_LIQUIDITY (nunca aprova descoberto)

### KUSP — Proof of Reserves (3)

17. ATTESTED exige attestor; AUDITED exige auditor + documentos (ambos → 400 sem os campos)
18. gera relatório DECLARED assinado e publica; API pública distingue o nível
19. API pública nunca apresenta ausência de relatório como cobertura (`reserves: null` + notice)

### KUSP — Auditoria (hash encadeado) (1)

20. trilha registra as operações e a cadeia de hashes é íntegra (`audit/verify-chain` → ok)

### KUSP — API pública (transparência) (3)

21. lista ativos com redes oficiais e aviso sobre preço de referência
22. supply público distingue dado on-chain de declarado (verified=false p/ manual)
23. status público expõe a chave do assinador para verificação independente

## O que NÃO está coberto

| Lacuna | Situação |
| --- | --- |
| Integrações bancárias reais (extratos, Pix/TED reais, conciliação automática com o banco) | Bloqueado por dependência externa — movimentações e comprovantes são registrados manualmente (`proofRef`) nos testes |
| Sync de supply em redes EVM (`family: "evm"`) | Bloqueado por dependência externa — os testes usam apenas a chain seedada `solana-devnet` com supply manual; `sync-supply` on-chain real não é exercitado na suíte |
| E2E de navegador (painel administrativo / página de transparência) | Pendência — não há páginas frontend do KUSP no repositório nesta versão; toda a cobertura é via API HTTP (supertest) |
| Atestação/auditoria independente real de PoR | Pendência operacional — os níveis `ATTESTED`/`AUDITED` são validados quanto a campos obrigatórios, não quanto ao processo externo |

Esses pontos não invalidam os resultados acima: tudo o que depende apenas do backend está testado de ponta a ponta na camada HTTP.
