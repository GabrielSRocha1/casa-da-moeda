#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
export CARGO_INCREMENTAL=0
cd /mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory/programs/mastter_factory || exit 1
LOG=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory/_warm.log
: > "$LOG"
cargo build -p openssl -p libsecp256k1 -j 2 >> "$LOG" 2>&1
echo ">> WARM_EXIT=$?" >> "$LOG"
tail -4 "$LOG"
