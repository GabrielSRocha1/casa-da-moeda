# kiryat_price — Kiryat Global Price & Supply (programa Anchor)

Uma PDA por mint (`["feed", mint]`) com emitido, travado, disponível, circulante, reserva em dólar, cobertura, valor de
resgate, status, slot e horário. **Ninguém digita número:** a instrução `update` não recebe valores; o programa lê o mint,
o cofre do `verum_protocol`, a conta de tokens travados e a conta de reserva, valida dono, mint e endereço derivado de
cada uma e calcula. Relatório completo: [docs/KIRYAT_GLOBAL_PRICE.md](../docs/KIRYAT_GLOBAL_PRICE.md).

| Rede | Endereço | Situação |
|---|---|---|
| devnet | `4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc` | publicado em 2026-12-22, 7 feeds registrados |
| mainnet | — | **não publicado** (ver "Antes da mainnet") |

## Comandos (WSL Ubuntu-24.04; nunca no Windows)

```
bash kiryat-price/_wsl.sh test    # cargo test (13 testes)
bash kiryat-price/_wsl.sh build   # cargo build-sbf --arch v3 com a toolchain 4.4.2 (por caminho)
bash kiryat-price/_wsl.sh idl     # regenera idl/kiryat_price.json
```

Ensaio ao vivo na devnet (transações reais, carteira de teste do WSL):
`cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/kiryat-price-devnet.mts`

A chave do programa fica fora do Git (WSL, `/root/kiryat-price-keys/`). Upgrade sempre pelo ENDEREÇO do programa; buffer
de deploy que falhar deve ser fechado (regra 17 do CLAUDE.md).

## Instruções

| Instrução | Quem pode | O que faz |
|---|---|---|
| `initialize_config` | autoridade de upgrade do programa (uma vez) | define autoridade, programa do cofre, lista de dólares oficiais e idade máxima |
| `update_config` | autoridade | troca a lista de dólares, a idade máxima (25 a 216000 slots) e `open_updates` |
| `propose_authority` / `accept_authority` | autoridade atual / a nova | troca de autoridade em duas etapas |
| `register_mint` | autoridade | cria o feed de um mint, validando cofre e contas |
| `set_feed_active` | autoridade | desativa/reativa um feed (desativado = `UNAVAILABLE`) |
| `update` | qualquer um se `open_updates`; senão só a autoridade | recalcula o feed a partir das contas |

Toda alteração administrativa e toda atualização emite evento on-chain (é o log de alterações).

## Regra de 1 dólar

`redemption_value_usd = 1.000000` só com cobertura ≥ 100% **e** resgate de 1 token por 1 dólar. O cofre atual cobra 2% na
venda (`VAULT_SELL_FEE_BPS = 200`), então **nenhum feed de cofre fica `COVERED` hoje**: o status é `UNVERIFIED` com motivo
`REDEMPTION_NOT_ONE_TO_ONE` e o valor fica em zero (não publicado). Isso é decisão registrada, não defeito.

## Antes da mainnet

1. Definir a multisig da Kiryat (endereço, signatários, quórum) e usá-la como autoridade. Na devnet a autoridade é uma carteira de teste.
2. Lista de dólares oficiais = USDC e USDT da mainnet.
3. Decidir `open_updates` (ver relatório, limitação 2).
4. Revisão de segurança independente do programa.
5. Autorização expressa do responsável para o deploy.

Preparação feita em 2026-12-28 (decisões do responsável, revisão interna, conferência dos cofres na mainnet e passo a
passo): [docs/KIRYAT_PRICE_MAINNET.md](../docs/KIRYAT_PRICE_MAINNET.md). Script: `integracao/kiryat-price-mainnet.mts`
(sem `--enviar` só lê e simula).
