# MAINNET_CHECKLIST — liquidity_pool

Antes de qualquer deploy em mainnet-beta:

- [ ] **Auditoria externa** do programa `liquidity_pool` (e do `backed_token_factory`).
- [ ] **Remover a feature `devnet`**: build de mainnet é `anchor build` (sem `--features devnet`).
      Rode `bash scripts/devnet/check-mainnet.sh` no CI — ele falha se `devnet` estiver no `default`.
      Com a feature off, `initialize_pool` só aceita o `issuer_authority` (PDA `["factory"]` do
      `backed_token_factory`); o atalho do admin fica indisponível.
- [ ] **Upgrade authority**: transferir para um **multisig (Squads)** ou tornar imutável
      (`solana program set-upgrade-authority <PROGRAM_ID> --final`). O upgrade authority é vetor de rug-pull.
- [ ] **allowed_reserve_mints**: registrar apenas USDC/USDT **oficiais** de mainnet via `set_reserve_mints`.
- [ ] **fee_authority / pause_authority**: mover para multisig; documentar quem detém.
- [ ] **Monitoramento**: alertas sobre `FeesWithdrawn`, `BuyPausedChanged`, variações de `reserve_balance`.
- [ ] Conferir invariantes em produção: I1 (só `sell_tokens` retira do `reserve_vault`),
      I3 (`reserve_vault.amount == reserve_balance`), I4 (`locked + circulating == total`).
- [ ] O `pool_stub` (dublê de teste do `backed_token_factory`) **não** vai para mainnet — o pool real
      é o `liquidity_pool`.
