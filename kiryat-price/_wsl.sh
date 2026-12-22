#!/usr/bin/env bash
# Build/teste do kiryat-price no WSL. Uso: _wsl.sh test | build | idl
# O codigo e sincronizado de /mnt/c para /root/kiryat-price (o build direto em /mnt/c e lento e falha em permissoes).
set -o pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
mkdir -p /root/kiryat-price
rsync -a --delete --exclude target --exclude node_modules "$SRC/" /root/kiryat-price/
cd /root/kiryat-price || exit 1
case "$1" in
  test)
    export PATH="$HOME/.cargo/bin:$PATH"
    cargo test --manifest-path programs/kiryat_price/Cargo.toml 2>&1 | tail -40 ;;
  build)
    # SBPF v3 exige as ferramentas 4.4.2 (a devnet e a mainnet recusam v0-v2). Usa a versao pelo caminho, sem trocar a ativa.
    export PATH="$HOME/.local/share/solana/install/releases/4.4.2/solana-release/bin:$HOME/.cargo/bin:$PATH"
    solana --version
    cargo build-sbf --arch v3 --manifest-path programs/kiryat_price/Cargo.toml 2>&1 | tail -25
    ls -l target/deploy/kiryat_price.so && readelf -h target/deploy/kiryat_price.so | grep Flags ;;
  idl)
    export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
    cd programs/kiryat_price && anchor idl build -o /root/kiryat-price/kiryat_price.idl.json 2>&1 | tail -15
    cp /root/kiryat-price/kiryat_price.idl.json "$SRC/idl/kiryat_price.json" ;;
  *) echo "uso: _wsl.sh test|build|idl"; exit 2 ;;
esac
echo ">> EXIT=$?"
