#!/usr/bin/env bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
export CARGO_INCREMENTAL=0
DIR=/mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory
LOG="$DIR/_test_out.log"
: > "$LOG"
cd "$DIR/programs/mastter_factory" || exit 1
# roda destacado: sobrevive ao término/kill do wrapper wsl.exe
nohup bash -c 'cargo test -p mastter_factory --test integracao -j 2 >> "'"$LOG"'" 2>&1; echo ">> TEST_EXIT=$?" >> "'"$LOG"'"' >/dev/null 2>&1 &
disown
echo "launched detached; log=$LOG"
