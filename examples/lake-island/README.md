# Lake island

The data shows Bielawa, a forest island in Lake Drawsko, Poland, at true scale.

Open [Lake island](https://map3d-demos.vercel.app/lake-island/) online or
[run it on your computer](../../docs/getting-started.md#run-the-demos) to change
the season, time of day and weather.

Compare the forest reflection in mist (`?scene=1&t=4`) and calm autumn light
(`?scene=5&t=4`) with the whitecaps in the storm (`?scene=3&t=4`). The
[lake waves](../../docs/OCEAN.md#sea-state) follow the film clock and the
same wind as the reeds. The mirror stays at mean lake level, 0 m. In calm
weather it reflects the forest and clouds across the lake.

The existing shore distances give depth and exposure on a 5 m grid.
[`seaFloor.bounded`](../../docs/OCEAN.md#coastal-grid) ends the water at
the survey edge, visible from above in summer and winter.
Shelter fades between 2 and 7 m depth. Even in the storm, significant wave
height stays at 4 cm in the shallows, below the surf threshold. Winter shows
open water. The film tracks snow on land and has no history of freezing
temperatures from which to infer lake ice.

Colours fade near the visible sun. Compare `?sunVeil=0`, `0.25`, `0.5` and
the default of `1` at the same moment with `&turn=5&t=12`.

Use `?turn=20` for one complete turn from a low camera over
the lake. The camera faces the sun at `&t=12`. Choose `turn=5`, `20` or
`60` for morning, early daylight or noon. At noon the sun reaches 59.3°.
Add `&throughTrees=1` to the 20° turn for a moving view behind branches.

`convert.mjs` builds `lake-island.json` from two public data sources.

- Shores, land use, paths, piers and buildings come from OpenStreetMap,
  © OpenStreetMap contributors. This part of the file is available under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).
- Ground and tree heights come from the elevation models of GUGiK, the Polish
  Head Office of Geodesy and Cartography.

Keep both credits when you publish the example or pictures of it.
