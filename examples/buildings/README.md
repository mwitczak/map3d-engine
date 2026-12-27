# Exploring a district

Run `examples/web/serve.sh` from the source checkout with the WASM build
tools and TypeScript 5.8.3 available. Open the following paths under
`http://127.0.0.1:8080` in a WebGPU browser.

| Path | What to try |
|---|---|
| `/buildings/harbour.html` | Orbit a warehouse and a courtyard house and save a PNG. The waterfront uses its own JSON authoring example with no OSM data or regional pack. |
| `/buildings/harbour.html?cutaway` | Start at the courtyard and orbit low over the quay. A connected camera cutaway reveals two sides of the courtyard floor. |
| `/buildings/catalogue.html` | Compare 28 independently classified buildings under the same daylight. Open a card to orbit that building and save a PNG. |
| `/buildings/` | Drive from a farmyard towards town. Pick a building for its resolved class, floor count, roof and current detail. Try the aerial stop at 1500 m. Change the light or region and save a PNG. |
| `/buildings/?region=foothills` | Compare the second preset with lowlands using the same biome. |
| `/buildings/?sync` | Generate the same district locally without a worker. |
| `/poznan/?buildings=urban` | Follow the Jeżyce sequence on Medium. Click a building for its source ID and layout. Append `&sync` to use the local builder. Remove the query to return to the original generator. |

Valley Road is an authored landscape. Its farmyards, market, fields,
orchards and slopes demonstrate a pack author's workflow. The Poznań
adapter supplements the example export with a [matched snapshot](../poznan/README.md#building-observations)
where whole building outlines agree. The map credits in that example apply
to both views.

Read [the SDK contract](../../docs/BUILDING_PROGRAM.md) for units, ownership,
exact colours and rollback. [prepare.js](prepare.js) assembles the packs
and the stream. [dispatch.js](dispatch.js) transfers jobs to
[worker.js](worker.js). The local fallback calls the same builder.

## Reproducing comparisons

Run one browser at a time after the WASM build. Set `CHROMIUM` to the
browser executable and `PLAYWRIGHT_MODULE` to the Playwright module if
they are outside the defaults. The runner serves local files through
Playwright and refuses remote requests. From the repository root run

```sh
node scripts/buildings/chromium.mjs --trial --packages "$TRIAL/node_modules/@map3d"
node scripts/buildings/chromium.mjs --intel --inspection "$OUT/details"
node scripts/buildings/chromium.mjs --intel --ranges "$OUT/draws"
node scripts/buildings/chromium.mjs --intel --pictures "$OUT/stills" --site poznan --baseline "$BASE"
node scripts/buildings/chromium.mjs --intel --pictures "$OUT/stills" --site valley
node scripts/buildings/chromium.mjs --intel --bench "$OUT/times" --site poznan --baseline "$BASE" --modes previous,empty,legacy,shell,regional --in-flight 4
node scripts/buildings/chromium.mjs --intel --bench "$OUT/times" --site valley --modes empty,legacy,shell,regional --in-flight 4
node scripts/buildings/cpu.mjs
```

`BASE` is a checkout with the prior WASM and SDK. `TRIAL` is an external
project containing the published packages. Add `--packages` to a picture or
timing run to use those same packages. `--intel` verifies the hardware.
For the Apple target run with `--ultra` in place of `--intel` and verify the
recorded adapter. Keep driver assembly dumps in a separate process.

The range check counts direct submissions with the full ring, then
requests each occupied owner separately using the same camera. Its
allowance can change when a bin is no longer shared. Treat standalone
results as independent measurements. This test disables light map
generation and checks visible near, middle and far geometry on both grids.
The timing runs use the complete lighting path.

The inspection writes an unlabelled gallery at 10, 30 and 80 m setbacks.
The row key is in `inspection.json`. At three nearby street positions the
test also changes only the near clipping plane from 0.27 to 1.08 m. In
the stairwell crop fewer than 0.2% of pixels may change by eight or more
in any colour channel. This diagnostic uses Medium with 4 samples and the
high detail pack. Keep it separate from the performance trials.

The matched still test checks a repeat and a deliberate camera offset.
The timing run keeps all intervals, waits for at least 120 warm-up frames,
records GPU coverage and saves the raw samples alongside per-view percentiles,
comparisons and target assessments. `--in-flight 4` bounds outstanding
submissions equally in all controls. Omit it for normal browser pacing.
Compare like pacing and device settings. A missing measurement leaves an
unknown result. The shell control retains the site, primary surfaces and
light proxies. The empty control retains the non-building scene.

`request` measures synchronous submission. `preparation` takes the change
in `stream.preparationMs` each frame, so it also catches work after worker
replies, including admission and snapshot construction. The `Active`
distributions cover only requests or frames with work. Time after the
last recorded draw is listed separately. Worker totals include all passes
to fit the budget and all changed buffers for one owner.
