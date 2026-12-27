# Physical weather snapshots

Check `CAPABILITIES.includes('weatherV2')` in `@map3d/engine`. Scene and pack formats remain at version 1. Set only `frame.dynamics.version` to 2. A V2 frame requires `signals` and `environment.medium`. All positions use the scene's east, north and up axes in metres. Angles are radians.

The [standalone example](../examples/weather/index.html) has two synthetic sites, three lighting states and a time slider. Use Play to advance the cloud field or drag the slider to seek. Save PNG pauses the clock for a 16, 32 or 64 sample exposure. Press Escape or click Cancel to interrupt the exposure. Serve the repository root over localhost with a built SDK and open `/examples/weather/` in a WebGPU browser. The [site generator](../examples/weather/site.js) supplies the same geometry and terrain to each lighting state.

[Mountain light](../examples/mountains/README.md) shows the extended range on three measured landscapes. Each has a local weather terrain field and at least 41 km of relief in every direction.

## From a snapshot to a frame

The following uses an already loaded renderer, a lens in buffer pixels and an initial checkpoint at time zero.

```js
import { limitFrame, validateFrame } from '@map3d/engine';
import { advanceOffset, stageFrame, windVelocity } from '@map3d/kit';

const velocity = windVelocity(10, Math.PI * 1.5);
const offsetEN = advanceOffset([0, 0], velocity, velocity, 10);
const frame = stageFrame({
  time: 10, aspect: 16 / 9, eye: [0, 0, 14], target: [0, 90, 12], blur: 0,
  environment: {
    sunAzimuth: 4.17, sunElevation: 0.73, daylight: 1, night: 0, wetness: 0.15,
    medium: {
      seed: 45, timeS: 10, sampleIndex: 600, windEN: [3, 0.8], mistOffsetEN: [30, 8],
      layers: [
        { kind: 'cumulus', baseZ: 720, topZ: 1600, cover: 0.53, tau: 6, offsetEN },
        { kind: 'cirrus', baseZ: 6400, topZ: 6650, cover: 0.18, tau: 0.32, offsetEN: [190, -60] }
      ]
    }
  }
});
const request = limitFrame('ultra', frame);
await validateFrame(request);
renderer.draw(request);
```

The public types are `FrameDynamicsV2`, `PhysicalEnvironment`, `PhysicalEffects`, `Medium`, `WeatherQuality`, `ClearAir`, `MistLayer`, `CloudLayer` and `CloudKind`. The V1 `FrameDynamics` and `Environment` types remain available. Existing signals, tilts, lights, decals, particles, sun, moon, seasons, daylight, night, wetness, puddles and ice cover work as in [dynamic frames](SDK.md#dynamic-frames). Omitted optional fields select defaults. Explicit nulls, unknown keys and positional records fail validation.

V2 rejects `environment.atmosphere`, `heightFog`, `clouds`, `rain`, `snow` and the effects `clouds`, `cloudDepth`, `fogGlow`, `volumetrics`, including explicit zeroes. The kit helper `physicalEnvironment(oldEnvironment, medium)` keeps the astronomical angles, daylight, night, seasons and retained water state while replacing V1 weather with your supplied medium. This helper makes no inference about cloud heights or rainfall from a V1 look. `stageFrame` chooses V2 for that environment, supplies `sky: 1` and defaults the sample index to the frame tick and time to the frame seconds.

## Medium

| Field | Meaning and default |
|---|---|
| `seed`, `sampleIndex`, `timeS`, `reset` | Unsigned 32-bit seed and sample number, simulation seconds in [0, 10¹²] and a history reset flag. Zero and false by default. Advance the index with simulation samples and supply the same values when paused. Set reset for the first frame after a cut or seek. |
| `quality` | `fast` by default. With `limitFrame`, omitted quality selects `fast` on low and medium, `volume` on high and ultra. The tier's `effects.volumetrics` switch controls eligibility. Explicit `fast` stays fast. The tier also caps precipitation copies at one or two respectively. |
| `extendedRange` | Optional, false by default. In volume and photo views, extend broad haze from 32 to 64 km and the outer cloud shadow map from 16 to 96 km across. The texture sizes stay fixed, so the distance samples and outer shadows become coarser. The inner 4 km shadow map and 2,048 m terrain mist retain their resolution. |
| `cloudDetail` | Optional boolean, default false. On the fast path, sample multiple levels in cumulus clouds and shade their edges. The [ocean](OCEAN.md) sees the same cloud field as the camera. |
| `direct`, `diffuse` | Linear direct and diffuse light multipliers in [0, 16], default 1. Direct gain applies to the beam, solar disc and directional cloud scattering. Diffuse gain scales sky illumination on receivers. Use direct 0 for a diffuse-only scene. A beam is already attenuated by the cloud column. |
| `air` | Optional clear atmosphere, described below. |
| `mist` | Up to two overlapping components. Empty by default. |
| `layers` | Up to three non-overlapping bands, ordered bottom to top. Empty by default. |
| `totalCover` | Optional measured union of band areas. Must be between the largest cover and the sum capped at one. Retained for replay. Rendering uses the individual bands. |
| `windEN` | Surface velocity towards east and north in m/s, each in [−500, 500]. Defaults to calm. The existing precipitation field uses speed divided by 20 m/s, capped at one. Supply cloud motion separately. |
| `mistOffsetEN` | Integrated east and north displacement of the terrain mist texture in metres, within ±10¹² per axis. The default [0, 0] keeps its texture still. Use `advanceOffset` on varying winds to keep motion continuous. The bank itself follows bare earth. |
| `rainRate`, `snowWaterRate` | Liquid and water-equivalent depth in m/s, each in [0, 0.01], default 0. Particle intensity is `1 − exp(−rate/k)` with k equal to 8 / 3,600,000 and 2 / 3,600,000 m/s respectively. |
| `snowCover` | Deposited fraction in [0, 1], default 0. The host tracks accumulation, wetness, standing water and ice independently. |

A cloud layer requires `kind`, `baseZ`, `topZ`, `cover` and `tau`. Both elevations must lie within ±100 km. Set `topZ` at least 0.1 m above `baseZ`. The renderer compares the top against `baseZ + 0.1` in float32 metres. Cover is area fraction in [0, 1]. Vertical optical depth at full density is in [0, 1000]. Only the lowest band can be `cumulus`. Use `sheet` or `cirrus` for thinner bands. A `closed` deck requires cover 1. Optional `erosion` defaults to 0.3 and `g` to 0.72. Each `offsetEN` is an integrated displacement pair in metres, within ±10¹² per axis and zero by default.

Mist requires `baseZ` in ±100 km, `scaleM` in [0.1, 100000] m and `sigmaPerM` in [0, 10] m⁻¹. Residual `haze` defaults to zero, `albedo` to one, `g` to 0.6 and `terrain` to false. Haze, albedo and cloud erosion are fractions. All phase asymmetry values satisfy −1 < g < 1. At zero albedo, mist attenuates incident light without scattering sky or lamp light into the viewing ray. A useful starting point for a low ceiling is a closed band from 185 to 515 m at optical depth 8, plus the two layers below.

```js
const mist = [
  { baseZ: 22, scaleM: 60, sigmaPerM: 0.0045, haze: 0.02 },
  { baseZ: 2, scaleM: 7, sigmaPerM: 0.0015, terrain: true }
];
```

Upload bare earth via `renderer.setWeatherTerrain(field)` after loading the scene. The `WeatherTerrain` grid covers a square of side `spanM` centred on `centerEN`. Its `heights` are 512 × 512 float32 scene elevations at cell centres, ordered west to east with rows from south to north. Valid heights must be in [datumZ − 2048, datumZ + 2048) metres, with zero default datum. Optional `moisture` holds float32 fractions and `valid` holds bytes, one for ground or zero for missing data. Supply `null` to clear the field. Read nominal weather allocation in bytes through `renderer.weatherMemory()`, separate from tile memory.

## Sampling

Fast uses a 256 × 256 projected sun map, a packed coarse terrain field and a 128 × 64 environment for reflections and diffuse light. Visible sky rays sample the drifting cover directly so the angular resolution of that environment does not limit cloud edges. One displaced coverage lookup approximates lighting across a broken sheet. There is no 3D noise or temporal cloud history on this path.

Volume precomputes the clear atmosphere and integrates the atmospheric column through a 160 × 90 × 48 grid. It marches the lowest cumulus band at half width and half height, alternating one checkerboard phase per distinct draw. At 1920 × 1080 that gives a 960 × 540 history and 480 × 540 fresh samples on continuous frames. A reset traces both phases at a reduced ray budget. Two projected sun maps follow the local terrain elevation. Each map updates in strips while receivers continue to sample a complete generation. The first, middle and upper bands can drift independently. Sheet, cirrus and closed layers do not require a volume march. [Photo Mode](photo-mode.md) uses full-resolution rays and a separate accumulation buffer.

## Clear air and conversions

RGB extinction coefficients `molecularPerM`, `aerosolPerM` and `absorberPerM` each use [0, 1] m⁻¹ per channel. Defaults are [5.802, 13.558, 33.1], [4.44, 4.44, 4.44] and [0.65, 1.88, 0.085], respectively, all multiplied by 10⁻⁶ m⁻¹. Molecular scattering is conservative. `aerosolAlbedo` and `groundAlbedo` are fractions, defaulting to 0.9 and 0.2. The molecular and aerosol scale heights `molecularScaleM` and `aerosolScaleM` default to 8000 and 1200 m, both in [0.1, 100000]. `planetRadiusM` defaults to 6371000 m in [100000, 10⁸]. `originAltitudeM` defaults to zero in ±100 km. `solarScale` defaults to 1 in [0, 16].

The optional kit provides four pure conversions.

- `windVelocity(speedMps, fromRadians)` converts a clockwise bearing from north into a velocity vector.
- `advanceOffset(offsetEN, beforeEN, afterEN, seconds)` integrates one interval by averaging endpoint velocities. Replay from the same saved displacement and time when seeking.
- `extinctionPerM(visibilityM, transmission)` returns total extinction at the given threshold. Subtract known extinction before assigning the remainder to mist.
- `precipitationRate(depthM, seconds)` divides accumulated depth by its positive interval. Convert millimetres to metres first.

Native callers can decode `FrameInput` or call `FrameDynamics::set_medium` with an existing environment and use `medium()` for inspection. Replace a snapshot via the setter to keep derived precipitation and surface fields synchronized. As for V1, call `validate_frame` before using a decoded frame.

## Chromium checks

Use a matching WASM build and Playwright. Set `PLAYWRIGHT_MODULE` to an importable module file if Playwright is installed elsewhere, and `CHROMIUM` to select the browser executable. The runner serves local files through intercepted requests. The `--renderer` suite checks the existing lifecycle tests and reports each actual renderer device, including the replacement after device loss.

```sh
node scripts/weather-chromium.mjs --intel --renderer
node scripts/weather-chromium.mjs --intel
node scripts/weather-chromium.mjs --intel --capture
node scripts/weather-chromium.mjs --bench
node scripts/weather-chromium.mjs --bench --capture
```

Omit `--intel` for portable smoke checks. Benchmarks always require Intel hardware and timestamps on the canvas device. Set `EXPECTED_GPU_ARCHITECTURE` to require an exact browser-reported architecture string for Intel runs. A vendor alone cannot establish Xe-LPG. Retain the JSON on stdout and the device identification from the test host. Missing measured timestamps cause a nonzero exit. Diagnostic messages go to stderr.

The live benchmark compares the same valley scene at 1920 × 1080 on medium 1× and ultra 4×. Each sky uses V1 with physical weather off (A) and V2 (B) in A/B/B/A order. Each block logs the first 16 draws separately, then measures 60 stationary and 240 moving camera frames with the clock advancing throughout. `baseline` and `weather` summarize whole GPU spans. `overhead` pairs B minus A by trajectory position, while `differenceOfStats` subtracts the two aggregate statistics. Inspect `ab`, `ba` and `controlDrift` before attributing small changes to weather. The headless interval measures draw starts. Display cadence and streaming require independent tests.

The JSON distinguishes the allocation change relative to A (`incrementalBytes`) from `netBytes` relative to the former active cloud targets. `mediumBelow20ms` tests the maximum valid frame, `mediumOverheadWithin1ms` tests p95 of the paired differences and `ultraWithin58MiB` tests net weather bytes. Inspect these flags separately from process exit status, which reports execution and measurement completeness. A null flag means inapplicable or incomplete.

The photo benchmark records 16, 32 and 64 samples separately, including PNG encoding in wall time. GPU time sums sequential sample spans. Memory counts describe resource payloads and exclude driver overhead.
