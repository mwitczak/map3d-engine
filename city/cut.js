import clip from './polygons.js';
import { bounds } from './plan.js';
import { GeometryLimitError } from './shape.js';

/** Most pairs of a marking and another shape that overlap, and that are compared. */
const MAX_MASKS = 125_000;
const MAX_VISITS = 4096 ** 2;

/** Metres. A raised strip that is narrower lies between two surfaces that nearly coincide. */
export const SLIVER = 0.005;

const suffix = {
  road: 'asphalt',
  kerb: 'stone',
  sidewalk: 'sidewalk',
  lane: 'lane',
  arrow: 'turn-arrow',
  bikeLane: 'bike-lane',
  crossing: 'crossing',
  bikeCrossing: 'bike-crossing',
  stop: 'stop',
  yield: 'yield',
  parking: 'parking',
  calming: 'calming',
  calmingMark: 'calming-mark',
  manhole: 'manhole',
  drain: 'drain',
  cycleway: 'cycleway',
  path: 'path',
  steps: 'steps',
  tread: 'tread',
};
const priority = {
  crossing: 0,
  bikeCrossing: 1,
  stop: 1,
  yield: 1,
  calmingMark: 1,
  lane: 2,
  arrow: 2,
  bikeLane: 2,
  parking: 2,
  calming: 2.5,
  manhole: 2.7,
  drain: 2.7,
  road: 3,
  kerb: 4,
  sidewalk: 5,
  tread: 5.5,
  cycleway: 6,
  path: 7,
  steps: 7,
};

function shape({ id, role, ring }, grid, low) {
  const clean = grid.contour(ring);
  clean.push(clean[0]);
  return {
    id: id + '/' + suffix[role],
    source: id,
    role,
    paint: priority[role] < priority.road,
    low,
    polygon: [clean],
    ...bounds(clean),
    covered: []
  };
}

function rotate(polygons, turn) {
  if (!turn) return polygons;
  return polygons.map(polygon =>
    polygon.map(ring => ring.map(([x, y]) => (turn === 1 ? [y, -x] : turn === 2 ? [-x, -y] : [-y, x])))
  );
}

function snap(polygons, step) {
  const round = n => Math.round(n / step) * step;
  return polygons.map(polygon => polygon.map(ring => ring.map(([x, y]) => [round(x), round(y)])));
}

// polygon-clipping can lose track of nearly coincident edges. It then
// throws, overflows the stack or reads a missing ring. Invalid input has
// its own message and must still fail.
const lostSweep = error => error instanceof Error && !error.message.startsWith('Input geometry');

export function sweep(operation, subject, ...masks) {
  try {
    return operation(subject, ...masks);
  } catch (error) {
    if (!lostSweep(error)) throw error;
    const cycle = error instanceof RangeError;
    // Turning the axes keeps every coordinate. Moving points by at most
    // 0.05 mm is the last resort. Never skip a mask.
    const turns = cycle ? [2, 1, 3] : [1, 2, 3];
    const attempts = turns.map(turn => [turn, 0]);
    for (const step of [1e-5, 1e-4]) for (const turn of [0, 1, 2, 3]) attempts.push([turn, step]);
    for (const [turn, step] of attempts) {
      const input = p => rotate(step ? snap(p, step) : p, turn);
      try {
        const result = operation(input(subject), ...masks.map(input));
        return rotate(result, (4 - turn) % 4);
      } catch (again) {
        if (!lostSweep(again)) throw again;
      }
    }
    throw new Error('The surfaces of this tile could not be cut to one another', { cause: error });
  }
}

/** Areas of the application, whose Y points north, as polygons, and the other way round. */
export const polygonsOf = (areas = []) => areas.map(rings => rings.map(ring => ring.map(([x, y]) => [x, -y])));
export const areasOf = polygons => polygons.map(rings => rings.map(ring => ring.slice(1).map(([x, y]) => [x, -y])));

export function subtract(areas, masks) {
  if (!masks.length) return areas;
  try {
    return sweep(clip.difference, areas, masks);
  } catch (error) {
    // Overlapping masks can leave two slightly different intersections for
    // one vertex. Remove their internal edges and subtract once more.
    if (!lostSweep(error)) throw error;
    return sweep(clip.difference, areas, sweep(clip.union, masks));
  }
}

function order(a, b) {
  return priority[a.role] - priority[b.role] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Whether `q` lies on `p`. A raised street lies on one that stays on the ground, whatever their names. */
function covers(q, p) {
  if (q.low !== undefined && p.low !== undefined && q.low !== p.low) return p.low;
  return order(q, p) <= 0;
}

/** Shapes with the ones that cover them. `low` tells whether a street stays on the ground, and undefined for a path. */
export function partition(areas, grid, low = () => false) {
  const shapes = areas
    .map(area => shape(area, grid, low(area)))
    .filter(p => p.right >= grid.left && p.left <= grid.right && p.bottom >= grid.top && p.top <= grid.bottom)
    .sort((a, b) => a.left - b.left || order(a, b));
  const active = new Set();
  let visits = MAX_VISITS;
  let masks = MAX_MASKS;
  for (const p of shapes) {
    for (const q of active) {
      if (q.right <= p.left) {
        active.delete(q);
        continue;
      }
      if ((p.paint || q.paint) && --visits < 0) throw new GeometryLimitError('Streets: too many markings');
      if (q.top >= p.bottom || q.bottom <= p.top) continue;
      if ((p.paint || q.paint) && --masks < 0) throw new GeometryLimitError('Streets: too many markings');
      if (covers(q, p)) p.covered.push(q.polygon);
      else q.covered.push(p.polygon);
    }
    active.add(p);
  }
  return shapes.sort(order);
}

export const edgeKey = (a, b) => a.join() + '/' + b.join();

export function edges(polygons) {
  const result = new Map();
  for (const polygon of polygons)
    for (const ring of polygon)
      for (let i = 1; i < ring.length; i++) result.set(edgeKey(ring[i - 1], ring[i]), [ring[i - 1], ring[i]]);
  return result;
}

export const TOUCH = 1e-6;

/** Polygons without the slivers between two surfaces that nearly coincide, which would get walls of their own. */
export function withoutSlivers(polygons, width) {
  return polygons.filter(([ring]) => {
    let area = 0, length = 0;
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]];
      area += (a[0] - ring[0][0]) * (b[1] - ring[0][1]) - (b[0] - ring[0][0]) * (a[1] - ring[0][1]);
      length += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    // Twice the area by half the outline is about twice the width.
    return Math.abs(area) > length * width;
  });
}

export function overlaps([a, b], [c, d]) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length <= TOUCH) return false;
  const ux = (b[0] - a[0]) / length;
  const uy = (b[1] - a[1]) / length;
  const [s, t] = [c, d].map(([x, y]) => {
    const off = (x - a[0]) * uy - (y - a[1]) * ux;
    return Math.abs(off) <= TOUCH ? (x - a[0]) * ux + (y - a[1]) * uy : NaN;
  });
  return Math.min(length, Math.max(s, t)) - Math.max(0, Math.min(s, t)) > TOUCH;
}
