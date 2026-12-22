# Prova de Reservas e Passivos

## Classes de evidência (derivadas pelo sistema, nunca informadas pelo operador)
`onchain_verified` > `bank_confirmed` > `reported` > `pending_transfer`. Promessas/transferências pendentes **não** entram como reserva confirmada.

## Regras
- O detentor on-chain deve ser endereço **verificado** do token (`reserve`/`vault`/`treasury`).
- `valuationBasis` obrigatório (`market`, `contractual`, …): sem valor implícito.
- Duplicatas mantêm a evidência de maior ranking; `sameFundsAs` evita dupla contagem.
- Cálculo em BigInt (escala 1e6); cobertura em pontos-base: confirmada, disponível, confirmada+reportada e versus emitido.
- `proofLevel`: `insufficient` · `wallet_balances_only` · `partial` · `verified_scope`.
- **Saldo de carteira não é prova completa de reservas**; passivos não declarados deixam o escopo parcial.
- Auditoria independente: `evidenced` só com auditor, SHA-256 do relatório (64 hex), URI https, data e declaração de independência.
- Relatório publicado é assinado (manifesto `reserves`) e imutável; rascunhos nunca são públicos.

## Integrações
`syncReserveItems` aceita Reserve Monitor e Vault via adapter; sem adapter, estado `not_connected` e nada é simulado. Kiryat Pool: leitura de reservas via `EvmReader`/`SolanaReader` genéricos; leitor específico do IDL do Pool **pendente**.

## Liquidez × resgate
`liquidity.js` usa produto constante (x·y=k) para impacto de preço por tamanho de ordem. Liquidez de negociação é separada de fundos de resgate (vêm do relatório publicado). **Não há veredito "suficiente"** — apenas limitações listadas. Pool existente ≠ liquidez suficiente.
