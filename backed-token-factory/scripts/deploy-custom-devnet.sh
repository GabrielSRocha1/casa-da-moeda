#!/usr/bin/env bash
# Deploy dos programas do token customizavel em devnet.
# Uso (no WSL):  bash scripts/deploy-custom-devnet.sh
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."

solana config set --url https://api.devnet.solana.com >/dev/null

echo ">> Build SBF (custom_token_factory + custom_transfer_hook)"
cargo build-sbf --manifest-path programs/custom_token_factory/Cargo.toml
cargo build-sbf --manifest-path programs/custom_transfer_hook/Cargo.toml

for prog in custom_token_factory custom_transfer_hook; do
  KEY="deploy-keys/${prog}-keypair.json"
  SO="target/deploy/${prog}.so"
  PID=$(solana address -k "$KEY")
  echo ">> Deploy $prog ($PID)"
  solana program deploy "$SO" --program-id "$KEY" --commitment confirmed
done

echo ">> OK. Program IDs:"
echo "   custom_token_factory = $(solana address -k deploy-keys/custom_token_factory-keypair.json)"
echo "   custom_transfer_hook = $(solana address -k deploy-keys/custom_transfer_hook-keypair.json)"
