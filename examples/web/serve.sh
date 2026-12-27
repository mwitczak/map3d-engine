#!/bin/sh
# Serve only the example files and this checkout's packages.
set -eu
cd "$(dirname "$0")/../.."
site=target/first-image
sdk="$site/node_modules/@map3d/engine"

PATH="$PWD/target/tools/bin:$PATH" scripts/build-wasm.sh
mkdir -p "$sdk/wasm"
cp sdk/wasm/* "$sdk/wasm/"
cp sdk/*.js sdk/*.d.ts sdk/package.json "$sdk/"
mkdir -p "$site/node_modules/@map3d/kit"
cp kit/* "$site/node_modules/@map3d/kit/"
mkdir -p "$site/node_modules/@map3d/city"
cp city/* "$site/node_modules/@map3d/city/"
mkdir -p "$site/node_modules/@map3d/osm" "$site/node_modules/@map3d/buildings-pl"
cp osm/*.js osm/*.d.ts osm/package.json "$site/node_modules/@map3d/osm/"
cp buildings-pl/*.js buildings-pl/*.d.ts buildings-pl/*.json "$site/node_modules/@map3d/buildings-pl/"

cp fixtures/hello.json fixtures/frame.json fixtures/harbour.json examples/web/first.ts "$site/"
cp examples/web/first.html "$site/index.html"
cp examples/web/index.html "$site/island.html"
for demo in viewer island bielawa village poznan buildings osm-live; do
  mkdir -p "$site/$demo"
  cp "examples/$demo"/* "$site/$demo/"
done
npm exec --yes --package=typescript@5.8.3 -- tsc --strict --target es2022 \
  --module es2022 --moduleResolution bundler "$site/first.ts"

exec python3 -m http.server 8080 --bind 127.0.0.1 --directory "$site"
