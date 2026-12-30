# City

The survey covers Jeżyce in Poznań, Poland, around the historic oval square on Kościelna Street.

The 700 × 700 m core extends from the tram lines to the railway corridor
in the north. The surrounding district spans 2200 × 2200 m at true scale.

`convert.mjs` builds `city.json` from two public data sources.

- Street network, crossings, tram and railway tracks, park areas, tree
  locations and building footprints come from OpenStreetMap,
  © OpenStreetMap contributors, under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).
- Terrain heights (NMT 5 m) and 3D building heights (LoD1) come from
  GUGiK, the Polish Head Office of Geodesy and Cartography.

Run this command in the example directory to regenerate `city.json` from local extracts.

```sh
node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>
```

Keep both credits when you publish the example or images from it.

## Streets

The core uses `@map3d/roads-pl` for lane lines, crossing stripes, approach
rows, cycle symbols and sign panels. The viewer uses compact outlines.
High and ultra detail keep the same sign positions and use full outlines.

The checked-in survey has lane counts, yield markings, pedestrian crossings
and six cycle paths. A D-6 sign needs a crossing accepted for painting and
room for the entire panel beside the road. Yield paint alone does not
establish a priority sign. The survey has no street names or mapped signs.

New exports retain road tags and sign nodes separately. A named side
street at a junction can then have a plate. Direction, exceptions and
the complete sign code determine which other panels can be drawn.

## Building observations

Open [City](https://map3d-demos.vercel.app/city/) online or
[run it on your computer](../../docs/getting-started.md#run-the-demos). The city uses the urban preset from
`@map3d/buildings-pl` with `@map3d/city`. Select a building to see its source
key, family, floors, roof and current detail level. Old links with
`?buildings=urban` open the same view. Use `?sync` to build without a worker.

The original exporter combined survey heights, mapped heights
and estimates. Its `apartments` label also included plain residential use.
The adapter treats those heights as derived and the label as residential.
New exports include the source evidence directly.

For the earlier export, [observations.json](observations.json) contains
building observations from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), retrieved
from [Overpass](https://overpass-api.de/) on 27 December 2026. The snapshot
contains 332 of the 393 footprints, including 315 mapped floor counts, nine
roof shapes, one height and one construction year. Inferred style remains
an interpretation. No addresses, contributors' names or external requests
are needed to run the example.

To reproduce the matching procedure, save the response to this query locally.

```overpass
[out:json][timeout:60];
(
  way["building"](52.4111,16.8984,52.4205,16.9136);
  rel["building"](52.4111,16.8984,52.4205,16.9136);
);
out geom;
```

In this directory run `node observations.mjs extract.json candidate.json`.
The matcher accepts only closed single-ring ways. It checks the ID and all
vertices in sequence, allowing either direction and a different start.
It uses the original decimetre rounding and 25 cm minimum step. Relations,
holes and changed outlines are left out. A SHA-256 digest binds the result
to the input buildings and projection origin. The file also records the
response digest and time. A different export disables the overlay.
Later extracts can contain different features and need a new review.
