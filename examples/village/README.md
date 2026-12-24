# Village and fields

A made-up village in a valley, at true scale. Everything is generated: the
hills, the strips of fields, the stream, the houses and the trees. It uses no
map data and no image files.

- `land.js` lays out the fields and cuts them around roads, woods and the
  village. Fields look different in every season, so the page replaces the
  tiles when the season changes.
- `pack.js` holds the crops, plants, colours and card styles.
- `film.js` holds the camera, hours and weather of each scene.

The page shares its controls and weather with the other examples through
`../viewer`.
