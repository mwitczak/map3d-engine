import { checkBridgeStyle, checkGround, checkLimit, checkName, checkPiers, checkRise, checkStreetDetail, checkStreetOptions, checkStreetStyle, checkStreets } from './check.js';
import { SLIVER, TOUCH, areasOf, edgeKey, edges, overlaps, partition, subtract, sweep, underPaint, withoutSlivers } from './cut.js';
import { addRoundabouts, addStepHandrails, addTunnelPortals } from './details.js';
import { Ground } from './ground.js';
import { markStreets } from './marks.js';
import { checkPaint } from './paint.js';
import { bounds, streetPlan } from './plan.js';
import clip from './polygons.js';
import { addParapets, addPiers, climbing, onCap, raise, rampParapet, ROAD_LIFT, splitAtEnds, staying } from './raised.js';
import { MAX_INDICES, surface } from './shape.js';

/** Metres of a path above the ground. */
const PATH_LIFT = 0.02;

/** Kerbs with one wall from the ground to the top instead of two. */
function farWalls(mesh, grid, outline, lips, height, include) {
  const outer = edges(outline);
  const raised = edges(lips);
  const rest = [...outer].filter(([key]) => !raised.has(key)).map(([, edge]) => ({ edge, ...bounds(edge) }));
  const shared = (a, b) => {
    const { left, right, top, bottom } = bounds([a, b]);
    return rest.some(
      r =>
        r.left <= right + TOUCH &&
        r.right >= left - TOUCH &&
        r.top <= bottom + TOUCH &&
        r.bottom >= top - TOUCH &&
        overlaps([a, b], r.edge)
    );
  };
  grid.walls(mesh, outline, 0, height, (a, b) => raised.has(edgeKey(a, b)) && include(a, b));
  grid.walls(mesh, outline, 0, ROAD_LIFT, (a, b) => !raised.has(edgeKey(a, b)) && include(a, b));
  grid.walls(mesh, lips, ROAD_LIFT, height, (a, b) => !outer.has(edgeKey(a, b)) && include(a, b) && shared(a, b));
}

/** The material of the style for each kind of surface. */
const finish = {
  arrow: 'lane',
  turn: 'lane',
  hatch: 'lane',
  hatchBase: 'road',
  symbol: 'lane',
  stroke: 'lane',
  pathMark: 'lane',
  sideMark: 'lane',
  stop: 'crossing',
  yield: 'lane',
  parking: 'lane',
  calmingMark: 'lane',
  calming: 'kerb',
  manhole: 'manhole',
  drain: 'drain',
  path: 'sidewalk',
  steps: 'sidewalk',
  tread: 'lane',
  bikeLane: 'cycleway',
  bikeCrossing: 'cycleway',
};

const isPath = p => p.role === 'path' || p.role === 'cycleway' || p.role === 'steps' || p.role === 'tread' ||
  p.role === 'pathPanel' || p.role === 'pathMark';
const onWalk = p => p.role === 'kerb' || p.role === 'sidewalk' || p.role === 'sideMark' || p.role === 'sidePanel';

/** Streets, paths and crossings of a city as surfaces that do not overlap. */
export class Streets {
  #city;
  #style;

  constructor(city, style) {
    checkStreets(city, style?.markings);
    checkStreetStyle(style);
    checkPaint(city, style);
    this.#city = city;
    this.#style = style;
  }

  meshes(name, options = {}) {
    checkName(name, 'Streets');
    checkStreetOptions(options, ['detail', 'raised', 'onCrossing']);
    if (options.onCrossing !== undefined && typeof options.onCrossing !== 'function')
      throw new TypeError('Streets: onCrossing must be a function');
    const { ground, margin = Infinity, detail = 'near', limit = MAX_INDICES, joints, raised } = options;
    checkGround(ground, margin);
    checkStreetDetail(detail);
    checkLimit(limit, 'Streets');
    if (raised !== undefined) {
      checkRise(raised, 'Streets', 'raised', ['parapet', 'style']);
      checkBridgeStyle(raised.style, 'Streets', 'raised.style');
    }
    const low = new Ground(ground, { left: limit, where: 'Streets' });
    const grid = raised ? raise(low, raised, 'Streets') : low;
    const height = ROAD_LIFT + this.#style.kerbHeight;
    const verge = surface(name + '/path-wall', raised?.style.slab);
    const banks = [];
    const laid = this.#lay(name, grid, margin, joints, detail, strips => {
      const stay = raised ? staying(strips) : new Set();
      const climbs = raised ? climbing(strips, grid, low) : stay;
      return {
        stays: id => stay.has(id),
        place(p) {
          const path = isPath(p), climbs1 = climbs.has(p.source);
          const up = onWalk(p);
          if (path && climbs1) banks.push(p.polygon);
          return {
            up,
            grid: raised && (path ? !climbs1 : p.low) ? low : grid,
            lift: up ? height : path ? PATH_LIFT : ROAD_LIFT,
            verge: path && climbs1 ? verge : undefined,
          };
        },
      };
    }, options.onCrossing);
    if (!laid) return [];
    const { strips, mesh, meshes, exposed, ends, high, under } = laid;
    const sides = mesh('street-edge', 'kerb');
    // Streets that stay on the ground have an outline of their own, so that the raised ones have walls beside them.
    for (const [{ outline, lips }, support] of [[high, grid], [under, low]]) {
      if (detail === 'near') {
        support.walls(sides, outline, 0, ROAD_LIFT, exposed);
        support.walls(sides, lips, ROAD_LIFT, height, exposed);
      } else farWalls(sides, support, outline, lips, height, exposed);
    }
    if (detail === 'near') {
      addStepHandrails(meshes, strips, grid, this.#style, name);
      addRoundabouts(meshes, this.#city.roundabouts, grid, this.#style, name);
      addTunnelPortals(meshes, this.#city.tunnels, grid, this.#style, name);
    } else if (this.#city.roundabouts?.length) {
      addRoundabouts(meshes, this.#city.roundabouts, grid, this.#style, name);
    }
    const result = [...meshes.values()];
    if (raised) {
      const { style, parapet } = raised;
      const retaining = surface(name + '/retaining-wall', style.slab);
      grid.walls(retaining, high.outline, 0, 0, undefined, true);
      const rails = surface(name + '/approach-parapet', style.parapet);
      const around = banks.length ? sweep(clip.union, [...high.outline, ...banks]) : high.outline;
      addParapets(rails, grid, around, {
        height: style.parapetHeight,
        ends,
        floors: [{ polygons: high.lips, lift: height }, { polygons: high.outline, lift: ROAD_LIFT }, { polygons: banks, lift: PATH_LIFT }],
        wanted: parapet,
        share: rampParapet(grid, low),
      });
      result.push(verge, retaining, rails);
    }
    return result.filter(m => m.indices.length);
  }

  bridge(name, options = {}) {
    checkName(name, 'Streets');
    checkStreetOptions(options, ['height', 'folds', 'style', 'parapet', 'piers']);
    const { ground, margin = Infinity, limit = MAX_INDICES, joints, height, folds, style, parapet, piers } = options;
    checkGround(ground, margin);
    checkLimit(limit, 'Streets');
    checkRise({ height, folds, parapet }, 'Streets');
    checkBridgeStyle(style, 'Streets', 'style');
    checkPiers(piers, 'Streets');
    const low = new Ground(ground, { left: limit, where: 'Streets' });
    const grid = raise(low, { height, folds }, 'Streets');
    const top = ROAD_LIFT + this.#style.kerbHeight;
    const laid = this.#lay(name, grid, margin, joints, 'bridge', () => ({
      stays: () => false,
      place(p) {
        const up = onWalk(p) || isPath(p);
        return { up, grid, lift: up ? top : ROAD_LIFT };
      },
    }));
    if (!laid) return [];
    const { strips, caps, ends, mesh, meshes, exposed, inside, high: { outline, lips } } = laid;
    const sides = mesh('street-edge', 'kerb');
    grid.walls(sides, lips, ROAD_LIFT, top, exposed);
    const bottom = ROAD_LIFT - style.thickness;
    const slab = surface(name + '/soffit', style.slab);
    grid.fill(slab, inside(outline), bottom);
    slab.indices.reverse();
    grid.walls(slab, outline, bottom, ROAD_LIFT, exposed);
    // The end face of the slab stays just below the surface that covers it.
    if (caps.length) grid.walls(slab, outline, bottom, ROAD_LIFT - 0.04, (a, b) => !exposed(a, b));
    const rails = surface(name + '/parapet', style.parapet);
    const floors = [{ polygons: lips, lift: top }, { polygons: outline, lift: ROAD_LIFT }];
    addParapets(rails, grid, outline, { height: style.parapetHeight, ends, floors, wanted: parapet });
    const supports = surface(name + '/piers', style.slab);
    if (style.pierSpacing !== undefined && piers !== false)
      addPiers(supports, { strips, outline, ground: low, deck: grid, style, lift: ROAD_LIFT, ...piers });
    return [...meshes.values(), slab, rails, supports].filter(m => m.indices.length);
  }

  outline(options = {}) {
    checkStreetOptions(options, []);
    const { ground, margin = Infinity, joints } = options;
    checkGround(ground, margin);
    const grid = new Ground(ground);
    const { areas } = streetPlan(this.#city, this.#style, margin, joints);
    const shapes = partition(areas, grid);
    if (!shapes.length) return [];
    return areasOf(sweep(clip.union, shapes.map(p => p.polygon)));
  }

  /** Cuts all surfaces to one another and lays each on the ground that `placing` gives it. */
  #lay(name, grid, margin, joints, detail, placing, onCrossing) {
    const style = this.#style;
    const { areas, strips, caps, ends } = streetPlan(this.#city, style, margin, joints);
    if (!areas.length) return;
    for (const s of strips)
      for (const span of s.half ? [2 * s.half, s.kerb, s.left, s.right] : [s.left + s.right]) grid.checkSpan(span, s.where);
    markStreets(areas, strips, this.#city, style, margin, grid, detail, onCrossing);
    const { place, stays } = placing(strips);
    const { left, top, right, bottom } = grid;
    const inside = polygons => sweep(clip.intersection, polygons, [grid.box()]);
    const high = { roads: [], raised: [] }, under = { roads: [], raised: [] };
    const meshes = new Map();
    const mesh = (id, role, material) => {
      let result = meshes.get(id);
      if (!result) meshes.set(id, (result = surface(name + '/' + id, material ?? style[role] ?? style[finish[role] ?? role])));
      return result;
    };
    for (const p of partition(areas, grid, ({ id, role }) => (isPath({ role }) ? undefined : stays(id)))) {
      const { up, grid: support, lift, verge } = place(p);
      const part = p.low ? under : high;
      if (up) part.raised.push(p.polygon);
      if (p.role === 'road') part.roads.push(p.polygon);
      const strip = ['cycleway', 'road', 'bikeLane', 'pathPanel', 'sidePanel', 'sidewalk'].includes(p.role);
      let visible = style.markings && strip ? underPaint(p) : subtract([p.polygon], p.covered);
      if (!visible.length) continue;
      if (verge) support.walls(verge, visible, 0, 0, undefined, true);
      if (p.left < left || p.top < top || p.right > right || p.bottom > bottom) visible = inside(visible);
      support.fill(mesh(p.id, p.role, p.material), visible, lift);
    }
    const outlines = ({ roads, raised }) => ({
      outline: splitAtEnds(roads.length || raised.length ? sweep(clip.union, [...roads, ...raised]) : [], caps),
      lips: splitAtEnds(withoutSlivers(
        !raised.length ? [] : roads.length ? subtract(raised, roads) : sweep(clip.union, raised),
        Math.min(SLIVER, style.kerbWidth / 2)
      ), caps),
    });
    const exposed = caps.length ? (a, b) => !onCap(caps, a, b) : () => true;
    return { strips, caps, ends, high: outlines(high), under: outlines(under), meshes, mesh, exposed, inside };
  }
}
