#!/usr/bin/env bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")" || exit 1
cargo build-sbf 2>&1
rc=$?
echo ">> EXIT=$rc"
exit $rc
