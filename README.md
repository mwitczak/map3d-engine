# Map3D Engine

**Turn maps into worlds.**

Map3D Engine is a standalone 3D renderer built with Rust and wgpu. It turns
prepared geographic data or custom scenes into interactive WebGPU views and
native PNG images. Try rendering two clay towers on a green island without
any game assets or map downloads.

Run either path from the directory containing `Cargo.toml`. Use a recent stable
Rust toolchain with Cargo and a system linker.
The first build downloads dependencies. Both `map3d-engine` (Rust) and
`@map3d/engine` (TypeScript) are 0.1.0 previews built from this checkout.
Neither quick start requires a Map3D Engine release on crates.io or npm.

## Rust · Save a PNG

You need a compatible GPU adapter and driver, even without a window.

```sh
cargo run --locked --release --target-dir target --example png -- \
  fixtures/hello.json fixtures/frame.json target/island.png
```

Open **`target/island.png`**. [The example](examples/png.rs) calls
`map3d_engine::save_png` and writes a 961 × 540 RGBA image. Rerunning replaces it.
The extra column exercises row padding when Rust reads pixels back from the GPU.

## TypeScript · Draw with WebGPU

Use a POSIX shell, rustup, Node.js 22 or 24 with npm, Python 3.9+ and a
WebGPU browser with an accessible GPU adapter. The first two commands prepare
the Rust target and install the CLI under `target/tools/bin` for this checkout.
Skip `cargo install` if `wasm-bindgen` 0.2.100 is already on your `PATH`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100 --locked --root target/tools
sh examples/web/serve.sh
```

Leave the server running and open **[http://127.0.0.1:8080/](http://127.0.0.1:8080/)**.
Expect the same towers and a **WebGPU** label. The fixed 961 × 540 view has
no download button. Use the Rust command for a PNG at that size.
**Orbit and save PNG** opens an interactive 16:9 view. **Save PNG** downloads
its current 960 × 540 image as `island.png`.

Use the HTTP URL for module and WASM loading. A `file://` page will fail.
If you see `no compatible GPU adapter`, check the browser's hardware acceleration
and your GPU driver. Stop the server with Ctrl+C.

The [launcher](examples/web/serve.sh) builds WASM, copies the local SDK and
fixtures into `target/first-image/` and uses npm to fetch TypeScript 5.8.3.
It serves only that directory. The core of the [TypeScript example](examples/web/first.ts)
uses the local package through the page's import map.

```ts
import { createRenderer, type Frame, type Scene } from '@map3d/engine';

const scene: Scene = await (await fetch('./hello.json')).json();
const frame: Frame = await (await fetch('./frame.json')).json();
const renderer = await createRenderer(document.querySelector('canvas')!);
renderer.load(scene);
renderer.draw(frame);
```

Edit [the towers](fixtures/hello.json) or [the camera](fixtures/frame.json),
then restart the launcher and reload the page to see the change.

See the [SDK reference](docs/SDK.md) for scene formats and rendering contracts.
