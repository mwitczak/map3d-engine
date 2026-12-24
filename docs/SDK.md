# Public contract · SDK 0.4.0

See src/contract.rs and sdk/index.d.ts. JSON uses camelCase. Format 1 and
generator 1 are independent of package version. Reject unsupported versions.
Coordinates are local metres, east X, north Y, up Z. Angles are radians,
positive yaw rotates X toward Y. Mesh triples are counterclockwise as seen
from outside. Camera looks from eye through target with a nonparallel up
vector, vertical perspective fovY, positive near/far distances, focus distance
along the optical axis and maximum blur radius in pixels. The caller supplies
simulation tick (u32), elapsed seconds and complete actor poses. Drawing never
steps time. Color and multiplicative tint are sRGB triples in [0,1]. Surface
roughness and metallic are in [0,1]. Geometry numbers use finite f32.

A pack can specify a minimum stable engine release with `"minEngine": "0.2.0"`.
Use three dot-separated decimal integers without leading zeros. Each component
must fit in a u32. Both the pack reader and scene loader reject later requirements
or invalid values. Omit the field for older packs. The pack's own `version`
identifies its content. It does not select an engine or change the file format.

An optional camera `cutaway` keeps a subject visible without moving the lens.
Supply a world-space `center` and a positive `radius`, both in metres.
The camera hides elevated static surfaces above the center inside the cylinder
from the center to the eye. A dithered transition extends another 35% of the
radius outside the clear area. Actors and shadow casting stay intact. Omit the
field for normal occlusion. Rust callers use `cutaway: None` in camera literals.

Materials and models have separate global string registries. IDs are nonempty,
case sensitive. A pack source contains exact UTF-8 JSON text, lowercase SHA-256
of that text and signed i32 priority. Higher priority wins. Reject equal-priority
collisions, repeated pack IDs and conflicts with scene definitions. No imports
or code inside packs. Resolve references after merging. Record sources with
the scene. Use unique JSON keys. A model consists of boxes, elliptical
frustums, tapered boxes and ellipsoid crowns. A `taperedBox` scales both
top dimensions by `taper` relative to its base. Frustums use the same ratio
for their top radii. Plain boxes and crowns ignore `taper`. A `card` is
one flat rectangle in local X and Y. It ignores its Z size. Positive size
is full extent. Tilt around local Y, translate by center, then yaw the assembly
about model Z, repeating at equal angular intervals. Apply instance scale,
yaw and translation last. Tile instances and actors share model geometry
and supply independent transforms. Only actors supply tint. A part with
`fixedColor: true` retains its material color when its actor changes color.
This keeps a lens or a tire independent of the paint. The default is false.
Rust callers set `fixed_color` on part literals. Tile instances
preserve the original material color. CPU expansion computes normals after
nonuniform scaling.

Tiles have unique labels for replacement. Adapters supply each whole feature
once, or partition meshes into disjoint pieces with distinct stable IDs. Use
half-open ownership and shared edge samples. Mesh and instance IDs are unique
across the scene. Actor IDs are unique per frame. Use a simulation identity
that follows the actor through motion, culling and reordering. Assign a new
ID when a pooled object starts a different life. Static features and actors
each draw in UTF-8 ID order, independent of tile aliases, completion order
or array positions. Use persistent source IDs as randomness
keys independent of pack names. Variation in [0,1] controls uniform scale jitter
and yaw. Generator 1 uses the high 24 bits of decision(seed, feature ID, domain,
draw) divided by 2^24. Domains are scale and yaw, draw 0. Scale multiplier
is 1 + variation * (u - 0.5), yaw increment is variation * 2π * u. Changing
one domain never advances another. Keep the same seed (u32) on reload.

Use packSource(text, priority) to record a new source. Its computed hash
identifies the supplied content and cannot authenticate it. Retain the expected
hash separately to detect subsequent changes. Both bake(scene) and renderer.load
resolve and validate the same inputs. Bake emits 11 floats per vertex. Compare
exact bytes on one target, identical integer decisions and geometry within
0.0005 metres per component across WASM/native for local example coordinates.
The dry and wet compositions in examples/desert share a single data pack.

Every source must pass decoding, integrity and conflict checks. Model references
and material ranges are validated on the effective registry after overrides.
Shadowed entries never reach geometry. The browser uses Web Crypto to identify
source text independently of Rust. Prefix pack names as needed to avoid collisions.

## Regional presets

A pack can expose named `biomes` and `regions`. A biome defines a terrain
material and optional dictionaries of cover materials and model placements.
Each region selects a biome and can replace individual roles. Keys are local
to the adapter. Values reference material or model IDs in this source.
The same biome can supply an open landscape and a wet enclave.

```ts
const source = await packSource(text);
const region = await readRegion(source, "oasis");
const floor = region.terrain;
const bankModel = region.placements.bank;
const atmosphere = region.climate;
```

The Rust equivalent is `read_region(&source, "oasis")?`. Select once before
building tiles. Use the original `source` in the scene. The result contains
the selected biome name, terrain, merged cover and placements, optional
climate and the pack with effective authoring profiles. `readPack(source)`
still returns the original profiles. Record both the source hash and preset
name to reproduce a selection.

- Cover entries apply in pack, biome, then region order. With a vegetation
  profile the terrain and cover fields are updated, including `park` and
  `garden`. Placements named `broadleaf`, `conifer` and `shrub` update the
  corresponding fallback models. Explicit species mappings take precedence.
- A regional `road` material overrides the street profile's road surface.
  A regional `wallPalette` replaces its architectural counterpart. Supply the
  corresponding base profile when using either override.
- `climate` holds optional atmosphere defaults. The application chooses when
  to use them as the frame's `environment.atmosphere`. It also supplies
  placement locations, variable weather, geographic boundaries and time.
- Both readers check every preset, including unused ones. Duplicate keys,
  unknown names, missing local references and invalid climates fail early.

## Surface finishes

The optional `finishes` dictionary assigns procedural detail to material IDs
in the same pack. A higher-priority material replaces its finish, emission
and weather settings together. Materials without a finish keep their solid
colour. Finishes affect shading only. They leave the triangle count, picking
and the 11-float output of `bake` unchanged.

```json
{ "finishes": { "sand": "grain", "leaf": "foliage", "porch": "paving" } }
```

Choose `grain`, `grass`, `foliage`, `evergreen`, `water`, `sea`, `rock`, `asphalt`, `timber`,
`concrete`, `plaster`, `brick`, `paving`, `tiles` or
`standingSeam` for repeating details in world metres. Use these on stationary
geometry so the surface stays aligned with its pattern across tile boundaries.
For `window` and `archedWindow`, make each opening one upright rectangle of
two triangles with consistent winding. Either diagonal works. The renderer
fits a frame and glazing bars to the rectangle and masks emission behind
them. The painted arch keeps the rectangular silhouette and shadow.

`rock` draws bent layers, ledges and cracks from world position, so they
continue across the facets of a cliff. Level parts carry some lichen. The
`relief` effect adds the matching surface normals.

`sea` suits open water. It combines waves of several lengths and drops each
one before it becomes too small for the image. Pale material colours show
moving light on the sea bed, and strong wind adds foam. Like `water`, the
waves need `reflections` and repeat every four seconds.

### Leaf cards

`cards` cuts the flat `card` parts of a material into leaves:

```json
"cards": {
  "maple": {
    "shape": "spray",
    "staggered": 1,
    "variation": 1,
    "turned": [[0.9, 0.5, 0.1], [0.8, 0.2, 0.05]],
    "turning": { "spring": 0, "summer": 0, "autumn": 0.8, "winter": 1 },
    "bare": { "spring": 0, "summer": 0, "autumn": 0.4, "winter": 1 },
    "accent": [0.13, 0.1, 0.08]
  }
}
```

It has no effect on other shapes, and a card without a style stays a plain
rectangle. Do not confuse it with the `foliage` finish, which gives solid
crowns a leafy surface. A material has either a finish or a card style, and
leaf cards do not emit light.

`spray` draws a round cluster of leaves, `branch` combed needles and `blades`
an upright clump of reeds or grass. Only `shape` is required. Without the
other fields the plant looks the same all year.

- `tint` multiplies the material colour in each season.
- `turned` lists one to three colours, and `turning` how far plants take them
  on in each season. Use both together.
- `bare` tells how many leaves of a `spray` or `branch` fall in each season,
  which shows the twigs.
- `staggered` lets plants start one after another. The change is complete on
  all of them when it reaches 1.
- `variation` makes some plants darker and others lighter.
- `even` gives `blades` one height and most of them a plume, as in a field of
  grain. At 0 they grow as wild as reeds.
- `accent` colours the twigs, or the plumes of `blades`.

Between two seasons the values lie between those of both. A scene holds eight
different styles. Materials with equal values share one.

The cards of a model are lit together as one round crown, except for
`blades`. Wind moves the cards, and gusts travel over a field of `blades` and
bend it together with their shadows. Shadows of other cards stay still. Build a tree from a
trunk and 40 to 60 cards, and use `samples: 4` for soft edges. The optional
[kit](#kit) builds such trees. Loading or drawing fails for a model with leaf
cards that also has window materials, is stretched more than 64 times along
one axis, or no longer fits into the 8 MB of shared models.

A model can name a lighter one for the distance:

```json
{ "oak": { "parts": [], "distant": { "model": "oakFar", "from": 150 } } }
```

From 150 metres the renderer draws `oakFar` in the image, the shadows and the
reflection. `oakFar` can name a further model at a longer distance. The switch
applies to a row of equal instances at once, so keep the outline and colour of
both models close. Picking, lamps and scene limits use the full model.
Buildings with window finishes can use this too. A tilted actor with windows
and a model beyond the shared model budget always draw in full.

## Street profiles

`await readPack(source)` and Rust `read_pack(&source)?` decode one pack
without opening a GPU. They verify the source hash, pack header, finite
numeric data and optional `streets` profile. Keep the original text for
provenance. Use `PackInput` in Rust to read the extended object. The
original `Pack` literals remain valid.
Scene load or bake still checks the combined registry and geometry.

A profile names five materials defined in that pack (`road`, `sidewalk`,
`kerb`, `lane`, `crossing`) and an optional `cycleway` material for bicycle
paths and their crossings. Roles may share a material. A higher-priority
pack can override a material as usual. The adapter chooses one profile
explicitly and emits ordinary indexed meshes. A profile alone draws nothing.

| Dimensions in metres | Use |
|---|---|
| `sidewalkWidth`, `kerbWidth`, `kerbHeight` | Default attached walk width and edge dimensions |
| `lineWidth`, `dashLength`, `dashGap` | Lane stripe width and repeating run and gap |
| `crossingWidth`, `stripeWidth`, `stripeGap` | Pedestrian corridor width and stripe pattern |
| `junctionClearance` | Extra paint setback from a junction |

Supply all fields as positive finite lengths. Clearance may also be zero.
Omit the profile for a pack without street rules. Explicit null, unknown
fields, missing role materials and invalid dimensions fail. The adapter
must also check suitability for its map scale and tile padding.

## Architecture profiles

An optional `architecture` object on a pack describes a facade system.
`readPack` checks material IDs in the source, including the nonempty
`wallPalette`, `glazing`, `trim`, `flatRoof`, `pitchedRoof` and the values in
`facades` and `roofMaterials`. Keys in these two maps and entries in
`balconyKinds` are adapter categories. Pick a fallback wall by stable feature
ID, never by load order. All dimensions are positive metres. Keep
`windowWidth` below `bayWidth`, and `sillHeight` plus `windowHeight` below
`storeyHeight`. Use a positive integer `balconyEvery` for the bay interval,
`balconyDepth` for the projection and a positive `roofSlope` for rise over
run. The authoring adapter emits ordinary meshes and bounds repetition
before allocating them. Profiles do not add geometry automatically.

When a source has no roof measurements or shape, an adapter can use
`inferredRoof` to cap the rise in metres (`maxRise`) and switch to flat roofs
at a storey count (`flatFromLevel`). Both are positive and the storey count
is an integer. Pick a pitched finish from the nonempty list of local materials
in `palette`. Use a separate deterministic choice from the wall finish.
Measured roof dimensions and explicit materials take precedence.

## Vegetation profiles

An optional `vegetation` profile names three local ground materials
(`terrain`, `park`, `garden`) and three fallback models (`broadleaf`,
`conifer`, `shrub`). Map your own species names to a model and a positive
crown diameter multiplier in `species`. For example,
`"date": { "model": "palm", "spread": 0.95 }`. Use the source plant ID
for each instance, independent of the model name. Apply `spread` to X and
Y and pass `variation` in [0,1] through to the instance. The adapter supplies
plant positions, habitat boundaries and clipping. Omit the profile to use
the primitive models directly. Use the optional `vegetation.cover` dictionary
to bind additional land cover classes to local material IDs, for example
`{ "dune": "sand", "oasis": "leaf" }`. The adapter defines these classes
and resolves overlaps between them.

An optional `bridges` profile names local `slab` and `parapet` materials and
sets positive `thickness` and `parapetHeight` in metres. An optional positive
`pierSpacing` requests regularly spaced supports in the slab material.
Adapters can shift or omit a support to protect lower routes. Use the same street
profile for each connected deck. The adapter supplies the level, ramp
heights, independent surface meshes and a matching camera target. A crossing
on another level must not cut a junction into this mesh.

The optional `rail` profile names `ballast`, `steel` and `wire` materials plus
three models for `mast`, `tram` and `train`. Dimensions are positive metres.
Use `gauge` when the source has no track gauge, `bedMargin` on each side and
`railWidth` and `railHeight` for the exposed rail head. `tramWire` is the
default for untagged tram lines. `wireHeight` is measured above the rail
head. `wireWidth`, `mastSpacing` and `mastOffset` set the contact line layout.
For a mast, point local X towards the track and scale X and Z by its offset
and wire height. Rolling stock uses footprint fractions in X and Y, metres
in Z and a base at the rail head. Use a separate actor per articulated
section and keep its ID when reversing direction.

## Light sources

An optional pack `lighting` profile contains a `fixtures` dictionary of model
aliases for the adapter and an `emitters` dictionary keyed by material ID.
References must resolve in that source. A higher-priority material replaces
the associated emission, including when the winning source omits it.

```json
{
  "lighting": {
    "fixtures": { "beacon": "tower" },
    "emitters": {
      "glass": { "trigger": "night", "radiance": [3, 1.6, 0.6], "reach": 12 }
    }
  }
}
```

Define the referenced models and materials in the rest of the pack. Radiance
is linear RGB in [0,8], quantized to eight bits per channel independently of
the actor tint. `night` lights fade with the night fraction. Actor-only
`headlights` and `taillights` follow the corresponding signals at night.
Braking makes active tail lamps bright during the day too. `brake` and
`reverse` use the braking and reversing signals directly. `left` and `right`
flash during the first half of each second when that side or hazards are on.
An absent signal keeps those parts dark. An adapter can choose a second
window material with the optional `architecture.occupied` object, using its
`glazing` material and its `fraction` in [0,1] with a stable pane identity.

Use `reach: 0` for emissive surfaces. A positive reach in metres on
`night`, `downlight` or `headlights` adds a local light at each model part centre.
Downlights follow the night fraction and use a wide cone towards world −Z.
Wet surfaces can reflect local light. Mesh surfaces have no part centre and
only glow. Headlight beams point along
the actor's local +Y. The sixteen closest active sources to the camera target
light nearby surfaces without occlusion or additional shadows. Distant
emitters still glow. Static sources are committed and removed with their
tiles. The GPU vertex stride is 28 bytes, with 8 bits per color
channel. Repeated models can share a vertex buffer across tiles and actors.
Only adjacent instances of the same model are batched, preserving the global
feature order. The public bake layout stays at 11 full-precision floats per
expanded vertex. GPU transforms and tint quantization can produce small
pixel differences compared with drawing expanded meshes.

## Dynamic frames

`draw(frame)` accepts the original JSON and [extended frames](../fixtures/dynamic.json).
Keep `tick` as a u32 and `seconds` finite and nonnegative. Every frame is
self-contained. Omission clears prior metadata. An optional `dynamics`
object carries `version: 1`, a required `signals` map and optional
`environment`, `effects` and `tilts`. Omit absent objects. Explicit null and unknown fields fail.

| Input | Meaning |
|---|---|
| `environment.sunAzimuth` | Radians clockwise from north, 0 through 2π |
| `environment.sunElevation` | Radians above the horizon, −π/2 through π/2 |
| `environment.moon` | Optional object with `azimuth`, `elevation` in the same angle ranges and a phase-adjusted `strength` in [0,1] |
| `environment.daylight`, `night` | Independent light fractions in [0,1] |
| `environment.atmosphere` | Optional object with `fog`, `wind`, `sunScale` and `snowCover`, each in [0,1] |
| `environment.heightFog` | Optional `base` elevation and exponential `scale` height in metres. Scale accepts 0.1 to 100000. Optional `haze` in [0,1], default 0.25. |
| `environment.seasons` | Four independent weights `spring`, `summer`, `autumn` and `winter` in [0,1] |
| `environment.wetness`, `rain`, `snow` | Surface wetness and precipitation intensities in [0,1] |
| `signals[actorId]` | Any subset of current actors. Each entry supplies boolean `headlights`, `taillights`, `braking`, `reversing` and integer `indicator` (−1 left, 0 off, 1 right, 2 hazards) |
| `tilts[actorId]` | Two finite angles in radians for an actor on an incline. Scale the model, rotate about X, then Y, then apply yaw and translation. Omitted actors stay upright. |

Use `await validateFrame(frame)` to check a frame without a GPU. Rust callers
decode `FrameInput`, call `into_parts()` and pass `&frame, dynamics.as_ref()`
to `validate_frame` or the corresponding arguments of `save_png_with_dynamics`.
Existing `Frame` literals and `save_png` remain valid. When constructing
`FrameDynamics` directly in Rust, use `effects: None` and `tilts: Default::default()` for an
upright scene. Existing JSON needs no change. Checks cover time,
camera, actor IDs and poses, ranges, references and version. Draw
also checks the actual view, model registry and GPU limits. Rust
`Environment` literals can omit optional data with `moon: None`,
`atmosphere: None`, `height_fog: None` and `seasons: None`.

Set the angles and strengths on every frame from the host clock or a
recording. Daylight controls sky and ambient light. The sun casts shadows
above the horizon. At night a visible moon takes over as the directional
source. Without a moon the night sky still provides ambient light.
Omitting the environment restores the original fixed studio light.
The renderer does not advance a clock on its own.

## Weather

Set `rain` and `snow` independently on the environment. Both may be present
during a transition. A bounded field of drops and flakes follows the camera
through world space. Particle placement uses the scene seed, world cells
and frame seconds, with a four-second cycle. Each field has up to 4,800
particles within 25 metres of the centre of the near clipping plane.
This keeps precipitation visible with long camera distances. The particles
use the depth buffer. They do not track collisions, shelter under roofs or
changes to the terrain.

When provided, `atmosphere` requires all four controls. Wind sets lateral
drift. Lower `sunScale` values attenuate directional light and make the
daytime sky and mist darker and less saturated. A surface at distance
`d` metres keeps a fraction
`exp(-fog² × d / 25)` of its radiance through the mist. Omission gives
calm, clear air, full directional light and no deposited snow.

With `heightFog`, extinction stays constant below the base elevation. Above it
the density falls off exponentially down to the share `haze`, which remains as
distant haze. A quarter remains by default. For mist that lies in a valley
under clear air, use a small `scale`, strong fog and a `haze` near 0. The shader averages density over the sight line.
A zero fog setting still gives clear air at every height.

The host can vary the four `seasons` weights continuously without replacing
tiles. Grass and deciduous foliage respond to all four. Evergreens keep their
colour in autumn and take a cooler tint in winter. These are colour changes.
Trunks, crowns and picking geometry stay fixed. The
`cards` of a pack set their own course through the year, and leaves that
fall also leave the shadow. All zero preserves the source palette.

The `water` finish uses world coordinates for ripples. With reflections
enabled, the water normal follows frame time and wind. Sky and local light
reflections use the view direction and material normal. Set the `mirror`
effect to the height of level water to reflect the scene in it. This draws
the scene once more at half the output size, for one water level per frame.
Water more than 0.25 metres above or below it still reflects the sky. `waves`
lowers the `sea` finish from open sea at 1 to a sheltered lake at 0.
Without it, water reflects only the sky. Refraction is outside this model.
The optional sky gradient and disc follow the same light as the scene.
`clouds` adds moving clouds and their shadows, from a few at 0.2 to a closed
cover at 1. It needs `sky`, and shows stars on clear nights. Clouds drift at
a steady pace with frame time, whatever the wind. `cloudDepth` from 0 to 1
turns the flat layer into heaped clouds with a level base, round tops and a
shaded side. Their shadows stay where the base is. It costs time on every
pixel of the sky, and less on water and wet surfaces that reflect it.

With `heightFog`, fog thins out above its base for the scene and for the sky
behind it, so a far shore fades into the horizon. Without it the whole sky is
equally hazy. A mirrored view starts
its fog at the water. `fogGlow` from 0 to 1 lets fog scatter sunlight towards
the camera, which brightens it around the sun.

`crownShading` from 0 to 1 lights the `spray` and `branch` cards of a model
as one crown around its vertical axis, with a sunny side, a shaded side and a
dark inside. Fewer leaves let more light through. Give each tree its own
model; several trees in one model share one wide crown.

Shadows cover a circle around the camera target. `shadowRange` sets its
radius in metres. Raise `shadowSize` in `createRenderer` with it to keep
the edges sharp over a wide landscape. `softShadows` from 0 to 1 widens the
edge of a shadow with the distance to the object that casts it. Leaf cards
keep the plain edge.

`groundVariation` from 0 to 1 adds large dry and lush patches to the `grass`
and `grain` finishes. `precipitation` from 1 to 8 multiplies the number of
rain drops and snow flakes near the camera. `agx: true` replaces the default
tone curve with AgX, which fades bright saturated colours towards white and
lowers the contrast.

For surface changes, opt in by material ID in the pack defining those
materials. The two lists may overlap. Each accepts distinct nonempty IDs.

```json
{ "weather": { "wet": ["pavement", "paint"], "snow": ["pavement", "roof"] } }
```

Wetness darkens upward surfaces and reduces their roughness. Snow cover
lightens and roughens them. The host sets `wetness` and `snowCover` for
each frame, so it can continue to show a wet road or snow on the ground
after precipitation stops. Falling rain spreads the reflected sun over a
wider area, so a wet slope does not flash white under cloud.
The winning material supplies both responses.
The effects do not rebuild geometry or change the CPU bake.

## Renderer lifetime

The browser uses one sample per pixel by default. Pass
`createRenderer(canvas, { samples: 4 })` for smoother geometry and
precipitation edges. Four samples add about 39 MiB of color and depth
storage at 1280 × 720. The setting persists across resizes. The lens
uses resolved color and one depth sample. Shadow maps and native PNG
output use a single sample. Other sample counts are rejected.

With one sample, the default contact shading uses a half-width, half-height
visibility texture, about 225 KiB at 1280 × 720. Four samples use full-size
depth for contact shading. Indirect lighting replaces both paths.

Call `renderer.setSamples(1)` or `renderer.setSamples(4)` to change the
setting on the next draw with a nonzero canvas size. `renderer.samples`
reports the active count. Switching recreates scene pipelines and render
targets, so use it for user preferences or sustained changes in device
load. The device, tile buffers and pending edits survive the switch.

### Optics and colour

All `dynamics.effects` fields are optional. An empty object restores the default
look. The maximum blur still comes from `camera.blur`. A radius of zero keeps
the whole image sharp.

| Control | Range and default | What it changes |
|---|---|---|
| `tilt` | −1 to 1, 0.28 | Fractional focal distance change from top to bottom |
| `focusBand` | 0 to 0.65, 0.07 | Relative depth error within the sharp region |
| `srgbInput` | Boolean, false | Use exact sRGB decoding for vertex colours. The default retains the gamma 2.2 approximation. |
| `exposure` | −5 to 5, 0 | Exposure in stops before tone mapping |
| `saturation` | 0 to 2, 1 | Linear colour saturation. Zero produces greyscale. |
| `warmth` | −1 to 1, 0 | Blue to amber balance |
| `vignette` | 0 to 1, 0 | Darkening toward image corners |
| `bloom` | 0 to 1, 0 | Spread bright highlights in linear light |
| `relief` | 0 to 1, 0 | Fine surface normals on tagged masonry, roofs, wood and ground |
| `reflections` | 0 to 1, 0 | Reflected sky and local lights on water and wet surfaces |
| `sky` | 0 to 1, 0 | Blend the background towards a directional sky with a sun or moon disc |

Bloom allocates two quarter-width, quarter-height floating point images on the
first enabled frame, about 0.88 MiB at 1280 × 720. It skips both passes at zero
strength and keeps the allocation until a resize or disposal.

The scene is shaded in linear light. PNG files are tagged sRGB. Browser output
defaults to SDR. Set `displayPeak` in `createRenderer` or call
`renderer.setDisplayPeak(4)` for the next presentation. Values from 1 to 8
limit highlights relative to SDR white. The browser must advertise a high
dynamic range display and confirm extended tone mapping on an opaque
`rgba16float` canvas. Otherwise the output remains SDR. Read
`renderer.displayPeak` after drawing for the active limit. The operating
system controls actual luminance. Changing the limit preserves loaded tiles.

### Indirect light

Pass `createRenderer(canvas, { indirectLight: true })` to shade corners and
narrow streets, and to let lit surfaces colour their surroundings. It is off by
default and can be combined with either sample count. In Rust, set
`ImageOptions::indirect_light` for `save_image`. The light reaches up to 24
metres and replaces the simpler contact shading of the default renderer. It
comes from surfaces in view, so light from behind the camera or beyond the image
edge is missing. No earlier frame is used and equal frames give equal images.
The passes add about 18 MiB at 1280 × 720, or 32 MiB with four samples.

Concurrent `initialize()` calls share one attempt. After rejection, supply
valid bytes or retry the download. Use one live renderer per canvas.
`draw(frame)` returns true for a submitted frame. A zero drawing buffer width
or height suspends presentation. Restore both dimensions and draw again.
Surface timeouts skip a frame. Lost or outdated surfaces get one immediate
retry. A false return means retry on a later frame, without reporting readiness
or taking a screenshot. Suspended draws skip frame validation. Invalid
input on active draws and fatal surface errors throw.

Use `createRenderer(canvas, { onDeviceLost(error) { … } })` for notification.
On WebGPU the SDK observes the configured device via `getConfiguration()`.
Observation starts on first nonzero configuration. Older contexts without
that method cannot report loss or detect external unconfiguration through
this path. After reported loss the renderer rejects further work. Dispose it,
create a new renderer and load the scene again. Disposal is idempotent and
suppresses notifications for intentional destruction. Native PNG dimensions
must remain positive. Reported native errors stop the PNG operation. Fatal
driver failures and builds with panic abort can still terminate the process.

## Editing tiles

Start with `renderer.load(scene)`. An empty `tiles` array is valid. Keep the
seed, packs, models and materials fixed until the next complete load.

```ts
await renderer.addTile(tile);
await renderer.replaceTile({ ...tile, meshes: revisedMeshes });
const removed = renderer.removeTile(tile.id);
```

Add requires an absent ID and replace requires an existing one. Remove
returns false for an absent ID. Every ID must be nonempty. Await each edit
before drawing its result. Existing buffers remain visible during upload.
Validation, capacity and reported WebGPU allocation failures reject the
edit without changing prior tiles. The engine checks feature ownership and
the static vertex limit before upload and again at commit.
An incremental edit over the aggregate limit rejects with a `RangeError`
named `TileVertexLimitError`. A host can then reduce detail and resubmit
the whole edit. Invalid geometry and device failures remain separate errors.
Replacements count the proposed buffer in place of its predecessor. The
old buffer remains allocated during upload, so allow temporary GPU headroom.
WebGPU tile buffers are explicitly destroyed on replacement, eviction or
discard of a staged edit. Already submitted work can finish using them.
Another edit or removal of the same ID supersedes pending work. A successful
full load or disposal cancels all pending edits. A superseded operation rejects.
These upload guarantees apply to incremental edits. Synchronous `load` cannot
roll back asynchronous GPU errors. Device loss requires renderer recreation.

Use `createRenderer(canvas, { uploadBudgetMs: 3 })` to spread incremental
edits across frames. The time limit is soft. Decoding, a model instance,
a batch of mesh triangles, a buffer write and the final commit are each
indivisible. Geometry goes directly into packed vertices. Slicing preserves
feature order, block boundaries and the all-or-nothing swap. Full scene
loads remain synchronous.

A host with a shared task budget can supply an async
`scheduleUpload(spentMs, signal)` instead of the default frame wait. It runs
before processing each tile, between slices and before committing. Charge
the elapsed CPU time for geometry and transfer to the host, then resolve
when work may resume. With only a scheduler the SDK yields at every slice.
Omitting both options keeps the original submission schedule.

Use the synchronous `onUploadEnd(spentMs)` callback to charge the remaining
CPU time, including the final commit or cleanup after a failed or cancelled
edit. It excludes time already reported to `scheduleUpload`, time spent in
the host's tile builder and time waiting for promises. Without a scheduler
it reports the whole edit. The SDK never waits for this callback. An
exception from the observer does not change the result of the edit.

`tileBudgetBytes` limits the sum of resident and pending tile buffer sizes,
including old buffers during replacement or reload. Each mesh vertex uses
28 bytes and each shared model pose uses 48 bytes. Models with windows and
no lighter stand-in, extreme transforms or extra space beyond
the shared model budget expand into ordinary mesh vertices. The static
vertex limit always counts expanded geometry. It is 6,000,000 unless
`vertexLimit` in `createRenderer` raises it for a scene with many copies of
shared models. One tile and the actors keep the default. Each empty tile uses four
bytes. Set the budget to a positive u32 to add this limit. Zero leaves only
the static vertex and device limits.

`timings: true` in `createRenderer` measures GPU time. `renderer.timings()`
returns milliseconds for `shadow`, `mirror`, `scene`, `light`, `bloom`,
`contact` and `photo` of a recent frame, or null where the browser has no
timestamp queries. Browsers may round the values, and parts can overlap on
some GPUs, so average many frames and do not expect an exact sum.

The shared model buffer is separate and uses up to 8 MiB per scene.
Both buffers can coexist during a scene reload. Textures, actors, queued
driver work and CPU allocations also fall outside the tile budget.
`renderer.tileMemory()` reports
`liveBytes`, `peakBytes` and `budgetRejections` since the renderer opened.
These count requested buffer sizes and explicit byte limit rejections. They
exclude GPU allocation errors and the static vertex limit. The snapshot
stays available after device loss until disposal.

To abandon work without evicting a valid tile, pass `{ signal }` from an
`AbortController` to `addTile` or `replaceTile`. Aborting before commit
prevents the swap. Await settlement before reusing an upload slot. Submitted
GPU work may still complete. Abort cannot undo a committed edit.

For a shared height edge or ownership transfer, swap a set of resident tiles
atomically. The renderer returned by `createRenderer` also implements
`StreamingRenderer`. Give it distinct IDs and a synchronous or asynchronous builder.

```ts
await renderer.replaceTiles(['west', 'east'], id => buildTile(id), { signal });
```

The SDK reserves all IDs at the start. It calls the builder in order, waiting
for one upload to finish before building the next. Keep inputs stable until
settlement. Each result must have the requested ID. A failure, cancellation
or superseding edit of any member discards the entire proposal. Other edits
and explicit removals remain effective. All old buffers count toward temporary
GPU memory use. Capacity checks count the new set in place of the old one.
Feature IDs may transfer within the set. They must be unique in the result.
Keep groups small and use single edits for unrelated changes.

A worker can send a complete tile as JSON to avoid cloning large vertex
arrays and serializing them again on the drawing thread. Pass the object
`{ id, json: JSON.stringify(tile) }` to `addTile` or `replaceTile`, or return
it from the group builder. The envelope and the decoded tile must both
match the requested ID. Geometry, ownership and budget checks still apply.

```ts
await renderer.replaceTiles(ids, async id => {
  const json = await prepareInWorker(id, signal);
  return { id, json };
}, { signal });
```

For large meshes, call `packTile(tile)` in a worker. It needs no GPU or WASM
initialization. Transfer the resulting buffer with
`postMessage({ id: tile.id, packed }, [packed])` and pass the message data to
`addTile` or `replaceTile`. Use one representation per tile. The transfer moves
ownership of the buffer to the recipient. The renderer copies the bytes into
WASM. Positions and indices skip decimal parsing.

Rust callers can decode the same buffer with `unpack_tile(&bytes)?` before
adding it to a tile set. Fields appear in this order, all little-endian.

| Part | Content |
|---|---|
| Tag | The four bytes `M3T1` |
| Header length | `u32`, in bytes |
| Header | UTF-8 JSON `{ id, meshes, instances }`. Each mesh is `{ id, material, vertices, indices }` with counts in place of arrays |
| Positions | `f32` x, y, z of every vertex, mesh by mesh |
| Indices | `u32` per index, mesh by mesh, relative to the mesh |

Pad the header with spaces to a multiple of four bytes and include padding in
the header length. The tile set checks geometry, IDs and materials on insertion.

In the example above the application supplies `prepareInWorker`. Pass the same
abort signal to it. A builder must settle even if cancelled. The SDK
rechecks cancellation and ownership of the request after each wait.

Rust callers can use `TileSet::new(scene)?`, `add_tile`, `replace_tile`,
`replace_tiles`, `remove_tile` and `bake()` for synchronous CPU geometry.
Both paths draw
or emit consecutive ranges in global feature ID order. A tile boundary or
alias cannot change this order. The application still chooses which tiles
to submit and must ignore obsolete fetches before calling the SDK.

Edits repair only affected feature boundaries. Each render pass skips tiles
and blocks of triangles outside its own clip volume. Adjacent visible blocks
in a contiguous run from the same buffer share a draw. This preserves global
feature order and does not change CPU geometry or the resident vertex limit.
Interleaved IDs can still produce a draw per feature. Adapters can group immutable feature IDs by a
stable spatial namespace independent of buffer labels and loading order.
Keep that namespace fixed across detail levels and reloads.

## Kit

`@map3d/kit` is a separate optional package that builds packs and tiles. It
is plain JavaScript without a GPU, and everything it returns is ordinary pack
or tile data. The engine never needs it.

| Layer | Holds |
|---|---|
| `@map3d/engine` | Geometry, materials, light, air, water, GPU resources and the rules that packs can use |
| `@map3d/kit` | Generators for plants, ground, shores, houses and the path of the sun |
| Pack | Species, colours, seasons, building styles and surfaces of a region |
| Application | Map data, camera, weather and time |

```js
import { Tiles, broadleafTree, deciduous, withDistance } from '@map3d/kit';

const maple = broadleafTree(1, { bark: 'bark', leaves: 'maple', width: 10, low: 0.2, sprays: 60, size: 4 });
pack.cards = { maple: deciduous([[0.7, 0.45, 0.07], [0.6, 0.2, 0.04]]) };
pack.models = withDistance({ maple }, [
  { from: 150, every: 2, grow: 1.3, trunk: true },
  { from: 520, every: 4, grow: 1.6 },
]);

const tiles = new Tiles(170);
tiles.plant('maple', [12, 40, 3], 0.7, [1, 1, 1.1]);
for (const tile of tiles.list('wood')) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
```

- Plants: `broadleafTree`, `coniferTree`, `shrub`, `grove`, `clump`,
  `lighter`, `withDistance` and the card styles `deciduous`, `evergreen`, `reeds`.
- Ground: `field` reads a grid, `levelled` joins cells of different sizes
  without gaps, `shoreField` gives the distance to the water and `Tiles`
  splits a map.
- Buildings: `house` for a gabled house.
- Sun: `declination` and `sunAt` for a latitude, day and hour.
- Shapes: `Shapes`, `part`, `frame`, `cut`, `inside`, `toSegment`, `random`,
  `noise`, `clamp`, `mix` and `step`.

The same seed and input always give the same result.
