#!/usr/bin/env bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

cargo_home="${CARGO_HOME:-$HOME/.cargo}"
rustup_home="${RUSTUP_HOME:-$HOME/.rustup}"
wasm_bindgen="${WASM_BINDGEN:-wasm-bindgen}"

remap="
  --remap-path-prefix=$root=/src
  --remap-path-prefix=$cargo_home=/cargo
  --remap-path-prefix=$rustup_home=/rustup
  --remap-path-prefix=$HOME=/user
"
export RUSTFLAGS="${RUSTFLAGS:-} $remap"

cargo build --locked --release --lib --target wasm32-unknown-unknown
"$wasm_bindgen" --target web --out-dir "$root/sdk/wasm" \
  "$root/target/wasm32-unknown-unknown/release/map3d_engine.wasm"
