#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
export CARGO_INCREMENTAL=0
cd /mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory/programs/mastter_factory || exit 1
LOG=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory/_test_out.log
: > "$LOG"
# -j 2 limita o pico de RAM (WSL só tem ~3,7 GiB) para não ser morto por OOM.
cargo test -p mastter_factory --test integracao -j 2 >> "$LOG" 2>&1
echo ">> TEST_EXIT=$?" >> "$LOG"
tail -6 "$LOG"
