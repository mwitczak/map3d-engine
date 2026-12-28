# Photo Mode

In any [demo](getting-started.md#run-the-demos), open **More**, choose **Photo samples**
and select **Save photo**. The viewer holds the scene still while it renders
a 1920 × 1080 PNG. Press Escape or select Cancel to stop without downloading
a partial image. The camera button copies the preview at its current size,
except in Mountains, where it also starts a full exposure.

A renderer with the `photoMode` capability can take a still of a resident scene. The result is always 1920 × 1080, even when the preview is smaller. Frame the shot at 16:9 to match the horizontal field of view. Pause the animation loop and tile publication for the duration of the request. The camera, actor poses and weather come from one frame.

```js
const stop = new AbortController()
cancelButton.onclick = () => stop.abort()

try {
  const { png, stats } = await renderer.capture(frame, {
    samples: 32, seed: 42, format: 'png',
    lens: { sensorHeightM: 0.0088, fNumber: 4 },
    signal: stop.signal,
    onProgress({ stage, completed, total }) {
      status.textContent = stage === 'accumulating' ? `${completed} / ${total}` : stage
    },
  })
  console.log(stats.elapsedMs, stats.gpuMs, stats.peakBytes)
  const url = URL.createObjectURL(png)
  const link = Object.assign(document.createElement('a'), { href: url, download: 'scene.png' })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
} catch (error) {
  if (error.name !== 'AbortError') throw error
} finally {
  renderer.draw(frame)
}
```

See the [shared viewer](../examples/viewer/ui.js) for the download and cancellation controls. The public types are `CaptureSamples`, `CaptureOptions`, `CaptureProgress` and `CaptureResult` in `@map3d/engine`. The API is on `StreamingRenderer`, the result of `createRenderer`.

| Option | Default | Meaning |
| --- | --- | --- |
| `samples` | 32 | Exactly 16, 32 or 64 camera samples per pixel |
| `seed` | 0 | Unsigned 32-bit sampling seed, independent of the scene seed |
| `lens.sensorHeightM` | 0.0088 | Sensor height in metres from 0.001 through 0.1 |
| `lens.fNumber` | 4 | Aperture number from 0.5 through 128 |
| `format` | `'png'` | Also return a PNG Blob. Choose `'rgba'` to skip compression |
| `signal` | omitted | AbortSignal checked before submission, after completion and during export |
| `onProgress` | omitted | Synchronous callback receiving a fresh progress record |

The result includes `width`, `height`, `samples`, `seed` and an opaque sRGB `rgba` Uint8Array, top row first at 7680 bytes per row. PNG encoding uses a separate 2D canvas. No sample acquires a presentation texture. Keep the original frame and the scene, pack and terrain versions for replay. Floating-point results may vary across devices.

## Integration

The call serializes the frame before the first callback. It reuses the device, scene and static geometry. The live sample count, render targets, exposure state, probe history and timer are parked while the job uses a 1× offscreen graph. GI probes follow the frame settings. Simulation time stays fixed while subpixel position, pupil position, solar direction and volume sampling advance through separate rotated Halton dimensions. The thin lens uses the camera's vertical field of view and axial `camera.focus` in metres. The physical pupil replaces `camera.blur`, tilt and layered depth of field. Capture holds the supplied `effects.exposure` in stops and ignores automatic exposure. Use a fixed exposure to compare the preview and still.

Each output pixel owns one linear FP32 RGB mean and luminance M2, updated with Welford's recurrence. The buffer takes 33,177,600 bytes at every sample count. The first sample initializes it. Only the converged mean goes through bloom, grading, the tone curve and sRGB conversion. The final image is copied to an aligned staging buffer and mapped asynchronously. A four-byte fence between submissions bounds outstanding work to one sample.

With `effects.sunVeil`, the photograph averages solar visibility over the
jittered samples in a separate 16-byte buffer. The lens applies the veil to
the mean image once, using the original camera and sun direction. The live
opening filter stays at its pre-capture value.

## Water and wet ground

With V2 physical weather, set `effects.mirror` to the water elevation in metres or `effects.wetMirror` to the local road elevation. Enable `effects.reflections` and supply wetness or ice for wet ground. Each active plane adds a scene traversal and an atmospheric pass per sample. The planar images measure 960 × 540 at 16 samples and 1920 × 1080 at 32 or 64.

The reflected cameras follow the same shifted lens as the main camera. Each borrows the main colour and depth targets before the main draw. The integrator starts at the plane and stops at the reflected surface or sky. Wires use their own depth and preserve the underlying range in the reflection image. The main view then integrates the stretch from the surface to the eye once.

Each subpixel samples a seeded rough reflection direction. The hit distance limits how far that direction moves the lookup across the plane. Steep slopes, missing hits, large height differences and image edges fall back to the filtered sky. This planar approximation cannot recover objects hidden from the reflected camera. Reflections do not recurse.

## Progress and interruption

The stages are `preparing`, `accumulating`, `developing` and `ready`. Each event has `completed`, `total`, `elapsedMs`, `etaMs` and `bytes`. ETA estimates remaining sampling time after the first sample. Preparing includes synchronous pipeline creation on first use. A running GPU submission or browser encoder may finish before a cancellation settles.

Call `renderer.cancelCapture()` or abort the signal. Both release the active capture immediately, including while a readback is pending. A live draw, resize, setting the sample count, display peak or colour table, publishing a tile or scene, and disposal invalidate the still. Cancellation reports `cancelled` and rejects with `AbortError`. Other failures report `failed`. Only one capture can be pending. Await its settlement before retrying. No partial image is returned. On device loss dispose and recreate the renderer.

## Accounting

The result's `stats` separates `prepareMs`, `readableMs` (shutter to RGBA), `encodeMs` and `elapsedMs`. The per-sample `log` records wall time, GPU span and pass times. Capture has a private timer. Its `accumulate` field uses the otherwise idle automatic-exposure slot and includes the final mean resolve. The `photo` field measures the lens pass. Only live frames appear in `renderer.frameLog()`. Enable `timings: true` when creating the renderer to request timestamps. `gpuMs` sums each sample's first-to-last GPU span and is null if any result is missing. It excludes CPU setup, intervals between submissions and PNG compression.

Pixels and timestamps can arrive independently. At the `developing` stage the SDK gives pending timestamp reads a 100 ms budget before collecting the log. It stops waiting when all reads finish. Failed, unavailable or late readings remain null. Browser scheduling can delay the next check.

`renderer.captureBytes()`, `stats.peakBytes` and `stats.postBytes` count nominal job payload. They include image attachments, mean/M2, output and staging, particle and decal instance buffers at allocated capacity, actor streams, timer buffers, optical resources, probe volumes and any newly allocated material, root, light, plant or shadow buffers and maps. They exclude shared scene caches, driver padding, pipeline objects, small pass uniforms, browser memory and host image copies. A return to zero means the renderer has released its job resources. The job borrows existing scene resources. It retains the original handles and releases any additions at teardown, including on an error path. Transient scratch buffers used while baking cold material detail are excluded. Browser and driver reclamation can lag behind release. Measure device memory separately for a VRAM delta.

## Browser verification

With Playwright available and a matching WASM build, run `node scripts/weather-chromium.mjs --capture` to check the frozen snapshot, repeated pixels, progress, cancellation, buffer destruction and first resumed 4× frame. Add `--bench` to select the Intel hardware benchmark with required GPU timestamps. The default suite tests real-time weather. Use `--renderer` separately to test the general renderer lifecycle.

The benchmark frames the [valley fixture](../tests/scenes/weather.js) under broken cloud, completes one live 1080p ultra frame and captures 16, 32 and 64 samples on the same renderer. After each export it draws another 4× frame and checks the tile, weather and capture payloads against the baseline. Standard output contains JSON with the adapter, timings and per-sample records. Check the reported architecture before attributing results to any particular GPU.

## Native verification

The ignored GPU test `gpu::capture::tests::cancel_and_resume_4x` compares the first resumed image to the original live frame. For a full-resolution comparison on a native GPU, use the same job with a JSON scene and frame.

```sh
MAP3D_CAPTURE_SCENE=fixtures/hello.json \
MAP3D_CAPTURE_FRAME=fixtures/dynamic.json \
MAP3D_CAPTURE_OUTPUT=still.png \
MAP3D_CAPTURE_SAMPLES=32 \
MAP3D_CAPTURE_PREWARM=1 cargo test --lib gpu::capture::tests::capture_png -- --ignored --exact --nocapture
```

This diagnostic writes a PNG only when `MAP3D_CAPTURE_OUTPUT` is set. Optional environment variables are `MAP3D_CAPTURE_SEED`, `MAP3D_CAPTURE_SHADOW_SIZE`, `MAP3D_CAPTURE_INDIRECT` (1 to enable) and `MAP3D_CAPTURE_TERRAIN`. Setting `MAP3D_CAPTURE_PREWARM` draws a matching live 4× frame before starting the capture clock. For a held, deterministic view set `MAP3D_CAPTURE_VERIFY_RESUME=1` to include prewarming, compare the first resumed 4× image byte for byte and check the live weather allocation. This verification draw is outside the capture timing. Use a fixed exposure for the comparison. A terrain file starts with four little-endian float32 values giving centre east, centre north, datum and span in metres. Follow these with 512 × 512 float32 heights, optionally 512 × 512 float32 moisture fractions and optionally 512 × 512 validity bytes. The diagnostic prints the adapter, sample timings and a JSON summary. Its test driver waits for each GPU completion and uses the native PNG encoder, so compare browser timings separately.

For a fixed-budget convergence check, set `MAP3D_CAPTURE_SAMPLES=64` and `MAP3D_CAPTURE_CHECKPOINTS` to an existing output directory. Files `mean-16.f32`, `mean-32.f32` and `mean-64.f32` hold every sixteenth row, starting at row zero, with linear RGB mean and luminance M2 (little-endian FP32) per pixel. The samples share the fine ray budget and seed. Their readback and file writes count toward elapsed time and are also reported as `diagnosticMs`.
