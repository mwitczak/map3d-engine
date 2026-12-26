#!/usr/bin/env bash
set -eu
root=$PWD
trial=$(mktemp -d)
echo "Trial directory $trial"
cargo test
node scripts/independence.mjs
cargo build --release --example canonical
bash "$root/scripts/build-wasm.sh"
# The pictures of plants are not part of the repository. Their hashes are, and have to come out the same.
node scripts/foliage/bake.mjs trees-pl
git diff --exit-code trees-pl
# Several of these load the WASM that was just built.
node --test tests/buildings_relief.mjs tests/camera.mjs tests/capture_sdk.mjs tests/city.mjs tests/decals.mjs tests/deck.mjs \
  tests/foliage.mjs tests/furniture.mjs tests/gi_probes.mjs tests/ground.mjs tests/horizon.mjs tests/kit.mjs tests/labels.mjs tests/land.mjs \
  tests/light.mjs tests/lights.mjs tests/meadow.mjs tests/models.mjs tests/osm.mjs tests/particles.mjs tests/physical-weather.mjs tests/polyline.mjs tests/postfx.mjs \
  tests/poznan.mjs tests/shadows.mjs tests/streaming.mjs tests/streets.mjs tests/strobe.mjs tests/surface_detail.mjs tests/tiers.mjs \
  tests/timing.mjs tests/tracks.mjs tests/vegetation.mjs tests/village.mjs tests/volumetrics.mjs tests/weather_spills.mjs \
  tests/weather.mjs tests/wet.mjs tests/wire_aa.mjs
# The browser fixtures use repository-relative imports. Check their sources
# here before switching to the standalone package trial.
for module in tests/renderer.mjs tests/weather_renderer.mjs tests/capture.mjs scripts/weather-chromium.mjs examples/weather/site.js; do
  node --check "$module"
done
if [[ -n "${PLAYWRIGHT_MODULE:-}" ]]; then
  node scripts/weather-chromium.mjs --renderer
  node scripts/weather-chromium.mjs
  node scripts/weather-chromium.mjs --capture
fi
archive=$(npm pack ./sdk --pack-destination "$trial" --silent)
kit=$(npm pack ./kit --pack-destination "$trial" --silent)
city=$(npm pack ./city --pack-destination "$trial" --silent)
trees=$(npm pack ./trees-pl --pack-destination "$trial" --silent)
cp examples/web/index.html fixtures/{hello,frame,dynamic}.json examples/desert/* examples/meadow/site.js scripts/consumer.{ts,mjs} tests/{renderer,capture,meadow_renderer,foliage_renderer}.mjs "$trial/"
cp -r tests/outback "$trial/"
node scripts/foliage/bake.mjs "$trial/outback" medium
cd "$trial"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-save "./$archive" "./$kit" "./$city" "./$trees" typescript@5.8.3
./node_modules/.bin/tsc --noEmit --strict --module nodenext --target es2022 consumer.ts
node consumer.mjs "$root/target/release/examples/canonical"
