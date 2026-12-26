#!/usr/bin/env bash
set -eu
root=$PWD
trial=$(mktemp -d)
echo "Trial directory $trial"
cargo test
node scripts/independence.mjs
cargo build --release --example canonical
bash "$root/scripts/build-wasm.sh"
# Several of these load the WASM that was just built.
node --test tests/buildings_relief.mjs tests/camera.mjs tests/city.mjs tests/decals.mjs tests/deck.mjs \
  tests/furniture.mjs tests/gi_probes.mjs tests/ground.mjs tests/horizon.mjs tests/kit.mjs tests/labels.mjs tests/land.mjs \
  tests/light.mjs tests/lights.mjs tests/models.mjs tests/osm.mjs tests/particles.mjs tests/polyline.mjs tests/postfx.mjs \
  tests/poznan.mjs tests/shadows.mjs tests/streaming.mjs tests/streets.mjs tests/strobe.mjs tests/surface_detail.mjs tests/tiers.mjs \
  tests/timing.mjs tests/tracks.mjs tests/vegetation.mjs tests/village.mjs tests/volumetrics.mjs \
  tests/weather.mjs tests/wet.mjs tests/wire_aa.mjs
archive=$(npm pack ./sdk --pack-destination "$trial" --silent)
kit=$(npm pack ./kit --pack-destination "$trial" --silent)
city=$(npm pack ./city --pack-destination "$trial" --silent)
cp examples/web/index.html fixtures/{hello,frame,dynamic}.json examples/desert/* scripts/consumer.{ts,mjs} tests/renderer.mjs "$trial/"
cd "$trial"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-save "./$archive" "./$kit" "./$city" typescript@5.8.3
./node_modules/.bin/tsc --noEmit --strict --module nodenext --target es2022 consumer.ts
node consumer.mjs "$root/target/release/examples/canonical"
