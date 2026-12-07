#!/usr/bin/env bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")" || exit 1
cargo test -p custom_token_factory 2>&1
echo ">> EXIT=$?"
