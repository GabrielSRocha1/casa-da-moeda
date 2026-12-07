#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
D=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory
URL=https://api.devnet.solana.com
PAYER="$HOME/.config/solana/id.json"   # wallet default (financiada ~2,47 SOL)
SO="$D/target/deploy/mastter_factory.so"
PROG_KP="$D/target/deploy/mastter_factory-keypair.json"
echo "payer=$(solana-keygen pubkey "$PAYER") bal=$(solana balance "$PAYER" --url "$URL")"
echo "program_id=$(solana-keygen pubkey "$PROG_KP")"
echo "so_size=$(stat -c%s "$SO") bytes"
solana program deploy "$SO" \
  --program-id "$PROG_KP" \
  --keypair "$PAYER" \
  --url "$URL" 2>&1
rc=$?
echo ">> DEPLOY_EXIT=$rc"
echo "--- on-chain program show ---"
solana program show "$(solana-keygen pubkey "$PROG_KP")" --url "$URL" 2>&1 | head -12
exit $rc
