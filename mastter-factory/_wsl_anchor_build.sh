#!/usr/bin/env bash
set -uo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"
cd /mnt/c/Users/gabri/Downloads/casa-da-moeda-master-digital-v2/casa-da-moeda-master-digital/mastter-factory || exit 1
anchor build 2>&1
rc=$?
echo ">> ANCHOR_BUILD_EXIT=$rc"
echo "--- IDL address ---"
grep -m1 '"address"' target/idl/mastter_factory.json 2>&1 || echo "(sem IDL)"
exit $rc
