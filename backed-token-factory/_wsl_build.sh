#!/usr/bin/env bash
# Build dos programas Solana (SBF) em WSL. Uso: _wsl_build.sh [nome_do_programa]
set -o pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")" || exit 1
if [ -n "$1" ]; then
  echo ">> build-sbf do programa: $1"
  cargo build-sbf --manifest-path "programs/$1/Cargo.toml" 2>&1
  rc=$?
else
  echo ">> build-sbf do workspace inteiro"
  cargo build-sbf 2>&1
  rc=$?
fi
echo ">> EXIT=$rc"
exit $rc
