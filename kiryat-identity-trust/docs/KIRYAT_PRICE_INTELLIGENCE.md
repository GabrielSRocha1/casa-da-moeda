# Price Intelligence

Seis categorias **sempre separadas**; nenhuma é preenchida por padrão e **não existe preço default de US$ 1**.

1. **Nominal** — valor declarado pelo emissor (`declared_nominal`).
2. **Resgate contratual** — valor e condições previstos em contrato.
3. **Mercado** — agregado de cotações observadas.
4. **Referência calculada** — só com ≥ 2 fontes frescas que não compartilhem o mesmo pool.
5. **Estimado** — exige relatório de reservas publicado e atual + valor de resgate declarado; sempre `isEstimate: true`.
6. **Preço do cofre** (`vaultPrice`, `kind: "vault_policy"`) — o preço que o contrato do cofre pratica, lido na rede pelo Kiryat Scan (fonte `kiryat-scan`, método `vaultQuote`). É uma política do ativo: **não** é preço de mercado nem valor líquido de resgate (a venda ao cofre desconta taxa, informada em `sellFeeBps`). Some quando o cofre está pausado, quando o token não tem cofre ou quando a leitura passa de 15 min (`STALE_VAULT_PRICE`).

**`displayPrice`** não é uma sétima grandeza: aponta qual das acima uma tela deve usar para avaliar um saldo — `marketPrice` quando existe; senão `vaultPrice` — sempre com o `kind` de origem (`market` ou `vault_policy`). Sem nenhuma das duas, é `null`. O preço do cofre nunca entra em `marketPrice`, `referencePrice` nem em `confidence`.

Em produção: ligado desde 2026-12-24 com `KIRYAT_PRICE_SOURCES=kiryat-scan` e `KIRYAT_SCAN_URL=https://scan.kiryatbit.com` no ambiente do Ident (conferido por HTTP em 2026-12-28). Sem essas duas variáveis a rota responde `NO_SOURCES_CONFIGURED`.

## Agregação (`aggregateQuotes`)
Descarta cotações: velhas (> 15 min), com liquidez < US$ 1.000, não-USD, do futuro, ou outliers (> 10% da mediana com ≥ 3 fontes). Cada cotação guarda fonte, horário, metodologia, pool e liquidez. Confiança: `none` / `low` / `medium` / `high`.

## Fontes
Adapters HTTP para GeckoTerminal, DexScreener e CoinGecko; qualquer função com a interface `{ id, fetch(token) }` pode ser injetada. Não há dependência de fonte única. **Testados apenas com respostas simuladas** — nenhuma chamada real foi feita.

## Falhas
Se a atualização falha, o último snapshot bom é mantido e a resposta traz o aviso `LATEST_REFRESH_WITHOUT_USABLE_QUOTES`. Sem cotação utilizável, `marketPrice` é `null`.
