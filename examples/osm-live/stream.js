import { OVERPASS } from './requests.js';
import { DENSE, osm } from './tiles.js';
import { visibleHit } from './ground.js';

const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const limits = { tileBudgetBytes: 256 * 1024 ** 2, vertexLimit: 12000000 };
export const phoneLimits = { tileBudgetBytes: 96 * 1024 ** 2, vertexLimit: 6_000_000 };

export function checkBudget(costs, budget = limits) {
  const total = field => costs.reduce((sum, c) => sum + c[field], 0);
  if (total('logicalCorners') >= budget.vertexLimit || total('gpuBytes') > budget.tileBudgetBytes / 2)
    throw new Error(DENSE);
}

export function stream(renderer, world, service, changed, heights, exposure, budget = limits) {
  const { terrainHeight, createOsmStream } = osm;
  const urls = ['engine', 'osm', 'city', 'kit', 'buildings-pl'].map(name => import.meta.resolve('@map3d/' + name));
  const live = new Map();
  let terrain, height = terrainHeight(null), pending, closing = false;
  const entries = () => [...live.values()];
  let decals = [];
  const tiles = createOsmStream({
    country: 'PL', builder: new URL('./worker.js', import.meta.url),
    api: service || OVERPASS, heights: heights === 'off' ? undefined : heights || TERRARIUM,
    setup: { urls, scene: world.scene, style: world.style }, changed,
    remove(id) {
      if (closing) return;
      renderer.removeTile(id);
      live.delete(id);
      decals = entries().flatMap(t => t.decals);
      if (!live.size) {
        terrain = undefined;
        height = terrainHeight(null);
      }
    },
    async present({ changes, terrain: next }, signal) {
      await exposure?.();
      signal.throwIfAborted();
      const proposed = new Map(changes.map(c => [c.id, c]));
      checkBudget(entries().filter(t => !proposed.has(t.id)).concat(changes).map(t => t.cost), budget);
      const ids = [...proposed.keys()];
      if (ids.length) {
        pending = renderer.replaceTiles(ids, id => {
          const { packed, cost } = proposed.get(id);
          return { id, packed, expectedCost: cost };
        }, { add: ids.filter(id => !live.has(id)), signal });
        try { await pending; } finally { pending = undefined; }
      }
      signal.throwIfAborted();
      terrain = next;
      height = terrainHeight(terrain, { triangles: true });
      for (const { id, cost, picks, decals, empty, urbanShare } of changes)
        live.set(id, { id, cost, picks, decals, empty, urbanShare });
      decals = entries().flatMap(t => t.decals);
    },
  });
  return {
    ...tiles,
    get pending() { return pending; },
    get decals() { return decals; },
    height: (x, y) => height(x, y),
    visible: (hit, ray) => visibleHit(hit, ray, height, terrain),
    picks: () => entries().flatMap(t => t.picks),
    builtUp: () => entries().reduce((sum, t) => sum + t.urbanShare, 0) > live.size / 2,
    status() {
      const status = tiles.status();
      if (!status.message && !status.loading && live.size && entries().every(t => t.empty))
        status.message = 'No data here. Try a nearby place.';
      return status;
    },
    close() { closing = true; tiles.close(); live.clear(); decals = []; },
  };
}
