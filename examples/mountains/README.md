# Mountains

Look east from the grass crest of Połonina Caryńska, across Mały Staw towards Śnieżka or over the farm strips of Gładyszów towards Magura Małastowska. The same three viewpoints work in eight lighting and weather conditions. All the geometry and weather use the public APIs of `@map3d/engine` and `@map3d/kit`.

## Prepare the data

Run this command from the repository root with Node.js 22 or later.

```sh
node examples/mountains/prepare.mjs --fetch
```

The first run downloads about 2.07 GB from the public sources in [inputs.json](inputs.json) to `~/.cache/map3d/mountains`. Requests run one at a time with a pause between them. No accounts or extra packages are needed. The script generates about 3.8 MB in `examples/mountains/data/`. Git ignores this directory. It contains four compressed layers per site and a generated `index.json` with file sizes, hashes and summit records. The browser only needs these local outputs.

Use `--cache=DIR` to choose another source cache outside the checkout. Omit `--fetch` to rebuild offline. Add `--site=carynska`, `--site=karpacz` or `--site=gladyszow` to prepare a single view. Rerunning the command reuses cached downloads. Raster inputs have pinned sizes and SHA-256 digests. Dated Overpass extracts are checked after choosing and sorting features because response metadata can vary.

[Survey preparation](survey.mjs) builds the Karpacz intermediate grid in memory from 31 GUGiK sheets. It fills gaps in the 5 m survey with averages from the 1 m mosaic, samples a 30 m lattice and checks its projection onto the terrain rings against the expected digest.

## Open the example

Use the [shared demo server](../../docs/getting-started.md#run-the-demos) and open
Mountains (`localhost:8080/mountains/`). To run just this example from
the repository root, build the WebAssembly SDK if needed and serve the tree. The build uses the Rust `wasm32-unknown-unknown` target and a `wasm-bindgen` CLI matching the lockfile. Set `WASM_BINDGEN` to select an existing executable.

```sh
bash scripts/build-wasm.sh
python3 -m http.server 5435 --bind 127.0.0.1
```

Open Mountains (`localhost:5435/examples/mountains/`) with WebGPU enabled. The import map resolves the two packages from this checkout. Only the small prepared layers are served. Keep the `.gz` files as ordinary binary responses without HTTP `Content-Encoding`. The client checks each SHA-256 before decompression.

Choose a place and a weather button. Links such as `?site=karpacz&weather=morning` preserve both choices. **Peaks** places the labels at the projected ground samples below the recorded summit coordinates. **Data & credits** includes live geometry counts, memory counters and the derived map download.

| Control | Action |
| --- | --- |
| Drag or arrows | Look around within the prepared sector |
| Wheel, pinch or + and − | Change the vertical field of view |
| W A S D | Move up to 6 m east or west and north or south of the station |
| P or R | Toggle summits or restore the camera |
| 1 through 8 | Noon, cumulus, mist, front, clearing, autumn, snow, dusk |
| Play wind or Space with the canvas focused | Advance or pause the scene clock |
| Save photo | Pause and render a 1920 × 1080 PNG. Choose 16, 32 or 64 samples under More. Escape cancels |

Phones use [automatic page quality](../../docs/SDK.md#automatic-page-quality).
The camera button saves the current buffer. **More → Save photo** starts a
separate exposure with a higher memory cost. The default photo sample count
is 16 on phones and 32 on desktop.

The first two cameras start 1.65 m and 1.68 m above ground. The third is an elevated view 270 m above a field, high enough to see the village and the ridge behind it. This is a set of fixed overlooks. Individual trees cover the viewing sector, with a guard for camera motion. The wider landscape uses aggregated cover.

## Run the terrain tests

```sh
node --test examples/mountains/terrain.test.mjs
```

Small synthetic grids exercise both seam layouts without downloads. Checks of the prepared layers and mapped summits skip when the corresponding data is absent. Run the same command after preparation to include them.

## How the terrain works

[Site records](sites.js) define camera positions and angles. Preparation reads three summits per view from a separate OpenStreetMap snapshot. A local east, north, up frame uses the WGS84 ellipsoid. Heights keep their measured scale. The surface falls about 132 m below the observer's tangent plane at 41 km. No atmospheric refraction is applied.

| Outer half-width in metres | Node interval in metres |
| --- | --- |
| 80 | 1 |
| 540 | 5 |
| 1,470 | 10 |
| 4,500 | 30 |
| 10,560 | 60 |
| 21,120 | 120 |
| 41,040 | 240 |

An additional 15 m grid covers the narrow eastern ridges at Caryńska. Adjacent grids use the very same edge vertices. Fans split the coarser triangle along each finer edge. [Tests](terrain.test.mjs) check every edge in both layouts, signed area, winding, interpolation, coverage and line of sight. They compare bearings and elevations against a separate Earth-centred calculation. Walking keeps all grids and vegetation bands stationary. Roots and clipped trail strips use the drawn triangles.

The 1 m and 5 m rings require measured ground. Farther away, the importer prefers local bare-earth surveys, then the Karpacz patch, then GLO-30. Spacing describes the mesh. Interpolation cannot recover missing fine measurements. Copernicus is a surface model referenced to EGM2008. A 210 m taper on its side of survey boundaries reduces jumps from tree tops. There is no full vertical datum conversion. The lake level comes from the median elevation inside its mapped shoreline. Its reflections use the sky.

[Terrain preparation](prepare.mjs) produces four gzip files per site. The browser builds the landscape locally, including paths, buildings, an estimated canopy and individual blades near the camera.

| Suffix | Uncompressed representation |
| --- | --- |
| `.height.gz` | Little-endian 16-bit deltas modulo 65,536, in units of 4 cm, in the sample order in [terrain.js](terrain.js) |
| `.cover.gz` | One byte per node. High nibble for a grouped land class, low nibble for estimated tree cover from 0 to 15 |
| `.objects.gz` | 1024 × 1024 cells at 4 m. Second-highest of five paired NMPT minus NMT readings in quarter metres. 255 denotes no survey |
| `.osm.gz` | JSON array of records `[class, way ID, [dx, dy, …]]`. Accumulate decimetres east and north from zero for each way |

The phone geometry reads the same files, retaining the 1 m lattice within 40 m and the same outer boundary. It uses coarser rings between them, thinner distant stands and fewer snow triangles. The compact view omits terrain-following mist and Low uses fast weather.

Road widths, buildings above their footprints, mowing, species, crowns and cloud fields are illustrative. Unmapped parcels follow clearings and hedges. The desktop atmosphere uses [volume weather](../../docs/physical-weather.md) with `medium.extendedRange` enabled, a 64 km far plane and a terrain field for local mist. The presets describe possible conditions. Snow cover follows height, grade and exposure to a westerly wind. A soft layer of drifts covers the closest grass in the winter ridge view.

Grass clumps and the ground beneath them share a dryness field, so the colour patches continue beyond individual blades. In winter the same snow mask governs ground cover and which shrubs protrude through drifts.

The [storm preset](weather.js) places a shallow cloud bank below a continuous deck. The shorter path through the lower bank preserves detail at grazing angles within the photo renderer's sample budget. Passing clouds at Caryńska use a 32³ colour lookup table to deepen the sky and lift bright, nearly neutral cloud tops. Both the live view and saved photos use this table.

## Data and reuse

- [GUGiK ground model](https://www.geoportal.gov.pl/pl/dane/numeryczny-model-terenu-nmt/) and [surface model](https://www.geoportal.gov.pl/pl/dane/numeryczny-model-pokrycia-terenu-nmpt/), NMT and NMPT, 2020–25, EPSG:2180 and PL-EVRF2007-NH. Free public data. Reprojected, sampled and differenced for these views.
- [OpenStreetMap](https://www.openstreetmap.org/copyright) © OpenStreetMap contributors. The generated databases in `data/*.osm.gz` and summit records in `data/index.json` are available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The map layers are separate from the height and land cover grids.
- [ESA WorldCover 2021 v200](https://esa-worldcover.org/en/data-access), 10 m, resampled, grouped and aggregated under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium.
- [Copernicus DEM GLO-30 Public](https://registry.opendata.aws/copernicus-dem/), resampled and locally adjusted. [Licence and attribution](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM). Relief produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.

Retain the applicable notices and map attribution when sharing pictures.
