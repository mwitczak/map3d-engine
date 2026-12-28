# @map3d/engine

Use the JavaScript, WebAssembly and TypeScript declarations from one build.
Mesh data can be supplied as JSON or encoded with `packTile`.

## Building ageing

Set `mesh.ageing` from 0 to 1 on older masonry and tile roofs. Zero is
the default. The GPU rounds to the nearest seventh. The packed tile stores
the value in its mesh header. Vertex and texture sizes stay the same.

```js
const release = buildingRelease(site, compiled, {
  ageing: plan => (plan.provenance.year?.value ?? Infinity) < 1960 ? 0.6 : 0,
});
```

`buildingEntries` takes the same callback. The marks need `surfaceDetail`.
Low disables it. On medium, high and ultra, `outdoor-v1` enables it for
tagged surfaces unless disabled. Mirrors retain the marks on simple finishes.

Use `creases` for ground and eaves on plaster, brick and concrete, including
their weathered finishes. Window grids show runoff between rows. City grids
can also shade the wall under the lowest sill. Use one mesh per roof for
`tiles` so moss can follow joints, eaves and valleys. Lichen appears as small
grey-green flecks. Blends ignore ageing. The marks remain through rain and
dry weather and fade into the distance.
