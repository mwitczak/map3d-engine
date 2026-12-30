# Sea

The data shows Jastarnia on the Hel Peninsula, between the Baltic Sea and Puck Bay.

Move the camera from the waterline to 300 m above the sea. Look north-east
over open water, cross to the sheltered bay, or look down at the breakers.
The example uses the [engine's spectral ocean](../../docs/OCEAN.md) and a
local snapshot of both shores. It runs without a map service or API key.
Measured relief is optional and is [prepared locally](#rebuild-the-local-data).
Without it the dunes, town and trees use modelled heights.

## Run

Open [Sea](https://map3d-demos.vercel.app/sea/) online,
[run all demos on your computer](../../docs/getting-started.md#run-the-demos)
or follow the steps below for the coast alone.

Use a WebGPU browser on localhost and a current Node.js installation.
In a source checkout, install the Rust `wasm32-unknown-unknown` target and
the `wasm-bindgen` CLI version in `Cargo.lock`. Build the web library once
from the repository root.

```sh
bash scripts/build-wasm.sh
```

With the built library, start the example server from the root.

```sh
node examples/sea/serve.mjs 8746
```

Open `localhost:8746/sea/`. The server binds to
loopback and maps the web SDK, kit and city packages into the import map.
No npm installation is required. A plain file URL cannot load the modules.

## Start with a still

| View | Height | Wind at sea |
|---|---:|---:|
| [Both shores](https://map3d-demos.vercel.app/sea/?scene=shores&t=11.2) | 200 m | 5 Bft |
| [First light over the Baltic](https://map3d-demos.vercel.app/sea/?scene=dawn&t=11.2) | 4 m | 5 Bft |
| [At the waterline](https://map3d-demos.vercel.app/sea/?view=baltic&height=0&t=11.2) | 0 m | 5 Bft |
| [Mirror calm in Puck Bay](https://map3d-demos.vercel.app/sea/?scene=still&t=11.2) | 12 m | 0 Bft |
| [Breakers from above](https://map3d-demos.vercel.app/sea/?view=top&t=11.2) | 155 m | 5 Bft |
| [Shallows](https://map3d-demos.vercel.app/sea/?scene=shallows&t=13) | 23 m | 5 Bft |
| [Storm](https://map3d-demos.vercel.app/sea/?scene=storm&t=13) | 17 m | 10 Bft |
| [Last light over the bay](https://map3d-demos.vercel.app/sea/?scene=sunset&t=11.2) | 9 m | 3 Bft |
| [Harbour lights](https://map3d-demos.vercel.app/sea/?scene=night&t=11.2) | 42 m | 5 Bft |
| [Moonlit Baltic](https://map3d-demos.vercel.app/sea/?scene=moon&t=11.2) | 8 m | 5 Bft |
| [Across the bay towards Gdynia](https://map3d-demos.vercel.app/sea/?view=gdynia&hour=15&t=11.2) | 165 m | 5 Bft |

Press **Space** or the play button to animate the water. A paused view
redraws on a change. The wave clock stops when the page is hidden.

- The upper left menu has seven **viewpoints** that keep the weather, and
  eight **scenes** that also set the wind, sun and wave phase. The camera
  stays at the chosen station. Drag to turn or tilt. Use the wheel or pinch
  to zoom between 2° and 88° vertical field of view.
- **B** or the two arrows crosses the spit at the same height, tilt, field
  of view and sun time. Between the two open views the bearing turns 180°.
  **N** looks straight down. **C** restores the station's lens and height.
- Set altitude from 0 to 300 m above the local mean sea surface. At zero
  the crests can block the horizon. Sun time is summer solar time at
  54.7° N, independent of the wave clock. The wind slider spans 0–12 Bft.
- The upper right options include height and time shortcuts. Choose a
  fixed sky to compare the waves in the same sunlight. Near-surface spray
  still responds to high wind. For example, compare
  [5](https://map3d-demos.vercel.app/sea/?view=baltic&height=18&tilt=16&sky=fair&hour=12&bft=5&t=13),
  [10](https://map3d-demos.vercel.app/sea/?view=baltic&height=18&tilt=16&sky=fair&hour=12&bft=10&t=13)
  and [12 Bft](https://map3d-demos.vercel.app/sea/?view=baltic&height=18&tilt=16&sky=fair&hour=12&bft=12&t=13).
- **Copy still link** includes the wave time in seconds, lens, light,
  weather and quality. Remove `t` to play automatically or add `play=1`
  to continue from that exact time. **H** hides the controls. **Escape**
  restores them. Add `bare` to a still URL for an unobstructed view with
  map credits. Tap the image to bring the controls back.

## Rendering

Use **More → Graphics quality** to change the live view. Phones start in
[Auto](../../docs/SDK.md#automatic-page-quality) at up to 30 fps. They keep
the mapped shoreline, sample the sea floor at 32 m intervals and upload
small batches. Low uses the compact sky and ocean, Medium the balanced
settings and High the finer ocean. The engine tier limits the effects.

On desktop, without a shared quality choice, the original `?quality=`
profiles still work. Balanced is the default.

| Profile | Maximum pixel budget | Shadow map | Sampling |
|---|---:|---:|---|
| Compact | 1280 × 720 | 1024 | 1×, fast sky |
| Balanced | 1920 × 1080 | 1536 | 1×, fast sky |
| Ultra | 3840 × 2160 | 3072 | 4× MSAA, finer ocean, detailed surfaces and volumetric weather |

The pixel budget preserves the viewport aspect ratio and respects the
display pixel ratio. All profiles use the same wave frequencies and
mapped coastline. The harbour uses planar reflections in every profile.
Ultra enables them at all stations. Shared quality changes keep the current view.
The 30 and 60 fps controls are upper limits. Actual frame rate depends on
the device, browser, view and resolution.

## What the map supplies

- [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
  supply the shoreline, isthmus, woodland, beaches, roads, railway, building
  footprints, piers, harbour and navigational marks. The bundled
  [coast database](coast.json) is derived from the
  [Geofabrik Pomorskie extract](https://download.geofabrik.de/europe/poland/pomorskie/index.html)
  at 2026-12-26 21:21:21 UTC and is available under
  [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  Retain the data credit on screenshots and in derivatives.
- [GUGiK](https://www.geoportal.gov.pl/) supplies the separate NMT and NMPT
  height grids dated 2022-04-20. The repository does not include them.
  [The preparation script](heights.mjs) lists the four source files and
  samples ground elevations and above-ground returns on a 5 m grid.
  Survey gaps, the dunes beyond the sheets and the transition to the more
  recent waterline use terrain profiles.
- Materials, untagged roof forms, individual trees, beach activity, moored
  boats, the distant skyline and shipping are illustrative. The opposite
  coast follows mapped shorelines with simplified buildings and relief.
  The sea floor and shoals are modelled from the shoreline. This scene has
  no navigational or forecasting accuracy. The 2048 × 449 sea floor grid
  covers the peninsula to Cape Hel at 16 m intervals. It uses 3.51 MiB
  of RG16F texture storage. Small sandbars and corners of quays can be
  narrower than one cell.

The [Beaufort scale](https://weather.metoffice.gov.uk/guides/coast-and-sea/beaufort-scale)
describes wind. The example supplies one plausible set of wind-sea heights
and periods for limited fetch. At 5 Bft the open field uses 9.8 m/s from
the northeast, Hs 1.72 m and a peak period of 5.24 s. The sheltered side
uses 2.16 m/s, Hs 0.096 m and a period of 1.62 s. The highest settings are
illustrative severe seas. The model omits storm surge and flooding of the
peninsula. The [Hel coastal study](https://www.mdpi.com/2073-4441/16/7/1055)
describes how the local sand profiles change over time.

## Rebuild the local data

The measured relief requires the source grids. Only a refresh of the map
requires the regional PBF.
Run the following from the repository root with Python, pyosmium
(`osmium` 4.3.1) and Node.js. The first script selects entire ways and
relation rings. The second keeps the relevant tags, projects coordinates
around 54.7° N, 18.68° E and delta-encodes decimetres.

```sh
python3 examples/sea/extract.py pomorskie-261226.osm.pbf | \
  node examples/sea/project.mjs > coast.new.json
mkdir -p examples/sea/data
node examples/sea/heights.mjs grids > examples/sea/data/heights.json
```

Place the four ASCII files in `grids` under their original names. Git
ignores the prepared height field. Compare the new map with the bundled
file before replacing it. Recheck the
relations, pier and dock topology, waterline and camera locations after
a map revision. The following focused checks use a built SDK and Node.js
with module registration hooks.

```sh
node --test --test-concurrency=1 tests/ocean.mjs tests/peninsula.mjs tests/town.mjs \
  tests/sea-heights.mjs tests/mainland.mjs
```
