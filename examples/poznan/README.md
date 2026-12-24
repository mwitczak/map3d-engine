# Poznań

A 680 × 680 m section of central Poznań, Poland, at true scale — covering
Plac Mickiewicza, Park Mickiewicza and its reflecting basin, Zamek Cesarski,
Teatr Wielki (Opera), Most Uniwersytecki viaduct with tram tracks, and the
adjacent railway cutting.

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
