import { SpatialIndex, bounds, clamp, frame, polyline, random } from '@map3d/kit';
import { ways } from './map.js';
import { ground } from './peninsula.js';
import { canopy } from './survey.js';

/** Project a house centre onto the nearby street segments to find its likely entrance side. */
function frontage(roads, { at: [x, y], size, yaw }) {
  let curb = Infinity, dx = 0, dy = 0;
  for (const { a, b, width } of roads.near(x, y, 35)) {
    const u = b[0] - a[0], v = b[1] - a[1];
    const t = clamp(((x - a[0]) * u + (y - a[1]) * v) / (u * u + v * v));
    const i = a[0] + t * u - x, j = a[1] + t * v - y;
    const distance = Math.hypot(i, j) - width / 2;
    if (distance < curb) { curb = distance; dx = i; dy = j; }
  }
  const u = dx * Math.cos(yaw) + dy * Math.sin(yaw);
  const v = dy * Math.cos(yaw) - dx * Math.sin(yaw);
  const side = Math.abs(u) > Math.abs(v);
  const turn = side ? -Math.sign(u) * Math.PI / 2 : v < 0 ? Math.PI : 0;
  const [w, d] = side ? [size[1], size[0]] : size;
  return { at: frame([x, y, 0], yaw + turn), w: w / 2, d: d / 2, curb };
}

/** Open the gate onto the street and follow the slope of each garden wall or hedge. */
function boundary(shapes, blocked, at, start, end, front, hedge, height) {
  const width = hedge ? 0.76 : 0.18;
  const paint = hedge ? 'townHedge' : 'townFence';
  const p = (i, j, h) => {
    const [x, y] = at(i, front - j * width, 0);
    return [x, y, ground(x, y) + h];
  };
  for (const u of [start, (start + end) / 2, end]) {
    const [x, y, z] = p(u, 0.5, 0);
    if (z < 0.5 || !blocked.free(x, y, width / 2)) return;
  }
  const a = p(start, 0, height), b = p(end, 0, height), c = p(end, 1, height), d = p(start, 1, height);
  shapes.polygon(paint, [p(end, 0, -0.1), p(start, 0, -0.1), a, b]);
  shapes.polygon(paint, [p(start, 1, -0.1), p(end, 1, -0.1), c, d]);
  shapes.polygon(hedge ? paint : 'townConcrete', [a, d, c, b]);
  blocked.line([a, b], width);
}

const surfaces = ['townLawn', 'townGarden', 'townYard', 'townGranite', 'townLawn', 'townPavers'];

function yard(details, blocked, roads, { box, draw }) {
  const { at, w, d, curb } = frontage(roads, box);
  const shapes = details.at(...box.at);
  const margin = 1.8 + draw() * 2.8, front = Math.max(d + 0.8, Math.min(d + margin + 2.2, curb - 0.85));
  const place = (i, j, lift) => {
    const [x, y] = at(i, j, 0);
    return [x, y, ground(x, y) + lift];
  };
  const lift = 0.029 + draw() * 0.014;
  const inner = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([i, j]) => place(i, j, lift));
  const span = w + margin;
  const outer = [[-span, -d - margin], [span, -d - margin], [span, front], [-span, front]]
    .map(([i, j]) => place(i, j, lift));
  if (outer.some(p => p[2] < 0.4)) return;
  // Soil darkens the feet of the walls and softens the transition into the plot.
  const material = surfaces[Math.floor(draw() * surfaces.length)];
  for (let k = 0; k < 4; k++) {
    const j = (k + 1) % 4;
    shapes.polygon(material, [inner[k], outer[k], outer[j], inner[j]], ['townSoil', [0.83, 0.1, 0.1, 0.83]]);
  }
  if (curb < d + 1 || curb > d + 15) return;
  const halfway = place(0, (d + curb) / 2, 0);
  if (!blocked.free(halfway[0], halfway[1], 0.55)) return;
  const drive = [place(-1.35, d, 0.057), place(1.35, d, 0.057), place(1.35, curb + 0.35, 0.057), place(-1.35, curb + 0.35, 0.057)];
  shapes.polygon(draw() < 0.55 ? 'townGranite' : 'townYard', drive);
  blocked.line([place(0, d, 0), place(0, curb, 0)], 2.7);
  if (front < d + 1.3 || draw() < 0.14) return;
  const hedge = draw() < 0.57, height = (hedge ? 1.28 : 0.89) + draw() * 0.54;
  const gate = hedge ? 1.85 : 1.58;
  boundary(shapes, blocked, at, -span, -gate, front, hedge, height);
  boundary(shapes, blocked, at, gate, span, front, hedge, height);
}

/** Look for tree cover on the surface survey outside buildings, roadways and mapped woods. */
export function gardens(details, blocked, streets, yards) {
  const roads = new SpatialIndex(30);
  for (const { line, width } of streets) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    roads.add({ a, b, width }, bounds([a, b]));
  }
  for (const lot of yards) {
    const [w, d] = lot.box.size;
    if (w * d >= 42 && w * d < 800) yard(details, blocked, roads, lot);
  }
  for (const { tags, line, holes } of ways) {
    if (tags.landuse === 'forest' || ['wood', 'scrub', 'wetland', 'beach'].includes(tags.natural)) blocked.area([line, ...holes]);
  }
  const draw = random(6182);
  function tree(x, y, height) {
    const z = ground(x, y);
    if (z < 0.52 || !blocked.free(x, y, 1.8)) return false;
    const near = Math.hypot(x, y) < 1100 && draw() < 0.2;
    const model = near ? (draw() > 0.24 ? 'localBirch' : 'localPine') : 'localCrown';
    const tall = clamp(height / 11.5, 0.5, 1.58);
    const size = Math.sqrt(tall) * ((near ? 1.09 : 0.77) + draw() * 0.19);
    details.plant(model, [x, y, z - 0.12], draw() * 2 * Math.PI, [size, size, tall], 0.06);
    blocked.circle([x, y], 2.7 * size);
    return true;
  }
  // Street trees also occupy the gaps between blocks, beyond individual gardens.
  for (const { line, width } of streets) {
    const path = polyline(line);
    for (let s = 5; s < path.length; s += 13) {
      const { at, yaw } = path.at(s);
      if (Math.hypot(...at) > 1850) continue;
      const point = frame(at, yaw);
      for (const side of [-1, 1]) {
        const [x, y] = point(side * (width / 2 + 2.4 + draw() * 2.4), 0, 0);
        const h = canopy(x, y);
        if (h >= 4) tree(x, y, h);
      }
    }
  }
  for (const { box: { at: [x, y], size: [w, d], yaw } } of yards) {
    if (Math.hypot(x, y) > 2200) continue;
    const point = frame([x, y, 0], yaw);
    let planted = false;
    for (let k = 0; k < 4; k++) {
      const sign = k % 2 ? -1 : 1;
      const [u, v] = k < 2 ? point((draw() - 0.5) * w, sign * (d / 2 + 3 + draw() * 4), 0)
        : point(sign * (w / 2 + 3 + draw() * 4), (draw() - 0.5) * d, 0);
      const h = canopy(u, v);
      if (!planted && (h > 4 || (k >= 2 && draw() < 0.4))) planted = tree(u, v, h > 4 ? h : 5 + draw() * 3);
      else if (draw() < 0.17 && blocked.free(u, v, 1.35) && ground(u, v) > 0.5) {
        const size = 0.6 + draw() * 0.39;
        details.plant('localShrub', [u, v, ground(u, v) - 0.12], draw() * 6.28, [size, size, size]);
        blocked.circle([u, v], size * 1.6);
      }
    }
  }
}
