#!/usr/bin/env bash
set -eu
root=$PWD
trial=$(mktemp -d)
echo "Trial directory $trial"
cargo test
node --test tests/kit.mjs tests/village.mjs tests/city.mjs tests/streets.mjs tests/tracks.mjs tests/poznan.mjs
node scripts/independence.mjs
cargo build --release --example canonical
cargo build --release --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir sdk/wasm target/wasm32-unknown-unknown/release/map3d_engine.wasm
archive=$(npm pack ./sdk --pack-destination "$trial" --silent)
kit=$(npm pack ./kit --pack-destination "$trial" --silent)
city=$(npm pack ./city --pack-destination "$trial" --silent)
cp examples/web/index.html fixtures/{hello,frame,dynamic}.json examples/desert/* scripts/consumer.{ts,mjs} tests/renderer.mjs "$trial/"
cd "$trial"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-save "./$archive" "./$kit" "./$city" typescript@5.8.3
./node_modules/.bin/tsc --noEmit --strict --module nodenext --target es2022 consumer.ts
node consumer.mjs "$root/target/release/examples/canonical"
