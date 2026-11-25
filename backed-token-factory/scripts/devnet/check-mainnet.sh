#!/usr/bin/env bash
# check-mainnet.sh — barra builds de mainnet com a feature `devnet` ligada.
# A feature `devnet` permite o admin assinar initialize_pool (só para testes).
set -e
CARGO="$(cd "$(dirname "$0")/../.." && pwd)/programs/liquidity_pool/Cargo.toml"
# a feature nao pode estar em `default`
if grep -E '^default\s*=\s*\[[^]]*devnet' "$CARGO" >/dev/null; then
  echo "ERRO: feature 'devnet' está no default de liquidity_pool/Cargo.toml. Remova antes de mainnet."; exit 1
fi
echo "OK: feature 'devnet' não está no default. Para mainnet, use 'anchor build' (sem --features devnet)."
