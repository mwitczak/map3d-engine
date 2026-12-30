# Housing estate

The film follows the long wave-shaped apartment block on Obrońców Wybrzeża
in Przymorze, Gdańsk. Open [Housing estate](https://map3d-demos.vercel.app/estate/) online
or [run it on your computer](../../docs/getting-started.md#run-the-demos).
The four shots last 12 seconds each. Use the arrow keys to change scenes
or open a paused view.

| Scene | View |
| --- | --- |
| [Aerial](https://map3d-demos.vercel.app/estate/?scene=0&t=0) | Afternoon, looking north-west over the balconies and towers |
| [Street](https://map3d-demos.vercel.app/estate/?scene=1&t=0) | On the path along the north galleries |
| [Facade](https://map3d-demos.vercel.app/estate/?scene=2&t=0) | Morning light on the south balconies |
| [Night](https://map3d-demos.vercel.app/estate/?scene=3&t=0) | The whole block, towers and lit streets from the south-east at 21:18 |

## Map and interpretation

The bundled [estate.json](estate.json) is derived from
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
and distributed under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Keep the credit when sharing the map or pictures.

The Overpass extract of 29 December 2026 uses `out body geom` and bounds
`54.4015,18.5835,54.4185,18.6130` in south, west, north, east order.
The example uses a level square 1.8 km across, centred at 54.4092° N,
18.5972° E. Local coordinates are metres east and north. To regenerate
the file from the same extract, run this command in the repository root.

```sh
node examples/estate/convert.mjs osm.json
```

The map supplies footprints, available heights and floor counts, roads,
paths, tracks, land use, playground outlines, trees and street furniture.
The converter joins matching end walls into seven continuous blocks.
The longest has 16 sections and 11 storeys. Where both height and floor
count are missing, the converter assumes one storey for footprints up
to 40 m², or up to 65 m² if they are at most 4.2 m wide.
Side-by-side garage-sized bays in runs of three or more suggest flat-roof
garages. The Polish building presets supply the surrounding architecture.
The tall part of a commercial building uses an office facade.

The shrubs, hedges, extra groups of trees, slides and swings are invented.
Their positions leave room for mapped paths, buildings and parking.
The gallery and balcony layouts, doorways, roof equipment, occupied
windows, extra lamps, parked cars and tram movement are illustrative.
The neighbourhoods and wooded gaps beyond the map are fictional.
