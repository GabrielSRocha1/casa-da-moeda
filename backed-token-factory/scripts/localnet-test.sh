#!/usr/bin/env bash
#
# localnet-test.sh — testes de integracao em localnet.
#
# Por que nao usar `anchor test` direto? O `anchor test` carrega os programas no
# validador via genesis com upgrade authority ZERADO, o que torna impossivel
# exercitar o gate de `initialize_config` (que exige o upgrade authority real).
# Aqui subimos um validador proprio e usamos `anchor deploy`, que define o
# upgrade authority = carteira do provider. Assim o fluxo completo e testavel.
#
# Uso (no WSL, com a toolchain Solana/Anchor no PATH):
#   bash scripts/localnet-test.sh
set -e

WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
RPC="http://127.0.0.1:8899"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

command -v anchor >/dev/null || { echo "anchor nao esta no PATH"; exit 1; }

echo ">> npm install"
npm install --no-audit --no-fund >/dev/null 2>&1

echo ">> anchor build"
anchor build

echo ">> (re)inicia validador local"
pkill -x solana-test-validator 2>/dev/null || true
sleep 2
rm -rf test-ledger
solana-test-validator -r --quiet > /tmp/validator.log 2>&1 &
VPID=$!
trap 'kill $VPID 2>/dev/null || true; pkill -x solana-test-validator 2>/dev/null || true' EXIT

echo ">> aguarda readiness"
for i in $(seq 1 60); do
  solana cluster-version --url "$RPC" >/dev/null 2>&1 && break
  sleep 1
done

solana config set --url "$RPC" --keypair "$WALLET" >/dev/null
solana airdrop 1000 --url "$RPC" >/dev/null 2>&1 || true

echo ">> anchor deploy (upgrade authority = wallet)"
anchor deploy --provider.cluster "$RPC" --provider.wallet "$WALLET"

echo ">> compila testes (tsc -> CommonJS)"
./node_modules/.bin/tsc -p tsconfig.test.json

echo ">> mocha"
ANCHOR_PROVIDER_URL="$RPC" ANCHOR_WALLET="$WALLET" \
  ./node_modules/.bin/mocha -t 1000000 '.test-dist/tests/**/*.js'
