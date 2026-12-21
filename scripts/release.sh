#!/usr/bin/env bash
set -eu
df -h ~
if [ "${GITHUB_ACTIONS:-}" != true ] && [ "$(df -Pk ~ | awk 'NR == 2 {print $4}')" -lt 20971520 ]; then
  echo 'Less than 20 GiB available' >&2
  exit 1
fi
root=$PWD
trial=$(mktemp -d)
echo "Trial directory $trial"
cargo test
node scripts/independence.mjs
cargo build --release --example canonical
cargo build --release --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir sdk/wasm target/wasm32-unknown-unknown/release/map3d_engine.wasm
npm pack ./sdk --pack-destination "$trial"
cp examples/web/index.html fixtures/{hello,frame,dynamic}.json examples/desert/* scripts/consumer.{ts,mjs} tests/renderer.mjs "$trial/"
cd "$trial"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-save ./map3d-engine-0.1.0.tgz typescript@5.8.3
./node_modules/.bin/tsc --noEmit --strict --module nodenext --target es2022 consumer.ts
node consumer.mjs "$root/target/release/examples/canonical"
