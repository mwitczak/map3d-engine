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

To reveal a stretch of ground, add `path` with one to eight further world
points. The following example reveals two sides of a courtyard.

```js
camera.cutaway = {
  center: [12, 9, 0.6],
  radius: 2,
  path: [[21, 9, 0.6], [21, 15, 0.6]],
  pathRadius: 2.5
};
```

Place the points slightly above the ground, following its elevation. The
renderer sweeps a disc parallel to the image plane from `center` along the
connected path. Its positive `pathRadius` in metres defaults to `radius`.
Only static surfaces closer to the eye and above the corresponding point
can disappear. Nearby walls can open up to 1.5 times as wide on screen.
The segments share one screen-fixed 18% transition. Foliage and bark use
the smaller of the two radii. Wires and thin light fixtures keep only the
subject cut, so lamps stay attached to their supports. This applies to
instanced lights narrower than one metre on either axis before rotation.

Allow extra radius for foreground defocus. A blur of `b` pixels at subject
depth `d` needs `2 * b * d * tan(fovY / 2) / imageHeight` extra metres.
All tiers support the path without another render pass. Omit `path` for the
original cylinder. Set both `path` and `path_radius` to `None` in a Rust
`Cutaway` literal for the same result.

Materials and models have separate global string registries. IDs are nonempty,
case sensitive. A pack source contains exact UTF-8 JSON text, lowercase SHA-256
of that text and signed i32 priority. Higher priority wins. Reject equal-priority
collisions, repeated pack IDs and conflicts with scene definitions. No imports
or code inside packs. Resolve references after merging. Record sources with
the scene. Use unique JSON keys. A model consists of boxes, elliptical
frustums, tapered boxes and ellipsoid crowns. A `taperedBox` scales both
top dimensions by `taper` relative to its base. Frustums use the same ratio
for their top radii. Plain boxes and crowns ignore `taper`. A `card` is
one flat rectangle in local X and Y. It ignores its Z size. A `stem` is a
round tube for trunks, branches and poles, tapered like a frustum but without
lids. Its normals follow a perfect cone, so that no edges show between its
`sides` (3 to 32, default 8). This holds without a finish and with `bark`,
`foliage`, `evergreen`, `rock`, `water` and `sea`. The other finishes lay their
pattern out on flat faces, so with them the sides look like those of a frustum.
A `flare` from 0 to 2 widens the foot by that share of its size and ends one and
a half widths higher. If an upright stem starts below Z 0 of its model, it has
that width at Z 0 and spreads on below. A `taper` of 0 closes the top. A `blade`
is one leaf of grass, described under [Grass and undergrowth](#grass-and-undergrowth). Positive size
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
The [dry and wet test scenes](../tests/desert/region.js) share a [single data pack](../tests/desert/dunes.json).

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
in the same pack. A higher-priority material replaces its finish, emission,
weather and optical settings together. An unmarked material keeps its solid
colour. Finishes affect shading only. They leave the triangle count, picking
and the 11-float output of `bake` unchanged.

```json
{ "finishes": { "sand": "grain", "leaf": "foliage", "porch": "paving" } }
```

Choose `grain`, `soil`, `grass`, `foliage`, `evergreen`, `water`, `sea`, `rock`, `asphalt`, `timber`, `bark`,
`concrete`, `plaster`, `brick`, `paving`, `tiles`,
`standingSeam` or one of the [more specific finishes](#more-specific-finishes) for repeating details in world metres. Use these on stationary
geometry so the surface stays aligned with its pattern across tile boundaries.
For `window` and `archedWindow`, make each opening one upright rectangle of
two triangles with consistent winding. Either diagonal works. The renderer
fits a casing with a sill, a frame and glazing bars to the rectangle and masks
emission behind them. The glass lies back in the wall: its lintel and sides
throw a shadow on it, and it mirrors more of the sky at a low angle. Behind it
is a dark room, with curtains, a blind or nothing. Openings wider than about 2.3 m
get dark frames and few curtains. At night rooms differ in brightness and in the
colour of their lamps, and a few are cold. All this follows from the place of a
window, so it stays the same from frame to frame. The painted arch keeps the
rectangular silhouette and shadow. Windows of models, such as those of a
tram, keep a plain opaque pane. For a view through the window, use
[glass facets](#glass-and-light-under-a-roof).

`tiles` draws interlocking tiles of 0.42 by 0.34 m with two rolls each. The rolls
run on from row to row, the joints alternate and each row shades the one below.

`rock` draws bent layers, ledges and cracks from world position, so they
continue across the facets of a cliff. Level parts carry some lichen. The
`relief` effect adds the matching surface normals.

`bark` is for trees. On the `stem` parts of a model the pattern follows the
wood around and along each trunk and branch, and it moves with its instance.
The colour of the material decides the kind: dark bark has deep furrows
between tall plates, grey bark is smoother, white bark is that of a birch with
short dashes and a dark foot, and orange bark is grey near the ground like that
of a pine. Trees differ in tone and lichen. Within the lowest metre above the
place of the instance the bark is damp and dark, with moss on its north side.
`broadleafTree` and `coniferTree` of the kit use stems. On other shapes and on
meshes the pattern lies flat on each face, and meshes have no damp foot. Bark
cannot have an emitter.

`soil` is ploughed earth with clods and crumbs, for fields and beds. `grain`
suits sand and any other fine loose ground. `asphalt` has fine chips and some worn places.

`sea` suits open water. It combines waves of several lengths and drops each
one before it becomes too small for the image. Pale material colours show
moving light on the sea bed, and strong wind adds foam. Like `water`, the
waves need `reflections` and repeat every four seconds.

[`effects.ocean`](OCEAN.md) displaces the surface and can blend two wind
seas over a `scene.seaFloor` grid. The sea extends to the horizon by default,
as in [Sea](../examples/sea/README.md). For a lake, set
`scene.seaFloor.bounded` to `true` to stop the water at the outermost
samples, as in [Lake island](../examples/lake-island/README.md).

### More specific finishes

These have a surface of their own with `surfaceDetail`. Without it, and in
reflections, they look like the finish in the last column, whose weather and seasons they share.

| Finish | Surface | Without detail |
|---|---|---|
| `meadow` | Tall mixed plants: straw, herbs and pale flower heads in patches | `grass` |
| `lawn` | Short, even blades | `grass` |
| `crops` | Green rows, 25 cm apart, over dark earth | `grass` |
| `wetland` | Tussocks of reeds and sedge with dark, wet gaps | `grass` |
| `stubble` | Rows of cut straw with chaff between them | `grain` |
| `forestFloor` | Fallen leaves and needles with moss | `grain` |
| `gravel` | Loose stones of two sizes | `grain` |
| `dirt` | A trodden road: dust, hollows and single stones | `grain` |
| `wornAsphalt` | Bare stones and nets of cracks | `asphalt` |
| `cobblestone` | Round stones of about 15 cm with sand and moss in the joints | `paving` |
| `pavingBlocks` | Concrete blocks of 10 by 20 cm in herringbone | `paving` |
| `weatheredConcrete` | Run-off, lime, pinholes and hair cracks | `concrete` |
| `weatheredPlaster` | Damp stains, and places where the top coat has come off | `plaster` |
| `weatheredBrick` | Soot, salt and chipped faces | `brick` |
| `corrugated` | Waves of 76 mm with rust that runs down from the laps | `standingSeam` |
| `roofingFelt` | Sheets of 1 m with mineral grit, wrinkles and marks of standing water | `concrete` |
| `planks` | Boards of 15 cm with grain, knots and staggered joints | `timber` |

The colour of the material sets the tone, so one finish serves warm and cold plaster, or green and ripe crops.

The optional `rows` dictionary of a pack turns the pattern of `crops`, `stubble`, `cobblestone`, `pavingBlocks`
and `planks`. It holds degrees by material ID: to the left of east on the ground, and to the left of level on a wall, so 90 gives upright
boards. The renderer rounds them to steps of 22.5°. Give each direction of a field a material of its own:

```json
{ "finishes": { "wheat-0": "crops", "wheat-45": "crops" }, "rows": { "wheat-45": 45 } }
```

All of these work on meshes, on both sides of a [blend](#editing-tiles), on walls with creases and on parts of models.
The walls around window grids take them too, without `rows`.

### Baked surface detail

By default finishes are simple patterns that fade out with distance. Set
`surfaceDetail: true` in the `effects` of a frame to draw `plaster`, `brick`,
`tiles`, `standingSeam`, `paving`, `grain`, `soil`, `grass`, `asphalt`, `concrete`,
`bark` and all more specific finishes with fine grain, stains and varied units from textures. The grain stays visible on streets
seen at a low angle, and joints no longer flicker in the distance. Other
finishes, and materials without one, look the same with and without it. `spray`
cards close to the camera get a second layer of leaves behind the first.

- Ground and plaster show no repeats, however large they are. Every few metres
  they take another part of their texture, turned another way. Bricks, tiles,
  sheets, slabs and everything else with rows keep them.
- Every finish has smooth stains of one to three metres besides its fine grain, and wear
  and damp that gather in its hollows or on its high spots.
- The contrast of each finish is set, not left to its pattern. From a car on, a meadow
  varies by 7 to 10 % like in a photo, and nothing turns into static in the distance.
  `cargo test --test materials -- --include-ignored` measures all finishes at three distances.
- `relief` still sets the strength of all surface normals. At 0 only colour
  and roughness change.
- Porous surfaces darken more in the rain than dense ones, and puddles and ice
  leave out the high spots of the ground.
- From afar a surface keeps the mean colour that it has without the detail.
  Reflections in `mirror` and `wetMirror` and the light of `giProbes` use the simple patterns.
  Mirrors retain the broad marks of [building ageing](#building-ageing).

The first frame that asks for the detail makes the textures on the GPU. They
take 18.7 MiB and stay until the renderer is disposed. Without such a frame the
renderer holds only the 0.7 MiB of smooth noise that ground patches and blends always read.

### Masked colour pages

Give an indexed tile mesh a permanent patch of colour, such as a road repair
or a worn area of plaster. Each entry in a pack's `atlasV1` names a material
in that pack and contains only `{ sha256 }`. The higher-priority material
replaces the whole entry, including removal of a lower-priority page when the
winner has none. Hash the pack text as usual after adding these entries.

Supply each page as **256 × 256 RGBA8**, 262,144 bytes, tightly packed by
row from the top left. RGB is straight sRGB and alpha is a linear mask.
Hash these exact bytes with SHA-256 and use lowercase hex. The host can read
a canvas or a decoded image into a fresh sRGB canvas like this.

```js
import { packSource } from '@map3d/engine';

async function pageFrom(source) {
  const context = new OffscreenCanvas(256, 256).getContext('2d', { colorSpace: 'srgb' });
  context.drawImage(source, 0, 0, 256, 256);
  const { data } = context.getImageData(0, 0, 256, 256);
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
  return { sha256, bytes };
}

const { sha256, bytes } = await pageFrom(canvas);
const pack = {
  format: 1, id: 'repairs', version: '1', models: {},
  materials: { patch: { color: [1, 1, 1], roughness: 0.8, metallic: 0 } },
  atlasV1: { patch: { sha256 } },
};
const mesh = {
  id: 'paving', material: 'patch', indices: [0, 1, 2, 0, 2, 3],
  vertices: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]],
  uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
};
const scene = {
  format: 1, generator: 1, seed: 1, packs: [await packSource(JSON.stringify(pack))],
  materials: {}, models: {}, tiles: [{ id: 'yard', meshes: [mesh], instances: [] }],
};
const atlas = new Map([[sha256, bytes]]);
renderer.load(scene, { atlas });
```

For an image, wait for `await image.decode()` and pass `image` to `pageFrom`.
Use a source the canvas may read. For reproducible results across decoders,
publish the raw bytes used to compute the digest. A plain object keyed by
digest also works. The engine verifies the length and digest of every distinct
winning page before upload. A rejected `renderer.load` leaves the previous
scene in place. Pass `{ atlas: false }` to use only base finishes. To change
the pages, load the scene again.

- Provide one finite `[u, v]` pair in [0, 1] per vertex. Split vertices at UV
  seams and assign coordinates after any triangle splitting. Each axis uses
  12 bits on the GPU. Missing UVs or a material without a page keep the base
  finish. Model parts have no UVs.
- At mask 0 the finish is unchanged. At 255 the texel multiplies the material
  colour. Intermediate masks mix the two in linear light before weather.
  `skyVisibility` works on the same plain solids as before, including
  mapped ones. Pages also work with `surfaceDetail` off.
  The surface stays opaque with its original roughness, depth and shadows.
  The `shape` key is rejected.
- Use ordinary solids. Emitters, glass, window finishes, water, sea, rock,
  wires, bark, leaf cards and materials on cards, blades, stems or crowns
  cannot declare pages. A mapped mesh cannot use a window grid, `blend`
  (either material), `creases` or nonzero `ageing`.
- Rust builds nine levels through 1 × 1. It averages premultiplied colours
  and masks in linear light with fixed conversion tables and ties rounded
  to even. Trilinear filtering clamps each layer at the edges. No gutter
  is needed. Both mirror views and captures show the colour. Static light
  probes use the base albedo. Pages add no render pass.

`tierRendererOptions` sets `atlasBudgetBytes` per scene. Without a tier the
default is 4 MiB. A custom limit is an integer from 0 to 4,294,967,295 bytes.
Each distinct digest costs 349,524 bytes including all mip levels, even if
its meshes have yet to stream in. Digests are ordered lexicographically.

| Tier | Budget | Maximum pages | Page bytes at that limit |
|---|---:|---:|---:|
| Low | 1 MiB | 3 | 1,048,572 |
| Medium | 4 MiB | 12 | 4,194,288 |
| High | 8 MiB | 24 | 8,388,576 |
| Ultra | 16 MiB | 32 | 11,184,768 |

The hard limit is 32 pages. Reserve room for both scenes during reload,
the input bytes and CPU staging. A scene without pages allocates no atlas
texture. GPU corners stay at 28 bytes. [Check the cost](#checking-geometry)
before loading. Exceeding either limit throws `AtlasBudgetError`.

In Rust use `SceneInput`, `TileInput` and `MeshInput` to keep UVs. Pass
`Some(Atlas::new(&[(digest, bytes)]))` to `save_image_with_atlas`, or `None`
for base finishes. Set `Atlas::budget_bytes` to override the default.

### Window grids

A window grid draws a rectangle of equal windows, up to 16 across and 16 up,
as one panel on a wall. The renderer splits the panel into panes, draws each
with the frame of its glass and shows the wall between them. A pack declares
its grids once:

```json
{
  "windowGrids": {
    "windows": { "glazing": "glass", "occupied": { "glazing": "warm-glass", "fraction": 0.39 } }
  }
}
```

`glazing` and the optional `occupied.glazing` are materials of the same pack,
both with the `window` finish or both with `archedWindow`. `occupied` gives
that second glass to about `fraction` of the panes, from 0 to 1. Names are
not empty and contain no `/`. A scene holds at most eight grids. The higher
priority wins a name, and equal priorities are an error.

A mesh uses a grid with the material `<grid>/<wall material>`, such as
`windows/plaster`. A material with exactly this ID takes precedence. The
wall material gives the colour, roughness, metallic, finish and weather
between the panes. Its emission, window finishes and card style are ignored.
Model parts cannot use grids.

Each panel takes six vertices, panel after panel. Vertices 0 to 3 are its
corners seen from outside: lower left, lower right, upper right and upper
left. The panel ends at the outer edges of the outer panes. Vertex 4 is the
upper right corner of the lower left pane. Vertex 5 is the lower left corner
of the pane one column right and one row up; with one column it has the
horizontal place of vertex 4, and with one row its height. The indices of the
panel that starts at vertex `i` are `i, i+1, i+2, i, i+2, i+3`. Keep the
panel a few centimetres in front of the wall, like a single window.

This panel has three columns and two rows:

```json
{ "id": "mill/windows", "material": "windows/plaster",
  "vertices": [[1,-0.045,1],[11,-0.045,1],[11,-0.045,5.5],[1,-0.045,5.5],[3,-0.045,2.5],[5,-0.045,4]],
  "indices": [0,1,2,0,2,3] }
```

By default the lit panes follow the scene seed and the lower left corner of
the panel. To preserve occupancy when the scene origin moves, end the grid
mesh ID with `/~grid1-48f03a65/window-grid`. Supply eight hexadecimal digits
derived from the canonical facade batch. The CPU mixes that key, the scene
seed and the panel ordinal. Keep panel order stable within a batch. When
a pixel spans more than one window, all panes show the average light. `bake`
returns the four corners of each panel in the colour of the wall.

### Glass and light under a roof

These two optional pack maps work independently, with either camera depth
mode. Use material IDs from the same pack and numbers from 0 to 1. The
winning material in pack priority order supplies both settings, including
their absence.

```js
const pack = {
  format: 1, id: 'cab', version: '1',
  materials: {
    pane: { color: [0.84, 0.95, 1], roughness: 0.08, metallic: 0 },
    seat: { color: [0.31, 0.64, 0.8], roughness: 0.78, metallic: 0 },
  },
  glass: { pane: 0.94 },
  skyVisibility: { seat: 0.35 },
  models: { windshield: { parts: [{
    shape: 'facets', material: 'pane', center: [0, 1, 1.5], size: [2, 1, 1],
    yaw: 0, tilt: 0, repeat: 1, taper: 1,
    triangles: [
      [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5]],
      [[-0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]],
    ],
  }] } },
};
scene.packs.push(await packSource(JSON.stringify(pack)));
```

Use one planar `facets` part per opening in a tile instance or actor.
Supply a single layer of triangles. Both faces draw, so duplicating the back
face doubles the effect. Use plain materials without finishes, emitters or
leaf cards. The pane reflects the sky with a Fresnel factor that starts at
4% head-on and rises towards grazing angles. Transmission controls how much
of the remaining light comes through from the scene, with the balance in
the material colour lit by the sky. Actor tint applies unless `fixedColor`
is set. Even at 1 the reflection remains.

`skyVisibility` scales diffuse sky fill, wall bounce and indirect light on
plain solids, including simple tile meshes. It leaves direct sunlight, spots,
local lamps and specular highlights in place. A value of 1 keeps the original
packing. Lower values store visibility and roughness in eight bits each.
Use separate materials for sheltered and exposed surfaces. Blades, wires,
window grids, blended meshes and meshes with creases have their own shading.

- Panes blend back to front by centre depth, then by placement ID, with tile instances before actors on an ID tie, then by part and repeat order.
- Split intersecting panes into separately sortable parts.
- Each pane tests every opaque depth sample and leaves depth unchanged.
- Panes cast no shadows and do not receive shadow maps.
- Mirror views omit panes, and the pane itself reflects only the sky.
- Light probes see through panes and receive no light from them.
- Live depth of field follows the opaque hit or the sky behind the pane.
- Stills blend panes in each aperture sample before accumulation.
- The sun veil sees the transmitted fraction of the solar disc in both air modes.
- The low tier keeps authored panes and sky visibility, so omit pane parts to save the pass.
- Panes follow the placed model across distance changes and stay visible through cutaways.
- Particles and spray draw before glass, even when they are closer to the camera.
- Glass has no refraction, rain shelter or wet interior treatment.

The renderer blends visible panes in one pass into resolved HDR before
bloom and exposure. It keeps a reusable buffer with 20 bytes per visible
corner, rounded up to a power of two within the device limit. The pass and
buffer are unnecessary when the scene has no panes. CPU `bake` keeps the
original triangles and material values.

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

`spray` draws clusters of leaves around scattered shoots, `branch` combed
needles and `blades` an upright clump of reeds or grass. Only `shape` is
required. Without the other fields the plant looks the same all year.

No two sprays of a plant look alike. Their twigs fork off a stem that starts at
the edge with the smallest X of the `card`, so turn that edge towards the
trunk. Shoots turn a little earlier or later than their plant and to another of
its colours, as far as `variation` allows.

- `tint` multiplies the material colour in each season.
- `turned` lists one to three colours, and `turning` how far plants take them
  on in each season. Use both together.
- `bare` tells how many leaves of a `spray` or `branch` fall in each season,
  which shows the twigs.
- `staggered` lets plants start one after another. The change is complete on
  all of them when it reaches 1.
- `variation` makes some plants and shoots darker and others lighter.
- `even` gives `blades` one height and most of them a plume, as in a field of
  grain. At 0 they grow as wild as reeds.
- `accent` colours the twigs, or the plumes of `blades`.

Between two seasons the values lie between those of both. A scene holds eight
different styles. Materials with equal values share one.

The cards of a model are lit together as one round crown, except for
`blades`. Gusts travel over a field of `blades` and bend it together with their
shadows. On other cards wind swings the outer end, more so high up. The inner
edge, where a spray grows out of its twig, stays in place like all wood. Bare
sprays move little, and beyond 160 m cards stand still, as their shadows always
do. All of it follows the wind and `seconds` of the frame, so equal frames give
equal images. Build a tree from a
trunk and 40 to 60 cards, and use `samples: 4` for soft edges. The optional
[kit](#kit) builds such trees. Cut-out cards and blades require shared
geometry. [Check the models and placements](#checking-geometry) before
loading a tile, especially for thin branches far from the origin.

### Grass and undergrowth

A `blade` is a flat leaf with a tip and no cut-out. It starts across the origin
of its part, `size[1]` wide, rises by `size[2]` and leans over by `size[0]`
along X. `taper` is its width halfway up in relation to the foot. At 0 it is a
single triangle, and a whole patch of grass stays cheap.

```json
{ "tuft": { "reach": 35, "parts": [
  { "shape": "blade", "material": "verge", "center": [0, 0, -0.03], "size": [0.1, 0.017, 0.25], "yaw": 0.6, "tilt": 0, "repeat": 5, "taper": 0 }
] } }
```

A model with blades holds nothing else, has no `distant` model and needs `reach`, 1 to 255
metres. The renderer skips patches that are farther away. Before that
every blade sinks into the ground at a distance of its own, so nothing pops.
Blades cast no shadows and are not in mirrors, but they receive both sunlight
and shadows. They are lit at their corners and face up like the ground they
stand on. Use the material of that ground with the finish `grass`,
and they share its patches, its season and its snow. Some blades are dry, more
of them in autumn and winter, rain darkens them and snow presses them down.

`tilt` of an instance leans it with a slope, first about X and then about Y,
before its yaw. `groundCover` from 0 to 1 in the effects of a frame shortens
every `reach`, and 0 draws no blades. `limitFrame` sets it for slower tiers.

The [kit](#kit) builds `turf`, `meadow`, `tallGrass`, `weeds`, `fern` and `bramble`, and
`leaning` finds the tilt. Patches of `turf` overlap best at 1.5 to 1.8 metres
apart. Each has 420 blades or 1,260 vertices, which all count towards
`vertexLimit`, so plant where cameras come close. Patches of `meadow` have uncut
grass, dry stalks, herbs, flower heads and seed spikes. Lay them 2 metres apart
over ground with the finish `meadow`, mix several of them, and keep a strip of
`turf` along a road. See the [meadow fixture](../tests/scenes/meadow.js).

### Models for the distance

A model can name a lighter one for the distance:

```json
{ "oak": { "parts": [], "distant": { "model": "oakFar", "from": 150 } } }
```

From 150 metres the renderer draws `oakFar` in the image, the shadows and the
reflection. `oakFar` can name a further model at a longer distance. The switch
applies to a row of equal instances at once, so keep the outline and colour of
both models close. Picking, lamps and scene limits use the full model.
Buildings with window finishes can use this too. With windows, a tilt on
either an instance or an actor prevents sharing. Models that can expand
into separate mesh vertices then draw at full detail.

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

Five optional fields change what an adapter generates. `windowGrid` and
`archedWindowGrid` name [window grids](#window-grids) of the same pack for
the plain and the arched storeys; the second needs the first.
`townHouseLevels` holds the least and most storeys of houses with arches and
ledges, `[3, 5]` by default, or `[0, 0]` for none. Large blocks with more
storeys than `wideWindowsAbove`, 10 by default, have wide windows and no
block balconies. `maxWindowRows`, 12 by default and at least 1, limits the
rows of windows on a wall.

When a source has no roof measurements or shape, an adapter can use
`inferredRoof` to cap the rise in metres (`maxRise`) and switch to flat roofs
at a storey count (`flatFromLevel`). Both are positive and the storey count
is an integer. Pick a pitched finish from the nonempty list of local materials
in `palette`. Use a separate deterministic choice from the wall finish.
Measured roof dimensions and explicit materials take precedence.

## Building programs

An application can also supply a declarative program alongside the scene
packs. [Building programs](BUILDING_PROGRAM.md) describes the format, the
evidence frame, material banks, streaming budgets and worker protocol.
The [harbour fixture](../tests/scenes/harbour.js) builds a scene from
[plain JSON](../fixtures/harbour.json). The engine includes the interpreter. It has no default regional
rules and imports no geometry package.

```js
import { buildingSite, readBuildingProgram, compileBuildings,
  buildingRelease, createBuildingStream } from '@map3d/engine';
import { Buildings } from '@map3d/city';

// city is a complete survey in local metres. manifest and packs come from
// the same author release. Include all companion sources in packs.
const site = buildingSite(city, { release: 'survey-7', frame: 'port-grid' });
const program = await readBuildingProgram(manifest, packs);
const seed = 7;
let compiled;
try {
  compiled = await compileBuildings(site, program, seed, { colorLimit: 16 });
} finally {
  program.dispose();
}
const scene = { format: 1, generator: 1, seed, materials: {}, models: {}, tiles: [],
  packs: compiled.colorSource ? [...packs, compiled.colorSource] : [...packs] };
renderer.load(scene);
const release = buildingRelease(site, compiled);
const stream = await createBuildingStream(renderer, { scene, Buildings });
const presented = await stream.update(release, { focus: camera.eye });
const hit = stream.pick([12, 8]);
// Draw with the existing renderer. Keep the stream until the district closes.
await stream.dispose();
```

The SDK renderer supplies its current colour-page settings to the building
stream. For a separate `createBuildingBuilder` worker or a custom renderer,
pass the same `atlasBudgetBytes` or `atlas: false` to the builder or stream.

In Rust use `buildings::read_building_program` and
`buildings::compile_buildings` or `buildings::compile_with_colors`.
[building_decisions](../examples/building_decisions.rs) reads the same
inputs as the WASM interpreter. Keep decisions and revisions as plain data.
Geometry generation takes place after projection into local coordinates.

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

## Forests and hedges

Scenes with thousands of trees use a second way to draw plants beside instances
of models. Each plant takes 32 bytes on the GPU. Near the camera it is a model
with a trunk, limbs and sprays of leaves, farther away a lighter one, and from
96 m on a picture that knows its depth and takes the light of the frame. One
form shows summer, autumn and bare branches.

A package of data describes the forms. `@map3d/trees-pl` has Scots pine, silver
birch, pedunculate oak, European beech, hornbeam, Norway spruce, white willow and
black alder, a wild hedge and a clipped one. Any other package with the same files
works too. Its habitats are `dryWood`, `mixedWood`, `spruceWood`, `wetWood`,
`woodEdge`, `wetMargin`, `hedge`, `clippedHedge`, `avenue`, `lone` and `garden`.
Its leaves take five of the eight card styles that a scene may have.

```js
import { CAPABILITIES, compileFoliage, createRenderer } from '@map3d/engine';
import { assetUrl, manifest, source } from '@map3d/trees-pl';

if (!CAPABILITIES.includes('foliageV1')) throw new Error('This engine draws no forests');
const plants = manifest('lakeMargin');
const open = async role => (await fetch(assetUrl(role))).arrayBuffer();
await renderer.loadWithFoliage({ ...scene, packs: [...scene.packs, source()] }, plants, open);

const { bytes } = await compileFoliage({
  id: '4/7', revision: '1', terrainRevision: '1', originId: 'town', bounds: [0, 0, 256, 256], ground,
  stands: [{ key: 'wood/12', role: 'mixedWood', rings: [outline, ...holes] }],
  rows: [{ key: 'hedge/3', role: 'hedge', line }],
  plants: [{ key: 'tree/88', at: [31, 40], kind: 'Betula pendula', height: 14 }],
  routes: [{ line: road, width: 6 }], openings: [glade], solids: [house],
}, plants, seed);
await renderer.addTile({ id: '4/7', base: { id: '4/7', meshes, instances }, foliageV1: bytes });
```

- Each explicit plant needs `role`, `kind` or both. A kind can be a form name or an alias.
- The bytes depend only on the site, the manifest and the seed. Tiles agree about
  the plants at their border in any order, as long as each one gets everything
  within 32 m beyond its bounds and lines as a whole.
- The engine checks the hash of every asset. If one is wrong or missing, the
  current scene stays. `signal` cancels, and a scene that loads in between wins.
- Scenes and tiles without `foliageV1` look and load as before. A renderer that
  loaded its scene with `load` rejects planted tiles.
- Both parts of a planted tile appear together. `removeTile` and `replaceTile`
  free its records. `tileBudgetBytes` counts them.
- In rows with `aligned` each plant is a piece that reaches into the next one, and
  its diameter tells how thick the row is.
- The profile `medium` suits one sample per pixel and `high` four. Take the
  source, the manifest and the assets from the same profile.
- `foliageStats()` tells how many plants the last picture showed at each level.
- A renderer holds at most 131,072 plants. More reject with `too many plants`,
  which the streamer treats like a full `tileBudgetBytes`.
- Pictures reach to the far plane. Plants near lamps, in fog, in shadows, in
  water and in wet ground behave like other models. The `cutaway` of a camera
  opens them.
- Up to about 150 m a picture has the depth of every leaf, so a wire or a roof can
  stand among its branches. Beyond that its depth follows the rough shape of the
  crown.
- Beyond about 300 m one surface stands for the inner trees of a wood whose crowns
  close. It has a crown wherever a tree stands, falls to the ground behind the
  edge and leaves glades and roads open. Trees at an edge, along a road or on
  their own stay trees. Only tiles of 256 by 256 m have such canopies, and at most
  32 of them at a time. Each takes about 540 KB on the GPU. In other tiles every
  tree stays a tree.
- A wood that fills the whole picture from 100 to 300 m costs the most. Measure
  such views with `timings` before you allow them.

`createTileStreamer` takes `foliage: { manifest, open }` and then loads its scene
with the plants, also after a lost device.

### A package of your own

Four files describe a set of plants: `pack.json` with materials, `forms.json`
with the growth of each form, `sprays.json` with twelve masks of leaves and `presets.json`
with the habitats. A form with a `layer` has pictures, and there are eight of
those. `forks` split a trunk, and the `habit` of a form may be `hedge` or `bush`.
`node scripts/foliage/bake.mjs DIRECTORY` reads them from
`DIRECTORY/recipes` and writes the models, the manifests and the assets. The same
recipes always give the same bytes. `tests/outback/recipes` is a small example.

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
[Window grids](#window-grids) choose their lit panes in the renderer.

Use `reach: 0` for emissive surfaces. A positive reach in metres on
`night`, `downlight` or `headlights` adds a local light at each model part centre.
Downlights follow the night fraction and use a wide cone towards world −Z.
Wet surfaces can reflect local light. Mesh surfaces have no part centre and
only glow. Headlight beams point along
the actor's local +Y. Active sources light nearby surfaces without occlusion
or additional shadows. One [frame light](#lights-for-a-frame) can cast shadows.
The regular light grid keeps the 2048 sources closest to the camera target.
Other emitters still glow. [City lights](#city-lights) can index static
downlights separately. Static sources are committed and removed with their
tiles. The GPU vertex stride is 28 bytes, with 8 bits per color
channel. Repeated models can share a vertex buffer across tiles and actors.
Only adjacent instances of the same model are batched, preserving the global
feature order. The public bake layout stays at 11 full-precision floats per
expanded vertex. GPU transforms and tint quantization can produce small
pixel differences compared with drawing expanded meshes.

## Dynamic frames

[Physical weather](physical-weather.md) uses `version: 2` and requires
`environment.medium`. Check `CAPABILITIES.includes('weatherV2')` before using it.
The following table describes version 1.

`draw(frame)` accepts the original JSON and [extended frames](../fixtures/dynamic.json).
Keep `tick` as a u32 and `seconds` finite and nonnegative. Every frame is
self-contained. Omission clears prior metadata. An optional `dynamics`
object carries `version: 1`, a required `signals` map (use `{}` for no signals) and optional
`environment`, `effects` and `tilts`. Omit absent objects. Explicit null and unknown fields fail.
The optional lists `decals` and `particles` are described [below](#decals-and-particles).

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
| `environment.puddles`, `iceCover` | Optional standing water and ice in [0,1], default 0 |
| `signals[actorId]` | Any subset of current actors. Each entry supplies boolean `headlights`, `taillights`, `braking`, `reversing` and integer `indicator` (−1 left, 0 off, 1 right, 2 hazards) |
| `tilts[actorId]` | Two finite angles in radians for an actor on an incline. Scale the model, rotate about X, then Y, then apply yaw and translation. Omitted actors stay upright. |

Use `await validateFrame(frame)` to check a frame without a GPU. Rust callers
decode `FrameInput`, call `into_parts()` and pass `&frame, dynamics.as_ref()`
to `validate_frame` or the corresponding arguments of `save_png_with_dynamics`.
Existing `Frame` literals and `save_png` remain valid. When constructing
`FrameDynamics` directly in Rust, use `..Default::default()` for V1 with empty
lists, no effects and no physical medium. Full V1 literals need `medium: None`.
Existing JSON needs no change. Checks cover time,
camera, actor IDs and poses, ranges, references and version. Draw
also checks the actual view, model registry and GPU limits. Rust
`Environment` literals can omit optional data with `moon: None`,
`atmosphere: None`, `height_fog: None` and `seasons: None`. Set `puddles` and
`ice_cover` to zero for ground without standing water and ice.

Set the angles and strengths on every frame from the host clock or a
recording. Daylight controls sky and ambient light. The sun casts shadows
above the horizon. At night a visible moon takes over as the directional
source. Without a moon the night sky still provides ambient light.
Omitting the environment restores the original fixed studio light.
The renderer does not advance a clock on its own.

## Lights for a frame

`dynamics.lights` adds lights that move, up to a few hundred. They follow
`environment.night`, like the lights of a pack. Each has `at`, `radiance` in
[0,8] and `reach` in metres. `kind` is `point`, `downlight` or `spot`, and a
spot needs a `direction`.

`castShadow: true` on a spot stops its light at walls, trees and other
obstacles. One light per frame has a shadow map. When several ask for it, the
one closest to the camera target gets it, and the others shine through as
before. For the headlights of a vehicle, use one wide spot between the lamps,
or let one of the two cast the shadow. Objects within 0.3 metres in front of
the light do not block it, so it can sit just inside a lamp. Put it ahead of
the body of the vehicle.

```js
frame.dynamics.lights = [{ at: [2, 5, 0.8], radiance: [7, 6.5, 5.5], reach: 45,
  kind: 'spot', direction: [0, 1, -0.08], castShadow: true }];
```

`spotShadowSize` in `createRenderer` sets the width of that map, 1024 pixels
by default. It exists from the first frame that uses it. Rust callers that
build `LocalLight` directly add `cast_shadow: false`.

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
effect to the height of level water to reflect the scene in it. Zero is a
real plane. Omit the field for no mirror. With the eye more than 1 cm above
the plane, even a dry view or zero `reflections` can pay for the draw.
Ordinary water needs positive `reflections` to show the image. This draws
the scene once more at half the output size, for one water level per frame.
Water more than 0.25 metres above or below it still reflects the sky. `waves`
lowers the `sea` finish from open sea at 1 to a sheltered lake at 0.
Without a mirror, reflective water still shows the sky. Refraction is outside this model.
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
model; several trees in one model share one wide crown. Lower boughs and the
twig end of each spray are darker, and the outermost leaves on the sunny side brighter.

Leaves glow in their own colour where the sun stands behind them, most of all
at the thin edge of a crown. With `crownShading` they also do so in the shade of
their own crown, but not behind a building.

Shadows cover a circle around the camera target. `shadowRange` sets its
radius in metres. Omission gives 1.3 times `camera.focus`, clamped to 16–350 m.
Raise `shadowSize` in `createRenderer` with it to keep
the edges sharp over a wide landscape. `softShadows` from 0 to 1 widens the
edge of a shadow with the distance to the object that casts it. Leaf cards
keep the plain edge.

A camera close to the street shows kerbs and cars that are smaller than a few
pixels of that wide map. `nearShadowRange` adds a second map for the ground
ahead of the camera, from the lower edge of the picture towards the target. It
covers about that many metres to each side of its centre and blends into the
wide map at its border. Both maps hold the same tall buildings, however small
the near range is. Use 30 to 60 with a `shadowRange` of a few hundred metres.
A near range above `shadowRange` is limited to it. `nearShadowSize` in
`createRenderer` sets its width in pixels. The default is `shadowSize`, but at
most 2048.

```js
const renderer = await createRenderer(canvas, { shadowSize: 2048, nearShadowSize: 2048 });
frame.dynamics.effects = { shadowRange: 250, nearShadowRange: 40, softShadows: 0.5 };
```

The near map takes memory (four bytes per pixel) from the first frame that asks
for it, and draws the objects around it once more. Trees with leaf cards cost
the most there: four times the pixels take about four times as long. Compare
`shadow` in `renderer.timings()` before you raise `nearShadowSize`. Frames
without `nearShadowRange` look and cost the same as before.

`groundVariation` from 0 to 1 adds patches from a few metres to a hundred
metres across, so that large areas do not look the same everywhere. `grass` and
`grain` turn dry or lush, `soil` dark and moist or pale, and `asphalt` bleaches,
with thin tar seams that show from nearby. Moist, lush and bleached places are
also smoother. The patches are the same with and without `surfaceDetail`. They come from a texture
that the GPU fills at start, so they cost a few reads per pixel. What is mown or sown varies less than what grows wild.

Far `grass` glows against a low sun, as light shines through the tips of its
blades, and so does `grain` in the colour of straw. The glow follows the sunlight
and its shadows. It is weak close to the camera, where blades of their own can stand,
and under a high sun, in the wet and in winter. Snow covers it.

`groundContact` from 0 to 1 darkens the ground close around whatever a model
stands on it with: trunks, posts, the legs of a bench and, more faintly, low
shrubs. The engine reads the feet from the parts of each model that cross the
height of its origin, so nothing has to be marked. Walls made of meshes have
feet too if they carry [creases](#creases). Only meshes take the shade,
at the height where the model or wall stands, also on slopes. It follows the camera up
to 84 m, fades until 120 m and costs one small map that is drawn again when the
camera moves on. Actors have no feet.

`shadeTint` from 0 to 1 lets the blue of a clear sky colour the shade by day,
while sunlight gets slightly warmer. Neither changes how bright a scene is by
more than a few percent. The tint grows with the height of the sun, and
`daylight`, `atmosphere.sunScale` and clouds that lower it take it away, so
overcast days, low sun and nights keep their colours. The default is 1, and 0
gives shade the same white as before. A frame without an `environment` has none.

`precipitation` from 1 to 8 multiplies the number of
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

#### Puddles, ice and shelter

`environment.puddles` from 0 to 1 fills the hollows of level surfaces in the
`wet` list with standing water. The pattern stays in place in the world. The
water needs a wet ground, so it dries up as `wetness` falls below 0.2. While
`rain` is above zero, drops leave rings that spread over the puddles near the
camera. `environment.iceCover` freezes the same hollows. Ice shows through
`snowCover`, and frost whitens the open ground around it in both lists. Ice does
not need `wetness`.

Puddles, ice and wet ground reflect the sky with `reflections`. Set `wetMirror`
to the height of the ground around the camera target to reflect buildings, trees,
actors and lamps as well. A puddle shows a sharp picture and a wet film draws it
out towards the camera. One height serves streets that rise and fall by a metre
or two. Ground more than 4 m above or below it reflects the sky.

```js
frame.dynamics.environment = { ...environment, wetness: 1, rain: 0.8, puddles: 0.6 };
frame.dynamics.effects = { reflections: 1, wetMirror: groundHeight, weatherShelter: 80 };
```

`weatherShelter` keeps the weather out from under bridges, viaducts and roofs. The
renderer draws the loaded tiles from straight above and compares heights, so the
host marks nothing. Rain and snow end at the first surface they meet. The ground
below stays dry, without snow, puddles, rings or ice. The value is half the width
of the covered area in metres. Use 60 to 150. Leaf cards and actors do not give shelter.
Precipitation reaches 25 m from the camera, so a range below 40 leaves some of
it uncovered.

`wetMirror` draws the scene once more at half the width and height, and counts
towards `mirror` in `renderer.timings()`. Dry frames skip it. The shelter map
has 2048 × 2048 pixels (16 MiB) and is drawn again only after the camera moves on
by an eighth of the range or a tile changes. Frames without these options look
and cost the same as before.

#### City lights

Set `dynamics.effects.cityLights` to an object to light streets at night.
Omit it to keep ordinary lighting. Both weather versions use
`environment.night` for the fade. At zero the city pass is skipped.

```js
frame.dynamics.effects.cityLights = {
  outsideLmPerM2: 0.3, color: [1, 0.54, 0.25], quality: 'medium'
};
```

An empty object derives all upward light from resident downlights of
positive reach up to 64 m. The engine estimates 1000 lumens per unit
of linear luminance at 20 m reach, scaled by the square of the reach,
with 10% escaping upwards. Two blurred fields spread this flux over at
least 137 m for nearby air and 549 m for distant air and clouds (standard
deviations). The estimate depends on the pack's radiance calibration.
For an isolated town or coast leave `outsideLmPerM2` at zero. For a city
that continues beyond the loaded streets, supply its upward luminous
exitance in lm/m² (0 to 10). Only distant sky and clouds use this extension.
Dark areas in the resident field do not block light from beyond the district.
`color` sets its relative linear RGB, each component in 0 to 1 with at least
one positive. The default is `[1, 0.53, 0.23]`.

Use the usual `downlight` emitter on the bulb of a model. Where a distant
street needs no geometry, supply heads in `tile.lamps` in scene metres.
Both JSON tiles and the packed tile header accept up to 65,536 per tile.
Use a downlight with reach greater than 0 and at most 64 m. For a point
window on a distant block, use a `window` or `archedWindow` material with
trigger `night`, zero reach and a finite `facing` angle. It points out of
the wall, counterclockwise from +X in radians. A window point has no
mesh, pool or upward flux. Avoid duplicating an existing bulb or pane.
Both point types are inactive with city lights off. Rust tile literals
use `lamps: vec![]` for no points and `facing: None` on street heads.

```js
tile.lamps = [
  { at: [220, -60, 7], material: 'lampLed' },
  { at: [225, -69, 5], material: 'litGlass', facing: Math.PI / 2 },
];
```

Resident downlights have their own bounded grid. Other local sources and
downlight overflow stay in the regular grid. At night, overlapping pools
have a soft luminance limit. Pools use surface normals and exclude water,
tiles, standing seams and roofing felt. Untagged roofs below lamp height
can catch light. There are no additional shadow maps. Lamp heads and
individual lit mesh windows use filtered points with opaque depth rejection.
Panels filter the light of neighbouring panes. Warm, cool and dim rooms
keep their identities as the camera moves. The tone curve preserves more
highlight colour. Scattering uses air density, precipitation, sight distance
and a projected cloud footprint. It works with bloom off.

| Maximum quality | Resident heads | Street grid | Lights per cell | Upward fields | Air samples |
| --- | ---: | ---: | ---: | ---: | ---: |
| `low` | 16,384 | 128² | 6 | 64² + 32² | 2 |
| `medium` | 32,768 | 256² | 10 | 96² + 48² | 4 |
| `high` (default) | 65,536 | 384² | 16 | 128² + 64² | 6 |

One additive pass uses the existing HDR colour and depth before the lens.
Low quality limits halo radius and skips halos of resolved windows.
The street data uses 48 bytes per indexed lamp, 8 bytes per street cell,
4 per retained reference and 4 per upward texel, cached on CPU and GPU.
Point windows use a separate allowance equal to the resident head limit.
Each retained point uses 48 bytes on CPU and GPU and draws four vertices.
Extra window points beyond that allowance are skipped. The GPU reserves
96 KiB for regular light records when either kind of point is present.
The buffers retain capacity. Tile uploads keep CPU draw ranges for lit
windows (8 bytes per range) and reuse the mesh on the GPU.

#### Light in the air

`effects.volumetrics` shows the light that air scatters on its way: shafts of
sunlight or moonlight between buildings and trees, cones below street lamps, halos
and the beams of headlights. An empty object uses the defaults.

```js
frame.dynamics.effects = { shadowRange: 200, nearShadowRange: 40, volumetrics: { density: 0.002 } };
```

| Control | Range and default | What it changes |
|---|---|---|
| `sun` | 0 to 4, 1 | Strength of the sun or moon |
| `lights` | 0 to 4, 1 | Strength of all local lights. They shine with `night`, as on surfaces. |
| `density` | 0 to 0.1, 0.001 | Share of light that a metre of clear air scatters |
| `anisotropy` | 0 to 0.9, 0.6 | How much light keeps its direction. Higher values gather it around the sun. |
| `range` | 1 to 2000, 200 | Distance from the camera in metres |

`atmosphere.fog` with `heightFog`, `rain` and `snow` add to the density. The light
comes on top of the fog, so lower `fogGlow` when you use both. Shafts need shadows:
they follow both shadow maps of the sun, and air beyond `shadowRange` is fully
lit. Low values of `density` keep the contrast. Of the local lights, only the spot
with `castShadow` is stopped by obstacles. Water and wet ground reflect the scene
without the light in the air.

#### Clouds with a volume

`environment.clouds` replaces the `clouds` and `cloudDepth` effects with a deck that
is marched in three dimensions. Positive `sky` shows the V1 deck. Its shadow
pattern and lightning can still affect the scene without that pass. The sun lights it from its
real direction, and the shadows on the ground lie below the same clouds.

```js
frame.dynamics.effects = { sky: 1, volumetrics: {} };
frame.dynamics.environment.clouds = { cover: 0.85, storm: 1, drift: metres, flash, flashAt: [600, 3500] };
```

`cover` runs from a few clouds to a closed cover, 0.6 by default. `storm` turns fair
weather clouds into dark towers up to 2.6 km thick. Lower `sunScale` with it to dim
the light below. `drift` is how far the wind has carried the clouds in metres. Add up
the wind speed over time in the host, so that a change of the wind does not move them
at once. Without it they keep a steady pace with frame time. `flash` from 0 to 1 is the
brightness of lightning in this frame. It lights the clouds around `flashAt` and adds
skylight to the scene, less with the distance to the camera target. The host sets the
rhythm, so equal frames give equal images. Reflections show simpler clouds in the same
places, without the storm and the lightning.

Both effects are drawn at half the width and height and laid over the scene before
bloom, `depthOfField` and `autoExposure`. Together they take about 3.5 MiB at
1280 × 720. `renderer.timings()` reports the clouds as `clouds`, and the light in the
air with the pass that lays both over the scene as `volumetrics`. Frames without
these options create no passes, textures or buffers for them and keep their pixels.

## Loading a scene

Pass a pack object or an existing source. For several, use `packs: [base, details]`.
The loader accepts a synchronous or asynchronous iterable and packs tiles as it
uploads them. Each nested array is committed together under the renderer's
upload budget. Cancellation with an `AbortSignal` keeps earlier commits.

```js
import { loadScene } from '@map3d/engine';

await loadScene(renderer, {
  seed: 7, pack, seaFloor, tiles, signal,
  onProgress: ({ completed, total }) => console.log(completed, total),
});
```

The sea floor is optional. Progress starts at zero and counts committed tiles.
An array supplies the total. Use `mode: 'add'` or `mode: 'replace'` with
`tiles` to edit the current scene while keeping its packs and seed.

Pass [colour pages](#masked-colour-pages) as `loadScene(renderer, { pack,
tiles, atlas })` or `renderer.loadWithFoliage(scene, manifest, open, { atlas })`.
The incremental helper installs the scene header and pages first. A later
tile error preserves earlier commits. Tile edits use the installed pages.

## Running a canvas page

Give the canvas a CSS size. For an outdoor scene, start with a complete
scene and a view of its subject. The page owns its renderer.

```js
import { runPage } from '@map3d/engine';
import { cameraFrom } from '@map3d/kit';

const page = runPage(canvas, {
  look: 'outdoor-v1', continuous: false,
  setup: ({ renderer }) => renderer.load(scene),
  frame: () => ({
    tick: 0, seconds: 0, actors: [],
    camera: cameraFrom({ eye: [20, -35, 18], target: [0, 0, 3] }),
  }),
});
```

A tier supplies buffer sizing and renderer defaults and now limits the
returned frame before drawing. The look defaults to medium and always
applies its tier. Without a look, omitting the tier passes frames through.
Remove a manual `limitFrame` with the same tier. Applying the same limits
twice has the same result. On a page without a look, set `limitFrames: false`
to keep the earlier sizing and creation behaviour. You can
also cap the device ratio with `pixelRatio` or set a `maxPixels` budget.

```js
import { loadScene, runPage } from '@map3d/engine';

const page = runPage(canvas, {
  tier: 'medium', continuous: false,
  setup: ({ renderer, signal }) => loadScene(renderer, { pack, tiles, signal }),
  frame: ({ aspect }) => frameAt(time, aspect),
  onError: error => console.error(error),
});
slider.oninput = () => { time = slider.valueAsNumber; page.request(); };
```

Continuous drawing is the default. A still redraws on request, resize or
resume and retries skipped presentations. Returning `undefined` skips the
draw. `onDraw(info, frame)` receives the frame sent to the renderer and can
return a promise to delay the next frame.
Drawing pauses in hidden tabs. A non-persisted `pagehide` or `page.dispose()`
aborts the page and renderer signals, calls any cleanup returned by `setup`
and disposes the renderer. Errors and unrecovered device loss stop the page
and call `onError`.

### Automatic page quality

Opt in with `tier: 'auto'`. The initial profile comes from
`pickTier(pageCapabilities())`. The hints use the browser, touch support and
screen size. Memory, Client Hints and GPU timestamps are optional. WebGPU
requires a secure context and a compatible browser. Use iOS 26 or later on
iPhone.

```js
import { loadScene, runPage } from '@map3d/engine';

let seconds = 0;
const page = runPage(canvas, {
  tier: 'auto', look: 'outdoor-v1',
  setup: ({ renderer, signal }) =>
    loadScene(renderer, { pack, tiles: makeTiles(), signal }),
  loading: () => switchingScene,
  frame({ interval, aspect }) {
    seconds += interval / 1000;
    return frameAt(seconds, aspect);
  },
  onRecover: () => showStatus('Restoring graphics…'),
  onError: error => showStatus(String(error)),
});
```

- Auto caps phones and tablets at 30 draws per second. Other devices use the
  initial profile's target. Fixed tiers have no default cap. Set `maxFps` or
  call `page.setMaxFps(fps)` with a value from 1 through 240. Calling
  `page.setMaxFps()` restores the default. The scheduler skips early animation
  callbacks and leaves missed frames behind. Use `interval` in milliseconds
  for motion. Keep `frame` synchronous and avoid waiting for submitted GPU
  work in `onDraw`.
- `setup`, `frame` and `onDraw` receive a `quality` snapshot with `automatic`,
  effective `tier`, `step` and linear `scale`. Step zero starts at the tier
  size. Steps 1–5 apply 93%, 86%, 79%, 72% and 65% to both dimensions and
  scale the lens radii. A custom `size` function receives `quality` and sets
  the unscaled dimensions. Return `undefined` for standard sizing.
- On the low profile Auto retains wire coverage and caps ground cover at
  0.35. It enables `edgeAa` on single-sample views unless explicitly disabled.
  At minimum resolution step 6 applies low effect limits with a 0.18 cover
  cap and 16 dynamic lights. Step 7 drops the automatic edge filter, wire
  coverage and ground cover, caps shadows at 65 m and keeps eight lights.
  Fixed tier profiles keep their original definitions.
- `onDraw` receives `drawInterval` in milliseconds between eligible draws.
  Zero marks a break in the data. Hidden pages, resizes, SDK tile uploads,
  failed draws, pauses and a true `loading()` are excluded.
- Auto and mobile pages observe `GPUQueue.onSubmittedWorkDone()` after each
  draw. Use `trackGpu: true` to opt in on a fixed desktop profile. With two
  page frames outstanding the scheduler defers the next draw, keeping the
  latest input and the motion time accumulated since the last frame. Drawing
  stays synchronous in the animation callback. Without a usable queue signal
  the controller uses the eligible draw intervals as before.
- A loading screen can use `onFirstFrame(reason)` once per renderer. The
  first successful draw starts an independent observation. The reason is
  `'completed'` when its work finishes, `'unavailable'` if observation is
  unavailable or fails, or `'timeout'` after 30 seconds without a result.
  Even a still with no further animation requests gets this notification.
  Disposal cancels it. A fixed desktop profile needs only this one observation.
  Keep synchronous canvas copies in `onDraw`.
- During startup, long shader compilation delays do not count towards
  either rate, latency history or Auto. Timing begins with a normal
  completion. A consistently slower queue can establish its cadence after
  draining. To mark scene changes, supply `sceneKey` returning a stable
  string or number. A new key, changed sample count, new renderer scene
  or extended load starts a fresh observation window.
- Auto tolerates a small constant notification delay. It drains a backlog
  before judging sustained cost. After a 0.5 s warmup it checks completion
  intervals and missed submission opportunities over at least 1.2 s.
  Persistent pressure lowers resolution. High latency prevents a quality
  increase even at the target rate. An increase needs at least 24 s of
  steady operation. Failed probes extend the wait up to two minutes.
  During active drawing, 20 seconds blocked without progress triggers the
  device recovery policy. Startup allows 60 seconds before normal timing
  begins. A device loss notification always takes effect immediately.
- `page.setTier('low')`, for example, changes the buffer size, live effects
  and sample count. Use `page.setTier('auto')` to resume adaptation. Neither
  operation reloads the scene. The controller leaves the sample count alone
  while adapting. Shadow texture sizes, indirect lighting, streaming limits
  and authored geometry remain as configured at startup.
- `recoverDevice` defaults to true when starting in Auto and false otherwise.
  On the first loss the page closes the renderer, calls `onRecover(error)`,
  creates a single-sample renderer with low shadow limits and no indirect
  light, then calls `setup` again in Auto at step 3 or one step below the
  previous quality, whichever costs less, down to step 7. It bypasses custom sizing
  and caps the replacement at 30 fps. A second loss or failed recovery calls
  `onError`. Use the per-renderer `signal` from `setup` for uploads and event
  listeners. It aborts before recovery. `page.signal` spans both renderers.
  Recreate single-use iterators in `setup`.

In the demos, open **More → Graphics quality**. The browser remembers menu
choices where storage is available. A valid `?tier=auto|low|medium|high`
overrides that choice for a visit. With neither, phones and tablets start in
Auto and computers use each demo's original preset. Phones keep the 30 fps
cap in manual modes. Add `?stats=1` or `&stats=1` to display local statistics.
The panel reads `page.frameStats()` for submitted and finished rates, median
time from submission to notification and frames in flight. These rates
cannot tell how many frames reached the screen. **GPU BEHIND** flags excess
latency or queue depth even when both rates match. Up to 600 eligible
intervals contribute to each rate. The 1% low uses the mean of the slowest
1% of finished intervals, falling back to submissions when completions are
unavailable. Missing measurements are `null`. GPU bytes are sampled at draw
time with a separate tile peak. The readout sends no telemetry.

### Outdoor look

`outdoor-v1` is opt-in. It fills missing effects on a copy, honours explicit
zeros and `false`, applies `disable`, then calls `limitFrame`. The renderer
itself keeps its defaults. The look leaves the grade, colour table weight,
exposure and blur to the author. A tier can still cap or remove an effect.

```js
import { applyLook } from '@map3d/engine';

const view = applyLook('outdoor-v1', frame, {
  tier: 'high',
  facts: { ...renderer.facts, waterPlane: 0 },
  disable: ['bloom'],
});
renderer.draw(view);
```

On a page, `facts` can be an object or a function of `(info, frame)`. Its
fields override the current `renderer.facts`. The renderer tracks downlights
and point lamps, blade instances, tile light and a loaded colour table
(`lamps`, `blades`, `tileLight`, `lut`). It also reports available finishes
and water and weather tags (`finishes`, `waterMaterials`, `weatherMaterials`).
For a direct call, read the snapshot after any tile changes.

- All tiers get crown shading and a resolved shadow radius. Missing dynamics
  become V1 with empty signals. V1 gets a sky. V2 keeps its physical sky,
  weather layers and replay data. With lamps the look requests `cityLights: {}`
  even by day. At zero night the pass is idle. Low keeps a sharp view.
- From medium the look adds bloom, ground contact and daytime soft shadows.
  Tagged surfaces get detail, relief and ground variation. Tile light enables
  wall shelter and bounce. Water or weather tags enable reflections.
  `environment.night` takes precedence over a `night` hint or a local `hour`
  (before 6 or from 20 counts as night). Hints only guide shadow softness.
  Supply an environment to change the actual light.
- Low disables `surfaceDetail`, including building ageing. Medium, high and
  ultra enable it for finishes unless disabled. The look never chooses a
  building's age or generates [street wear](#street-wear). Pass the same
  tier to the street generator when preparing tiles.
- On high and ultra, supply `waterPlane` in metres only while that water is
  visible. Zero is a valid height. The look adds one mirror if reflections
  are positive and neither plane was supplied. It never guesses a level
  from materials. Ultra adds probes only with `allowHistory: true`.

Pass effect names in `disable` to override even explicit requests. Disabling
`wireAa` writes false, `groundCover` writes zero, and `mirror` or `wetMirror`
omits that plane. Disabling `reflections` removes both planes.

### Option warnings

By default the renderer uses `console.warn` for `input` and `replaced` warnings.
Only a callback receives `tier` reports, since `stageFrame` and presets can
request more than a tier allows. Each option and cause is reported once per
renderer. Pass `onWarning: false` to `createRenderer` for silence, or supply a
callback there or in a page's `rendererOptions`.

```js
const rendererOptions = {
  onWarning({ option, cause, message }) { console.info(option, cause, message); },
};
```

`input` points to a missing prerequisite, such as a positive `lut` with no
table or wall shading without any resident `tile.light`. `replaced` explains
which pass takes over, such as layered focus replacing simple blur. `tier`
reports explicit requests removed by the limiter. Pass its returned frame
directly to the renderer to keep these diagnostics. They stay outside frame
JSON. Numeric caps and the ordinary day/night fade are silent.

The renderer reads pack declarations on load and tracks resident tile inputs
on commit and removal. `renderer.facts` is an immutable snapshot. Checks use
that data and frame settings. They cannot establish visibility, coverage at
the camera or which surfaces actually receive weather.

## Saving a PNG

Pause live drawing for a renderer capture. The result includes capture
statistics. For a quick snapshot, pass the canvas immediately after drawing.

```js
import { savePicture } from '@map3d/engine';

const photo = new AbortController();
cancel.onclick = () => photo.abort();
if (quick) {
  if (renderer.draw(frame)) await savePicture('preview.png', { canvas, signal: photo.signal });
} else {
  await savePicture('scene.png', { renderer, frame, samples: 32, signal: photo.signal, onProgress });
}
```

Both sources accept `signal` and `onProgress`. Canvas encoding counts as
one step. Cancellation rejects with `AbortError` before offering the file.

## Renderer lifetime

The browser uses one sample per pixel by default. Pass
`createRenderer(canvas, { samples: 4 })` for smoother geometry and
precipitation edges. Four samples add about 39 MiB of color and depth
storage at 1280 × 720. The setting persists across resizes. The lens
uses resolved color and one depth sample. Shadow maps and `save_png` use a
single sample. Native `save_planted_image` and `save_image_with_view` accept
one or four. Other sample counts are rejected.

With one sample, the default contact shading uses a half-width, half-height
visibility texture, about 225 KiB at 1280 × 720. Four samples use full-size
depth for contact shading. Indirect lighting replaces both paths.

Call `renderer.setSamples(1)` or `renderer.setSamples(4)` to change the
setting on the next draw with a nonzero canvas size. `renderer.samples`
reports the active count. Switching recreates scene pipelines and render
targets, so use it for user preferences or sustained changes in device
load. The device, tile buffers and pending edits survive the switch.

After loading a scene, call
`renderer.preparePipelines({ cityLights: true, weather: true })` during
setup if later shots use city lights or wet and snowy ground blends.
Both options default to false. This creates the requested pipelines for
the active sample count without drawing a frame or waiting for the queue.
Repeated calls reuse them. A change of sample count can require new
pipelines. Call outside an active capture. Other scenes can leave creation
until first use.

### Close views of actors

Use `createRenderer(canvas, { closeView: true })` when the camera rides on
an actor or a near plane of a few centimetres must coexist with distant
geometry. The default is `false`. For `runPage` and the canvas form of
`createTileStreamer`, pass `rendererOptions: { closeView: true }`. The
streamer reuses it on device recovery. The setting stays with the renderer
across sample changes, resizes and `renderer.capture`.

The main camera and stills map the near plane to 1 and the far plane to 0
in the floating-point depth buffer. Keep supplying positive `near` and
`far` distances in metres. The kit's projection and label helpers keep
their usual convention. Shadows, shelter and reflections keep forward depth.

Supply the original JavaScript numbers for `camera.eye`, `camera.target`
and each actor's `at`. The renderer subtracts the eye in double precision
before rounding the direction and offsets to f32. Coordinates already
rounded to f32 cannot regain that precision. Static tiles, lighting,
culling and reflections still use f32 world positions. The standalone
`validateFrame` and `validate_frame` functions check the f32 frame, so keep
the target distinct from the eye at that precision when using them.
The packed pose buffer uses twice as many bytes. Each shared actor pose
or expanded actor vertex adds 12 bytes to the GPU upload.

Continuous motion keeps exposure adaptation. With `closeView`, a camera
cut, a backwards seek, a time gap over 0.25 s or `medium.reset` restarts
exposure, cloud, probe and sun veil history together. Stills use fixed
exposure and preserve the live histories.

For native PNG output, keep the world coordinates in `Frame`. Build
`CloseView` from the original f64 positions in the order of `frame.actors`.

```rust
let view = CloseView::new(eye, target, actor_positions);
save_image_with_view(scene, None, &frame, dynamics, options, 4, Some(&view), file)?;
```

The second argument accepts the same optional planting as
`save_planted_image`. Passing `None` for the view selects forward depth.

### Optics and colour

All `dynamics.effects` fields are optional. An empty object restores the default
look. `camera.blur` sets the simple blur. When present, `depthOfField`
replaces it even at radius zero, which keeps the whole image sharp.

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
| `sunVeil` | 0 to 1, 0 | Lift shadows and soften colours near a visible solar disc |
| `groundContact` | 0 to 1, 0 | Darker ground close around walls with creases, trunks, posts and shrubs |
| `wallShelter` | 0 to 1, 0 | Darker streets, courtyards and walls where [buildings hide the sky](#light-between-buildings) |
| `wallBounce` | 0 to 1, 0 | Light and colour from sunlit walls and ground nearby |
| `shadeTint` | 0 to 1, 1 | Blue light of a clear sky in the shade by day with a V1 environment. V2 uses physical lighting. |
| `groundCover` | 0 to 1, 1 | How much of their `reach` blades of grass keep |
| `relief` | 0 to 1, 0 | Fine surface normals on tagged masonry, roofs, wood and ground |
| `reflections` | 0 to 1, 0 | Reflected sky and local lights on water and wet surfaces |
| `sky` | 0 to 1, 0 | V1 blend towards a directional sky with a sun or moon disc. V2 draws its physical sky even at zero. |
| `wireAa` | Boolean, true | Keep thin overhead wires steady instead of flickering in the distance |
| `edgeAa` | Boolean, false | Smooth high-contrast steps using four neighbours in the lens pass. Applies to single-sample live frames without lens blur. |
| `compactShading` | Boolean, false | Filter distant foliage, cull subpixel plant groups, select plant detail in smaller groups and reduce sampling of legacy clouds and small waves on bounded water. Applies to single-sample live frames. Phone demos enable it on the low profile. |
| `depthOfField` | Object, absent | Blur with separate layers in front of the focus and behind it |
| `autoExposure` | Object, absent | Measure the picture and correct its exposure over time |
| `lut` | 0 to 1, 0 | Strength of the colour table from `renderer.setLut` |
| `surfaceDetail` | Boolean, false | Grain, stains and pores on tagged surfaces, described under [Baked surface detail](#baked-surface-detail) |
| `volumetrics` | Object, absent | Sunlight and lamps in the air, described under [Weather](#light-in-the-air) |
| `cityLights` | Object, absent | [Street lamps, filtered windows and upward light](#city-lights) in either weather version |

Bloom allocates two quarter-width, quarter-height floating point images on the
first enabled frame, about 0.88 MiB at 1280 × 720. It skips both passes at zero
strength and keeps the allocation until a resize or disposal.

Set `effects.sunVeil` to 0.25 for a faint veil or 1 for the full effect.
The painted sky needs `sky` above zero. Both physical sky profiles work.
The sun must be above the horizon with its centre inside the frame.
The effect fades over the first 3° inside the frame and falls to zero
25° away from the disc. A moon, a reflection or a bright lamp cannot start it.

One workgroup samples the transmitted disc at 32 points after clouds and
foreground coverage. A fully hidden sun contributes zero. The lens adds
neutral linear light after focus and bloom, before exposure and colour
grading. The veil never feeds metering or bloom. A view keeps 16 bytes of
state. An omitted or zero strength and a sun outside the picture skip the
compute pass. The `sunVeil` timing measures that pass. The lens work is
included in `photo`.

Opening takes one time constant of 80 ms to reach 63% of a step. Closing
tracks visibility immediately. Supply simulation time in `frame.seconds`.
Repeated frames hold the result. A camera cut, a time reversal, a gap over
0.25 s or a paused edit resets the filter. To reproduce a transition, replay
from the last reset, including the cloud history for physical weather.
For example, try `?turn=5&sunVeil=1&t=12` in the Lake island viewer.

#### Depth of field

`camera.blur` is a single pass, which suits a small radius. Around objects in
front of the focus it leaves a sharp outline. `depthOfField` replaces it with two layers. The
front layer spreads over what lies behind it, and the background continues
behind the front layer. A sharp branch keeps its colour out of a blurred sky.

```js
frame.dynamics.effects = { focusBand: 0.05, tilt: 0,
  depthOfField: { focus: 40, radius: 14, nearFalloff: 0.6, farFalloff: 0.9 } };
```

`focus` is the distance in metres. `radius` is the largest blur in output
pixels, so scale it with the canvas height. The blur grows with the relative depth error
`|1 − focus / distance|`. It starts at `focusBand` and is complete one falloff
later. That error stays below 1 behind the focus, so a `farFalloff` above 1 limits the
blur of the horizon. `tilt` turns the focal plane. Water and wet ground get the blur of their surface and not of
the reflected object. Rain and snow get the blur of what lies behind them. The layers
have half the width and height and take about 15 MiB at 1280 × 720.

#### Automatic exposure

`autoExposure: {}` measures the brightness of each frame in a histogram on the
GPU and corrects the picture towards middle grey. `minEv` and `maxEv` limit the correction in stops. The
fixed `exposure` still applies on top. `compensation` moves the wanted
brightness itself, for example −1 for a night that should stay dark.

The mean covers the pixels between the shares `low` and `high`, sorted by
brightness. With the default 0.1 to 0.9, lamps, lit windows and their
reflections on wet ground count for nothing until they fill a tenth of the
picture. The correction speeds up gently and a sudden change pulls with at most 1.5
stops, so a flash of lightning is over before the picture reacts.

`speed` is one over the lag in seconds of `frame.seconds`. Drawing the same time again
keeps the correction. The first frame, a new scene, a step back in time and a gap above two seconds
start at the measured value. Between these, a frame depends on
the ones before it. Native images hold a single frame and start at the measured value.

#### Colour table

`renderer.setLut({ size, data })` uploads a cube of RGBA values, for example
16 or 32 entries per side. Red runs fastest, then green, then blue, as in `.cube` files. Bytes
become an 8-bit texture and floats a half precision one. The table maps sRGB
values after the tone curve. `createLut(size, map)` builds one from a function.

```js
import { createLut } from '@map3d/engine';

renderer.setLut(createLut(32, ([r, g, b]) => [r ** 0.95, g, 0.04 + 0.96 * b]));
frame.dynamics.effects = { lut: 0.8 };
```

The table stays through `load`, resizes and changes of the sample count. After a device loss, set
it on the new renderer. `setLut(null)` removes it. The strength `lut` can change with every frame. On an extended display
the table applies to the range up to SDR white, and highlights keep their
extra brightness. Native images have no table.

Frames without these three options create no passes, textures or buffers for
them and keep their pixels.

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

### Light probes

Set `giProbes: true` in the `effects` of a frame, or pass
`{ intensity, nightBoost, radius }`, to let the scene around the camera light
itself. It is off by default. While it is off, or `intensity` is 0, no
pass runs and the image does not change.

| Field | Range | Default | Meaning |
| --- | --- | --- | --- |
| `intensity` | 0..1 | 1 | Share of the probe light in the even light on surfaces |
| `nightBoost` | 0..4 | 1 | Strength of the light from lamps and lit windows |
| `radius` | 16..256 | 48 | Metres from the middle of the lit area to its end |

By day, narrow streets and courtyards get less sky and take the colour of sunlit
walls. At night, `lights` and glowing materials spread a soft light beyond their
own `reach`. The light also comes from surfaces outside the image, which
`indirectLight` cannot see. Both can be combined.

The static tiles within the volume become voxels of `radius / 24` metres. Probes
two voxels apart gather light from 48 directions, over several bounces. Walls
thinner than a voxel can let some light through, so choose a small `radius` for
close views. Actors and leaf cards receive the light and do not block or colour
it. Lights that belong to actors take part.

The middle of the area is the camera target. For a target further away than
three quarters of the radius, it lies that far ahead of the camera, at the
height of the target. The effect fades out beyond three quarters of the radius,
and from 13 voxels above the middle or 2 below it.

The probes keep their places in the world while the camera moves. Changes of
light arrive over about a second at 60 frames per second, and later frames thus
depend on earlier ones. The first frame after `load()`, or after switching the
effect on, is complete, and equal first frames give equal images. The voxels
follow edits of tiles, wetness, snow and seasons within a few frames. After about
160 frames without a change the passes stop until something changes.
The buffers take about 9.5 MiB and exist from the first frame that uses them. The
lookup textures of about 0.5 MiB always exist.

### Light between buildings

Set `wallShelter` and `wallBounce` in the `effects` of a frame, each from 0 to 1,
to let the city shape the even light on its surfaces. Both are off by default.
While both are 0, no pass runs and the image does not change.

| Field | Meaning |
| --- | --- |
| `wallShelter` | Streets, lanes, courtyards and walls get darker where buildings hide the sky |
| `wallBounce` | Sunlit walls and ground send light and colour on to what faces them, over two bounces |

Each tile brings what it needs as its `light`, so the renderer draws nothing for
this. `@map3d/city` works it out from the buildings, best in the worker that also
builds the meshes and packs the tile:

```js
const buildings = new Buildings(city, architecture);
const tile = {
  id, instances, meshes: buildings.meshes(id),
  light: buildings.light([x0, y0, x1, y1], { materials: pack.materials }),
};
const packed = packTile(tile);
```

`city` should hold every building within 56 m of the tile, as `buildings` or as
`neighbours`. Then both tiles at a border agree. `materials` gives walls their colour, and
`solids` adds bodies that are no buildings, such as bridges. Their `base` is the height of the ground,
also below a bridge, where it gets darker towards the middle of a wide deck. The result is undefined where no
building is near, and a tile without `light` counts as open land. A tile of 250 m
with 100 houses takes about 20 to 30 ms.

Scenes without the city package can fill `light` themselves. It is a grid of cells of 2.5 m that
count from the origin of the scene, so that the cells of neighbouring tiles meet:

| Field | Meaning |
| --- | --- |
| `at` | The south-western cell, as whole numbers of cells east and north of the origin |
| `columns`, `rows` | Size of the grid, 1 to 1024 each |
| `ground` | Height of the ground in each cell, row by row from the south, or null where no building is near |
| `walls` | Three bytes per cell: the colour of the walls around it, on the scale of material colours |
| `sky` | Twelve bytes per cell, three for each of the heights 0.5, 3.5, 9.5 and 21.5 m above the ground: the open share of the sky from 0 to 255, then how far it leans to the east and to the north, with 1 for −1, 128 for 0 and 255 for 1 |

The lean is twice the mean of the direction, as a unit vector on the map, over the open
part of the sky. Beside a long wall it is about 0.6 away from the wall.

The renderer keeps the cells around the camera in a texture of 960 m to a
side. The effect fades out between 380 and 440 m from the camera target, or from a point 90 m
ahead of the camera if the target lies further away. A camera that moves by 80 m brings
a row of 12 blocks of 80 m, six per frame and 40 KiB each. Edited tiles replace their blocks in
the same way, nearest first. The first frame after `load()` or after a jump writes all blocks at once.
Nothing else happens in a frame, and a change of the sun costs nothing.

`wallShelter` dims only the even light. Sunlight, lamps and lit windows keep their
strength, and at night it dims less. It joins `groundContact` and creases
without counting the same shade twice. `wallBounce` follows the direction and the strength of the sun or
moon, so it fades with the daylight.

Only what the tiles say takes part. Leaves, vehicles and other actors do not.
Grass receives the effect and leaf cards do not. Within their area `giProbes` replace it, since they
know the same walls. With `indirectLight` both work together. The texture takes 5.6 MiB and exists from the
first frame that uses it. The `low` tier leaves both effects out.

### Decals and particles

`dynamics.decals` puts flat marks on surfaces and `dynamics.particles` puts round
billboards into the air. Both are part of one frame, like the actors. The host
moves, ages and removes them.

```ts
renderer.draw({ ...frame, dynamics: { version: 1, signals: {},
  decals: [
    { at: [4, 2, 0], width: 2.2, length: 4.8, yaw, shape: 'ellipse', softness: 1, alpha: 0.6 },
    { at: [4, -3, 0], width: 0.22, length: 2.2, yaw, shape: 'track', color: [0.3, 0.32, 0.36], alpha: 0.7 },
  ],
  particles: [
    { at: [0, 0, 6], size: 1.8, color: [0.7, 0.7, 0.72], alpha: 0.4 },
    { at: [4, 0, 0.2], size: 0.08, color: [8, 3.5, 0.8], blend: 'additive' },
  ],
} });
```

| Decal | Range and default | Meaning |
|---|---|---|
| `at` | Metres | Centre on the surface |
| `width`, `length` | Above 0, up to 10000 m | Size along local X and local Y. An actor with the same `yaw` faces along the length. |
| `yaw` | Radians, 0 | Turn about the up axis |
| `normal` | Any length, `[0, 0, 1]` | Direction away from the surface. The decal leans onto it after `yaw`. |
| `color` | 0 to 1, black | Surface colour, decoded like a material colour |
| `alpha` | 0 to 1, 1 | Opacity |
| `shape` | `rectangle` | `rectangle`, `ellipse` or `track` |
| `softness` | 0 to 1, 0 | Share of the half size over which the edge fades. On a rectangle the smaller side counts. |
| `bias` | 0 to 1 m, 0.02 | Lift towards the camera. The renderer adds what the depth buffer needs at a distance. |

A decal receives the same sunlight, shadows, local lights and fog as a rough
surface in its place. Black gives a contact shadow. A `track` has bars 0.4 widths
apart that count from its start, and only its sides fade. Strips join without a
gap if each length is a multiple of 0.4 widths. Decals are flat and do not follow
bumps, so use short ones on uneven ground, or a larger `bias`. Later decals lie on
top of earlier ones.

| Particle | Range and default | Meaning |
|---|---|---|
| `at` | Metres | Centre |
| `size` | Above 0, up to 10000 m | Diameter |
| `color` | 0 to 1, or 0 to 8 | Surface colour for `alpha`, linear light for `additive` |
| `alpha` | 0 to 1, 1 | Opacity or strength at the centre |
| `softness` | 0 to 1000 m, half the size | Distance over which the particle fades in front of a surface. Zero gives a sharp cut. |
| `blend` | `alpha` | `alpha` for smoke, steam and spray, `additive` for sparks and flashes |

An `alpha` particle is lit by the sun, the sky and local lights. An `additive` one
gives off light, looks the same by day and night, and can feed `bloom`. It does not
light its surroundings. Add a local light for that. The renderer sorts all particles
by distance, so smoke hides the sparks behind it.

One frame holds up to 16,384 decals and 65,536 particles, which `OVERLAY_LIMITS`
exports. More entries are an error. Decals and particles do not cast shadows and do
not appear in the `mirror` reflection. Blur and contact shading use the depth of the
surface behind a particle. The first frame that has any of them compiles their
shaders. Decals are drawn with the scene. Particles need an extra pass, and so do
decals in rain or snow with indirect light. With both lists empty or omitted there
is no extra pass and no cost.

## Checking geometry

`createGeometryMeter` resolves packs and validates the registry without a GPU.
Bad hashes, invalid parts and broken model links still reject creation.
Pass the tiles to `validate` explicitly. The meter ignores `scene.tiles` at
creation and accepts tile objects and packed `ArrayBuffer`s in the same list.

```js
const meter = await createGeometryMeter(scene);
try {
  for (const issue of meter.validate(scene.tiles)) {
    console.log(issue.severity, issue.code, issue.message, issue.count, issue.instanceIds);
  }
} finally { meter.dispose(); }
```

For [colour pages](#masked-colour-pages), pass the renderer's
`{ atlasBudgetBytes }` to `createGeometryMeter`, or `{ atlas: false }` for
base finishes. Read `meter.atlasPages`, `meter.atlasBytes` and
`meter.atlasBudgetBytes` without supplying image data. The cost is separate
from tile `gpuBytes`. The renderer verifies the page bytes at load time.

`validate()` lists page errors, invalid panes and models refused shared storage, even
unused ones, in UTF-8 name order. A valid glass-only model needs no shared
storage. `validate(tiles)` appends problems for each tile in input
order. A sharing `warning` means each placement needs separate mesh vertices.
An `error` prevents use of the affected model or placement. Cut-out cards
and blades cannot expand this way. An ordinary unmasked card can.

| Geometry code | Values for the first occurrence |
|---|---|
| `atlasBudget` | `packId`, `material`, `sha256` and `neededBytes` for the first page that would exceed `totalBytes` after `usedBytes`. |
| `atlasPageLimit` | `packId`, `material`, `sha256`, distinct `pages` and `limit` 32. |
| `unsupportedAtlas` | `packId`, `material`, `sha256` and incompatible feature in `reason`. Includes `modelId` and zero-based `part` or `meshId` where applicable. |
| `invalidUv` | `meshId`, `vertices`, `pairs` and the zero-based `vertex` for an invalid pair. |
| `nonPlanarGlass` | `material`, zero-based `part`, one-based `triangle` in the part and its maximum `deviation` from the plane of the largest triangle, above `tolerance` in metres. |
| `unsupportedGlass` | `material`, zero-based `part` and `reason`, such as a solid shape, invalid facets or emission. |
| `glassMesh` | `material` and `meshId`. Place a model with planar facets instead of assigning glass to a tile mesh. |
| `windowWithoutStandIn` | Window `material` and zero-based `part`. A `distant` link in either direction allows sharing. |
| `sharedModelBudget` | `neededBytes`, `usedBytes`, `totalBytes`. Models reserve input corners in name order up to 8 MiB. A discarded model keeps its reservation. `sharedModelBytes` counts stored vertices. |
| `degenerateModel` | One-based `triangle` in part and repeat order where construction stopped. |
| `tiltedWindow` | `material`, `part` and `tilt` in radians. |
| `scaleRatio` | Largest scale divided by smallest (`ratio`), above `limit` 64. |
| `modelExtent` | Scaled `extent` reaches or exceeds `limit` 100,000,000 m. |
| `trianglePrecision` | Scaled `thinnestHeight` must exceed `requiredHeight` in metres. The threshold uses the largest absolute coordinate (`maxCoordinate`) plus `extent`. `distance` is the Euclidean distance from the origin. |

Within each tile, each `modelId` and `code` has a `count` and up to three
`instanceIds` in UTF-8 order. Pane errors also group by part.
Equal mesh errors give the first `meshId`.
An unreadable tile gives `invalidTile` with its zero-based `tileIndex` and
`tileId` when available. Checks continue with the next tile. Each tile has
the meter's own vertex limit. The renderer checks ownership across tiles
and live budgets. `measure` and `measureParts` still stop at the first error.

Static panes count towards `logicalCorners`, `modelCorners` and the tile
vertex limit. Only the opaque portion can add shared poses or contacts.
`gpuBytes` describes resident tile buffers and excludes the per-view pane
buffer. Draw ranges exclude the separate glass pass.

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

For one atomic edit containing both replacements and first arrivals, use
`renderer.replaceTiles(ids, build, { add, signal, sliceMs })`. List the new
IDs in `add`, a subset of `ids`. Every other ID must already exist. A
positive `sliceMs` can lower the upload budget for this edit. A packed tile
can include `expectedCost` from `createGeometryMeter(scene).measure(packed)`.
The renderer checks the expansion before it publishes any tile of the edit.

`tileCorners()` reports the live logical corner count. For actual draws use
`drawRanges()` after `draw`. Each render pass reports static building, ground,
model and foliage ranges. Cutaway ranges are a subset. The separate
`contacts` count refers to the contact pass. Set `drawTilePrefix` on renderer
creation to limit diagnostics to one family of tiles, e.g. `'buildings/'`.
This leaves drawing and `tileMemory()` unchanged. The offline meter reports
full-detail ranges before culling and distinguishes packed, requested GPU
and shared model bytes. Dispose the meter after its last measurement.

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
28 bytes, each shared model pose uses 48 bytes and each wall, trunk or post that meets the ground 36 bytes. Models with windows and
no lighter stand-in, extreme transforms or extra space beyond
the shared model budget expand into ordinary mesh vertices. The static
vertex limit always counts expanded geometry. It is 6,000,000 unless
`vertexLimit` in `createRenderer` raises it for a scene with many copies of
shared models. One tile and the actors keep the default. Each empty tile uses four
bytes. Set the budget to a positive u32 to add this limit. Zero leaves only
the static vertex and device limits.

`timings: true` in `createRenderer` measures GPU time. `renderer.timings()`
returns milliseconds for `atmosphereLut`, `cloudShadow`, `skyEnvironment`,
`rootMap` (the map of `groundContact`), `shadow` (all shadow maps together), `probes`, `mirror`, `scene`, `light`,
`weatherDepth`, `fogGrid`, `clouds`, `cloudHistory`, `weatherResolve`, `weatherOverlay`,
`volumetrics`, `sunVeil`, `bloom`, `contact`, `focus`, `exposure` and `photo` of a recent frame, or null where the browser has no
timestamp queries. Browsers may round the values, and parts can overlap on
some GPUs, so average many frames and do not expect an exact sum. `rootMap`
takes time only in frames that draw it again.

With the same option `renderer.frameLog()` returns the last 600 frames. Each
record joins the time since the frame before, CPU time, changes of the tiles
and the GPU time of that very frame, so that a long gap can be traced to its cause:

```js
const log = renderer.frameLog();
const at = log.reduce((worst, r, i) => r.interval > log[worst].interval ? i : worst, 0);
console.log(log[at].interval, log[at].tiles, log[at].cpu.upload, log[at - 1]?.cpu.draw, log[at - 1]?.gpu);
```

`interval` ends where `draw` begins. What fills it is `draw` and the GPU time of
the record before, and `upload` and `tiles` of the record itself. GPU work can
fall behind by a few frames, so look at the records before that as well. `gpu` is
null until its result arrives. `gpuSpanMs` is the elapsed time between the first
and last timed pass of this frame, including gaps. It is separate from the
individual pass durations and stays null without a measurement. Work of the host between two frames is not in
the log, and neither are copies into GPU buffers, which run outside the timed passes.

`createFrameTimer` measures CPU time in named phases. It keeps the last 240
frames, or `window`, in buffers of fixed size. A phase gets its buffer at the
first use of its name.

```js
import { createFrameTimer } from '@map3d/engine';

const timer = createFrameTimer({ budgetMs: 8 });
function draw() {
  timer.measure('plan', updateActors);
  timer.measure('draw', () => renderer.draw(frame));
  timer.frame();
  requestAnimationFrame(draw);
}
let stats;
setInterval(() => { stats = timer.stats(stats); }, 1000);
```

`stats` gives `last`, `mean`, `p95` and `max` in milliseconds for every
phase, for `cpu` and for the `interval` between frames. `cpu` is the time in at
least one phase, so nested phases count once and work outside all phases is
missing. `overBudget` and `overBudgetShare` compare `cpu` with `budgetMs`.
A long `interval` with a short `cpu` points to work that has no phase, the GPU
or the browser. Read `stats` less often than every frame, since it sorts the
window. Pass `onUploadEnd: ms => timer.add('upload', ms)` to `createRenderer` to
include tile uploads. With `scheduleUpload`, also add the time it receives.

The shared model buffer is separate and uses up to 8 MiB per scene.
Both buffers can coexist during a scene reload. Textures, actors, queued
driver work and CPU allocations also fall outside the tile budget.
`renderer.tileMemory()` reports
`liveBytes`, `peakBytes` and `budgetRejections` since the renderer opened.
These count requested buffer sizes and explicit byte limit rejections. They
exclude GPU allocation errors and the static vertex limit. The snapshot
stays available after device loss until disposal.

`renderer.uploading` indicates a pending tile edit. `renderer.gpuInfo()`
reports `knownBytes`, `maxTextureDimension2D` in pixels, and `maxBufferSize`
and `maxStorageBufferBindingSize` in bytes. These limits belong to the opened
device. The byte estimate includes the principal render targets, shadows,
weather, tiles, shared and moving geometry, material and ocean resources.
Swap-chain images, pipelines, allocator overhead, temporary photo work and
browser memory fall outside the estimate. A sampled peak can miss short
allocations between draws.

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

A mesh can fade into a second material. `blend` names it and gives each vertex
a weight, from 0 for the material of the mesh to 1 for the second one:

```js
{ id: 'edge', material: 'grass', vertices, indices, blend: { material: 'soil', weights: [0, 1, 1, 0] } }
```

Up close the one that stands higher wins, with the finish, roughness and weather
of each: tufts of grass reach over soil that fills the gaps between them, rock
comes through with its ledges, and asphalt, paving and rock break off sharply.
This works with and without `surfaceDetail`. From afar the two fade evenly. Neither material may be metal,
water, glass, bark, a wire or a light. Two meshes meet without a step where
their weights agree, so give shared corners the same mix. In the kit `layCell`
does so for cells of ground, `cutLayers` for bands along an edge, and
`Shapes.polygon` takes weights of your own. A mesh has one second material, so a
small step stays where three kinds of ground meet in one cell. Blended pixels
cost more than plain ones, so blend narrow bands along edges and leave the rest
of the ground plain. A scene that blends `rock`, or that gets wet or snowy where
only one side of a blend takes that weather, uses slightly slower shaders. They
are built once, when a tile or the weather first needs them.
`bake` keeps the colour of the first material.

#### Creases

A wall gets less light where it meets the ground, an overhang or another wall.
`creases` gives each vertex four distances in metres: down to the ground, up to
an overhang, and to a wall that meets this one on the left and on the right,
seen from outside. 40 or more stands for nothing there. Keep distances to what is
there below 40, also at the far end of a long wall, or its shade ends in a step:

```js
{ id: 'wall', material: 'plaster', indices: [0, 1, 2, 0, 2, 3],
  vertices: [[0, 0, 0], [8, 0, 0], [8, 0, 6], [0, 0, 6]],
  creases: [[0, 5.7, 99, 8], [0, 5.7, 99, 0], [6, -0.3, 99, 0], [6, -0.3, 99, 8]] }
```

The distances change evenly across a triangle, so a wall needs no further
vertices. Light from all sides fades towards each crease, and `plaster`, `brick` and
`concrete` also weather: they bleach unevenly, with dirt above the ground and streaks
below an overhang. Distances may be
negative, such as −1 for a wall that starts a metre below the ground. An edge at
or below the ground is a foot for `groundContact`. The renderer keeps
distances from −2 m, within about 4 cm close to the crease. `creases` does not go together
with `blend`. Glass, water, plants, bark, wires and lights ignore it, and a
window grid reads only the distance to the ground. It costs no vertices and no
extra pass. `@map3d/city` gives creases to walls and trim.

#### Building ageing

Give each mesh of an older building an `ageing` strength from 0 to 1.
Omission and zero keep its existing appearance. The GPU rounds to the
nearest seventh. These marks require `effects.surfaceDetail`. They stay
in world space through dry weather and rain and fade as pixels grow.

- `plaster`, `brick`, `concrete` and their weathered variants use creases
  for runoff below eaves and cornices and damp near the ground, especially
  on north faces (+Y) and in inside corners. Window grids add streaks
  below sill ends between rows. City panels with at least 0.8 m of wall
  below them also shade the first 0.6 m below the lowest sill or balcony
  threshold. This leaves the glass and low entrances in place.
- Upward `tiles` darken slightly. Small grey-green lichen specks fade
  before the moss along joints and lower lips. Growth favours north slopes,
  low courses and valleys. Use one mesh per roof for the height range.
  Valley detection matches shared edges on roofs of up to 512 triangles.
  Give the same strength to the roof and its eaves. Blends and other
  finishes ignore the field.
- Ageing reuses the two filtered wall samples. An aged tile roof takes two
  extra samples nearby. The texture set, vertex size and triangle count stay
  the same. `bake` keeps the original geometry and colours.

The same value on a [city building](#buildings) reaches walls, window
grids, roof and eaves. For a building program, `buildingEntries` and
`buildingRelease` take an optional `ageing(plan)` in their projection options.
For example, the following choice leaves undated buildings clean.

```js
const release = buildingRelease(site, compiled, {
  ageing: plan => (plan.provenance.year?.value ?? Infinity) < 1960 ? 0.6 : 0,
});
```

#### Packed tiles

For large meshes, call `packTile(tile)` in a worker. It needs no GPU or WASM
initialization. Transfer the resulting buffer with
`postMessage({ id: tile.id, packed }, [packed])` and pass the message data to
`addTile` or `replaceTile`. Use one representation per tile. The transfer moves
ownership of the buffer to the recipient. The renderer copies the bytes into
WASM. Positions and indices skip decimal parsing.

Rust callers can decode the same buffer with `unpack_tile(&bytes)?` for a
CPU tile set or `unpack_tile_input(&bytes)?` to retain UVs. Fields appear
in this order, all little-endian.

| Part | Content |
|---|---|
| Tag | The four bytes `M3T1` |
| Header length | `u32`, in bytes |
| Header | UTF-8 JSON `{ id, meshes, instances }`, with `light: { at, columns, rows }` for a tile with [light](#light-between-buildings). Each mesh is `{ id, material, vertices, indices }` with counts in place of arrays. Optional fields are `blend` with the second material ID, `creases: true`, numeric `ageing` and `uv: true` |
| Positions | `f32` x, y, z of every vertex, mesh by mesh |
| Indices | `u32` per index, mesh by mesh, relative to the mesh |
| Weights | `f32` per vertex of every mesh with `blend`, mesh by mesh |
| Creases | Four `f32` per vertex of every mesh with `creases`, mesh by mesh |
| UVs | Two `f32` per vertex of every mesh with `uv: true`, mesh by mesh, U then V |
| Light | `f32` ground of every cell, NaN for null, then the bytes of `walls` and of `sky`, then zeros up to a multiple of four bytes |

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

### Streaming tiles

`createTileStreamer` keeps the tiles around a place loaded. It builds the
nearest ones first, lowers their detail with the distance, removes those out of
range and loads everything again after a device loss.

```js
import { createRenderer, createTileStreamer } from '@map3d/engine';

const streamer = createTileStreamer({
  createRenderer: onDeviceLost => createRenderer(canvas, { tileBudgetBytes: 256 * 2 ** 20, onDeviceLost }),
  scene, tileSize: 256, radius: 1,
  levels: [{ name: 'near', maxDistance: 160 }, { name: 'far', maxDistance: Infinity }],
  buildTile: ({ id, bounds, detail }, signal) => buildTile(id, bounds, detail, signal),
  onTileError: (id, error) => console.warn(id, error),
});
await streamer.open();
streamer.update([x, y]); // whenever the focus moves
streamer.draw(frame);
```

- `selectTiles` replaces the square window of `radius` tiles with a list of
  your own. `hysteresis` keeps a tile near a threshold from changing its detail
  back and forth.
- Pass `atlas` beside `scene` to reuse the same [colour pages](#masked-colour-pages)
  after a device loss. Keep their byte arrays available for the streamer's lifetime.
- `memoryBudgetBytes` and `maxResidentTiles` limit the tiles by the sizes that
  the streamer estimates or `buildTile` returns as `{ tile, bytes }`.
- Over `vertexLimit` or `tileBudgetBytes` of the renderer, the farthest tile that
  has a coarser level changes to it, and `onTileDegraded` tells which one. Its
  finer buffer goes first if both do not fit in `tileBudgetBytes`, so the tile
  can be missing for a moment.
- A tile that does not fit at any level goes to `onTileError`. For
  `tileBudgetBytes` the error is a `RangeError` named `TileBudgetError`, and the
  tile gets another try when other tiles free their buffers.
- A lowered tile stays coarse until you call `invalidate(id)`.

## Quality tiers

A quality tier is one frozen profile with the cost limits for a class of
hardware. The profiles are `low`, `medium`, `high` and `ultra`. Applications
choose a profile directly or opt into [automatic page quality](#automatic-page-quality).
Only the page API accepts the additional value `'auto'`.

```js
import {
  createRenderer, createTileStreamer, getTier, limitFrame, pickTier,
  scaleLens, tierCanvasSize, tierRendererOptions, tierStreamerOptions,
} from '@map3d/engine';

const adapter = await navigator.gpu?.requestAdapter();
const tier = getTier(pickTier({
  webgpu: !!adapter,
  vendor: adapter?.info?.vendor,
  maxTextureDimension2D: adapter?.limits.maxTextureDimension2D,
  mobile: navigator.userAgentData?.mobile,
  tablet: navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) >= 600,
  deviceMemory: navigator.deviceMemory,
  hardwareConcurrency: navigator.hardwareConcurrency,
  devicePixelRatio,
}));

const { width, height, ratio } = tierCanvasSize(tier, canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
Object.assign(canvas, { width, height });
const streamer = createTileStreamer({
  ...tierStreamerOptions(tier), buildTile, scene,
  createRenderer: onDeviceLost => createRenderer(canvas, { ...tierRendererOptions(tier), timings: true, onDeviceLost }),
});
await streamer.open();
streamer.draw(limitFrame(tier, scaleLens(frame, ratio)));
```

A laptop with a touch screen also looks like a tablet in this example. Use
what your application knows about the device.

| | `low` | `medium` | `high` | `ultra` |
|---|---|---|---|---|
| Meant for | Phones, weak or software GPUs | Tablets, integrated GPUs | Apple silicon, desktop GPUs | Fast desktop GPUs, film |
| Frames per second, budget | 30, 28 ms | 60, 14 ms | 60, 14 ms | 60, 14 ms |
| Most pixels | 1280 × 720 | 1920 × 1080 | 2560 × 1440 | 1920 × 1080 |
| `dprCap` × `resolutionScale` | 1.5 × 0.85 | 1.5 × 1 | 2 × 1 | 2 × 1 |
| `samples` | 1 | 1 | 4 | 4 |
| `shadowSize`, most `shadowRange` | 1024, 120 m | 1536, 180 m | 2048, 250 m | 4096, 500 m |
| `nearShadowSize`, most `nearShadowRange` | 512, off | 1024, 30 m | 2048, 40 m | 3072, 60 m |
| `spotShadowSize` | 512 | 512 | 1024 | 2048 |
| Most `weatherShelter` | None | 60 m | 100 m | 200 m |
| `softShadows`, `reflections`, `bloom`, `bokeh`, `autoExposure`, `surfaceDetail`, `wireAa` | No | Yes | Yes | Yes |
| `indirectLight`, `mirror`, `wetMirror`, `depthOfField`, `volumetrics`, `sunVeil` | No | No | Yes | Yes |
| `giProbes` | No | No | No | Yes |
| Most `groundCover` | None | 0.7 | 1 | 1 |
| `maxLights` | 32 | 128 | 512 | 2048 |
| Highest requested `cityLights.quality` | low | medium | high | high |
| Tiles, `radius` | 3 × 3, 1 | 3 × 3, 1 | 5 × 5, 2 | 7 × 7, 3 |
| `near` and `middle` up to | 48, 160 m | 96, 320 m | 160, 480 m | 320, 800 m |
| `memoryBudgetBytes` | 96 MiB | 192 MiB | 384 MiB | 768 MiB |
| `vertexLimit` | 3 million | 6 million | 12 million | 24 million |

These are starting values, not measurements of your scene. Measure it on the
hardware that you support and change single fields:

```js
const tier = resolveTier('medium', {
  effects: { bokeh: false },
  streaming: { levels: [{ name: 'near', maxDistance: 160 }, { name: 'far', maxDistance: Infinity }] },
  frameBudget: { targetFps: 30 },
});
```

`resolveTier` rejects unknown fields and values out of range. It returns a new
profile and leaves the original as it is. `levels` replaces the whole list, and
`budgetMs` follows `targetFps` unless you give both. Every function that takes
a tier accepts a name or a profile from `getTier`, `listTiers` or
`resolveTier`.

- `pickTier` ignores missing values. An unknown desktop GPU gets `medium`. Set
  `integrated: false` for a separate GPU, since a vendor name does not always
  tell. `ultra` also needs 12 threads, 8 GB of memory and textures of 16,384
  pixels. Without WebGPU the answer is `low`, but `createRenderer` still needs
  WebGPU, so that case is for a fallback of your own.
- `limitFrame` returns a copy of the frame without what the tier does not
  allow. It lowers `shadowRange`, `nearShadowRange` and `weatherShelter`,
  removes effects, sets `camera.blur` to zero without `bokeh` and keeps the
  `maxLights` dynamic lights closest to the camera target. Low also caps the
  implicit shadow radius. Medium and higher retain the renderer fallback for
  omitted radii. The table gives their caps for explicit values.
  Lights of tiles and actors stay. Without `depthOfField` a frame falls back to
  its `camera.blur`.
- `volumetrics` of a tier covers `volumetrics` and `cloudDepth` of a frame and
  `environment.clouds`. Without it, `limitFrame` turns those clouds into flat
  ones with the same `cover`, so storm and lightning are missing.
  V2 keeps all layers and selects fast on low and medium, volume on high
  and ultra unless fast was explicitly requested. V2 caps `precipitation`
  at 1 on tiers without volumetrics and 2 elsewhere. V1 keeps its density.
- Missing `effects` works like `{}`. The limiter supplies V1 and empty signals
  if needed, turns off default wire smoothing on low, and caps the default
  blade reach at zero on low and 0.7 on medium.
- Kit's `stageFrame({ now, ... })` supplies film choices including a mirror at
  0 m and precipitation 8. Its explicit effects merge last. With V2 omit
  legacy `clouds`, `cloudDepth`, `fogGlow` and `volumetrics`, even at zero.
- `tierCanvasSize` preserves aspect ratio and returns zeroes when either side
  is zero. On `ultra` both sides are capped at 1920 by 1080, even with a larger
  `maxPixels`. Use `scaleLens(frame, ratio)` for a lens specified in CSS pixels.
  This scales `camera.blur` and `depthOfField.radius` up to their engine limits,
  including the default radius of 8. Metric focus distances stay unchanged.
  For direct drawing-buffer sizes `tierRendererOptions('ultra')` also supplies
  `clamp1080p: true`. The renderer caps oversized buffers before opening and
  on draw after resize, scaling the pixel lens by any additional reduction.
- `levels` uses the detail names of `@map3d/city`. `buildTile` receives them in
  `detail`, so it has to know `middle`, or you give your own list.
- `memoryBudgetBytes` counts tile sizes as the streamer estimates them. The GPU
  holds at most 28 bytes for each vertex of `vertexLimit`, and old and new
  tiles together during a replacement. Return `{ tile, bytes }` from
  `buildTile` to count real sizes.
- `nearShadowSize` and `spotShadowSize` only take effect in frames with
  `nearShadowRange` or a light with `castShadow`. A tier does not remove
  `castShadow`, so leave it out yourself where that pass costs too much.

### Changing the tier

`recommendTierShift` reads measured times and gives advice. It has no state,
timer or side effect.

```js
const advice = recommendTierShift(tier, {
  samples: 240,
  cpu: { mean: 5.1, p95: 7.9 },
  interval: { mean: 21.4 },
  gpu: renderer.timings(),
}, { sinceChangeMs: performance.now() - changedAt, maxTier: 'high' });
if (advice.action !== 'hold') askOrApply(advice.targetTier, advice.reason);
```

- `downgrade` needs late frames: a mean `interval` 10% over the time of a frame
  at `targetFps`. Without an `interval` it compares CPU and GPU time with
  `budgetMs`. When both times are within the budget, a low frame rate comes from
  elsewhere, such as a hidden page or a frame limit, and the advice is `hold`.
- `upgrade` needs CPU and GPU times of at most 30% of the budget, because the
  next tier can cost three times as much. Browsers without timestamp queries
  give no GPU time, and there it never advises an upgrade.
- Between these limits the advice is `hold`. After a change it waits 5 seconds
  before a downgrade and 30 seconds before an upgrade. Pass `sinceChangeMs`,
  and start new measurements after every change.
- It moves one tier at a time. Lower `maxTier` after a downgrade to keep a
  scene from returning to a tier that was too slow.
- Average `renderer.timings()` over many frames, as it describes only one.
- The advice names a tier. Apply your own `resolveTier` overrides to it again.

The canvas size, `limitFrame`, `renderer.setSamples` and the `levels` of
`streamer.update` can change on a live renderer. Shadow maps, indirect light,
`vertexLimit` and the other streaming limits need a new renderer and streamer,
so change them behind a loading screen or at the next start.

## Kit

`@map3d/kit` is a separate optional package that builds packs and tiles. It
is plain JavaScript without a GPU, and everything it returns is ordinary pack
or tile data. The engine never needs it.

| Layer | Holds |
|---|---|
| `@map3d/engine` | Geometry, materials, light, air, water, GPU resources and the rules that packs can use |
| `@map3d/kit` | Generators for plants, ground, shores, houses and vehicles, planting and lookups on the ground, movement along lines, strobes, camera math, places for labels and the path of the sun |
| `@map3d/city` | Buildings, roofs, streets, paths, bridges and rails from plain data about a city |
| `@map3d/osm` | OpenStreetMap elements and height grids as plain data for `@map3d/city` |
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

- Plants: `broadleafTree`, `coniferTree`, `shrub`, `grove`, `clump`, `turf`,
  `meadow`, `tallGrass`, `weeds`, `fern`, `bramble`, `leaning`,
  `lighter`, `withDistance` and the card styles `deciduous`, `evergreen`, `reeds`.
- Planting: `scatter` fills an area and `alley` follows a line. See
  [Planting](#planting).
- Places: `Obstacles` tells what is taken, `SpatialIndex` finds items by their
  boxes, and `bounds`, `toLine`, `insideArea`, `orientedBox` and `boxRing`
  measure lines and rings.
- Data: `toBase64` and `fromBase64` store typed arrays in JSON, in browsers
  and in Node.
- Ground: `field` reads a grid, `levelled` joins cells of different sizes
  without gaps, `shoreField` gives the distance to the water and `Tiles`
  splits a map.
- Buildings: `house` for a gabled house.
- Vehicles: `car`, `van`, `bus`, `tram`, `tramSections`, `locomotive`,
  `wagon`, `boat` and `lightbar`.
- Props: `bird`, `mast`, `tower` and `hut`.
- Movement: `polyline`, `fleet`, `convoy`, `attach`, `aim`, `sway` and `flock`.
- Strobes: `STROBES`, `strobe`, `strobeLights`, `strobeSignals`, `sweep` and
  `sweepLights`.
- Sun: `declination` and `sunAt` for a latitude, day and hour.
- Shapes: `Shapes`, `part`, `frame`, `cut`, `inside`, `toSegment`, `random`,
  `noise`, `clamp`, `wrap`, `mix` and `step`.
- Packs: `finish` lists one finish for several materials, `model` joins parts
  and drops empty ones, and `moved`, `axle` and `barrel` place parts.
- Camera: lenses, projection, orbit and chase, described below.
- Labels: `viewProjection`, `projectPoint`, `projectPath`, `labelSegments`,
  `labelSegment`, `readableAngle`, `labelsOverlap` and `layoutLabels`, described below.

The same seed and input always give the same result.

### Planting

```js
import { Obstacles, Tiles, alley, scatter } from '@map3d/kit';

const taken = new Obstacles().line(road, 7).area([lakeShore, island]).area([house]);
const free = ([x, y], room) => taken.free(x, y, room);
const trees = [
  { model: 'maple', weight: 3, scale: [0.8, 1.2], room: 2 },
  { model: 'spruce', scale: [0.9, 1.4], broad: 0.9, room: 1.5 },
];

const rows = alley({ line: road, width: 7, offset: 2, spacing: 11, kinds: trees, free, height, seed: 1 });
for (const { at } of rows) taken.circle(at, 3);
const wood = scatter({ area: [outline, clearing], spacing: 6, apart: 3, kinds: trees, free, height, steep: 0.6, seed: 2 });

const tiles = new Tiles(170);
for (const { model, at, yaw, scale, variation } of [...rows, ...wood]) tiles.plant(model, at, yaw, scale, variation);
```

- The application names the models and their weights. `kinds` and `density` can
  be functions of the place, for example for reeds near a `shoreField`.
- `scatter` takes a `box` to plant one tile. Tiles side by side join without
  doubled or missing plants, also with `apart`, if all calls have the same
  options and `free` gives the same answers. Do not add the plants of one tile
  to the obstacles of the next.
- `alley` leaves out plants that would stand closer to the line than its edge
  and `offset`, as on the inner side of a sharp bend. `spread` widens a row to
  a band, for example of reeds along a stream.

### Vehicles and movement

Models take the names of materials in the pack and sizes in metres. Vehicles
head along +Y and stand on `z = 0`, and boats float with their waterline
there. The actor tint colours only the `body`, so one model serves a street of
different cars. A lamp appears when its material is given, and an emitter of
that material with the trigger of the same purpose lights it.

```js
import { attach, car, convoy, fleet, lightbar, polyline, strobeLights, strobeSignals, tramSections } from '@map3d/kit';

pack.models.sedan = car({ style: 'sedan', body: 'paint', glass: 'glass', tyre: 'rubber', headlight: 'headlight', taillight: 'taillight' });
pack.models.bar = lightbar({ base: 'rubber', left: 'lensLeft', right: 'lensRight' });
tramSections(3, { body: 'paint', glass: 'glass', frame: 'steel', length: 9, wire: 5.5 })
  .forEach((section, i) => { pack.models['tram' + i] = section; });

const street = polyline([[0, 0], [120, 0, 3], [120, 80, 3]]);
const [lead, ...others] = fleet(street, time, { count: 4, speed: 12, base: 2.7 });
const tram = convoy(street, time * 8, [9, 9, 9], { mode: 'pingpong' });
```

A place on a line has `at`, `yaw`, `pitch`, a `tangent` and `reversed`. Use
`[pitch, 0]` as the tilt of its actor. The modes are `clamp`, `loop` and
`pingpong`. At an interior vertex, `polyline(points, { incoming: true })`
uses the direction of the preceding segment. The default uses the next one.
`base` is the distance between the axles that stand on the line,
which leads a long vehicle smoothly through corners. `convoy` keeps the
sections of a train together and never turns it round at the end of a line. To
run a symmetric train with its cab in front on the way back, assign the models
to the places in reverse order and add π to their yaw when `reversed` is true.
Negate the pitch as well.

### Strobes

A pattern lists the flashes of its channels in seconds. `double` and `triple`
alternate between two sides, `warning` and `crossing` light two lamps in turn,
and `work` and `beacon` have one. The level depends only on the time.

```js
const lamps = [
  { at: [-0.4, 0, 1.6], radiance: [0.2, 0.6, 8], reach: 14, channel: 0 },
  { at: [0.4, 0, 1.6], radiance: [8, 0.3, 0.2], reach: 14, channel: 1 },
];
dynamics.lights = strobeLights('double', time, lamps, { pose: lead });
dynamics.signals.bar = strobeSignals('double', time);
actors.push({ id: 'bar', model: 'bar', at: attach(lead, [0, 0, 1.44]), yaw: lead.yaw, scale: [1, 1, 1], tint: [1, 1, 1] });
```

`strobeLights` lights the surroundings. The lenses glow through the signals of
the separate `bar` actor. Give the left lens an emitter with the `brake`
trigger and the right one an emitter with `reverse`. These two work by day and
by night, and the vehicle below keeps its own signals. `sweepLights` returns
the turning beams of a lighthouse.

### Camera

```js
import { attachOrbit, cameraFrom, clearTerrain, focalToFov, orbitPose, screenToGround } from '@map3d/kit';

let orbit = { target: [0, 0, 0], yaw: -1.2, pitch: 0.6, distance: 80 };
const detach = attachOrbit(canvas, {
  read: () => orbit, write: next => { orbit = next; }, limits: { maxDistance: 900 },
});
const pose = clearTerrain(orbitPose(orbit), height, { clearance: 2 });
const camera = cameraFrom(pose, { fovY: focalToFov(35) });
const viewport = { width: canvas.clientWidth, height: canvas.clientHeight };
const place = screenToGround(camera, viewport, [event.offsetX, event.offsetY]);
```

- Lens: `focalToFov`, `fovToFocal`, `horizontalFov`, `verticalFov`, `zoomFov`,
  `framingDistance` and `zoomRange`, which changes distance, pitch and lens together.
- Projection: `screenRay`, `rayPlane`, `screenToGround` and `worldToScreen` agree
  with the image of the engine. Pixels count from the top left corner.
- Orbit: `orbitPose`, `orbitFrom`, `limitOrbit` and `panOrbit`. Drag to turn, use
  the wheel or two fingers to zoom, and the right button, Shift or two fingers to
  move. `attachOrbit` sets `touch-action: none` on the element until `detach()`.
- Chase: `chasePose` gives the place behind a subject. `chaseStep` adds damping
  that does not depend on the frame rate while the subject moves evenly.
- Ground: `clearTerrain` keeps the eye above a height function. It does not
  look for hills between the eye and the target.
- Motion: `damp`, `dampAngle`, `smoothDamp`, `ease`, `mixPoint`, `mixAngle` and
  `wrapAngle`.

### Looking around from a fixed eye

`attachLook` turns clockwise from north and pitches upward, in radians.
Drag to turn and use the wheel or pinch to change the vertical field of view.
Heading wraps unless you set limits. Limits may also be a function of the
current viewpoint.

```js
import { attachLook } from '@map3d/kit';

let view = { heading: 0, pitch: 0, fovY: 0.75 };
const detach = attachLook(canvas, {
  read: () => view,
  write(next) { view = next; page.request(); },
  limits: { minPitch: -0.5, maxPitch: 0.3, minFovY: 0.2, maxFovY: 1.4 },
});
```

Both controllers return a function that removes their listeners.
For a fixed ground movement per pixel, set `attachOrbit`'s `panSpeed` to
a fraction of the orbit distance. Both accept `wheelDelta` for custom wheel units.

### Labels

Labels are numbers only. The application measures and draws the text:

```js
import { labelSegments, layoutLabels, projectPath, projectPoint, viewProjection } from '@map3d/kit';

const screen = { width: canvas.clientWidth, height: canvas.clientHeight };
const matrix = viewProjection(frame.camera, screen.width / screen.height);
const labels = [];
const middle = projectPoint(matrix, [120, 80, 30], screen);
if (middle) labels.push({ id: 'old-town', width: 90, height: 18, priority: 2, places: [middle] });
const places = labelSegments(projectPath(matrix, street, screen), { width: 110, height: 14 });
labels.push({ id: 'mill-street', width: 110, height: 14, priority: 1, places });
const placed = layoutLabels(labels, { viewport: screen, previous: placedBefore.map(l => l.id) });
```

Each placed label has the centre `x` and `y` in pixels and a clockwise `angle`
in radians. Buildings do not hide labels. Text stays straight, so a street that
bends too much for its name gets no label there.

## City

`@map3d/city` is a separate optional package that turns plain data about a
city into ordinary meshes: buildings with their roofs, and streets on the
ground with sidewalks, paths, crossings and road markings. It is plain
JavaScript without a GPU, and neither the engine nor the kit needs it.

### Buildings

```js
import { Buildings } from '@map3d/city';

const city = {
  buildings: [
    { key: 'mill', outer: [[0, 0], [12, 0], [12, 9], [0, 9]], levels: 3, kind: 'apartments', roof: { shape: 'gabled' } },
    { key: 'shed', outer: [[12, 0], [16, 0], [16, 5], [12, 5]], wallHeight: 2.6, windows: false },
  ],
  streets: [{ line: [[-20, -8], [30, -8]] }],
};
const { architecture } = await readPack(source);
const buildings = new Buildings(city, architecture);
await renderer.addTile({ id: 'quarter', meshes: buildings.meshes('quarter'), instances: [] });
```

- Places are metres, X east and Y north. `base` is the height of the ground
  floor and `foot` the height where the walls start; both are numbers that the
  application takes from its own ground.
- A building has `levels`, a `height` to the top of the roof or a `wallHeight`
  to the eaves. A building of several parts has one entry for each part, all
  with the same `key`.
- `neighbours` are buildings that something else draws. Like the buildings
  themselves they hide covered windows. `streets` show where entrances face.
- The [architecture profile](#architecture-profiles) of a pack gives the
  materials and dimensions. Four names have a meaning of their own:
  `facades.arch`, `facades.occupiedArch`, `roofMaterials.chimney` and `block`
  in `balconyKinds`.
- A building of the kind `generic` with an assumed roof is drawn as a large
  block from `inferredRoof.flatFromLevel` storeys. An older town house, with
  arched windows and ledges, has an assumed roof, the kind `generic`, `house`
  or `apartments` and three to five storeys, or the range `townHouseLevels` of
  the profile. `[0, 0]` leaves such houses out.
- A large block with more storeys than `wideWindowsAbove`, 10 by default, has
  wide windows and no block balconies.
- Optional details of a building: `openGround`, `cornice`, `eaves`,
  `balconies`, `shopfront`, `entrance` and `roofDetails`. Give `true` for the
  usual form or an object with sizes. `minHeight` lifts a part above the ground,
  `blindWalls` leaves out openings against neighbours, and `canopy` draws the
  outline as an open platform with a roof on columns.
- `meshes` takes `only` for one building, `detail` for the distance and
  `limit` for the most indices, past which it throws `GeometryLimitError`.
- `detail: 'near'`, the default, draws everything. `'middle'` draws walls,
  roofs, windows and chimneys, without trim, balconies and doors. `'far'`
  draws walls and roofs. `facades: true` and `false` mean `'near'` and
  `'far'`; give one of the two options.
- With `windowGrid` in the profile, equal windows side by side and above each
  other become one panel of at most 16 by 16, in a mesh `window-grid` with the
  material `<grid>/<wall material>`. The engine draws the windows and the wall
  between them. `archedWindowGrid` does the same for arched storeys, which
  otherwise stay single windows. Doors stay single, in front of the panel.
  Trim moves out so that the panels do not hide it. On low storeys the top
  band then covers up to 0.1 m of the highest windows.
- The engine chooses the lit windows of a panel by the `fraction` of the
  pack's grid. The `seed` of `Buildings` does not change them. They differ
  from the lit single windows and can change when the scene origin moves or a
  neighbour newly hides the first windows of a panel. A door keeps the light
  that the package chose, so it can differ from the window in its place at
  `'middle'`.
- Walls, trim and window panels carry [creases](#creases) for the ground, a
  cornice or eaves above and inner corners of the outline, so they
  darken there. On a slope the ground lies between `base` and `foot`.
  Set [`ageing`](#building-ageing) on individual buildings for persistent stains and growth.
- Chimneys stand on buildings of two or more storeys with an assumed roof, if
  `roofMaterials.chimney` is there. A total `height` leaves them out.
- A wall has at most 12 rows of windows, or `maxWindowRows` of the profile.
  Higher buildings get taller storeys.
- Bad data and unknown fields fail with the key of the building. A `facade` or
  `roof.material` that the style does not name is no error: the building gets
  the finish that it would have without it.

The same data, style and seed give the same meshes within one JavaScript
engine. The types in `index.d.ts` describe every field.

#### Resolved layouts

For [building programs](#building-programs), pass
`buildingEntries(site, compiled, { originCm, ground, ageing })` as `buildings`.
When every entry has a `layout` the style can be `undefined`. A resolved
layout supplies the actual materials, storey heights, face bands and
attachment anchors. It uses stable panel seeds. The rules above for
inferring a facade from storey count and an assumed roof apply to entries
without layouts.

`buildings.geometry(name, { detail, limit, poseLimit })` returns
`{ meshes, instances, corners }`. Supply both arrays to a tile. A nonzero
pose allowance lets compatible batches share roof equipment. The default
expands it into meshes, as does `meshes()`. The logical corner charge includes
both representations. The stream can choose reductions separately per
parent. `overview: true` selects a skyline. An `overviewTolerance` from
0 to 6 metres lets it simplify small outline returns.

### Streets

```js
import { Streets, flatGround } from '@map3d/city';

const city = {
  streets: [
    { key: 'main', line: [[-40, 0], [0, 0], [40, 0]], width: 7, walks: { left: 2, right: 2 }, lanes: { forward: 1, backward: 1 } },
    { key: 'side', line: [[0, 0], [0, 40]], width: 5, walks: { left: 1.5 } },
  ],
  paths: [{ key: 'park', line: [[-30, 5.6], [-30, 40]], width: 2 }],
  crossings: [{ at: [15, 0] }],
};
const { streets: style } = await readPack(source);
const streets = new Streets(city, style);
const ground = flatGround([-50, -50], [50, 50]);
await renderer.addTile({ id: 'quarter', meshes: streets.meshes('quarter', { ground }), instances: [] });
```

- `Streets` requires `key`, `line` and `width` for every street and path.
  Street width runs from kerb to kerb. Left and right are physical sides
  seen along the line. Traffic keeps right by default. Set
  `city.drivingSide = 'left'` for left-hand traffic. This moves the opposing
  lane groups, divider and approaches, including stop and yield rows.
  List turn arrows left to right as seen by each driver. Explicit paint
  offsets, parking and bike sides stay as supplied. Kit's `bus`, `tram` and
  `tramSections` accept the same `drivingSide` option for doors. An explicit
  platform `side` (1 right, −1 left) takes precedence.
- Streets join where their lines share a place, rounded to a centimetre, or a
  name in `nodes`. Lines that cross elsewhere are no junction, but their
  surfaces do not overlap either.
- `ground` is a sheet of cells with a height at every corner, row by row from
  the north-west. `flatGround` makes a level one. Surfaces follow its folds:
  streets 0.12 m above it, sidewalks also `kerbHeight` higher, paths 0.02 m.
  The package does not draw the ground itself.
- The meshes end at the border of the ground. For tiles that meet, give each
  one the streets around it as well and say in `margin` for how many metres
  they are complete. `meshes` throws a `RangeError` with the metres that it
  needs if a junction or a marking could reach further than that. With the
  usual dimensions 60 m are enough for streets up to 30 m wide. The check only
  sees the streets that it is given, so choose the margin for the widest one.
- `lanes` paint lane lines and `turns` arrows. `bikes` are cycle lanes inside
  the width. They keep clear of junctions and crossings by
  `junctionClearance`. Lane lines also stop at every place where the line of a
  street bends, so a curve of many short pieces shows little of them.
- A crossing with `at` belongs to the street through that place. With `line`
  it lies on every street whose centre line the way cuts. `cycle` paints one
  coloured surface instead of stripes. A path of the kind `cycleway` gets the
  same by itself on the streets that it crosses.
- A crossing is left out, without an error, where it has no room: at a junction,
  too close to another crossing, past the end of a street, on an unpaved one,
  or at a bend so sharp that the stripes would leave their place. With stripes
  0.5 m wide and 4 m long that is a bend of about 14 degrees. Exactly at a
  gentler bend the crossing follows it, but one that only reaches over a bend
  is left out as well. Put it on the bend or on a straight piece.
- Cycle lanes, cycle paths and cycle crossings need a `cycleway` in the
  [street profile](#street-profiles). Without it they are not painted.
- `detail: 'middle'` and `'far'` draw a kerb as one wall instead of two.
- Draw tunnel approaches on a separate level.
- The style's `sidewalkWidth` is for the application. `walks` has no default.
- One `Streets` can hold a whole city for many tiles. Each tile takes time for
  all of it, so with thousands of streets give each tile only those near it.
  Leave out places of a line that are closer than a metre or so: hundreds of
  short pieces in one curve take seconds.
- Bad data fails with the key of the street. `limit` works as for buildings.

#### Street wear

Call `streetWear` once per tile after choosing street materials. Pass the
complete ground-level street meshes, including markings and kerbs. For
`ground`, pass only the adjacent grass and soil meshes from `Land`.
Both sides must be valid [blend materials](#editing-tiles). Keep bridges
and tunnel approaches separate.

```js
import { streetWear, streetDecals } from '@map3d/city';

const roads = streets.meshes(id, { ground });
const worn = streetWear(roads, {
  tier, seed, asphalt: style.road, paving: [style.sidewalk],
  ground: landMeshes.filter(m => ['grass', 'soil'].includes(m.material)),
});
const tile = { id, meshes: [...landMeshes, ...worn.meshes], instances: [] };
// Once the tile is resident, add nearby marks to each fresh frame.
const marks = streetDecals(worn.decals, frame);
frame.dynamics.decals = [...(frame.dynamics.decals ?? []), ...marks];
```

- Without the call, `Streets.meshes` is unchanged. Low returns the input
  and no marks. Medium (default), high and ultra use the same bounds.
  Changing the frame tier alone cannot undo geometry or remove application decals.
- Only the `asphalt`, `sidewalk` and `path` ID suffixes with selected material
  IDs are eligible. The generator samples outside the edge and cuts narrow
  bands in the original triangle planes. Their weights taper to zero at
  corners. Up to 768 bands add 12 indices each, stopping at `limit`
  (default 6,000,000 total street indices). The original street coverage stays intact.
- The seed (default 0) picks older stretches of the nominated asphalt.
  Each tile keeps at most one repair per 18 m square. Larger clear areas
  get priority for the 128 [decals](#decals-and-particles) per tile.
  Keep the lists with their committed tiles, dropping them on replacement or
  removal. `streetDecals` fades thin marks sooner than broad ones, accounts
  for snow and ice, and gives nearer marks priority for the frame's remaining
  decal slots. Decals use the main view only.

### Ramps and bridges

The application decides which street runs above which and how high. It gives
that as a function, and the package draws the structure. The
[`bridges` profile](#street-profiles) of a pack holds the materials and
dimensions. `ground` must reach as far as the ramps.

```js
const { streets: style, bridges } = await readPack(pack);
const ground = flatGround([-100, -100], [100, 100]);
const rise = y => 6 * Math.max(0, Math.min(1, (90 - Math.abs(y)) / 70));
const height = (x, y, ground) => (Math.abs(x) < 9 ? ground + rise(y) : ground);
const folds = [[[0, -20], [1, -20]], [[0, 20], [1, 20]]];

const ramps = new Streets({ streets: [
  { key: 'south', line: [[0, -90], [0, -20]], nodes: [null, 'south end'], width: 8 },
  { key: 'north', line: [[0, 20], [0, 90]], nodes: ['north end', null], width: 8 },
  { key: 'main', line: [[-90, 0], [90, 0]], width: 8, onGround: true },
] }, style);
const over = new Streets({ streets: [
  { key: 'over', line: [[0, -20], [0, 20]], nodes: ['south end', 'north end'], width: 8 },
] }, style);

const joints = ['south end', 'north end'];
const meshes = [
  ...ramps.meshes('quarter', { ground, joints, raised: { height, folds, style: bridges } }),
  ...over.bridge('quarter/over', { ground, joints, height, folds, style: bridges, piers: { free: ([x, y]) => Math.abs(y) > 7 } }),
];
```

- The height must be straight between the folds and the cells of the ground,
  because the surfaces are flat there. `folds` are the lines along which it
  bends. Without them a slope starts at the next cell. Give a curve as short
  straight parts with folds between them.
- `raised` lifts the streets of `meshes` wherever its `height` is above the
  ground. Walls close their sides down to the ground. Edges more than 0.8 m
  above it get a parapet. A street with `onGround: true` stays on the ground.
- `bridge` draws everything in its `Streets` as one slab with parapets and
  piers. Bridges on several levels are several `Streets`.
- Every outer edge has a parapet but the ends of the streets. `parapet` leaves
  it out at places that you choose.
- `joints` name the places where a ramp goes on as a bridge. Without them each
  part has a kerb across its end. A path is 0.22 m higher on the bridge than
  on the ramp with a kerb of 0.12 m.
- Piers stand every `pierSpacing` metres, 2 or more, counted along the
  east-west or the north-south axis. One that has no room moves by up to 0.3
  of the spacing or is left out. Nothing narrower than about 1.3 m gets piers.
  The package does not know what is below the bridge, so say in `piers.free`
  where a pier can stand.

### Rails

`Tracks` draws tram and railway lines from the [`rail` profile](#street-profiles)
of a pack: the bed, both rails, the contact wire and the masts that hold it.

```js
const { rail } = await readPack(pack);
const line = { tracks: [
  { key: 'east', line: [[-90, 12], [0, 12], [90, 30]], wire: true },
  { key: 'west', line: [[-90, 16], [0, 16], [90, 34]], wire: true },
] };
const rails = new Tracks(line, rail);
const bridgesAbove = new Streets({ streets: [{ key: 'over', line: [[0, -20], [0, 60]], width: 8 }] }, style).outline({ ground });

const meshes = rails.meshes('quarter/rail', { ground, bridgesAbove });
const instances = rails.masts('quarter/rail', { ground, bridgesAbove, free: ([x, y]) => Math.abs(x) > 6 });
```

- A track is one pair of rails. Rails of one `Tracks` that cross or split are
  joined, so give all tracks on one level together.
- `raised` and `bridge` lift tracks as they do streets. A track on the bridge
  of a street takes the `height` and `folds` of that bridge and its `outline`
  in `on`. The same area in `off` keeps it out of the other meshes.
- Tracks and streets are not cut to one another. In a street the rails stand
  `railHeight` above the surface and the street covers the bed.
- No wire is drawn under `bridgesAbove`. Give the same `off` and `bridgesAbove`
  to `masts`, so that each mast has a wire, and use `free` to keep masts out of
  streets and from under bridges.
- Tiles meet if each gets all tracks within twice `mastOffset` of its ground, with
  whole pieces of their lines.

### Heights for vehicles

`buildDeckSurface` indexes the surfaces of streets and tracks, so that vehicles
can stand on ramps and bridges and drive below them. It takes the meshes that
`Streets` and `Tracks` returned, one layer for each call. With the ramps,
the bridge and the rails from above:

```js
import { DeckSurface, buildDeckSurface } from '@map3d/city';

// In a worker, beside the meshes.
const deck = buildDeckSurface(
  [{ meshes: rampMeshes }, { meshes: bridgeMeshes, level: 1 }],
  [{ meshes: railMeshes }],
  { railHeight: rail.railHeight },
);
const packed = deck.pack();
postMessage({ meshes, packed }, packed.transfer);

// On the page.
const surface = DeckSurface.fromTransfer(packed);
const probe = {}; // one for each vehicle
const { height, pitch, roll } = surface.wheelTilt(x, y, yaw, 2.7, 1.6, lastHeight, terrainHeight, probe);
actor.at = [x, y, height];
dynamics.tilts = { [actor.id]: [pitch, roll] };
```

- Places are X east and Y north and heights are Z, as in the meshes.
- `contactHeight(x, y, refZ, groundHeight, probe?)` gives the height at one
  place. Where surfaces lie above one another, the one nearest to `refZ`, the
  last height of the vehicle, counts. Away from them it is `groundHeight`, a
  number or a function of the place.
- A `probe` keeps a vehicle on its level until another one is nearer by more
  than `hysteresis` metres. It also tells the level and the normal. Use a new
  one when a vehicle jumps to another place.
- Trams and trains use a probe with `on: 'track'`. They stand on the rails,
  `railHeight` above the street.
- `pack` makes no copy. After a transfer only the receiver can use the surface.
- A surface knows only its own meshes. At the border of a tile, give a
  `groundHeight` function that asks the surface of the neighbour.

### Surroundings to the horizon

`Horizon` fills the space between the detailed tiles and the horizon with one
sheet of ground, hills, simple buildings and tree crowns. The cells grow with
the distance.

```js
import { Horizon } from '@map3d/city';

const horizon = new Horizon(
  { inner: [[-300, 200], [300, -200]], step: 20, outer: 4000, height: terrainHeight },
  { terrain: 'grass', cover: { urban: 'paving', forest: 'moss' }, walls: ['plaster'], roofs: ['tile'], canopy: 'leaves' },
  { seed: 7 },
);
for (const tile of horizon.tiles('horizon')) await renderer.addTile(tile);
```

- `inner` is a radius or the north-western and south-eastern corner of the
  detailed tiles. `edge` takes their border with heights. Give one of the two.
  By default a segment longer than two cells or spanning more than 11.25°
  gets intermediate points. `exactEdge: true` keeps each segment whole.
  A sparse edge then gives fewer rays and a more angular outer border.
- `height` is the ground outside. Without it the ground is level with `hills`
  on top. `blend` fades out a difference between `edge` and `height`.
- To keep peaks that lie between samples, pass up to 65,536 `crests` as
  `[x, y, z]` points in metres. Each raises the nearest corner of its cell
  outside the inner edge. The highest value wins. A peak can move within
  the cell. Points outside the sheet and on the inner edge have no effect.
  This adds zero triangles and leaves the shared border intact.
- `cover` names the kind of land at a place. `urban` gets buildings and
  `forest` gets trees. By default the seed makes a town, woods and open land.
- Without `walls` there are no buildings, and without `canopy` no trees.
  A `canopy` material adds at most one crown of 18 triangles per forest
  cell, regardless of the number of trees in the detailed tiles.
- `tiles` returns one tile for each of the 8 `sectors`, so that the renderer
  skips those out of view. `limit` works as for buildings.
- `horizon.height(x, y)` is the height of the drawn ground, or null outside.

#### Nested height fields

`joinFields` takes grids in the same format as `field`, finest first.
Each grid has at least two rows and columns. Samples start at `-half` and
run along X first. Each next grid strictly encloses the last one and has
a larger `cell`. Spacings need no common multiple.

```js
import { joinFields, Shapes } from '@map3d/kit';
import { Horizon } from '@map3d/city';

const ground = joinFields([fine, coarse]);
const patch = new Shapes();
ground.triangles(points => patch.polygon('grass', points));
await renderer.addTile({ id: 'ground', meshes: patch.meshes('ground'), instances: [] });
const ring = new Horizon(
  { edge: ground.edge, exactEdge: true, skirt: 0, outer: 4000, height: terrainHeight, crests: peaks },
  { terrain: 'grass', canopy: 'leaves' },
);
for (const tile of ring.tiles('far')) await renderer.addTile(tile);
```

The fine grid keeps every border point. A strip joins it to the first
coarse grid lines strictly outside it, using one triangle per segment on
each side. Covered coarse samples can be missing. Each ordinary cell uses
two triangles. The callback also receives the grid index, starting at zero.
Keep samples and points unchanged. `ground.height(x, y)` interpolates the
same triangles and clamps to the outer rectangle. `ground.edge` runs
counterclockwise without a repeated endpoint.

#### Detail and viewing distance

Set model switches with `distant.from` and streaming detail with
`levels[].maxDistance` and `hysteresis`. The streamer's `tileSize` and
`radius`, or `selectTiles`, choose coverage. Set the horizon's `outer`
radius independently. For a fixed border, include the horizon tiles with
distinct IDs in the scene loaded before streaming. If the border moves,
replace the ring along with the adjoining tiles. All share the renderer's
vertex and byte limits and the camera's clipping planes. Allow enough
`camera.far` for the far side of the ring as the eye moves.

`city/polygons.js` contains polygon-clipping, splaytree and robust-predicates,
and `city/earcut.js` contains Earcut. Their licences are in these files.

## OpenStreetMap

`@map3d/osm` is a separate optional package that turns OpenStreetMap elements
and height grids into the data that `@map3d/city` reads. The in-memory
adapters and the optional browser stream have no package dependencies.
The [OSM live example](../examples/osm-live/) streams Overpass tiles into a 3D map.

```js
import { Buildings, Streets } from '@map3d/city';
import { createHeights, createProjection, groundFromHeights, osmToCity, parseAsciiGrid } from '@map3d/osm';

const projection = createProjection({ lat: 52.4158, lon: 16.906, system: 'epsg2180' });
const height = createHeights(parseAsciiGrid(gridText), { projection, level: 60 });
const bounds = [[-200, -200], [200, 200]];
const ground = groundFromHeights(height, bounds, 10, { missing: 0 });
const { city, bridges, tunnels, trees } = osmToCity(overpassAnswer, { projection, bounds, ground: height });

const meshes = [
  ...new Streets(city, streetStyle).meshes('quarter', { ground }),
  ...new Buildings(city, architectureStyle).meshes('quarter'),
];
```

- `createProjection` puts its origin at scene zero. `local` works everywhere.
  `epsg2180` keeps the axes of the Polish national grid, so its height grids
  need no resampling. Use `lonLatToEpsg2180(lon, lat)` and
  `epsg2180ToLonLat(easting, northing)` for that grid. `toGrid` and
  `wgs84ToEpsg2180` alias the first and `epsg2180ToWgs84` the second.
  Local conversion uses `latLonToMeters(lat, lon, origin)`.
- `parseAsciiGrid` reads Esri ASCII grids. `createHeights` joins several and
  returns NaN where there is no data, and `level` is the height of scene zero.
  The grid defaults to local metres without a projection and EPSG:2180
  with one. Outside a broad envelope around Poland (14–24.2° E, 48.9–56° N)
  the latter default throws at creation. The envelope leaves room for border
  sheets. Set `crs` explicitly to `'wgs84'` for longitude
  and latitude in degrees, `'local'` for scene metres or `'epsg2180'` for the
  Polish grid.
- `osmToCity` takes an answer of Overpass or a list of elements. `city` holds what
  lies on the ground. Each entry of `bridges` and `tunnels` has a `layer`, a
  `city` of its own and the `joints` for `Streets`.
- `osmToCity`, `mapStreet` and `createOsmStream` accept `drivingSide: 'left'`
  or `'right'` (default). Unsided one-way cycle lanes and assumed roundabout
  walks follow traffic. Explicit OSM side tags follow the way. `osmToCity`
  carries left-hand traffic into each returned city, including structures.
- `trees` has mapped trees and those of rows. The application picks the models.
- `mapStreet`, `mapPath`, `mapTrack`, `mapBuilding`, `areaKind` and the other
  `map` functions read the tags of single elements.
- Applications that show OpenStreetMap data have to credit its contributors.

### Moving tile window

Supply an Overpass interpreter and optionally a Terrarium XYZ template.
The stream has no default endpoints. This example uses a loaded renderer,
the application's styles and its orbit controls. The renderer is independent
of the stream. Call `move` on pan and zoom, and pass a new projection to reset.

```js
import { createOsmStream, projectionAt, terrainHeight } from '@map3d/osm';
import { Land, Streets } from '@map3d/city';

const resident = new Set();
let height = terrainHeight(null);
const map = createOsmStream({
  api: '/map', heights: '/terrain/{z}/{x}/{y}.png',
  changed: invalidate,
  remove(id) {
    renderer.removeTile(id);
    resident.delete(id);
  },
  async present({ tiles, city, field }, signal) {
    const land = new Land(city, landStyle);
    const streets = new Streets(city, streetStyle);
    const ids = tiles.map(tile => tile.id);
    await renderer.replaceTiles(ids, id => {
      const { ground } = tiles.find(tile => tile.id === id);
      return { id, meshes: [
        ...land.meshes(id + '/land', { ground }),
        ...streets.meshes(id + '/roads', { ground, margin: 100 }),
      ], instances: [] };
    }, { signal, add: ids.filter(id => !resident.has(id)) });
    for (const id of ids) resident.add(id);
    height = terrainHeight(field, { triangles: true });
  },
});
map.move(orbit, projectionAt({ lat: 50.77685, lon: 15.72410 }));
// On the next pan or zoom call map.move(orbit). On disposal call map.close().
```

The module worker merges complete answers, projects the features and returns
one survey with matching ground grids. Pass the committed `height` to
`clearTerrain` or use it for point features. `field` is null for level ground,
including a failed height window. Show `map.status().message` and offer
`map.refresh()` to retry. The queue debounces moves, throttles Overpass and
backs off on 429/504. Height requests share a separate three-slot queue.
Both caches use one-hour freshness. Credit the map and terrain providers.

For worker-side styling, `builder` takes a module URL. Its
`createBuilder(setup)` returns a function from `TileWindow` to
`{ value, signatures?, transfer? }`. Both functions may be async.
The worker sends `value` to `present`. Use relative imports or pass resolved
URLs in `setup`. The [live example](../examples/osm-live/worker.js) adds
water levels, buildings, structures, picking and geometry budgets this way.

### Building evidence

Use `osmToCity(data, { projection, evidence: true })` to keep original building
and roof tags alongside the reduced city fields. For external records pass
`evidence: { register, partCoverage: 0.6 }`. Keys are `way/123` and
`relation/123`. `buildingRegister(blocks, { source, eras })` decodes delta
columns tied to an explicit release and codebook. Unknown era codes are
absent. `mapBuildingEvidence(tags, record)` performs the same field conversion
for one object. Mark clipped inputs and supply `wholePolygons` in geographic
coordinates. The [evidence contract](BUILDING_PROGRAM.md#evidence) describes
the units and the distinction between absent, derived and observed fields.
