import { addBarriers, addPlanters, addPlatforms, inTile, ringBox } from './barriers.js';
import {
  checkFurniture,
  checkFurnitureOptions,
  checkFurnitureStyle,
  checkGround,
  checkLimit,
  checkName,
} from './check.js';
import { polygonsOf } from './cut.js';
import { Ground } from './ground.js';
import { contains, nodeName } from './plan.js';
import { stationsOf } from './raised.js';
import { MAX_INDICES } from './shape.js';

function segmentList(ways = []) {
  const segs = [];
  for (const w of ways) {
    const line = w.line ?? [];
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      if (length < 1e-4) continue;
      segs.push({
        a, b, dx, dy, length,
        ux: dx / length, uy: dy / length,
        minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]),
        minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]),
        width: w.width ?? 0,
        paved: w.paved !== false,
        lit: w.lit,
        lamp: w.lamp,
        walks: w.walks,
      });
    }
  }
  return segs;
}

function nearestSegment(x, y, segs, maxDist = 40) {
  let best = null, bestD = maxDist;
  for (const s of segs) {
    if (x < s.minX - bestD || x > s.maxX + bestD || y < s.minY - bestD || y > s.maxY + bestD) continue;
    const t = Math.max(0, Math.min(1, ((x - s.a[0]) * s.dx + (y - s.a[1]) * s.dy) / (s.length * s.length)));
    const cx = s.a[0] + t * s.dx, cy = s.a[1] + t * s.dy;
    const d = Math.hypot(x - cx, y - cy);
    if (d < bestD) { bestD = d; best = { ...s, cx, cy, d }; }
  }
  return best;
}

function inCarriageway(x, y, segs, pad = 0.35) {
  for (const s of segs) {
    if (!s.paved || s.width <= 0) continue;
    const r = s.width / 2 + pad;
    if (x < s.minX - r || x > s.maxX + r || y < s.minY - r || y > s.maxY + r) continue;
    const t = Math.max(0, Math.min(1, ((x - s.a[0]) * s.dx + (y - s.a[1]) * s.dy) / (s.length * s.length)));
    const cx = s.a[0] + t * s.dx, cy = s.a[1] + t * s.dy;
    if (Math.hypot(x - cx, y - cy) < r) return true;
  }
  return false;
}

function capRole(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Street furniture placement and draped 3D barriers, planters and transit platforms.
 */
export class Furniture {
  #city;
  #style;
  #streetSegs;
  #alignSegs;

  constructor(city, style = {}) {
    checkFurniture(city);
    checkFurnitureStyle(style);
    this.#city = city;
    this.#style = style;
    this.#streetSegs = segmentList(city.streets);
    this.#alignSegs = [...this.#streetSegs, ...segmentList(city.tracks)];
  }

  #resolveFacingYaw(x, y, explicit, mode) {
    if (Number.isFinite(explicit)) return explicit;
    const near = nearestSegment(x, y, this.#alignSegs);
    if (!near) return 0;
    const toStreetX = near.cx - x, toStreetY = near.cy - y;
    const dist = Math.hypot(toStreetX, toStreetY);
    if (mode === 'arm') {
      return dist > 0.05 ? Math.atan2(toStreetY, toStreetX) : Math.atan2(near.uy, near.ux);
    }
    if (mode === 'face') {
      if (dist > 0.05) {
        const nx = toStreetX / dist, ny = toStreetY / dist;
        return Math.atan2(nx, -ny);
      }
      return Math.atan2(near.uy, near.ux);
    }
    return Math.atan2(near.uy, near.ux);
  }

  /** Static barrier, planter and transit platform meshes clipped cleanly per tile. */
  meshes(name, options = {}) {
    checkName(name, 'Furniture');
    checkFurnitureOptions(options, ['limit']);
    const { ground, limit = MAX_INDICES } = options;
    checkGround(ground, Infinity, 'Furniture');
    checkLimit(limit, 'Furniture');
    const grid = new Ground(ground, { left: limit, where: 'Furniture' });
    const meshes = new Map();
    addBarriers(meshes, this.#city.barriers, grid, this.#style, name);
    addPlanters(meshes, this.#city.planters, grid, this.#style, name);
    addPlatforms(meshes, this.#city.stops, grid, this.#style, name, stop =>
      this.#resolveFacingYaw(stop.at[0], stop.at[1], stop.yaw, 'face')
    );
    return [...meshes.values()].filter(m => m.indices.length);
  }

  /** Neutral placement records inside the tile, ready to map to kit or custom models. */
  placements(name, options = {}) {
    checkName(name, 'Furniture');
    checkFurnitureOptions(options, ['free', 'map', 'bridgesAbove']);
    const { ground, free, map, bridgesAbove } = options;
    checkGround(ground, Infinity, 'Furniture');
    const grid = new Ground(ground, { left: Infinity });
    const style = this.#style;
    const models = style.models ?? {};
    const bridgePolys = bridgesAbove ? polygonsOf(bridgesAbove) : [];
    const allow = (x, y, kind) => {
      if (bridgePolys.length && contains(bridgePolys, x, -y)) return false;
      if (free && !free([x, y], kind)) return false;
      return true;
    };

    const records = [];
    const seen = new Set();
    const push = (kind, role, x, y, yaw, scale = [1, 1, 1], variation = 0, zOffset = 0, keySuffix = '') => {
      if (!inTile(grid, x, y)) return;
      const node = nodeName([x, y]);
      const id = `${name}/${kind}/${keySuffix || node}`;
      if (seen.has(id)) return;
      seen.add(id);
      records.push({
        id,
        kind,
        model: models[role],
        at: [x, y, grid.height(x, -y) + zOffset],
        yaw,
        scale,
        variation,
      });
    };

    const mappedLampPts = [];
    for (const lamp of this.#city.lamps ?? []) {
      const [x, y] = lamp.at;
      mappedLampPts.push([x, y]);
      if (!allow(x, y, 'lamp')) continue;
      const kind = lamp.style ?? 'road';
      const role = `lamp${capRole(kind)}`;
      const zScale = lamp.height ? lamp.height / (kind === 'park' || kind === 'wall' ? 4.2 : 6.2) : 1;
      const yaw = this.#resolveFacingYaw(x, y, lamp.yaw, kind === 'park' ? 'tangent' : 'arm');
      push('lamp', role, x, y, yaw, [1, 1, zScale], 0);
    }

    // Procedural road-side lamps along lit paved streets using world-grid stationing.
    const spacing = style.lampSpacing ?? 32;
    const offsetExtra = style.lampOffset ?? 0.85;
    const dedupe = style.lampDedupe ?? 16;
    const dedupeSq = dedupe * dedupe;
    const majorWidth = style.majorStreetWidth ?? 10;
    const halo = Math.max(spacing, dedupe) * 2;
    const stations = stationsOf(grid, map);
    const { left, top, right, bottom } = grid;
    const nearHalo = (x, y) => x >= left - halo && x <= right + halo && -y >= top - halo && -y <= bottom + halo;

    const candidates = [];
    for (const s of this.#streetSegs) {
      if (!s.paved || s.lit === false || s.width < 3.5 || s.length < 0.5) continue;
      if (Math.max(s.a[0], s.b[0]) < left - halo || Math.min(s.a[0], s.b[0]) > right + halo) continue;
      if (Math.max(-s.a[1], -s.b[1]) < top - halo || Math.min(-s.a[1], -s.b[1]) > bottom + halo) continue;
      const sa = [s.a[0], -s.a[1]], sb = [s.b[0], -s.b[1]];
      const { first, last, t } = stations(sa, sb, spacing);
      const offset = s.width / 2 + offsetExtra;
      const nx = -s.uy, ny = s.ux;
      const role = s.lamp === 'major' || (!s.lamp && s.width >= majorWidth)
        ? 'lampMajor'
        : s.lamp === 'park'
          ? 'lampPark'
          : 'lampRoad';
      const hasLeft = !s.walks || Boolean(s.walks.left);
      const hasRight = !s.walks || Boolean(s.walks.right);
      const sidesFor = k => {
        if (hasLeft && !hasRight) return [1];
        if (hasRight && !hasLeft) return [-1];
        const p = k & 1 ? 1 : -1;
        return [p, -p];
      };
      for (let k = first; k < last; k++) {
        const u = t(k);
        if (u < 0 || u > 1) continue;
        const cx = s.a[0] + u * s.dx, cy = s.a[1] + u * s.dy;
        if (!nearHalo(cx, cy)) continue;
        for (const side of sidesFor(k)) {
          const px = cx + nx * offset * side, py = cy + ny * offset * side;
          if (inCarriageway(px, py, this.#streetSegs, 0.35)) continue;
          if (!allow(px, py, 'lamp')) continue;
          const yaw = Math.atan2(cy - py, cx - px);
          candidates.push({ px, py, yaw, role });
          break;
        }
      }
    }
    candidates.sort((a, b) => Math.round(a.px * 10) - Math.round(b.px * 10) || Math.round(a.py * 10) - Math.round(b.py * 10));
    const accepted = [...mappedLampPts];
    for (const c of candidates) {
      if (accepted.some(([ax, ay]) => (ax - c.px) ** 2 + (ay - c.py) ** 2 < dedupeSq)) continue;
      accepted.push([c.px, c.py]);
      push('lamp', c.role, c.px, c.py, c.yaw, [1, 1, 1], 0);
    }

    for (const sig of this.#city.signals ?? []) {
      const [x, y] = sig.at;
      if (!allow(x, y, 'signal')) continue;
      const role = sig.cantilever === false && models.signalPost ? 'signalPost' : 'signal';
      push('signal', role, x, y, this.#resolveFacingYaw(x, y, sig.yaw, 'arm'), [1, 1, 1], 0);
    }

    for (const stop of this.#city.stops ?? []) {
      const [x, y] = stop.at;
      if (!allow(x, y, 'stop')) continue;
      const isOpen = stop.shelter === false;
      const role = isOpen ? 'stopPole' : 'shelter';
      const hasPlat = stop.platform !== false && (!isOpen || stop.platform === true);
      const lift = hasPlat ? 0.26 : 0;
      push('stop', role, x, y, this.#resolveFacingYaw(x, y, stop.yaw, 'face'), [1, 1, 1], 0, lift);
    }

    for (const bench of this.#city.benches ?? []) {
      const [x, y] = bench.at;
      if (!allow(x, y, 'bench')) continue;
      const role = bench.backrest === false && models.benchSimple ? 'benchSimple' : 'bench';
      push('bench', role, x, y, this.#resolveFacingYaw(x, y, bench.yaw, 'face'), [1, 1, 1], 0);
    }

    for (const b of this.#city.bollards ?? []) {
      const [x, y] = b.at;
      if (!allow(x, y, 'bollard')) continue;
      push('bollard', 'bollard', x, y, b.yaw ?? 0, [1, 1, 1], 0);
    }

    for (const rack of this.#city.racks ?? []) {
      const [x, y] = rack.at;
      if (!allow(x, y, 'rack')) continue;
      const role = rack.covered && models.rackCovered ? 'rackCovered' : 'rack';
      push('rack', role, x, y, this.#resolveFacingYaw(x, y, rack.yaw, 'tangent'), [1, 1, 1], 0);
    }

    for (const sign of this.#city.signs ?? []) {
      const [x, y] = sign.at;
      if (!allow(x, y, 'sign')) continue;
      const shape = sign.shape ?? 'circle';
      const role = models[`sign${capRole(shape)}`] ? `sign${capRole(shape)}` : 'signCircle';
      const scale = sign.size ? sign.size / 0.7 : 1;
      push('sign', role, x, y, this.#resolveFacingYaw(x, y, sign.yaw, 'arm'), [scale, scale, scale], 0);
    }

    (this.#city.planters ?? []).forEach((p, idx) => {
      if (p.shrub === false) return;
      const box = ringBox(p.outer);
      if (!inTile(grid, box.cx, box.cy) || !allow(box.cx, box.cy, 'shrub')) return;
      const h = p.height ?? 0.45;
      const centerZ = grid.height(box.cx, -box.cy);
      const maxZ = Math.max(centerZ, ...p.outer.map(([x, y]) => grid.height(x, -y)));
      const rim = Math.min(p.rim ?? 0.16, Math.max(0.55, box.w) / 5, Math.max(0.55, box.d) / 5);
      const innerSpan = Math.max(0.4, Math.min(16, Math.min(box.w, box.d)) - 2 * rim);
      const sc = Math.max(0.24, Math.min(0.65, (innerSpan * (style.shrubScale ?? 0.22))));
      const yaw = ((Math.sin(box.cx * 12.9898 + box.cy * 78.233) * 43758.5453) % 1 + 1) % 1 * Math.PI * 2;
      push('shrub', 'shrub', box.cx, box.cy, yaw, [sc, sc, sc * 0.9], 0.25, (maxZ - centerZ) + h - 0.08, `planter/${idx}`);
    });

    return records;
  }

  /** Engine-ready instances for this tile (skips records whose model role is not configured in `style.models`). */
  instances(name, options = {}) {
    return this.placements(name, options)
      .filter(item => Boolean(item.model))
      .map(({ id, model, at, yaw, scale, variation }) => ({ id, model, at, yaw, scale, variation }));
  }
}
