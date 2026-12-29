#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
PATH="$PWD/target/tools/bin:$PATH" scripts/build-wasm.sh

mkdir -p target
site=$(mktemp -d "$PWD/target/demos.XXXXXXXX")
trap 'rm -rf "${site:?}"' EXIT
packages="$site/node_modules/@map3d"
mkdir -p "$packages/engine/wasm" "$site/web" "$site/buildings"
cp sdk/wasm/* "$packages/engine/wasm/"
cp sdk/*.js sdk/*.d.ts sdk/package.json "$packages/engine/"
for package in kit city osm buildings-pl roads-pl; do
  mkdir "$packages/$package"
  cp "$package"/*.js "$package"/*.d.ts "$package"/*.json "$packages/$package/"
done
ln -s node_modules/@map3d/engine "$site/sdk"
ln -s node_modules/@map3d/kit "$site/kit"
ln -s node_modules/@map3d/osm "$site/osm"
ln -s "$PWD/examples/viewer" "$site/viewer"
cp examples/buildings/*.js examples/buildings/catalogue.html "$site/buildings/"
cp fixtures/hello.json fixtures/frame.json examples/web/index.html examples/web/first.ts "$site/web/"
npm exec --yes --package=typescript@5.8.3 -- tsc --strict --target es2022 \
  --module es2022 --moduleResolution bundler "$site/web/first.ts"

link_demo() {
  ln -s "$PWD/examples/$1" "$site/$1"
  printf '<li><a href="%s/">%s</a></li>\n' "$1" "$2"
}

{
  echo '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  echo '<title>Map3D Engine</title><link rel="stylesheet" href="viewer/viewer.css">'
  echo '<body class="catalogue" style="max-width:40rem;margin:2rem auto;padding:0 1rem"><h1>Map3D Engine</h1><ul>'
  link_demo osm-live 'OSM live'
  link_demo city City
  link_demo vehicle-interior 'Vehicle interior'
  link_demo sea Sea
  link_demo mountains Mountains
  link_demo village Village
  link_demo lake-island 'Lake island'
  link_demo island 'Living island'
  echo '</ul><p><a href="web/">First image</a> · <a href="buildings/catalogue.html">Building catalogue</a></p></body></html>'
} > "$site/index.html"
echo 'Open http://127.0.0.1:8080/ in a WebGPU browser.'
python3 -m http.server 8080 --bind 127.0.0.1 --directory "$site"
