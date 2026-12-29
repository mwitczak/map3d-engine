# Getting started

## Run the demos

Start in the root of a clean checkout. Use Rust with Cargo and rustup, Node.js
22.15 or later with npm, Python 3 and a WebGPU browser. Install the WebAssembly
target and the CLI version pinned by `Cargo.lock` once.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100 --locked
sh examples/web/serve.sh
```

The [server script](../examples/web/serve.sh) builds the web SDK, compiles the
short TypeScript sample with TypeScript 5.8.3 via npm and serves the checkout's
examples on [localhost](http://127.0.0.1:8080/). The first build needs internet
access. Leave the server running and open a link below. For mountains, run
`node examples/mountains/prepare.mjs --fetch` in the repository root before
opening the page. The other seven demos need no preparation.

| Demo | Try it | Data needed after the build |
| --- | --- | --- |
| [OSM live](http://127.0.0.1:8080/osm-live/) | Search for a place, pan and select a building | [Live map and terrain requests](../examples/osm-live/README.md), no local extracts |
| [City](http://127.0.0.1:8080/city/) | Follow a tram through the city or see [rain at night](http://127.0.0.1:8080/city/?hour=23&weather=rain) | [Bundled city and building observations](../examples/city/README.md) |
| [Vehicle interior](http://127.0.0.1:8080/vehicle-interior/) | Look past the [grab rail](http://127.0.0.1:8080/vehicle-interior/?t=1) or hide the post and watch the [seat shadow](http://127.0.0.1:8080/vehicle-interior/?view=shadow) disappear | Generated street and vehicle |
| [Sea](http://127.0.0.1:8080/sea/) | Compare waves on the open sea and in a sheltered bay | Bundled coast and modelled heights. [Measured relief is optional](../examples/sea/README.md#rebuild-the-local-data) |
| [Mountains](http://127.0.0.1:8080/mountains/) | Watch clouds cross three mountain ranges | [Fetch and prepare local layers](../examples/mountains/README.md#prepare-the-data) once, about 2.07 GB of downloads |
| [Village](http://127.0.0.1:8080/village/) | Watch the crops change or [drive from the farmyard](http://127.0.0.1:8080/village/?view=farm) | [Generated fields, villages and traffic](../examples/village/README.md) |
| [Lake island](http://127.0.0.1:8080/lake-island/) | Orbit a wooded island | [Bundled map and heights](../examples/lake-island/README.md) |
| [Living island](http://127.0.0.1:8080/island/) | Follow the railway and generate a new island | Generated from a seed |

In the City, Lake island and Village films, click or drag on the line
above the controls to choose a scene. Swipe on a phone or use the left and
right arrow keys. Choosing a scene restores its camera, season, time and
weather. The URL counts scenes from zero, so `?scene=2&t=0` pauses at the
start of the third scene.

Open the title menu to switch places or return to the list. In **More**,
choose 16, 32 or 64 samples and **Save photo** to export a 1920 × 1080 PNG.
Press Escape or choose Cancel to interrupt the exposure.

## Code and reference

Start with [First image](http://127.0.0.1:8080/web/) and its
[TypeScript source](../examples/web/first.ts) for the shortest path from a scene
to a frame. The [building catalogue](http://127.0.0.1:8080/buildings/catalogue.html)
illustrates 28 families in the [Polish building pack](../buildings-pl/README.md).
See the [SDK guide](SDK.md), [building programs](BUILDING_PROGRAM.md)
and [photo mode](photo-mode.md) for the APIs behind the examples.
