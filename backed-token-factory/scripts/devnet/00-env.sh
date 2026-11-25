#!/usr/bin/env bash
# 00-env.sh — valida a toolchain e o saldo de SOL em devnet.
set -e
echo "== Verificação de ambiente (devnet) =="
command -v solana >/dev/null || { echo "ERRO: solana CLI não encontrado."; exit 1; }
command -v anchor >/dev/null || { echo "ERRO: anchor CLI não encontrado."; exit 1; }
echo "solana: $(solana --version)"
echo "anchor: $(anchor --version)"
echo "rustc : $(rustc --version 2>/dev/null || echo '?')"
echo "node  : $(node --version)"

solana config set --url https://api.devnet.solana.com >/dev/null
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
echo "wallet: $(solana-keygen pubkey "$WALLET")"
BAL=$(solana balance "$WALLET" --url https://api.devnet.solana.com 2>/dev/null || echo "0 SOL")
echo "saldo : $BAL"
echo ""
echo "Precisa de ~3-4 SOL para deploy do liquidity_pool. Se faltar:"
echo "  solana airdrop 2 --url https://api.devnet.solana.com   (repita; ou use https://faucet.solana.com)"
