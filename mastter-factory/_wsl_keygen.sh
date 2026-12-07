#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
D=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory/target/deploy
# limpa qualquer keypair solto gerado por engano na raiz
rm -f /mastter_factory-keypair.json
cp "$D/mastter_factory-keypair.json" "$D/mastter_factory-keypair.OLD.bak" 2>/dev/null || true
solana-keygen new --no-bip39-passphrase --force --silent -o "$D/mastter_factory-keypair.json"
echo "NEW_ID=$(solana-keygen pubkey "$D/mastter_factory-keypair.json")"
