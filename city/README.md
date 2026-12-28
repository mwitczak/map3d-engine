# @map3d/city

Generate plain mesh and instance data for `@map3d/engine`. Use matching
package versions. The package has no renderer or network dependency.

## Surface wear

`Buildings` accepts `ageing` from 0 to 1 per building. The default is 0.
With `surfaceDetail`, masonry shows damp and streaks under eaves, sills and
balcony thresholds. Old tiles show specks of lichen and moss in the joints.
The same mesh data works at every tier.

```js
import { streetWear, streetDecals } from '@map3d/city';

const streets = network.meshes(id, { ground });
const worn = streetWear(streets, {
  seed: 7, tier, asphalt: style.road, paving: [style.sidewalk],
  ground: landMeshes.filter(m => ['grass', 'soil'].includes(m.material)),
});
const meshes = [...landMeshes, ...worn.meshes];
const nearby = streetDecals(worn.decals, frame);
```

Pass one tile of ground-level streets, with paint and kerbs. Only selected
materials on meshes ending in `/asphalt`, `/sidewalk` or `/path` can blend with
the supplied ground. Use nonmetallic materials without light or glass.
The seed chooses older asphalt stretches. Low skips generation. Medium,
high and ultra add at most 768 bands and 128 decals per tile. Each band
costs 12 additional indices within `limit` (default 6,000,000). Repairs
favour broad, unobstructed faces, with at most one per 18 m square per tile.

Keep the marks with the resident tile. Append `nearby` to a fresh frame's
`dynamics.decals`. Selection fades small marks with distance, snow and ice.
Nearer marks take priority when the frame runs out of decal slots.
Regenerate the tile to change its street quality.
