# Building catalogue

Follow the [setup instructions](../../docs/getting-started.md#run-the-demos) and open the
[catalogue](http://127.0.0.1:8080/buildings/catalogue.html) to compare 28
building families under the same daylight. Select a card to orbit the
building, inspect the materials and dimensions or save a PNG.

[Village](../village/README.md) places the same families along a road through
fields, housing estates and a market. [City](../city/README.md#building-observations)
uses a matched snapshot of building observations alongside the city export.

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
node scripts/buildings/chromium.mjs --intel --pictures "$OUT/stills" --site city --baseline "$BASE"
node scripts/buildings/chromium.mjs --intel --pictures "$OUT/stills" --site valley
node scripts/buildings/chromium.mjs --intel --bench "$OUT/times" --site city --baseline "$BASE" --modes previous,empty,legacy,shell,regional --in-flight 4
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
