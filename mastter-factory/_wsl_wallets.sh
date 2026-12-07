#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
URL=https://api.devnet.solana.com
echo "=== default id.json ==="
DEF="$HOME/.config/solana/id.json"
if [ -f "$DEF" ]; then echo "pub=$(solana-keygen pubkey "$DEF")"; echo "bal=$(solana balance "$DEF" --url "$URL")"; else echo "(sem default id.json)"; fi
echo "=== treasury ==="
KP=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/backend/.secrets/treasury-devnet.json
echo "pub=$(solana-keygen pubkey "$KP")"; echo "bal=$(solana balance "$KP" --url "$URL")"
echo "=== .secrets dir ==="
ls -la /mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/backend/.secrets/ 2>/dev/null
echo "=== rent for program (426032 bytes) ==="
solana rent 426032 --url "$URL" 2>&1 | head -5
