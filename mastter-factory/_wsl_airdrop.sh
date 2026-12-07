#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
KP=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/backend/.secrets/treasury-devnet.json
URL=https://api.devnet.solana.com
PUB=$(solana-keygen pubkey "$KP")
echo "treasury=$PUB"
echo "before=$(solana balance "$KP" --url "$URL")"
# devnet costuma limitar a 2 SOL por request; tenta duas vezes
solana airdrop 2 "$PUB" --url "$URL" 2>&1 || true
sleep 2
solana airdrop 2 "$PUB" --url "$URL" 2>&1 || true
echo "after=$(solana balance "$KP" --url "$URL")"
