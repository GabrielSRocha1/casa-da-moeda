# Verificação ao vivo e correções — Kiryat Identity & Trust

## Rotas de serviço (2026-12-22)

- `npm test`: **156/156** (5 casos novos em `test/service-routes.test.js`, incluindo o fluxo completo pela API: candidato → evento → consulta do Scan → carteira assinada → atestado → decisão de operador → prova por PDA concluída → promoção por operador).
- `npm run e2e:service`: 17/17, sem regressão.
- **Não testado:** nenhum cliente real chama estas rotas ainda (o lado do Kiryat Bit e do Scan são as próximas etapas); o fluxo completo usa leitor de teste para a rede — a leitura real de cofres foi conferida à parte em `smoke:proofs`.

## Provas de controle por PDA e multisig (2026-12-22)

- `npm test`: **151/151** (14 casos novos em `test/control-proofs.test.js`).
- `npm run smoke:proofs` — **ao vivo, somente leitura**, contra 4 cofres reais do `verum_protocol` (2 na mainnet, 2 na devnet): em todos o endereço derivado bateu com a conta real e as 6 checagens estruturais passaram; administrador do cofre e autoridade de atualização do programa lidos da rede. Layout do carregador atualizável conferido nos dois programas.
- **Não testado ao vivo:** o passo final da prova (administrador = carteira assinada de emissor cadastrado), porque exige a assinatura do dono da carteira; multisig com conta real (só com leitor de teste); conferência de transação de criação real.
- **Achado:** existem 2 cofres na mainnet (TRC e USDV), administrados pela carteira de deploy. A documentação do site dizia que nenhum pool havia sido criado em mainnet.

## Papéis, proveniência e histórico de autoridades (2026-12-22)

- `npm test`: **137/137** (8 casos novos em `test/roles-provenance.test.js`).
- `npm run smoke` (Solana mainnet, BDC/VRC/ESCT): saída 0, contrato `verified`, zero divergências — a conferência ao vivo não regrediu.
- Falha achada pelo teste e corrigida na etapa: CPF formatado (`529.982.247-25`) e com prefixo (`cpf-52998224725`) eram aceitos como referência opaca do atestado.
- **Não testado ao vivo:** mudança real de autoridade num token (só com leitor de teste); a proveniência ainda é só declarada — a conferência on-chain dela entra na etapa 3.3.

## Autenticação servidor-servidor (2026-12-22)

- `npm test`: **129/129** (18 casos novos em `test/service-auth.test.js`: fluxo feliz, scopes, JWKS, 14 assertions forjadas — `alg=none`, HS256 com a chave pública, chave trocada, `aud` errado, expirada, futura, longa demais, sem `jti` —, replay, corte pós-reinício, adulteração do access token, revogação imediata inclusive no mesmo segundo, rotação, separação entre sessão de operador e credencial de serviço, HTTPS obrigatório, serviço desligado, limite de taxa, OpenAPI).
- `npm run e2e:service`: **17/17** com o servidor real em processo separado e HTTP de verdade (cadastro pelo painel com OTP, token, rota de serviço, reinício, revogação, auditoria, arquivo de dados sem chave privada nem token).
- **Não testado:** atrás de um proxy TLS real; nenhum cliente real (Bit/Scan) usa a credencial ainda.

Data: **2026-12-22**. Comandos: `npm test` (111/111), `npm run smoke` (saída 0) e `npm run e2e:live` (21/21 passos),
os dois últimos contra a **Solana mainnet** (RPC público) e as APIs públicas reais do GeckoTerminal e do DexScreener.

## O que foi lido da rede

| Token | Mint | Padrão | Nome / símbolo / decimais | Supply (bruto) | Autoridades ativas |
|---|---|---|---|---|---|
| BDC | `AeAQdg…7dH9` | SPL Token | BodeCoin / BDC / 9 | 603581748120492190 | atualização de metadados: `13hnHL7H…D9M8` (mint e freeze: nenhuma) |
| VRC | `42NcQ9…gxY` | SPL Token | Verum / VRC / 9 | 199999999873903194 | mint, freeze e atualização: `GDTNBsfM…ZrzS` |
| ESCT | `Ctauy5…ppZt` | SPL Token | Escoteiros / ESCT / 9 | 1999999379370785963 | atualização de metadados: `7xPaK9Kf…E8th` (mint e freeze: nenhuma) |

Os três conferem com o cadastro (contrato `verified`, zero divergências), os metadados vêm da conta Metaplex e estão
marcados como **mutáveis**. Nenhum foi promovido: o emissor não tem domínio nem carteira verificados, então o resultado
correto é `pending_verification` com os bloqueios `ISSUER_NOT_TECHNICALLY_VERIFIED` e `ISSUER_CONTROL_NOT_PROVEN`.
Um cadastro do VRC com nome e símbolo errados resultou em contrato `failed`, como esperado.

Preço (fontes reais): BDC — GeckoTerminal US$ 0,0042 com ~US$ 1.050 de liquidez (única fonte → confiança baixa, sem preço
de referência); VRC e ESCT — cotação descartada por liquidez baixa; DexScreener não tem par para nenhum dos três.
O GeckoTerminal gratuito responde 429 em consultas seguidas.

Fluxo exercitado no servidor real (processo separado, arquivo de dados em disco): login com chave + TOTP, criação de
emissor, cadastro, verificação de contrato, recusa de manifesto para token não verificado, recusa de reserva "confirmada"
digitada, atualização de preço, API pública, página pública, OpenAPI e persistência após reiniciar o processo.

**Não verificado ao vivo:** verificação de domínio e de carteira por assinatura (dependem do responsável), promoção a
`verified`, publicação de manifesto, publicação de metadados em armazenamento externo, relatório de reservas com saldo
on-chain real, leitores EVM, CoinGecko, integrações com os outros produtos (todas `not_connected`), carga.

## Falhas da versão original corrigidas (todas com teste)

1. **"Verificado" não ligava o token ao emissor.** Bastava ser um mint com os mesmos decimais. Agora exige que uma
   autoridade ativa lida da rede seja carteira do emissor verificada por assinatura (`control.proven`); atestação manual
   de carteira não conta. O supply digitado é substituído pelo lido da rede e deixa de ser editável.
2. **Reserva "confirmada" fabricável.** Item digitado com `source: bank_api` + `providerConfirmed` virava "banco
   confirmado". Agora a API só aceita `manual`/`promise`; "confirmado" exige item gravado pelo leitor on-chain ou por
   adapter conectado. Saldo on-chain só conta se a posse do endereço foi provada por assinatura (evidência digitada não
   basta) e os decimais do ativo são lidos da rede.
3. **Cobertura com denominador escolhido pelo operador** (`eligibleTokens`). A cobertura oficial passou a ser sobre todos
   os tokens emitidos (supply da rede); o número sobre "elegíveis" ficou só informativo. Sem contrato verificado não há cobertura.
4. **Desvio de permissão** no evento `token-issued`: promovia e publicava manifesto sem a permissão de publicação nem OTP.
   Agora só promove se quem chamou pode verificar tokens e nunca publica manifesto.
5. **Requisição malformada (`GET //`) derrubava o processo.** Responde 400; o handler não propaga exceção.
6. **`npm start` não subia no Windows** (comparação de `import.meta.url`) e exigia `chmod 600` inexistente no Windows.
7. **IP do cliente forjável** via `X-Forwarded-For` (burlava limite de taxa e bloqueio de login). Usa a entrada do proxy confiável.
8. **Veredito público ignorava o emissor**: token de emissor suspenso/revogado saía como `official_verified`.
9. **Solana sem DAS não lia nome/símbolo/autoridade** de tokens SPL clássicos (os três do projeto): lê a conta Metaplex direto do RPC.
10. Sem `KIRYAT_DATA_FILE` o servidor agora avisa que os dados ficam só em memória.

## Limites que continuam valendo

- **Persistência** em arquivo JSON único, sem lock entre processos: uma instância, com backup. Não roda em serverless.
- OTP de confirmação sem limite de tentativas por sessão (há limite de taxa por IP); rotação da chave de assinatura sem rota.
- Com um único armazenamento configurado, a redundância mínima de metadados cai para 1.
- Selo de auditoria independente e estado "listado" aceitam evidência em texto (a Kiryat não valida o conteúdo).
- GeckoTerminal/DexScreener usam a hora da consulta como data da cotação.
- `unitValueUsd` dos itens de reserva é declarado pelo operador (com base de valoração obrigatória).
- Reconhecimento jurídico: nenhum. Sem auditoria ou teste de intrusão independentes.
