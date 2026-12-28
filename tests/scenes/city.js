import { Buildings } from '@map3d/city';
import { toLine } from '@map3d/kit';
import { keyHash } from '../../examples/city/city.js';
import { pack } from '../../examples/city/pack.js';

export function legacyBuildings(data, ground) {
  const size = data.near.half;
  const entries = data.buildings.map(({ key, outer, holes, height, levels, kind, roof, facade, windows }) => {
    const xs = outer.map(p => p[0]), ys = outer.map(p => p[1]);
    const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
    const x = mean(xs), y = mean(ys), zs = outer.map(p => ground(...p));
    const b = { key, outer, holes, levels, height, kind, roof, facade, windows,
      base: Math.round(Math.max(...zs) * 100) / 100, foot: Math.round((Math.min(...zs) - 1.5) * 100) / 100 };
    if (windows !== false) {
      levels ??= Math.max(1, Math.round((height ?? 10) / 3.4));
      const hash = keyHash(key), generic = !kind || kind === 'generic';
      const flat = !roof || roof.shape === 'flat' || (roof.assumed && levels >= 6);
      const street = data.streets.some(({ pts, line = pts }) => line.length > 1 && toLine(x, y, line) < 28);
      if (levels >= 2) b.blindWalls = 'auto';
      if (street) b.entrance = { canopy: true, steps: true };
      if (!flat && levels >= 3 && levels <= 5) {
        b.cornice = { depth: 0.30, height: 0.22, belts: true };
        b.eaves = 0.36;
        if (kind === 'apartments' || (generic && hash % 2 === 0))
          b.balconies = { style: hash % 4 === 0 ? 'bay' : 'railing', every: 2, depth: 0.85 };
        if (street && (kind === 'retail' || hash % 3 === 0)) b.shopfront = { awnings: true, lit: true };
        b.roofDetails = { chimneys: true, dormers: true };
      } else if (flat && levels >= 3) {
        b.cornice = { depth: 0.24, height: 0.20, parapet: 0.55, belts: levels <= 6 };
        if ((kind === 'apartments' || generic) && levels <= 8 && hash % 2 === 0)
          b.balconies = { style: 'railing', every: 2, depth: 0.88 };
        if (street && kind === 'retail') b.shopfront = { awnings: true, lit: true };
        b.roofDetails = { penthouses: true, hvac: true, skylights: ['retail', 'office', 'university'].includes(kind) };
      } else {
        if (!flat) b.eaves = 0.38;
        b.roofDetails = { chimneys: true, dormers: false };
      }
    }
    return { b, x, y, left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
  });
  const result = new Map();
  for (const [ew, x0] of [['w', -size], ['e', 0]]) for (const [ns, y0] of [['s', -size], ['n', 0]]) {
    const id = 'poznan/' + ew + ns, buildings = [], neighbours = [];
    for (const { b, x, y, left, right, bottom, top } of entries) {
      if (x >= x0 && x < x0 + size && y >= y0 && y < y0 + size) buildings.push(b);
      else if (right >= x0 - 60 && left <= x0 + size + 60 && top >= y0 - 60 && bottom <= y0 + size + 60) neighbours.push(b);
    }
    const block = new Buildings({ buildings, neighbours, streets: data.streets }, pack.architecture, { seed: 7 });
    result.set(id, block.meshes(id).filter(m => m.indices.length));
  }
  return result;
}
