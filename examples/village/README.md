# Village

Open [Village](https://map3d-demos.vercel.app/village/) online or
[run it on your computer](../../docs/getting-started.md#run-the-demos). The title menu connects a seasonal
film with a drive through a fictional valley. Both landscapes use generated
terrain, fields, buildings and trees. Neither needs map data or image files.

## Valley road

Choose [Farmyard](https://map3d-demos.vercel.app/village/?view=farm), Houses, Estate,
Market or Aerial. Press **Drive** or Space to follow traffic towards town.
Drag to orbit, Shift-drag to pan and select a building to see its family,
floors, roof and detail level. Use **More → Road region** to compare Lowlands
and [Foothills](https://map3d-demos.vercel.app/village/?view=farm&region=foothills).
Both presets use the same 152 footprints. Add `&sync` to build locally
without a worker. Choose **Seasonal film** in the title menu to return to the fields.

[The survey](valley.js) defines the parcels, houses and viewpoints. The
[road and traffic](road.js) use the same crops and trees as the film.

## Seasonal film

- `land.js` lays out the fields and cuts them around roads, woods and the
  village. Fields look different in every season, so the page replaces the
  tiles when the season changes.
- `pack.js` holds the crops, plants, colours and card styles.
- `film.js` holds the camera, hours and weather of each scene.

The page shares its controls and weather with the other examples through
`../viewer`.
