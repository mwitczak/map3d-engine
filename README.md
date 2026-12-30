# Map3D Engine

**[Live demos](https://map3d-demos.vercel.app)**

A 3D engine for map data, written in Rust and WebGPU, with a JavaScript SDK.
It draws terrain, buildings, streets, trees, water and weather in the browser.
You need a browser with WebGPU.

<img src="https://github.com/user-attachments/assets/5bf0a809-67f3-4516-8930-0d652eecb2e6" alt="Waves breaking on a long Baltic beach beside a small town"><br>
<sub>Jastarnia, Hel Peninsula, Poland</sub>

## Seasons

<img src="https://github.com/user-attachments/assets/c734d00b-66b9-4d74-b070-56551effba7e" alt="One forest island in spring, summer, autumn and winter"><br>
<sub>Bielawa Island, Lake Drawsko, Poland</sub>

## Weather and light

| <img src="https://github.com/user-attachments/assets/392baa74-8d21-4174-8af5-5d978d7048b5" alt="Mist between mountain ridges at dawn"> | <img src="https://github.com/user-attachments/assets/f5bf36b5-f0f7-49ca-9d0f-194381f0b067" alt="Low sun on a rough sea beside a long beach"> |
|---|---|
| Valley mist at dawn.<br><sub>Połonina Caryńska, Bieszczady Mountains, Poland</sub> | Waves in a gale.<br><sub>Jastarnia, Baltic Sea, Poland</sub> |

## Places from OpenStreetMap

<img src="https://github.com/user-attachments/assets/8a420de7-8d20-4705-a688-295a4e22da6a" alt="An old market square seen from above"><br>
<sub>Stary Rynek, Poznań, Poland</sub>

The OSM live example builds streets and buildings for a place you search for.

## Run it on your computer

```sh
sh examples/web/serve.sh
```

Then open `localhost:8080` in your browser and pick a place.
See [getting started](docs/getting-started.md) for the setup.

To use the engine in your own page, read the [SDK guide](docs/SDK.md).

The code is free to use under the [MIT licence](LICENSE). Map data and files made
from it keep the licences of their sources.

---

<sub>All pictures are rendered by the engine. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Heights and buildings in Poland: [GUGiK](https://www.geoportal.gov.pl/). Heights in the market square picture: [Mapzen Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).</sub>
