# Publicação e descoberta externa

Plataformas modeladas (`GET /api/v1/platforms`): MetaMask / token lists, CoinGecko, CoinMarketCap, GeckoTerminal, explorers, outras carteiras e provedores. Os checklists são **genéricos**; critérios atuais devem ser confirmados diretamente com cada plataforma.

## Ciclo
`draft → prepared → submitted → under_review → approved | rejected | withdrawn`.
- `submitted` exige referência da submissão.
- `approved` exige `evidenceUrl` pública.
- `integrationConfirmed` exige teste real de integração com resultado `passed` e evidência.
- O pacote de submissão (`buildPackage`) reúne identidade, metadados, manifesto e links verificáveis.

## Afirmações públicas
`externalRecognition` na API lista apenas listagens aprovadas com evidência. **Nenhuma plataforma é declarada como reconhecendo o token automaticamente.** Até esta entrega, nenhuma submissão real foi feita.

## Lista de tokens
`GET /api/v1/lists/token-list/{rede}` publica somente tokens verificados com metadados conferidos; plataformas decidem se a consomem.
