# Poznań — Owalnica na ul. Kościelnej

A 700 × 700 m section of Jeżyce in Poznań, Poland, centered on the historic
oval square **Owalnica na ul. Kościelnej** (ul. Kościelna, św. Wawrzyńca,
Jeżycka and Nad Wierzbakiem, extending to ul. Dąbrowskiego tram lines and the
northern railway corridor), surrounded by a 2200 × 2200 m urban context at true
scale.

`poznan.json` is built with `convert.mjs` from two public data sources:

- Street network, crossings, tram and railway tracks, park areas, tree
  locations and building footprints come from OpenStreetMap,
  © OpenStreetMap contributors, under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).
- Terrain heights (NMT 5 m) and 3D building heights (LoD1) come from
  GUGiK, the Polish Head Office of Geodesy and Cartography.

To regenerate `poznan.json` from local OpenStreetMap and GUGiK extracts:

```sh
node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>
```

Keep both credits when you publish the example or images from it.

## Building observations

The optional `?buildings=urban` view uses the same road, terrain and building
coordinates. The original exporter combined survey heights, mapped heights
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
