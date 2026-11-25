#!/usr/bin/env bash
# 02-deploy.sh — build + deploy do liquidity_pool em devnet (feature `devnet`) + init_config.
# Pré-requisito: 01-setup.ts já criou o USDC de teste (.state.json).
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
RPC="${ANCHOR_PROVIDER_URL:-https://api.devnet.solana.com}"

echo "== build =="
anchor build
echo "== build liquidity_pool com feature devnet (caminho admin) =="
anchor build -p liquidity_pool -- --features devnet
anchor keys sync >/dev/null 2>&1 || true

echo "== deploy (devnet) =="
anchor deploy --provider.cluster "$RPC" --provider.wallet "$WALLET" --program-name liquidity_pool

echo "== init_config =="
ANCHOR_PROVIDER_URL="$RPC" ANCHOR_WALLET="$WALLET" npx ts-node scripts/devnet/02-init-config.ts

echo "Deploy + init_config concluídos."
echo "AVISO: a feature 'devnet' permite o admin assinar initialize_pool. NÃO usar em mainnet (ver MAINNET_CHECKLIST.md)."
