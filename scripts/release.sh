#!/usr/bin/env bash
set -eu
root=$PWD
node_suites=(
  tests/atlas.mjs
  tests/building_{calibration,equipment,examples,groups,layout,metrics,program,roofs,site,spills,stream}.mjs
  tests/buildings-pl.mjs tests/buildings_relief.mjs tests/camera.mjs tests/capture_sdk.mjs tests/city.mjs tests/city-demo.mjs
  tests/cutaway.mjs tests/decals.mjs tests/deck.mjs tests/film.mjs tests/foliage.mjs tests/furniture.mjs
  tests/gi_probes.mjs tests/ground.mjs tests/horizon.mjs tests/kit.mjs
  tests/labels.mjs tests/land.mjs tests/light.mjs tests/lights.mjs tests/mainland.mjs tests/meadow.mjs
  tests/models.mjs tests/ocean.mjs tests/options.mjs tests/osm-live-heights.mjs tests/osm-live.mjs
  tests/osm.mjs tests/page.mjs tests/particles.mjs tests/peninsula.mjs tests/physical-weather.mjs
  tests/polyline.mjs tests/postfx.mjs tests/road-markings.mjs tests/road-signs.mjs
  tests/sea-heights.mjs tests/shadows.mjs tests/streaming.mjs tests/streets.mjs tests/strobe.mjs tests/surface_detail.mjs
  tests/tiers.mjs tests/timing.mjs tests/town.mjs tests/tracks.mjs tests/vegetation.mjs tests/vehicle-interior.mjs tests/village.mjs
  tests/volumetrics.mjs tests/weather.mjs tests/weather_spills.mjs tests/wet.mjs tests/wire_aa.mjs
)
browser_suites=(tests/{renderer,building_renderer,foliage_renderer,meadow_renderer,vehicle_interior_renderer,weather_renderer,building_record,capture}.mjs)
diff -u <(printf '%s\n' tests/*.mjs | LC_ALL=C sort) \
  <(printf '%s\n' "${node_suites[@]}" "${browser_suites[@]}" | LC_ALL=C sort)
trial=$(mktemp -d)
echo "Trial directory $trial"
cargo test
node scripts/independence.mjs
cargo build --release --example canonical --example building_decisions
bash "$root/scripts/build-wasm.sh"
if LC_ALL=C grep -laE '/(home|Users|tmp)/' sdk/wasm/*; then
  echo 'Local paths found in the SDK' >&2
  exit 1
fi
node scripts/buildings/bake.mjs buildings-pl --check
node scripts/foliage/bake.mjs trees-pl
git diff --exit-code trees-pl
export BUILDING_DECISIONS="$root/target/release/examples/building_decisions"
node --test "${node_suites[@]}"
for module in "${browser_suites[@]}" \
  scripts/{browser,local-imports,weather-chromium}.mjs scripts/buildings/*.mjs tests/scenes/*.js examples/{buildings,city,vehicle-interior,viewer,village}/*.js; do
  node --check "$module"
done
if [[ -n "${PLAYWRIGHT_MODULE:-}" ]]; then
  node scripts/weather-chromium.mjs --renderer
  node scripts/weather-chromium.mjs --vehicle
  node scripts/weather-chromium.mjs
  node scripts/weather-chromium.mjs --capture
fi
archive=$(npm pack ./sdk --pack-destination "$trial" --silent)
kit=$(npm pack ./kit --pack-destination "$trial" --silent)
city=$(npm pack ./city --pack-destination "$trial" --silent)
osm=$(npm pack ./osm --pack-destination "$trial" --silent)
buildings=$(npm pack ./buildings-pl --pack-destination "$trial" --silent)
roads=$(npm pack ./roads-pl --pack-destination "$trial" --silent)
trees=$(npm pack ./trees-pl --pack-destination "$trial" --silent)
cp tests/scenes/lamp.html "$trial/index.html"
cp fixtures/{hello,frame,dynamic}.json tests/desert/* scripts/consumer.{ts,mjs} tests/{renderer,capture,meadow_renderer,foliage_renderer}.mjs "$trial/"
cp examples/web/first.ts fixtures/harbour.json examples/buildings/author.js "$trial/"
cp scripts/buildings/consumer.ts "$trial/buildings-consumer.ts"
cp scripts/buildings/consumer.mjs "$trial/buildings-consumer.mjs"
mkdir "$trial/scenes"
cp tests/scenes/{meadow,weather,timers,browser}.js "$trial/scenes/"
cp -r tests/outback "$trial/"
node scripts/foliage/bake.mjs "$trial/outback" medium
cd "$trial"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-save "./$archive" "./$kit" "./$city" "./$trees" "./$buildings" "./$roads" "./$osm" typescript@5.8.3
./node_modules/.bin/tsc --noEmit --strict --module nodenext --target es2022 consumer.ts buildings-consumer.ts first.ts
node consumer.mjs "$root/target/release/examples/canonical"
node buildings-consumer.mjs
if [[ -n "${PLAYWRIGHT_MODULE:-}" ]]; then
  node "$root/scripts/buildings/chromium.mjs" --trial --packages "$trial/node_modules/@map3d"
fi
