import { checkBridgeStyle, checkGround, checkLimit, checkName, checkPiers, checkRailStyle, checkRise, checkStreetDetail, checkTrackOptions, checkTracks } from './check.js';
import { areasOf, polygonsOf, sweep } from './cut.js';
import { Ground } from './ground.js';
import { at, band, contains, hull, nodeName } from './plan.js';
import clip from './polygons.js';
import { addPiers, raise, ROAD_LIFT, stationsOf } from './raised.js';
import { GeometryLimitError, MAX_INDICES, surface } from './shape.js';

/** Metres of the top of the bed above the ground. */
export const BED_LIFT = ROAD_LIFT * 0.75;
/** Piers under a track are narrower than those under a street. */
const PIER_WING = 1;
const MAX_MASTS = 125_000;

const roles = ['bed', 'heads', 'wires'];
const finish = { bed: 'ballast', heads: 'steel', wires: 'wire' };

/** The straight pieces of a line in its order. Each points east or south. From here on Y points south. */
function piecesOf(line, where) {
  const list = [];
  // Places that round to one name are one place.
  const places = line.filter((p, i) => !i || nodeName(p) !== nodeName(line[i - 1]));
  for (let i = 1; i < places.length; i++) {
    const p = [places[i - 1][0], -places[i - 1][1]], q = [places[i][0], -places[i][1]];
    const [a, b] = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? [p, q] : [q, p];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    if (length === Infinity) throw new RangeError(`${where}: line is too long`);
    list.push({ a, b, length, ux: dx / length, uy: dy / length, turned: a !== p });
  }
  return list;
}

const byPlace = (s, t) => s.a[0] - t.a[0] || s.a[1] - t.a[1] || s.b[0] - t.b[0] || s.b[1] - t.b[1];

/** One end of a piece: its place and the direction away from it. */
const armOf = (s, last) => {
  const end = last !== s.turned;
  return { s, d: end ? s.length : 0, sign: end ? -1 : 1, place: end ? s.b : s.a, x: end ? -s.ux : s.ux, y: end ? -s.uy : s.uy };
};

/** The two corners of a strip at an end of a piece. The offset changes sides with the direction. */
const section = ({ s, d, sign }, offset, w) => [at(s, d, sign * offset - w), at(s, d, sign * offset + w)];

const cut = (polygons, masks) => (polygons.length && masks.length ? sweep(clip.difference, polygons, masks) : polygons);
const meet = (polygons, masks) => (polygons.length && masks.length ? sweep(clip.intersection, polygons, masks) : []);

/** Rails, their bed and the wires above them. */
export class Tracks {
  #tracks;
  #style;

  constructor(city, style) {
    checkTracks(city);
    checkRailStyle(style);
    this.#style = style;
    const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    this.#tracks = (city.tracks ?? [])
      .map(({ key, line, gauge = style.gauge, wire = false, hidden = [] }) => {
        const where = `Track ${JSON.stringify(key)}`;
        if (!(gauge > style.railWidth)) throw new RangeError(`${where}: gauge must be wider than a rail`);
        const half = gauge / 2 + style.bedMargin;
        const pieces = piecesOf(line, where).map(s => ({ ...s, where, half: 0, kerb: 0, left: half, right: half }));
        const masks = hidden.map(({ line, width }) => ({ pieces: piecesOf(line, where), half: width / 2 }));
        return { key: String(key), where, gauge, half, wire, pieces, masks };
      })
      .sort((a, b) => compare(a.key, b.key));
  }

  meshes(name, options = {}) {
    checkName(name, 'Tracks');
    checkTrackOptions(options, ['limit', 'bridgesAbove', 'detail', 'raised', 'on']);
    const { ground, detail = 'near', limit = MAX_INDICES, raised, on, off, bridgesAbove } = options;
    checkGround(ground, Infinity, 'Tracks');
    checkStreetDetail(detail, 'Tracks');
    checkLimit(limit, 'Tracks');
    if (raised !== undefined) checkRise(raised, 'Tracks', 'raised');
    const low = new Ground(ground, { left: limit, where: 'Tracks' });
    const grid = raised ? raise(low, raised, 'Tracks') : low;
    const bands = this.#bands(grid, roles, off, bridgesAbove);
    if (on) for (const role of roles) bands[role] = meet(bands[role], polygonsOf(on));
    const meshes = this.#draw(name, grid, bands, detail);
    // Rails set in a street have no bed that stands out of it.
    if (!on) grid.walls(meshes.bed, bands.bed, 0, BED_LIFT, undefined, !!raised);
    return roles.map(role => meshes[role]).filter(m => m.indices.length);
  }

  bridge(name, options = {}) {
    checkName(name, 'Tracks');
    checkTrackOptions(options, ['limit', 'bridgesAbove', 'detail', 'height', 'folds', 'style', 'piers']);
    const { ground, detail = 'near', limit = MAX_INDICES, height, folds, style, piers, off, bridgesAbove } = options;
    checkGround(ground, Infinity, 'Tracks');
    checkStreetDetail(detail, 'Tracks');
    checkLimit(limit, 'Tracks');
    checkRise({ height, folds }, 'Tracks');
    checkBridgeStyle(style, 'Tracks', 'style');
    checkPiers(piers, 'Tracks');
    const low = new Ground(ground, { left: limit, where: 'Tracks' });
    const grid = raise(low, { height, folds }, 'Tracks');
    // Where a pier stands depends on the ones before it, so neighbouring tiles must see the same bridge.
    const bands = this.#bands(grid, roles, off, bridgesAbove, Infinity);
    const meshes = this.#draw(name, grid, bands, detail);
    const slab = surface(name + '/slab', style.slab);
    const bottom = BED_LIFT - style.thickness;
    grid.fill(slab, meet(bands.bed, [grid.box()]), bottom);
    slab.indices.reverse();
    grid.walls(slab, bands.bed, bottom, BED_LIFT);
    const supports = surface(name + '/piers', style.slab);
    if (style.pierSpacing !== undefined && piers !== false && bands.bed.length) {
      const strips = this.#tracks.flatMap(t => t.pieces);
      addPiers(supports, { strips, outline: bands.bed, ground: low, deck: grid, style, lift: BED_LIFT, widest: PIER_WING, ...piers });
    }
    return [...roles.map(role => meshes[role]), slab, supports].filter(m => m.indices.length);
  }

  masts(name, options = {}) {
    checkName(name, 'Tracks');
    checkTrackOptions(options, ['bridgesAbove', 'raised', 'free', 'map']);
    const { ground, raised, off, bridgesAbove, free, map } = options;
    checkGround(ground, Infinity, 'Tracks');
    if (raised !== undefined) checkRise(raised, 'Tracks', 'raised');
    checkPiers({ free, map }, 'Tracks', '');
    const style = this.#style;
    const low = new Ground(ground, { left: Infinity });
    const grid = raised ? raise(low, raised, 'Tracks') : low;
    const { wires } = this.#bands(grid, ['wires'], off, bridgesAbove);
    const result = [];
    if (!wires.length) return result;
    const { left, top, right, bottom } = grid;
    // A mast of the neighbour can stand for a wire on this side of the border.
    const halo = 2 * style.mastOffset;
    const near = (x, y) => x >= left - halo && x <= right + halo && y >= top - halo && y <= bottom + halo;
    const crosses = s => s.b[0] >= left - halo && s.a[0] <= right + halo && Math.max(s.a[1], s.b[1]) >= top - halo && Math.min(s.a[1], s.b[1]) <= bottom + halo;
    const all = this.#tracks.flatMap(({ pieces, half }) => pieces.filter(crosses).map(s => ({ s, half })));
    const onTrack = (x, y) =>
      all.some(({ s, half }) => {
        const t = Math.max(0, Math.min(s.length, (x - s.a[0]) * s.ux + (y - s.a[1]) * s.uy));
        const [u, v] = at(s, t, 0);
        return Math.hypot(x - u, y - v) < half;
      });
    const stations = stationsOf(grid, map);
    const wired = new Set(), feet = new Set();
    let places = MAX_MASTS;
    for (const { wire, pieces, where } of this.#tracks) {
      if (!wire) continue;
      for (const s of pieces.filter(s => crosses(s)).sort(byPlace)) {
        const { first, last, t } = stations(s.a, s.b, style.mastSpacing);
        places -= last - first;
        if (!(places >= 0)) throw new GeometryLimitError(`${where}: too many places for masts`);
        for (let k = first; k < last; k++) {
          const d = t(k) * s.length;
          const [x, y] = at(s, d, 0);
          const key = nodeName([x, -y]);
          if (!near(x, y) || wired.has(key) || !contains(wires, x, y)) continue;
          for (const side of [1, -1]) {
            const [u, v] = at(s, d, side * style.mastOffset);
            const foot = nodeName([u, -v]);
            if (feet.has(foot) || onTrack(u, v) || (free && !free([u, -v], [x, -y]))) continue;
            wired.add(key);
            feet.add(foot);
            const base = low.height(u, v);
            const height = grid.height(x, y) + ROAD_LIFT + style.railHeight + style.wireHeight - base;
            if (x >= left && x < right && y >= top && y < bottom && height > 0)
              result.push({
                id: name + '/mast/' + key,
                model: style.mast,
                at: [u, -v, base],
                scale: [style.mastOffset, 1, height],
                yaw: Math.atan2(v - y, x - u),
                variation: 0,
              });
            break;
          }
        }
      }
    }
    return result;
  }

  outline(options = {}) {
    checkTrackOptions(options, []);
    const { ground, off } = options;
    checkGround(ground, Infinity, 'Tracks');
    return areasOf(this.#bands(new Ground(ground), ['bed'], off).bed);
  }

  /** The polygons of the bed, the rails and the wires, without what other things hide. */
  #bands(grid, wanted, off, bridgesAbove, reach = 2 * this.#style.mastOffset) {
    const style = this.#style;
    const reaches = s =>
      s.b[0] >= grid.left - reach - s.left && s.a[0] <= grid.right + reach + s.left &&
      Math.max(s.a[1], s.b[1]) >= grid.top - reach - s.left && Math.min(s.a[1], s.b[1]) <= grid.bottom + reach + s.left;
    const bands = { bed: [], heads: [], wires: [] };
    const add = (role, rings, masks) => {
      if (wanted.includes(role)) bands[role].push(...cut(rings.map(polygon), masks));
    };
    const polygon = ring => {
      const clean = grid.contour(ring);
      clean.push(clean[0]);
      return [clean];
    };
    const steel = style.railWidth / 2, thread = style.wireWidth / 2;
    const strip = (s, w, offset = 0) => band(s, 0, s.length, offset - w, offset + w);
    const wedge = (a, b) => {
      const ring = hull([...a, ...b]);
      return ring.length >= 3 ? [ring] : [];
    };
    // Closes the gap on the outer side of a bend, for each of the strips.
    const close = (a, b) => {
      const masks = a.masks === b.masks ? a.masks : [...a.masks, ...b.masks];
      const half = (arm, side) => section(arm, (side * arm.gauge) / 2, steel);
      add('bed', wedge(section(a, 0, a.half), section(b, 0, b.half)), masks);
      add('heads', [...wedge(half(a, -1), half(b, 1)), ...wedge(half(a, 1), half(b, -1))], masks);
      if (a.wire && b.wire) add('wires', wedge(section(a, 0, thread), section(b, 0, thread)), masks);
    };
    const nodes = new Map();
    for (const { gauge, half, wire, pieces, masks: hidden, where } of this.#tracks) {
      const near = pieces.filter(reaches);
      if (!near.length) continue;
      for (const span of [style.railWidth, style.wireWidth, gauge - style.railWidth]) grid.checkSpan(span, where);
      const masks = hidden.flatMap(({ pieces, half }) => pieces.flatMap((s, i) => [
        strip(s, half),
        ...(i ? wedge(section(armOf(pieces[i - 1], true), 0, half), section(armOf(s, false), 0, half)) : []),
      ])).map(polygon);
      for (const s of near.toSorted(byPlace)) {
        add('bed', [strip(s, half)], masks);
        add('heads', [strip(s, steel, -gauge / 2), strip(s, steel, gauge / 2)], masks);
        if (wire) add('wires', [strip(s, thread)], masks);
      }
      const arm = (i, last) => ({ ...armOf(pieces[i], last), gauge, half, wire, masks });
      for (let i = 1; i < pieces.length; i++) if (reaches(pieces[i - 1]) || reaches(pieces[i])) close(arm(i - 1, true), arm(i, false));
      pieces.forEach((s, i) => {
        if (!reaches(s)) return;
        for (const last of [false, true]) {
          const one = arm(i, last), key = nodeName([one.place[0], -one.place[1]]);
          if (!nodes.has(key)) nodes.set(key, []);
          nodes.get(key).push({ ...one, track: where, tip: i === (last ? pieces.length - 1 : 0) });
        }
      });
    }
    // Where a track ends, it goes on in all others that lead away from it, as at a switch.
    for (const arms of nodes.values())
      arms.forEach((a, i) => {
        for (const b of arms.slice(i + 1))
          if ((a.tip || b.tip) && a.x * b.x + a.y * b.y < 0 && (a.track !== b.track || (a.tip && b.tip))) close(a, b);
      });
    const gone = polygonsOf(off);
    for (const role of wanted) {
      if (bands[role].length) bands[role] = sweep(clip.union, bands[role]);
      bands[role] = cut(bands[role], gone);
    }
    bands.wires = cut(bands.wires, polygonsOf(bridgesAbove));
    return bands;
  }

  #draw(name, grid, bands, detail) {
    const style = this.#style;
    const head = ROAD_LIFT + style.railHeight;
    const wire = head + style.wireHeight;
    const tops = { bed: BED_LIFT, heads: head, wires: wire };
    const meshes = {};
    for (const role of roles) {
      const mesh = (meshes[role] = surface(name + '/' + role, style[finish[role]]));
      grid.fill(mesh, meet(bands[role], [grid.box()]), tops[role]);
    }
    if (detail === 'near') {
      grid.walls(meshes.heads, bands.heads, BED_LIFT, head);
      grid.walls(meshes.wires, bands.wires, wire - style.wireWidth, wire);
    }
    return meshes;
  }
}
