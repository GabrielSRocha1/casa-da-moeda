# 09 — Testes

> Parte da [documentação oficial](../DOCUMENTACAO.md) · Atualizado em 2026-12-10

## Backend (vitest + supertest; banco PGlite em memória — sem rede, sem Supabase)

```bash
cd backend && npm test          # suíte completa
npx vitest run tests/<arquivo>  # um arquivo
npm run typecheck               # tsc --noEmit
```

| Arquivo | Cobre |
|---|---|
| `api.test.ts` | Infra/segurança (500 genérico, rate limit), tokens/cotações, wallet, fluxo P2P completo (webhooks concorrentes, AUTO_SETTLE, falha on-chain → 502), B2B |
| `auth.test.ts` | Cadastro/login, flags de verificação, recuperação de senha |
| `admin-security.test.ts` | Matriz 401/403 admin, throttle (lock com senha certa → 429), MFA ponta a ponta (enroll/confirm/2 passos/recovery uso único/disable/status), política de senha, logout-all, `MFA_REQUIRED_FOR_ADMIN` |
| `kyc.test.ts` | CPF/CNPJ, submissão/qualificação de documento, revisão admin, gate `KYC_REQUIRED_FOR_P2P` |
| `kusp.test.ts` | RBAC, registry, oráculo (assinatura), tesouraria (idempotência/maker-checker), cobertura, resgates, PoR, auditoria hash-encadeada, API pública |
| `verification.test.ts` | Códigos de e-mail/telefone (TTL, cooldown, tentativas) |
| `cofre-fees.test.ts` / `partnerships.test.ts` | Rotas respectivas |
| `solana-dispatcher.test.ts` / `unit.test.ts` | Unitários (toBaseUnits; money/Pix BR Code/carteira/compliance/máquina de estados) |

- `tests/helpers.ts` (`buildTestApp`): sobe o app com `memory://`, migrations reais,
  seed, rate-limit HTTP desligado, `DISPATCHER_MODE=simulated` (testes NUNCA tocam
  rede/chain).
- **Última execução completa registrada: 2026-12-10 — 145/145 verdes** (10 arquivos).
  Após pequenas adições ao `admin-security.test.ts` no mesmo dia, o arquivo re-rodou
  7/7; **rode a suíte completa antes do próximo release**.

## Supabase legado

```bash
npm --prefix supabase test   # PGlite valida as migrations SQL 001/002 (RLS, papéis, payloads reais)
```

## Frontend

- `frontend/tests/` contém testes Python (`test_site.py`, `test_parceria.py` —
  navegador/payloads) e `mint-logic.test.js`. Execução via `frontend/scripts/run-tests.mjs`.
  **Estado de execução recente: PENDENTE DE VALIDAÇÃO** (não rodados nesta auditoria;
  dependem de Python/Playwright instalados).
- Smoke visual manual: subir `npm run dev` nos dois workspaces e exercitar os fluxos
  (ou screenshots via Chrome headless, como feito para o MFA).

## Programas on-chain

| Projeto | Como | Observação |
|---|---|---|
| `backed-token-factory` (verum_protocol e legados) | `cargo test -p verum_protocol` (unitários de math/invariantes; 44/44 na última execução registrada, 2026-12-06) · Mocha/TS em `tests/` via Anchor (localnet) · scripts `scripts/devnet/` p/ devnet real | `validate-2pct.mjs` é a referência da taxa 2% (10/10). `smoke-verum-4.mjs` usa assinatura ANTIGA do initialize_pool — não usar como referência |
| `mastter-factory` (legado) | `cargo test` (solana-program-test) + `scripts/localnet-e2e.sh` | mantido por histórico |

Build on-chain exige WSL + toolchain correta — ver [07-DEPLOY §8](07-DEPLOY.md).

## Kiryat Scan (`kiryat-scan/`, node:test — sem rede)

```bash
cd kiryat-scan && npm ci && npm test && npm run typecheck   # 641 testes offline
KIRYAT_NETWORKS_FILE=config/networks.public.json npm run smoke   # AO VIVO, nós reais (não roda no CI)
```
Regressões dos defeitos achados em rede real: `tests/live-regressions.test.ts`.

## Kiryat Identity & Trust (`kiryat-identity-trust/`, node:test — sem rede)

```bash
cd kiryat-identity-trust && npm test   # 176 testes offline
npm run e2e:service                    # 17 passos: OAuth servidor-servidor com processo real (sem rede externa)
npm run smoke:proofs                   # ao vivo, só leitura: prova estrutural em cofres reais (mainnet + devnet)
npm run smoke && npm run e2e:live      # AO VIVO: Solana mainnet + fontes de preço reais (não rodam no CI)
```

## Política de testes (obrigatória — ver CLAUDE.md)

1. Toda correção de bug ganha **teste de regressão** (ex.: throttle, MFA, webhooks
   concorrentes já seguem isso).
2. Nunca apagar/afrouxar teste para "fazer passar"; nunca desativar validação de
   segurança para contornar erro.
3. Nunca registrar teste como aprovado sem executá-lo — anote o comando e o resultado
   em [12-HISTORICO](12-HISTORICO-DE-ATUALIZACOES.md).
4. Mudou rota/contrato? Atualize o teste correspondente E o consumidor no frontend.
5. Testes que precisariam de rede/chain real ficam em scripts separados (smoke`*.mjs`),
   nunca na suíte vitest.

## Registro universal de tokens (Fase 05)

- Backend: `tests/registry-ident.test.ts` (46 casos) sobe o Kiryat Ident **real** em HTTP local e exercita registro, reenvio, mint inválido, evento incompleto, falha de comunicação e recuperação.
- Ident: `test/registry-contract.test.js`; Scan: `tests/registry.test.ts` (também com o Ident real).
- Vetores compartilhados: `contratos/kutr/v1/vetores.json`.
- Backend: `tests/registry-creation.test.ts` (Fase 06) — API real do Bit + Ident real: criar → confirmar → registrar, espera pela finalização, reenvio, falha de comunicação, recusas da conferência on-chain, acesso; e o leitor on-chain com contas no layout real do SPL Token/Metaplex.
- Ao vivo (devnet): `cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/fluxo-criacao-devnet.mts` — cria um token novo se a carteira de teste (`integracao/.local/`) tiver SOL de teste; sem saldo, usa um token real já existente do contrato e avisa.
- Scan: `tests/registry-sync.test.ts` (Fase 07) — Ident real em HTTP local: token registrado aparece, mint inválido rejeitado, alteração de metadados detectada, recuperação após falhas, logo validado, status, tela.
- Levantamento ao vivo (somente leitura, Fase 13): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/reconhecimento-externo.ts` — grava `integracao/evidencias/reconhecimento-externo-<data>.json`. Não é teste automatizado: o resultado depende do estado das plataformas no dia.
- Scan: `tests/universal-api.test.ts` (Fase 12) — todos os endpoints da API por token, resposta padrão, `null` no lugar de valor não confiável, validação, limite por cliente, simultâneas, cache/ETag, erros, chave de API, métricas, log sem dado pessoal, sigilo das respostas e OpenAPI (inclusive `docs/openapi.json` igual ao servido; regenerar com `node scripts/export-openapi.ts`).
- Ao vivo (somente leitura, Fase 12): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/api-universal.ts`.
- Scan: `tests/external-providers.test.ts` (Fase 11) — por provedor: disponível, indisponível, chave inválida, limite excedido, dados incompletos; e ainda preço divergente, pool não encontrada, fallback sem Birdeye, Jupiter sem preço, cota do plano, chave nunca exposta, rota de estado.
- Ao vivo (somente leitura, Fase 11): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/provedores-externos.ts`.
- Scan: `tests/price.test.ts` (Fase 10) — rede, pools e provedores simulados (`tests/pools-fixture.ts`): preço de mercado pelas reservas, nada publicado sem pool conferido, nenhum ativo presumido US$ 1, `LOW_LIQUIDITY`, `STALE_PRICE`, `PRICE_DISPUTED` (três causas), pool concentrado, TWAP e salto isolado, x·y=k, referência do cofre (fases 1 e 2) separada do mercado, cofre falso recusado, circulação, profundidade, aritmética sem ponto flutuante, formato de Jupiter/Raydium/DexScreener/Birdeye, API. Ident: `test/scan-price-source.test.js`.
- Ao vivo (mainnet, só leitura, Fase 10): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/motor-de-preco.ts`.
- Scan: `tests/pools.test.ts` (Fase 09) — fontes e rede simuladas: pool aceito só após conferência on-chain, recusas (conta inexistente, dono que não é AMM, programa diferente do informado, par sem o token, mints fora do estado, cofre de outro mint, cofres ambíguos, fontes divergentes), `POOL_NOT_FOUND` × `UNAVAILABLE`, pool conhecido relido sem a fonte, separação pool × cofre × carteiras × supply sem dupla contagem, compras/vendas/liquidez sem duplicar, relação com o mint oficial, formato das respostas de Raydium/DexScreener/Jupiter, API. Ident: `test/pool-discovery.test.js` — busca no Scan, conferência própria, recusas e `POOL_NOT_FOUND`.
- Ao vivo (mainnet, só leitura, Fase 09): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/pools-amm.ts [MINT]`.
- Scan: `tests/indexer-token.test.ts` (Fase 08) — cadeia simulada no formato do RPC: derivação, índice por token, só finalizado, mint inválido, interrupção (queda do RPC e gravação cortada), paginação, ordem no slot, reconciliação, reorganização no motor de blocos, API.
- Ao vivo (mainnet, só leitura, Fase 08): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/indexador-token.ts [MINT]`.
- Ao vivo (mainnet, só leitura, Fase 07): `cd kiryat-scan && node --disable-warning=ExperimentalWarning ../integracao/identidade-no-scan.ts` (`--serve` deixa o Scan em 127.0.0.1:8190 para ver a tela).
- Ao vivo (mainnet, só leitura): `cd backend && node --import tsx ../integracao/registro-ao-vivo.mts`.

## Homologação final (Fase 14)

Última execução completa de todas as suítes e dos ensaios ao vivo: **2026-12-22**, resultados em [RELATORIO_TESTES.md](RELATORIO_TESTES.md).

## Kiryat Global Data API (2026-12-22)

| Suíte | Comando (a partir de `backend/`) | Resultado em 2026-12-22 |
|---|---|---|
| `tests/globaldata.test.ts` (48 testes; fixtures em `tests/globaldata-fixtures.ts`) | `npm test` | suíte completa 293/293 |
| SDK (`sdk/kiryat-global-data/test`, contra a API em porta local) | `npx vitest run --root ../sdk/kiryat-global-data` | 7/7 |
| Tipos do SDK | `npx tsc -p ../sdk/kiryat-global-data --noEmit` | sem erros |
| Sandbox devnet (rede real, somente leitura) | `DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/global-data-devnet.mts` | 26 verificações ok |

Os testes de unidade usam contas com o layout binário real e uma fonte on-chain simulada (sem rede). O que cada teste cobre e o que **não** foi provado estão em [KIRYAT_GLOBAL_DATA_API.md §8](KIRYAT_GLOBAL_DATA_API.md).

## Kiryat Global Price (2026-12-22)

| Suíte | Comando | Resultado em 2026-12-22 |
|---|---|---|
| Programa | `bash kiryat-price/_wsl.sh test` (WSL) | 13/13 |
| Backend (feed, atualizador, rota) | `npx vitest run tests/globaldata-feed.test.ts` | 13/13 (suíte completa 306/306) |
| SDK | `cd backend && npx vitest run --root ../sdk/kiryat-global-data` | 8/8 |
| Scan | `node --test tests/global-price.test.ts` | 5/5 (suíte completa 650/650) |
| Devnet ao vivo | `integracao/kiryat-price-devnet.mts` | 33 verificações ok |
| Mainnet, só leitura (2026-12-28) | `integracao/kiryat-price-mainnet.mts` (sem `--enviar`) | 9 verificações ok (rede, cofre e 2 mints); simulação e envio não exercitados: o programa não existe na mainnet |

O que não foi provado ao vivo está em [KIRYAT_GLOBAL_PRICE.md](KIRYAT_GLOBAL_PRICE.md) §3 e §5.

## Kiryat Global Connect (2026-12-28, Fase 3)

| Suíte | Comando | Resultado em 2026-12-28 |
|---|---|---|
| Registro e API | `cd kiryat-connect && npm test` (executado como `node --test test/registry.test.js test/api.test.js`) | 19/19 |
| Fase 4: registro, API e motores de dados | `node --test test/registry.test.js test/api.test.js test/engines.test.js` | 37/37 |
| Fase 4: teste de mutação | 3 defeitos introduzidos de propósito (filtro de número, bloqueio sem rede, taxa de venda) | 5 testes falharam, como esperado; código restaurado, 37/37 |
| Fase 4: 12 rotas de dados ao vivo, mainnet (USDV) | `node src/main.js` local + `curl` | 200 em todas; preço 1, resgate 0,98, circulante 1,96, reserva 1,96, cobertura 100,00%: iguais ao Scan e ao Ident |
| Fase 4: rotas de dados ao vivo, devnet | idem, `KIRYAT_CONNECT_CLUSTER=devnet` | caminho emissor + pool (Token-2022) e cofre com preço 0,001: 200, contas coerentes |
| Varredura real, mainnet | `node scripts/discover.js --csv` com RPC público e Ident de produção | 2 tokens (USDV, TRC), 0 rejeitados, ambos `verified` |
| Varredura real, devnet | idem, `KIRYAT_CONNECT_CLUSTER=devnet` | 8 tokens (7 do cofre, 1 do caminho emissor + pool), 1 conta antiga rejeitada |
| Serviço de ponta a ponta | `node src/main.js` local contra a mainnet, 7 chamadas HTTP | respostas 200/404/405 como esperado |
| Correções pós-Fase 4: Global Connect | `node --test test/registry.test.js test/api.test.js test/engines.test.js` | 38/38 (teste novo: nenhum endereço administrador em nenhuma rota) |
| Correções pós-Fase 4: Scan `global-price` | `node --test tests/global-price.test.ts` | 6/6 |
| Correções pós-Fase 4: Scan, suíte completa | `node --test tests/*.test.ts` | 657/658; a única falha foi o teste que compara `docs/openapi.json` com o servidor, rodado antes de regerar o arquivo; depois de `scripts/export-openapi.ts`, o arquivo desse teste passou inteiro |
| Fase 5: suíte completa do Global Connect | `node --test test/registry.test.js test/api.test.js test/engines.test.js test/public.test.js` | 50/50 |
| Fase 5: serviço ao vivo, mainnet | `node src/main.js` local com arquivo de chaves e limite 12 | `market/prices`, `market/overview`, `price/history` (1 ponto gravado), `identity`, `docs` e `openapi.json`: 200; 429 com `Retry-After` ao passar do limite; chave errada: 401 |
| Máscara de carteira: Ident, suíte completa | `cd kiryat-identity-trust && node --test test/*.test.js` | 219/219 depois da mudança; `test/api.test.js` com o teste novo 28/28 |
| Máscara de carteira: Global Connect | `node --test` (4 arquivos) | 50/50 |
| Fase 6: suíte do Global Connect | `node --test` (4 arquivos) | 51/51 |
| Fase 6: supply em um número, mainnet | serviço local, `supply/circulating` e `supply/total` do USDV | `1.96` e `18000000000000`; igual à rota `circulation` |
| Fase 6: levantamento externo | `node scripts/external-recognition.js USDV=… TRC=…` | controle (USDC) reconhecido nas 6 consultas; USDV e TRC só na Jupiter (`INDEXED`), sem preço |
| Fase 7: suíte do Global Connect | `node --test` (5 arquivos) | 65/65; teste de mutação: 3 defeitos injetados → 5 falhas, código restaurado |
| Fase 7: serviço ao vivo, mainnet | serviço local com área administrativa em porta própria | sem chave 401; com chave 200; área administrativa ausente da porta pública (404); 2 tokens lidos, cobertura 100,00% nos dois, 3 fontes funcionando, 0 alertas |
| Fase 8: suíte do Global Connect | `cd kiryat-connect && npm test` | 70/70 |
| Fase 8: Kiryat Scan, suíte completa | `cd kiryat-scan && npm test` | 658/658 |
| Fase 8: Kiryat Ident, suíte completa | `cd kiryat-identity-trust && npm test` | 220/220 |
| Fase 8: todas as rotas ao vivo, mainnet | serviço local, rotas do OpenAPI para USDV e TRC | 46 pedidos, todos 200 |
| Fase 8: consistência com Scan e Ident | `node scripts/consistency-check.js` | 12 comparações, 12 iguais |
| Produção (29/12/2026): rotas documentadas em `api.kiryatbit.com` | 46 pedidos, USDV e TRC | todos 200; carteira administradora só mascarada |
| Produção: proteções | `/admin`, `POST`, `DELETE`, `/.env`, `http://` | 404, 405, 405, 404, 301 |
| Produção: consistência com Scan e Ident | `node scripts/consistency-check.js --connect https://api.kiryatbit.com` | 12 comparações, 12 iguais |
| Depois da correção do log | `cd kiryat-connect && npm test` | 71/71 |
