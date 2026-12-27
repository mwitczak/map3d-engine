# Bielawa

A forest island in Lake Drawsko, Poland, at true scale. The seasons, the hour
and the weather can be changed while it runs.

Colours fade near the visible sun. Compare `?sunVeil=0`, `0.25`, `0.5` and
the default of `1` at the same moment with `&turn=5&t=12`.

Use `?turn=20` for one complete turn from a low camera over
the lake. The camera faces the sun at `&t=12`. Choose `turn=5`, `20` or
`60` for morning, early daylight or noon. At noon the sun reaches 59.3°.
Add `&throughTrees=1` to the 20° turn for a moving view behind branches.

`bielawa.json` was made with `convert.mjs` from two public sources:

- Shores, land use, paths, piers and buildings come from OpenStreetMap,
  © OpenStreetMap contributors. This part of the file is available under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).
- Ground and tree heights come from the elevation models of GUGiK, the Polish
  Head Office of Geodesy and Cartography.

Keep both credits when you publish the example or pictures of it.
