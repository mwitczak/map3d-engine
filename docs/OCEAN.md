# Spectral ocean

Set `frame.dynamics.effects.ocean` to draw a moving, opaque surface. It
extends to the far plane by default. For a lake, set
[`scene.seaFloor.bounded`](#coastal-grid) to `true`.
Check `CAPABILITIES.includes('oceanV1')` in
`@map3d/engine`. Scene and pack formats remain at version 1. Both versions
of frame dynamics accept the effect.

```js
import { BEAUFORT_MPS, conditions, oceanState, physicalEnvironment, stageFrame } from '@map3d/kit';

const ocean = oceanState({
  kind: 'sea', speedMps: BEAUFORT_MPS[5], fromRadians: Math.PI / 4, shelteredFromRadians: Math.PI / 6,
});
const now = conditions({ season: 'summer', weather: 'fair', hour: 10 },
  { latitude: 54.7 * Math.PI / 180 });
const environment = physicalEnvironment(now.environment, { windEN: ocean.open.windEN });
const frame = stageFrame({
  now, environment, aspect: 16 / 9, time: 11.2, blur: 0,
  eye: [0, 0, 7], target: [83, 44, -18], near: 0.1, far: 40000,
  effects: { mirror: undefined, ocean },
});
renderer.draw(frame);
```

This example assumes a loaded renderer. Omit a separate mesh with a
`water` or `sea` finish over the same area. Both finishes remain available
for bounded surfaces. Their `effects.waves` and `effects.reflections`
settings do not drive the spectral ocean. To reflect geometry, set
`effects.mirror` to the mean water level. A mirror uses an extra scene view.

On calm, planar water in V1 or fast V2, the mirror includes the distant
shore, sky and clouds. The same vertical filter as mesh water softens
their reflection. The reflected view accounts for haze beyond the water.
The surface adds fog along the path back to the camera. Between 1 and
4 cm of local significant wave height this blends into the rough-water
reflection. Rough water, curved seas and volumetric V2 use the mirror
locally and reflect the environment at long range.

## Sea state

The kit's `oceanState` returns both wave fields. Give a nonnegative wind speed
at 10 m in m/s and the bearing it blows **from**, clockwise from north in
radians. The sheltered wind follows the same bearing unless you supply
`shelteredFromRadians`.

- `kind: 'sea'` interpolates one set of heights and periods for limited fetch
  between `BEAUFORT_MPS` speeds (forces 0–12), capped at 35 m/s.
- `kind: 'lake'` caps wind at 12 m/s. Significant heights rise with the square
  of speed to 0.14 m offshore and 0.04 m in shelter. The sheltered wind is a
  quarter as strong. Fixed periods of 1.25 and 0.8 s preserve phase as speed
  changes. [Lake island](../examples/lake-island/README.md) shelters the shallows.

Use metres with east, north and up as the three world axes. Supply `open`
and optionally `sheltered`, each with the following fields.

| Field | Units and limits |
|---|---|
| `windEN` | Velocity towards east and north in m/s at 10 m above the sea. Magnitude 0–75. A wind **from** the northeast has two negative components. |
| `significantHeight` | Metres, 0–25. The target Hs is four times the standard deviation of surface elevation. Zero gives flat water. |
| `peakPeriod` | Seconds at the spectral peak, 0.4–25. For the deep-water peak wavelength L = 9.81 T² / (2π), choose Hs ≤ 0.12 L. |

The wind sets the direction, the short ripples and the strength of the
whitecaps. Set the period and height separately to account for fetch,
duration and pre-existing swell. A zero wind with positive Hs keeps the
swell travelling east. The camera, wind, sun and wave clock are independent.
Repeated frames at the same `seconds` and sea state reproduce the same
wave phase for a given scene seed. Time wraps after 86400 s. Changing the
period immediately rescales the wave field.

| Additional ocean field | Default and meaning |
|---|---|
| `level` | 0 m at the scene origin. Accepts −12000 to 12000. |
| `planetRadius` | Omit for a plane. Use 100000–1000000000 m for a curved surface. Apply the same offset −(x² + y²) / (2R) to the terrain and camera datum. |
| `color` | Linear RGB diffuse reflectance of deep water, each component 0–1. Default `[0.005, 0.041, 0.057]`. |
| `attenuation` | RGB extinction in inverse metres, each component 0.001–100. Default `[0.69, 0.26, 0.36]`. |
| `fine` | False. True increases mesh density, sampling across elongated pixel footprints and the density of nearby spray. |

## Coastal grid

An optional `scene.seaFloor` supplies depths and the fraction of open-water
exposure. Load it with the scene, before adding any streamed tiles. For
example, the following grid spans 20 m north and 40 m east.

```js
scene.seaFloor = {
  origin: [-20, -10], columnStep: [20, 0], columns: 3, rows: 2,
  depth: [2.4, -0.5, 6, 2.8, -0.8, 7],
  exposure: [0, 0.5, 1, 0, 0.5, 1],
};
```

- `origin` gives the east and north of the first **sample**, each within
  ±10⁷ m. `columnStep` is the horizontal step vector, 0.1–10000 m long.
  A row steps by the same vector rotated 90° counterclockwise.
- Each dimension is an integer from 2 to 2048. Store one number per sample
  in each supplied array, with columns varying fastest. Signed `depth`
  is in metres relative to local mean water, positive underwater, zero on
  the mapped shoreline and negative inland. Its range is ±12000 m.
- The optional `exposure` runs from 0 for shelter to 1 for open water.
  Without it, or without a sheltered sea state, only the open field runs.
  For a peninsula, put the transition under the land.
- `bounded` defaults to `false`. Outside the grid the nearest edge supplies
  exposure while shallow water fades to deep sea. Set `bounded: true` to
  clip the surface and spray sources to the rectangle through the outermost
  samples, including on a rotated grid. The sky and terrain remain visible
  beyond that rectangle. Older engines reject unknown grid fields, so omit
  `bounded` when targeting those versions.
- The grid controls displacement, run-up, breakers and the optical path to
  the seabed. Provide a terrain mesh above the water to form dry land. Its
  beach should continue below the waterline so a falling wave reveals sand.

[The Sea example](../examples/sea/README.md) constructs this
grid in metres from cross sections of an OpenStreetMap coastline.

## Rendering and trade-offs

The renderer samples a directional [JONSWAP spectrum](https://os.copernicus.org/articles/15/361/2019/os-15-361-2019.html)
with a peak enhancement of 3.3. Four disjoint bands per sea state are
normalised together. A shared, physically sized gravity-capillary band
provides the detail at the lens. Workgroups run separable inverse Fourier
transforms on 128 × 128 grids. Two complex transforms per grid yield height,
a delayed height and horizontal travel on both axes. The GPU caches the
fields while the wave clock and states stay fixed.

The camera samples displacement on logarithmic rings with a tighter
spacing around the optical axis for long lenses. A crest that falls below
mesh resolution can still affect the normal. Mip levels carry the second
moment of the slopes, so light from unresolved ripples broadens the
reflection lobe. This follows the scale transitions described by
[Bruneton, Neyret and Holzschuch](https://onlinelibrary.wiley.com/doi/10.1111/j.1467-8659.2009.01618.x).

### Breaking waves

The target mean fraction of deep water covered by whitecaps is
**W = 3.84 × 10⁻⁶ U₁₀<sup>3.41</sup>**, with wind speed in m/s. This is the robust
fit of [Monahan and O’Muircheartaigh (1980)](https://journals.ametsoc.org/abstract/journals/phoc/10/12/1520-0485_1980_010_2094_opldoo_2_0_co_2.xml).
At 12.3 m/s the target is about 2%. The renderer caps the extrapolation
at 75% and disables breaking on a flat sea. Each sea uses its own wind.
Depth-limited surf and wash contribute additional foam along the coast.

Horizontal compression supplies a breaking signal inspired by
[Dupuy and Bruneton](https://liris.cnrs.fr/Documents/Liris-5812.pdf).
Where the camera resolves a wave, the shader combines the current and
delayed heights of the two longest bands with local compression before
applying the breaking threshold. The last mip level estimates how much
area these fronts could cover, pairing samples from the two independent
grids and allowing for holes in the foam. The ratio of W to that estimate
selects sections of each front to break. Older crests leave wisps behind.
The bubble pattern retains its point response in magnification, including
openings in fully developed foam. An elongated pixel spanning several
pockets averages up to three samples of the finished pattern.

As the longest band's texels shrink from one pixel to a third of a pixel,
the shader blends into prefiltered coverage. The GPU thresholds current
and delayed crests in each band before averaging them into mip levels.
Each detector is normalised by its RMS from the seeded spectrum. Assuming
independent Gaussian bands, each mask admits roughly √W of the surface.
Multiplying the two fractions at each tap approximates joint coverage.
Both area estimates are approximate. A separate filtered breaker mask
follows the shoal. The wash integrates over the pixel's range of bed
depths, with individual surges following the delayed wave near the beach.

A continuous bend in world space varies the spacing of repeated wave
trains. Gusts and foam streaks travel downwind. Close to the surface,
short-lived plumes rise above the peaks and intersect the resolved depth
image. The wave clock sets their positions, so seeking a still needs no
particle warm-up. Foam receives the local sky and sunlight. The optical
model includes dielectric reflection, directional sun glitter, light
transmitted through crests and exponential attenuation over the shallow
bottom.

### Sampling cost

Each allocated sea adds two 128 × 128 RGBA16F layers with eight mip levels
for crest heights, compression and coverage (349,520 bytes per sea or
699,040 bytes for two, before GPU alignment). The short mask shares a
slope channel. Differentiation reads two extra displacement texels per
cell per sea for the heights and five for the estimate of breaking area.
The existing reductions include both layers. There are no extra passes,
dispatches or texture bindings.

| Ocean setting | Maximum wave taps | Resolved or blending | Prefiltered only |
|---|---:|---:|---:|
| Default (Sea Compact and Balanced) | 3 | 7–17 lookups | 5–11 lookups |
| Fine (Sea Ultra) | 5 | 7–25 lookups | 5–17 lookups |

Each wave tap reads two slope bands and one or two crest layers. The two
shortest bands each use one lookup per pixel. Small or round footprints
and fully averaged tiles use one central tap. Resolved foam adds one
area lookup and up to two older crest samples. The counts are per active
sea and exclude up to two capillary lookups, bed depth, shadows and
reflections. Blending two seas samples both fields, with the older crests
sampled only from the dominant sea.

For [physical weather](physical-weather.md), `medium.cloudDetail` adds
lit edges to a low cumulus layer in fast mode. Use `quality: 'volume'` in
the medium for a volumetric sky. The ocean has its own sampling switch,
independent of the sky quality, output resolution and multisampling.

This is a visual wind-sea model. It approximates shoaling, shoreline wash,
near-water spray and bottom colour. For a camera at the waterline, the
near surface yields around the lens and approaching waves can obscure the
horizon. Underwater optics, floating-body dynamics, tides, vessel wakes,
currents and wave propagation around obstacles are outside this model.
For spatially evolving wave trains and wave–object interaction, see
[Dynamic Wave Trains](https://onlinelibrary.wiley.com/doi/10.1111/cgf.70495)
and [Arc Blanc](https://jcgt.org/published/0014/01/05/paper.pdf).

Rust callers constructing full literals can set `Scene::sea_floor` and
`RenderEffects::ocean` to `None` and `Medium::cloud_detail` to `false` for
the original rendering path. Set `SeaFloor::bounded` to `false` for open seas.
