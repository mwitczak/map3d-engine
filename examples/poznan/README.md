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
