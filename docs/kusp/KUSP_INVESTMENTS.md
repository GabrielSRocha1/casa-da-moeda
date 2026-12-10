# KUSP Investment Manager — Aplicações financeiras das reservas

Módulo: `backend/src/modules/kusp/investments.service.ts` (classe `KuspInvestmentsService`)
Tabelas: `kusp_investments`, `kusp_investment_events` (`backend/src/db/kusp-schema.ts`)
Rotas: `/api/kusp/investments*` — escrita exige `FINANCE_ADMIN` ou `INVESTMENT_MANAGER`.

O serviço NÃO altera preço de referência, supply nem política de resgate. Integração com
corretoras/bancos para aplicar ou resgatar automaticamente: **Bloqueado por dependência
externa** — tudo é registrado manualmente, com comprovante (`proofRef`) nos eventos com
efeito financeiro.

## Segregação A–F (nunca misturada em um número só)

Conforme o comentário de classe do serviço:

- **A. Caixa imediato** — fica na tesouraria (`KuspTreasuryService.balances`), não aqui.
- **B. Investimento resgatável de imediato/prazo conhecido** — `liquidityClass`
  `IMMEDIATE` ou `SCHEDULED`; no resumo: `redeemableBase` (principal − resgatado).
- **C. Investimento com vencimento futuro** — `liquidityClass = AT_MATURITY`; no resumo:
  `maturingBase`. Nunca conta como liquidez imediata.
- **D. Rendimento efetivamente RECEBIDO** — `receivedYieldBase`; só cresce via
  `recordYieldReceived`, que EXIGE comprovante (`PROOF_REQUIRED`).
- **E. Rendimento estimado/apropriado** — `accruedYieldBase`; marcado por
  `markAccruedYield` (evento `MARK`) e NUNCA apresentado como recebido. Quando um
  rendimento é recebido, o valor recebido é abatido do estimado.
- **F. Recursos comprometidos com resgates** — vive no Redemption Manager
  (`committedToRedemptionsBase` do snapshot de reservas), não nesta tabela.

Valor aplicado vs recebido vs estimado nos campos reais: `principalBase` (aplicado),
`redeemedBase` (quanto do principal já voltou), `receivedYieldBase` (recebido, com prova),
`accruedYieldBase` (estimado), `costsBase` (custos/impostos pagos).

## Campos do investimento (`kusp_investments`)

`assetId` (null = caixa geral), `accountId`, `institution`, `instrument`,
`principalBase`, `currency`, `rateBps` + `rateType` (`CONTRACTED` | `ESTIMATED` — o tipo
diz se a taxa é contratada ou apenas estimada), `startDate`, `maturityDate`,
`liquidityClass` (`IMMEDIATE` | `SCHEDULED` | `AT_MATURITY`), `liquidityDays`
(obrigatório quando `SCHEDULED` — erro `LIQUIDITY_DAYS_REQUIRED`), `riskGrade`
(default `N/A`), `status`, `notes`, `createdBy`.

Validações na criação: `INVALID_PRINCIPAL` (principal <= 0), `LIQUIDITY_DAYS_REQUIRED`,
`MATURITY_REQUIRED` (`AT_MATURITY` sem `maturityDate`).

## Estados do investimento (`kusp_investment_status`)

```
ACTIVE --sweepMaturities (maturityDate <= agora)--> MATURED
ACTIVE/MATURED --redeem (total)--> REDEEMED
DEFAULTED (inadimplência; valor do enum, sem transição automática no serviço)
```

- `redeem` registra resgate parcial/total do principal: `redeemedBase += amount`;
  vira `REDEEMED` quando `redeemedBase >= principalBase`. Erros: `ALREADY_REDEEMED`,
  `INVALID_AMOUNT`, `REDEEM_EXCEEDS` (excede o principal remanescente).
- `summary` e `exposureByInstitution` consideram apenas `ACTIVE` e `MATURED`
  (principal líquido = `principalBase - redeemedBase`).

Eventos (`kusp_investment_events`, kind): `APPLY`, `REDEEM`, `YIELD_RECEIVED`, `FEE`,
`MARK`, `MATURITY` — trilha append-only com `actor`, `amountBase`, `note`, `proofRef`.

## Checagem de política PRÉ-aplicação

A rota `POST /api/kusp/investments` chama `reserve.checkInvestmentAllowed(assetId,
principalBase, institution)` ANTES de criar, quando há `assetId` e `overridePolicy`
não é `true` (override exige justificativa em `notes`). Bloqueios reais:

1. Sem snapshot de cobertura — "calcule a cobertura antes de aplicar";
2. `dataComplete=false` — dados incompletos/desatualizados;
3. A aplicação excede o caixa imediato (`immediateLiquidityBase - amount < 0`);
4. Liquidez mínima: a liquidez imediata RESTANTE após aplicar, em bps das obrigações,
   não pode ficar abaixo de `minImmediateLiquidityBps` da política (default 2000 = 20%);
5. Concentração por instituição: `(exposição atual + aplicação) / eligibleReservesBase`
   em bps não pode exceder `maxInstitutionExposureBps` (default 5000 = 50%).

Se bloqueado, a rota devolve `POLICY_BLOCKED` (400) com as razões concatenadas.

## Vencimentos e alertas (`sweepMaturities`)

Rota `POST /api/kusp/investments/sweep-maturities` (janela default `withinDays = 7`):

- `maturityDate <= agora`: status vira `MATURED`, evento `MATURITY` é gravado e abre
  alerta `investment.matured` (`HIGH`, dedupe pelo id): "venceu em ... e aguarda
  resgate/baixa";
- vence dentro da janela: alerta `investment.maturing_soon` (`WARNING`, dedupe pelo id).

Retorno: `{ matured, maturingSoon }` (contadores).

## Exemplo de request/response

Criar aplicação (valores em unidades-base, escala 2 — `"5000000"` = R$ 50.000,00):

```
POST /api/kusp/investments
{ "assetId": "0b2d4e58-...", "accountId": "6f1c...",
  "institution": "Banco Alfa", "instrument": "CDB pos-fixado",
  "principalBase": "5000000", "currency": "BRL",
  "rateBps": 1150, "rateType": "CONTRACTED",
  "startDate": "2026-12-09T12:00:00Z", "maturityDate": "2027-06-09T12:00:00Z",
  "liquidityClass": "AT_MATURITY", "riskGrade": "AA" }

201 Created
{ "data": { "id": "c3e0...", "status": "ACTIVE", "principalBase": "5000000",
  "currency": "BRL", "liquidityClass": "AT_MATURITY", "rateType": "CONTRACTED",
  "receivedYieldBase": "0", "accruedYieldBase": "0", "redeemedBase": "0",
  "createdBy": "gestor@verum.com" } }
```

Bloqueio pela política de reservas:

```
400
{ "error": { "code": "POLICY_BLOCKED",
  "message": "Aplicação bloqueada pela política de reservas: A liquidez imediata restante (12.00%) ficaria abaixo do mínimo da política (20.00%)." } }
```

Rendimento recebido sem comprovante:

```
POST /api/kusp/investments/c3e0.../yield-received
{ "amountBase": "25000" }

400
{ "error": { "code": "INVALID_INPUT", "message": "proofRef: Required" } }
```

(No serviço, a mesma regra aparece como `PROOF_REQUIRED`: "Rendimento recebido exige
comprovante (proofRef).")
