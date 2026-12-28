# @map3d/buildings-pl

Regional architecture for Map3D 0.4.0. Use this ESM package with the same
release of `@map3d/engine` and `@map3d/city`. An application can provide
plain measurements or use `@map3d/osm`. All classification runs in the
engine's building-program interpreter. The package exports selectors,
two profiles and four sets of declarative rules. It makes no requests.

## First district

```js
import { buildingSite, readBuildingProgram, compileBuildings,
  buildingRelease, createBuildingStream } from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { PROFILES, PRESETS, source, manifest, look } from '@map3d/buildings-pl';

export async function district(renderer, city, companions = []) {
  const profile = 'medium', preset = 'lowlands', seed = 7;
  const site = buildingSite(city, { release: 'survey-1', frame: 'local-grid' });
  const packs = [...companions, source(profile)];
  const program = await readBuildingProgram(manifest(preset, profile), packs);
  try {
    const data = await compileBuildings(site, program, seed, { colorLimit: 16 });
    if (data.colorSource) packs.push(data.colorSource);
    const scene = { format: 1, generator: 1, seed, packs,
      materials: {}, models: {}, tiles: [] };
    renderer.load(scene);
    const release = buildingRelease(site, data);
    const stream = await createBuildingStream(renderer, { scene, Buildings });
    return { stream, plans: data.plans, look: look(preset),
      move: focus => stream.update(release, { focus }) };
  } finally {
    program.dispose();
  }
}
```

Supply a complete city with metre coordinates, including the neighbours
across owner boundaries. Call `await districtView.move([x,y])` before the
first draw. Update on movement, pick with `districtView.stream.pick([x,y])`
and `await districtView.stream.dispose()` on close. A real time client can
supply an asynchronous `build` callback backed by `createBuildingBuilder`
in a module worker. A worker and the renderer need the same scene sources,
including the optional colour bank. Use a single writer for each namespace.

* `PROFILES` lists `medium` and `high`. Both share the same 55 materials and
  six window grids. High adds geometry such as rail detailing. Choose the
  renderer's tier independently. At most eight grid styles can coexist.
* `PRESETS` lists `lowlands`, `foothills`, `urban` and `rural`. Each supplies
  a stable randomness key and weights. `look(preset)` returns optional
  palette and weathering strengths for the application. The Village drive,
  City and OSM live use `weatheringStrength` in the `ageing(plan)` callback
  of `buildingRelease` or `buildingEntries`. They prefer a construction year,
  use older classes when it is missing, and leave modern buildings clean.
  An undated farmhouse with mapped roof windows or solar panels gets
  little ageing.
* `source(profile)` returns a priority-2 pack source. `manifest(preset, profile)`
  pins the pack, program text and content hashes. The defaults are
  `medium` and `lowlands`. Unknown selectors throw `RangeError`.
* For OSM input use `osmToCity(elements, { projection, evidence: true })`.
  Provide source-specific register records and a verified era codebook
  where available. With no era, date-dependent rules receive no date.
  Set `complete: false` on partial neighbourhoods. Inferred classes are
  visual choices. They cannot establish a real building's construction
  system, ownership or historical significance.

## Catalogue

The five contexts are core, estate, suburban, village and service. The 28
classes select 34 templates. W-70, OWT-67 and Szczecin-inspired variants
share structural rules while changing sections, bays and outdoor spaces.

| Family | Classes |
|---|---|
| Historic | Street tenement (kamienica), rear wing (oficyna), brick tenement |
| Apartments | Low and tall panel slabs, point tower, newer housing |
| Houses | Cube house (kostka polska), transition house, contemporary detached, residential barn, terrace |
| Village | Traditional house, renewed farmhouse, agricultural barn (stodoła), byre (obora), utility shed |
| Garages | Detached and grouped |
| Retail | Postwar pavilion and discount market |
| Education | Postwar school wing and sports hall |
| Other | Small workshop, large sheet-metal hall, office, other public building, neutral fallback |

Group rules connect terraces, estates, farmyards, courts, campuses and
frontages. Estate grouping uses multi-family use or observed storeys or
heights. Similar dimensions also occur in continuous urban streets. Where
buildings share a wall within 10 m of the road, the rule looks for further
evidence such as a flat roof, construction period or tall block before
grouping them as an estate. A slab's transverse ends can stay blind while
intermediate wall runs have a simpler window grid.

Supplying unambiguous parcel boundaries helps distinguish
neighbouring farmyards. A shared parcel adds three points. A single
farmyard can span multiple plots, so a change of parcel alone cannot
separate buildings. Roads, rail lines and water barriers still can.
An unlabelled low shed or a shared wall needs supporting evidence to
qualify as a dwelling. A link to nearby garages can survive without
turning an urban anchor into a village house. A dwelling
anchor cannot itself be inferred to be an auxiliary barn.
A confirmed commercial or agricultural use,
reported roof form or mapped material takes precedence over a guess.

## Colour and provenance

Public halls, libraries, museums and hotels without wall tags use light
plaster or limestone. Schools, sports halls, workshops and older farm
buildings retain a higher chance of exposed brick than street tenements.
The lowland street tenement has a 7% brick weight including buff masonry.
The foothill preset reduces it to 4% and favours timber on rural buildings.
These weights are design choices. The survey calibrates roofs only.

A mapped wall material selects its own finish before the colour match.
For example, brick selects one of three fired-clay colours with the
`weatheredBrick` finish, stone selects limestone and stucco selects plaster.
Keep a consistent metre frame and seed when reloading a neighbourhood.
Palette variation uses map positions and groups can share materials.

The default `colorLimit: 0` picks the nearest compatible existing colour
by squared sRGB distance, preserving finish, weather flags, row angle and
metallic properties. With a nonzero limit, supported mapped colours can
create exact 8-bit materials before scene load. The bank holds at most
4096 additional entries. Excess colours use the fixed palette. Look for
`color.quantized`, `color.emissive` or `color.unsupported` in the plan's
`provenance.reasons`. Pick a fixed limit for each release.

Calibration uses aggregate counts from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The source tree includes the samples, method and geographic evaluation in
`buildings-pl/survey`. The four presets use the training split only. Rebuild
from the repository root with `node scripts/buildings/bake.mjs buildings-pl`
after building WASM. Add `--check` for a byte-for-byte comparison.
The source tree also includes `docs/BUILDING_PROGRAM.md` and the building
catalogue in `examples/buildings`. See `examples/village` and `examples/city`
for the rural and urban presets in use.
