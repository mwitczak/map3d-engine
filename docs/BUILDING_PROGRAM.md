# Building programs

A building program turns complete map features into a set of architectural
decisions. Use it once per source revision. Camera movement selects geometry
from that set. It never runs the classifier. A client can keep the existing
[style-based city path](SDK.md#buildings) for any other district.

Start with the [SDK example](SDK.md#building-programs), the complete
[waterfront input](../fixtures/harbour.json) and its
[manifest builder](../examples/buildings/author.js). The
[public types](../sdk/buildings.d.ts) describe the JSON records, including
the resolved result. [An external TypeScript application](../scripts/buildings/consumer.ts)
exercises the exports without any relative package imports.

## Evidence

1. Use a fixed projected coordinate system, a release identifier and unique
   source keys. Keep an element's type in its identity. Give different
   pieces of the same building distinct part keys and one parent key.
2. Feed `buildingSite(city, options)` local metres. `originCm` is the integer
   east and north of scene zero in the fixed frame. Features, streets, tracks,
   waterways, barriers and parcels use the same local origin. `landCover(x, y)`
   receives **absolute metres**. It may return `undefined` for missing samples.
3. Include the whole footprint for every clipped copy. Use `whole` for a city
   feature, or `wholePolygons` on the geographic input to `osmToCity`. The
   adapter retains holes, sorts rings and parts and compares the union of
   ground-floor parts inside the parent with its net area. It keeps the parent
   shell for a partial cover. It leaves unsupported levels and colours absent.
4. Build a site for the complete neighbourhood, including adjacent cells.
   Set `complete: false` when that context is missing. Incomplete members skip
   generated groups and density and land tests. Use `missing`, `empty` or `ready`
   for `registerStatus` and `landStatus`. A late release, a changed survey, or
   a different grouping dataset needs a new revision. `groupRevision` defaults
   to `release`. Recompile and present the replacement as a whole.
5. The SDK freezes projected records in `buildingRelease`. For an offline
   city, `buildingEntries` can share immutable plan fields. Give either function
   the desired local `originCm` and optional local `ground(x, y)`. This moves
   ridge coordinates and mapped equipment along with the building, and lets
   a doorway follow the street grade. An optional [`ageing(plan)`](SDK.md#building-ageing)
   returns a strength from 0 to 1 for the projected building. It defaults
   to zero and leaves the compiled data unchanged.

Canonical rings are integer centimetres, with the outer ring counterclockwise
and holes clockwise. Areas use square decimetres. Angles tagged `Deg10` and
levels tagged `10` use tenths. Fractions tagged `1000` use permille. The
parent anchor controls ownership. Occupancy uses the union within a 200 m
square. Neighbour counts use a 100 m radius. A parcel assignment requires
one unambiguous containing polygon. `parcelToleranceCm` defaults to 1.
Set it to the combined rounding uncertainty of the two sources (0–50 cm).
An ambiguous match still leaves the parcel unknown. Pair evidence includes shared length,
gap, axis difference, relative depth, barriers and parcel relationships.

For an explicit entrance side set `roleHints: ["street"]` on its evidence
face. Otherwise, a run that can fit the ground-floor bay takes precedence
over a short edge close to the road. The program measures the longest
uninterrupted gap between neighbours and ranks facing runs by the width
they present to the street, then by clear width and canonical edge number.
Reserve the end treatment for transverse faces about as wide as the short
span. A step in a long elevation can have ordinary side windows.

A measured field carries `{ value, origin, source? }`. Use `mapped`,
`measured` or `register` for observations and `estimated`, `derived` or
`default` for guesses. Preserve the difference between `heightCm` to the
roof top, `wallHeightCm` to the eaves and a `roofMedianCm` sample. Total
height constrains the rise. A median contributes an estimated eaves height
after subtraction of half the rise. Elevated parts keep their lower clearance.
Per-feature register facts require a single named source. Identify the
dataset and release in the source string and supply its own era codebook.
The runtime checks consistency. The caller verifies the data provider
and the meaning of its columns.

The OSM adapter retains the first value of a semicolon-separated tag in
the ordinary field. Multi-value tags also retain the normalized list in
`attributes.typeList`, `partTypeList`, `useList` or `roofFormList`, in
source order. A program can recognize a mixed use explicitly.

For mapped rooftop features supply `evidence.equipment` entries. For example
`{ key: 'array-A', kind: 'solar', atCm: [340, 620], sizeCm: [380, 240, 14],
columns: 4, rows: 2 }` uses an absolute projected centre in centimetres.
The spans run along the ridge and horizontally across the slope. The last
dimension is height. A surface must support the complete group. A dormer,
a valley or a courtyard can make an otherwise suitable placement impossible.
For mapped dormers `equipmentMaterials.dormer` supplies the cheeks and
`equipmentMaterials.window` supplies the glazing. The cap follows the main
roof. An authored dormer uses `secondaryMaterial` for the glazing. Omit
the glass material to leave a solid front.
Roof, ridge and slope attachments take horizontal offsets only. A nonzero
vertical offset would lift them from the support and is rejected.

## Authoring

Pass `readBuildingProgram(manifest, sources)` the exact sources you will
load, including companion packs. The format-1 manifest binds generator 1,
`packId`, `packHash`, `minEngine`, preset, profile, a JSON string `rules` and
its `rulesHash`. Hash the original UTF-8 bytes with `packSource`. The hashes
identify content. Distribute them through a trusted channel. Readers check
the selected source, winning priorities, references and schema before use.
The resulting handle is reusable for many sites. Dispose it in `finally`.
`BuildingProgramError.kind` distinguishes `Integrity`, `Resources`, `Rules`
and `Evidence`. Invalid JavaScript arguments can also throw ordinary type
and range errors.

### Choosing a template

* Declare each predicate field in `vocabulary`. Facts come from scalar
  attributes, geometry, origin-qualified observations such as
  `roof.form.origin` and neighbourhood data. Optional `fields` evaluate once
  in declaration order. The first matching choice supplies each value.
* Use `present`, `missing`, `eq`, `in`, inclusive `range`, `lt`, `le`, `gt`,
  `ge`, `all`, `any` and `not`. Equality respects the scalar type. Missing
  fields fail comparisons. A score adds matching integer terms to `base`.
  Put short diagnostic strings in `reason`.
* The evaluator chooses a context, then a class using `context` and
  `contextMargin`. Eligible protected rules come first, followed by higher
  score, a matching tie predicate, lower rank and lower randomness key.
  An eligible fallback can take over below `thresholds.minimumScore`.
  Keep at least one context and class eligible for unknown input.
* Apply groups in declaration order. `components` merges compatible members.
  `anchorAssignment` assigns a member to at most one anchor per rule.
  Pair predicates see `a.` and `b.` facts, with the anchor first. Higher
  score wins, then shorter gap and ordered keys. `maxMembers` counts all
  component members or the auxiliaries of one anchor. The maximum span checks
  the combined outline, including the anchor. `shareRoof` rejects a merge on
  any conflicting confirmed roof field across the group. `patch` uses fixed
  geographic cells. Later rules can inspect `group.<id>` and generated group
  size or anchor status.
* Use stable numeric `randomKey` values. Keep weighted alternatives in the
  same order when renaming resources. Feature, group, roof, wall, attachment
  and panel choices use separate draws. A smooth lattice anchored in the
  evidence frame can bias palette weights. The low bit of each palette
  choice key selects which side of that variation it follows.
* Inspect `plan.provenance` for the program digest, release, available source
  fields, scores, margin and applied reasons. Preserve `sourceKey`, `key`,
  `parent` and `part` in any application index. The geometry path used to
  group draws is internal and may contain escaped identifiers.

### Geometry and resource limits

Set depths in centimetres and use zero-based floor ranges. Face bands select
`street`, `rear`, `side`, `end`, `court` or `party`. Group stairways in a
`section` pattern. A separate floor-zero band can fit shop windows between
entrances. A bay can name one attachment. A `recess` cuts the wall and inserts
a rear face. A `balcony` projects from it. Shared intervals and the actual
vertical range of neighbouring surfaces mask openings. If all entrances
are obstructed, the layout moves the bays and stair shafts together to
the nearest clear position wide enough for a door. Storeys above the
obstruction can still have windows. Long repeats split into panels up to
16 by 16, preserving the two guide vertices described in
[window grids](SDK.md#window-grids).

A roof break uses `0 < run1000 < rise1000 < 1000` on a gabled or hipped
profile. The lower slope meets the upper slope at those fractions of the
run and rise. Orthogonal wings can share a continuous roof surface over a
concave outline or around a courtyard. For a known pitch, the broadest
supported wing determines the rise. The survey fit allows 2 cm of rounding,
64 vertices, 16 intervals per axis and 12 wings. More complex plans retain
a single profile. Relative orientation uses the longest outside wall with
ties broken in canonical survey order. For a continuous row the final ridge
extent determines the run. An explicit rise has priority over the angle.
A measured top and eaves at the same address also constrain the rise.
Conflicting measurements prevent a shared roof. A flat roof can have
an independent parapet. Applicable anchors are deliberately finite.

| Operation | Supported anchors |
|---|---|
| `box` | bay, section, corner, floor, edge |
| `column` | section, corner, floor, edge |
| `canopy`, `balcony`, `recess` | bay, section |
| `band` | floor, edge |
| `soffit`, `parapet` | edge |
| `dormer`, `roofLight` | roof, slope |
| `stack` | roof, slope, ridge |
| `roofBox` | roof |

A shared `roofBox` model consists of one to eight unrotated opaque box
parts within the unit cube centred at `[0, 0, 1.5]`. At least one part
touches its base at Z = 1. This keeps it clear of the ground-contact
plane. Use ordinary box materials and omit distant variants and repeats.
The builder can expand small batches, batches without pose capacity and
batches that would increase draw ranges.

| Limit | Maximum |
|---|---|
| Rules text | 2 MiB |
| Contexts, classes, groups, fields, templates | 32, 128, 32, 128, 128 |
| Predicate depth, children per compound predicate | 8, 64 |
| Terms per score, absolute points per term | 64, 1,000,000 |
| Sum of weights for a choice | 65,535 and at least 1 |
| Bands per template, bays per pattern, fitted sections per face | 24, 32, 128 |
| Rows per template | 200 |
| Attachment definitions, sum of their maximum counts | 48, 512 |
| Grid styles across all sources | 8 |

### Exact colours

`compileBuildings(site, program, seed, { colorLimit })` accepts 0 through
4096 additional materials. It reads confirmed `#rgb`, `#rrggbb` or declared
colour names in stable feature order. A nonzero limit allows exact 8-bit
sRGB channels, reusing existing compatible colours where possible. Add the
returned `colorSource` once to the scene and workers **before** loading.
Keep that source fixed for the lifetime of the scene. A different material
bank requires a new load.

Zero is the default for an already fixed palette. At capacity, or on an ID
collision, the evaluator uses the nearest compatible existing colour in
squared 8-bit RGB distance. It prefers the base material on a tie, then the
closest roughness. Alternatives come from the selected pack with matching
finish, weather flags, row angle and metallic value. Unsupported names,
emissive bases and quantization leave diagnostic reasons in the plan.
Explicit colours never add atlas layers.

## Streaming

Pass the renderer and the same scene definition to `createBuildingStream`.
Reserve one namespace per stream. Use `Buildings` for local geometry or
supply an asynchronous `build(task, signal)` callback. A module worker calls
`createBuildingBuilder({ scene, Buildings })` once, then `builder.build(task)`
for each message. Transfer `result.packed` in the response. Dispose the
builder when closing that scene. See the [dispatcher](../examples/buildings/dispatch.js)
and [worker](../examples/buildings/worker.js) for a single immutable release.
Invalidate any application-side entry caches on a source change.

An alternative geometry provider can implement `BuildingGeometryConstructor`.
Each call receives parent selections and explicit corner and pose limits.
Overview calls also receive `overviewTolerance` and `landmarks`. Signal an
exhausted geometry allowance with the city package's `GeometryLimitError`
or a custom error named `GeometryLimitError`. The built-in error retains
its original `RangeError` name and exposes `code: "MAP3D_GEOMETRY_LIMIT"`.
Other errors abort the pending exchange and leave the previous scene live.

* Update on movement or a revision change. Coalesce queued positions on a
  drive. A superseding request cancels stale work. `stream.presented` retains
  the last complete exchange until the renderer commits additions, changes
  and retirements. Rejection leaves the previous geometry and picks visible.
  Call `clear()` to evict the district or `dispose()` to close the stream.
* Every part of a parent belongs to one fixed 256 m accounting bin and one
  render owner. By default a centred 600 m grid uses a one-cell radius.
  `grid: 256` uses half-open 256 m cells. An explicit `owners` list is exact.
  Larger buildings reaching into an automatically selected ring can retain
  their original owners. A dense 600 m owner can occupy up to four buffers.
  Fragments of one bin share its limit even across different render owners.
* Horizontal distance to the projected parent bounds selects near up to
  80 m, middle to 300 m, then far, with 16 m hysteresis. Full neighbourhood
  facts continue to apply when a neighbour leaves the visible set. A 64 m
  halo of light proxies retains the winning wall colours across tile edges.
* For a flight, request `overview: { camera, aspect }` with the actual drawing
  aspect. The stream clips the frustum against the building height range
  and selects intersecting parents from the supplied release. The default
  far cap is 5000 m and the candidate rectangle allows 4096 bins. Supply
  `radius` or `owners` alongside the overview to retain a regular foreground.
  The SDK intersects each new frustum, reusing its current schedule only
  for identical owners and visible parents. It never fetches missing data.
* `pick([x,y])` and `pickRay(ray)` use the presented feature prisms, retaining
  holes and elevated floors. Projections extend the bounds conservatively.
  Pass `{ projections: false }` for the footprint alone. A hit identifies a
  building, without resolving individual roof triangles or rails. Use
  `feature(meshOrInstanceId)` for an emitted ID and `cutaway(camera)` for
  candidates intersecting the camera cutaway.

| Tier | Near / middle / far / overview corners per bin | All live corners | Live / replacement bytes |
|---|---|---|---|
| medium | 90,000 / 24,000 / 9,000 / 3,000 | 1,250,000 | 40 / 80 MiB |
| ultra | 144,000 / 42,000 / 12,000 / 6,000 | 1,900,000 | 56 / 112 MiB |

`buildingBudget(tier)` also gives contact and pose limits. The stream reserves
shells across all requested bins, then fits optional geometry into the
remaining scene and building corner budgets. It uses the full requests again
when a temporary static reservation is released. Mandatory work
that cannot fit raises `BuildingBudgetError` with the resource, ID, required
amount and limit. Temporary overflow requires an explicit reservation and
is capped at 10%. Set `limits.sceneCorners` to match the renderer vertex
limit, and account for other uploads with `reserved.pendingBytes`. Inspect
`presented.bins` and `presented.owners` alongside the
[renderer counters](SDK.md#editing-tiles). Packed transfer size, live tile
allocations, shared model buffers and total application memory measure
different things.

For a buffer assembled from several bins, pass the packed tile and a list
of consecutive `[meshCount, instanceCount]` pairs to
`meter.measureParts(tile, counts)`. Both counts refer to input order.
The meter sorts and expands the combined tile once. `cost` describes
that allocation including the combined draw ranges. Each entry in
`parts` gives the corners, contacts, poses and bytes of the corresponding
input as a separate allocation. Empty buffers still cost four bytes.

Dense facade batches can share the Building pipeline. This applies to
tiles containing keyed window grids and more than four 512-triangle
visibility blocks, with no land-specific surfaces or instance poses.
On a direct view, the renderer keeps at most two mesh ranges per
contiguous run of a buffer. It can submit vertices in a clipped gap
between visible ranges, and preserves every required cutaway. Separate
shadow caster exclusions still apply. The actual count after clipping
is available in `renderer.drawRanges()`. Legacy panels retain the original
specialization. No change to the packed tile format is required.

## Rollback

Stop the update loop and await `stream.dispose()`. Close external workers
and dispose their program or builder handles. Load the original scene and
packs, pass legacy entries without `layout` to `new Buildings(city, style)`
and use the former tile selection. A deployment can keep both paths in
the same release and choose the adapter before starting a scene.
