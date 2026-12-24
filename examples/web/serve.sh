#!/bin/sh
# Serve only the example files and this checkout's packages.
set -eu
cd "$(dirname "$0")/../.."
site=target/first-image
sdk="$site/node_modules/@map3d/engine"

cargo build --locked --release --lib --target wasm32-unknown-unknown --target-dir target
mkdir -p "$sdk"
PATH="$PWD/target/tools/bin:$PATH" wasm-bindgen --target web --out-dir "$sdk/wasm" \
  target/wasm32-unknown-unknown/release/map3d_engine.wasm
cp sdk/index.js sdk/index.d.ts sdk/package.json "$sdk/"
mkdir -p "$site/node_modules/@map3d/kit"
cp kit/* "$site/node_modules/@map3d/kit/"
mkdir -p "$site/node_modules/@map3d/city"
cp city/* "$site/node_modules/@map3d/city/"

cp fixtures/hello.json fixtures/frame.json examples/web/first.ts "$site/"
cp examples/web/first.html "$site/index.html"
cp examples/web/index.html "$site/island.html"
for demo in viewer island bielawa village poznan; do
  mkdir -p "$site/$demo"
  cp "examples/$demo"/* "$site/$demo/"
done
npm exec --yes --package=typescript@5.8.3 -- tsc --strict --target es2022 \
  --module es2022 --moduleResolution bundler "$site/first.ts"

exec python3 -m http.server 8080 --bind 127.0.0.1 --directory "$site"
