# DECISIONS.md — decisões tomadas de forma autônoma (modo da seção 0)

Onde a especificação deixou ambiguidade, escolhi o padrão **mais seguro** e registro aqui
(decisão + motivo). Formato: `[D-n] decisão — motivo`.

## Arquitetura

- **[D-1] O pool da spec é um programa NOVO (`liquidity_pool`) no workspace `backed-token-factory/`, substituindo o `pool_stub`; o `mastter_factory` é preservado intacto.**
  Motivo: a spec (supply 100% na origem, preço reserva/circulação, issuer autorizado, fee_vault separado, checagem Token-2022) **não é** o modelo do `mastter_factory` (2 fases, cunhagem sob demanda, Token clássico, taxa no mesmo cofre). Adaptar o `mastter_factory` violaria "menor alteração possível" (seria reescrevê-lo) e quebraria o backend custodial que já o usa em produção. O pool da spec casa exatamente com o `backed_token_factory` já construído e deployado (o `create_backed_token` já faz CPI `initialize_pool` assinada pela PDA `["factory"]`). Alternativa descartada: um 3º workspace isolado — duplicaria toolchain/CI sem ganho.

- **[D-2] `GlobalConfig.issuer_program = backed_token_factory` e `issuer_authority` = PDA `["factory"]` desse programa.**
  Motivo: é quem cunha 100% e queima authorities antes do pool existir; garante que só a Casa da Moeda cria pools (item 3.4 da spec). Mantém compatibilidade com o CPI já implementado.

- **[D-3] Manter as rotas custodiais `/api/factory/*` existentes; as novas rotas não-custodiais ficam sob novo prefixo `/api/v1/pool/*` (seção 6).**
  Motivo: "preserve o que já funciona". O P2P e outros fluxos dependem da tesouraria; não vou removê-los. O front novo usa as rotas não-custodiais (build-tx + assinatura local).

## Contrato

- **[D-4] `fee_bps` máximo = 500 (5%), cobrada só na compra; `fee_vault` separado.** Motivo: item 3.7/I7 da spec (corrige o `MAX_FEE_BPS=1000` e a taxa-na-venda do modelo antigo).
- **[D-5] Preço = `reserve_balance / circulating_supply` escalado em u128 com `PRICE_SCALE=1e9`; sem fase de cunhagem.** Motivo: seção 1.5/4. Supply já nasce 100% cunhado.
- **[D-6] Bordas de circulante 0:** `sell` pode zerar; `buy` com circulante 0 faz bootstrap ao `initial_price` (poeira residual do reserve soma ao reserve); `inject_liquidity` reverte `NoCirculatingSupply`. Motivo: item 3.2 (evita divisão por zero e fundos órfãos).
- **[D-7] Arredondamento sempre a favor do pool (floor em tokens na compra e no pagamento da venda); toda aritmética intermediária em u128 com `checked_*`; nenhum `unwrap/expect/float` em produção.** Motivo: I5/I6.
- **[D-8] Token-2022 via `token_interface`; aceitar só `MetadataPointer` e `TokenMetadata`; rejeitar TransferFee, TransferHook, PermanentDelegate, DefaultAccountState, ConfidentialTransfer, Pausable, MintCloseAuthority, NonTransferable.** Motivo: item 3.5 (lastro/estoque não podem ter hooks que quebrem a contabilidade).
- **[D-9] Feature Cargo `devnet` permite `admin` assinar `initialize_pool` direto; build mainnet verifica ausência da feature em script de CI.** Motivo: item 3.4 (testar sem a Casa da Moeda, sem abrir brecha em mainnet).
- **[D-10] `reserve_vault.amount == pool.reserve_balance` por contabilidade interna; transferências diretas ao vault ficam presas e são documentadas (não entram na conta).** Motivo: I3.

## API / Front

- **[D-11] Framework da API = Express (já presente no backend), não Fastify.** Motivo: seção 6 manda usar o framework já presente.
- **[D-12] Valores monetários como `string` na API e `bigint` no SDK/cálculo; nunca `number`/float.** Motivo: seção 6/I6 e seção 7.9.
- **[D-13] Front: ocultar "Perpétuos" por flag `perps=false` (default) em vez de apagar o código.** Motivo: "menor alteração possível"; a aba pode voltar se houver oráculo.
- **[D-14] Carteira no front: assinar localmente a tx base64 do `build-tx` via Verum/Phantom/Solflare (o mesmo provider já detectado em `getSolanaProvider`).** Motivo: seção 7.8; nunca pedir seed/chave.

## Processo

- **[D-15] Um commit por fase, sem push, sem segredos; `.keys/` e `.env*` no `.gitignore`.** Motivo: seção 0/8.
- **[D-16] Não declarar concluído sem rodar os testes e o smoke test e colar a saída real.** Motivo: seção 9 (regra final).
