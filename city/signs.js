import { earcut } from './earcut.js';

// Front elevations are drawn on a 100 × 100 grid, from top left. The driver
// looks along -X. Instance scales Y and Z give the actual width and height.
// Keep a small physical separation between colours even on very small panels.
const back = -0.02;
const layer = 0.0015;
const id = key => 'sign-' + key;
const round = value => Math.round(value * 1e6) / 1e6;
const point = (x, y, depth) => [round(depth), round((x - 50) / 100), round((50 - y) / 100)];

function outline(kind, args, segments) {
  const [x, y, w, h, r = 0] = args;
  if (kind === 'rect') return r
    ? [x + r,y, x+w-r,y, x+w,y+r, x+w,y+h-r, x+w-r,y+h, x+r,y+h, x,y+h-r, x,y+r]
    : [x,y, x+w,y, x+w,y+h, x,y+h];
  if (kind === 'poly') return args;
  if (kind !== 'disk') throw new RangeError('Unknown panel outline ' + kind);
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = i * 2 * Math.PI / segments;
    pts.push(x + Math.cos(a) * w, y + Math.sin(a) * (h ?? w));
  }
  return pts;
}

// Join strokes by extending the ends a fraction of their width. All strokes
// of one letter share a material and depth.
function stroke(width, pts, polygon) {
  for (let i = 2; i < pts.length; i += 2) {
    const [x, y, u, v] = pts.slice(i-2, i+2);
    const length = Math.hypot(u-x, v-y);
    if (!length) continue;
    const a = (u-x) * width / (2 * length), b = (v-y) * width / (2 * length);
    const x0 = x - a * 0.65, y0 = y - b * 0.65, x1 = u + a * 0.65, y1 = v + b * 0.65;
    polygon([x0+b,y0-a, x1+b,y1-a, x1-b,y1+a, x0-b,y0+a]);
  }
}

// A caption has cap height 10. Accents and descenders may extend outside it.
function lettering(alphabet, text, [x, y, width, height, weight, tracking], polygon) {
  const chars = Array.from(text.normalize('NFC'), ch => alphabet[ch]);
  if (!chars.length || !chars.every(Boolean)) throw new RangeError('Unknown panel lettering');
  const advance = chars.reduce((n, [w]) => n + w + tracking, -tracking);
  let u = 0;
  for (const [w, ...lines] of chars) {
    for (const line of lines) stroke(weight, line, pts => polygon(pts.map((v, i) =>
      i % 2 ? y + v * height / 10 : x + (v + u) * width / advance)));
    u += w + tracking;
  }
}

/** Add a changing legend to a batch shared by panels with the same ink. */
export function panelText(mesh, alphabet, panel, text, box) {
  const c = Math.cos(panel.yaw), s = Math.sin(panel.yaw);
  const [x, y, z] = panel.at;
  lettering(alphabet, text, box, poly => {
    const i = mesh.vertices.length;
    for (let j = 0; j < 8; j += 2) {
      const along = (poly[j] - 50) * panel.scale[1] / 100;
      mesh.vertices.push([x + c * 0.009 - s * along, y + s * 0.009 + c * along,
        z + (50 - poly[j+1]) * panel.scale[2] / 100]);
    }
    mesh.indices.push(i, i+2, i+1, i, i+3, i+2);
  });
}

function panel(art, commands, value) {
  const groups = new Map();
  function group(color) {
    if (!Object.hasOwn(art.colors, color)) throw new RangeError('Unknown panel colour ' + color);
    if (!groups.has(color)) groups.set(color, []);
    return groups.get(color);
  }
  const metal = group(art.back);
  function polygon(color, pts, depth, base) {
    const front = group(color);
    const p = [];
    for (let i = 0; i < pts.length; i += 2) p.push(point(pts[i], pts[i+1], depth));
    // The usual outlines are convex. A fan keeps the circular rims regular.
    const corners = !base ? earcut(pts, [], 2) : [];
    if (base) for (let i = 2; i < p.length; i++) corners.push(0, i-1, i);
    for (let i = 0; i < corners.length; i += 3) {
      const a = p[corners[i]], b = p[corners[i+1]], c = p[corners[i+2]];
      const nx = (b[1]-a[1]) * (c[2]-a[2]) - (c[1]-a[1]) * (b[2]-a[2]);
      if (Math.abs(nx) < 1e-10) continue;
      const face = nx > 0 ? [a, b, c] : [a, c, b];
      front.push(face);
      if (base) metal.push(face.map(([,y,z]) => [back,y,z]).reverse());
    }
    if (base) for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i+1) % p.length];
      const d = [back,a[1],a[2]], e = [back,b[1],b[2]];
      metal.push([a,b,d], [d,b,e]);
    }
  }

  let depth = -1, previous;
  function draw(rows, transform, level) {
    if (level > 4 || !Array.isArray(rows)) throw new RangeError('Invalid panel symbol');
    for (const [kind, color, ...args] of rows) {
      if (kind === 'use') {
        const [x, y, w, h, angle = 0] = args;
        const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
        draw(art.symbols[color], (u, v) => transform(x + w * (50 + (u-50)*c - (v-50)*s) / 100,
          y + h * (50 + (u-50)*s + (v-50)*c) / 100), level+1);
        continue;
      }
      const base = depth === -1;
      if (color !== previous) depth++;
      previous = color;
      const fill = pts => {
        const out = [];
        for (let i = 0; i < pts.length; i += 2) out.push(...transform(pts[i], pts[i+1]));
        polygon(color, out, depth * layer, base);
      };
      if (kind === 'line') stroke(args[0], args.slice(1), fill);
      else if (kind === 'word') lettering(art.alphabet, args[0].replace('#', value), args.slice(1), fill);
      else fill(outline(kind, args, kind === 'disk' && args[2] < 15 ? 12 : art.segments));
    }
  }
  draw(commands, (x, y) => [x,y], 0);
  return { parts: Array.from(groups, ([color, triangles]) => ({
    ...part('facets', color, [0,0,0], [1,1,1]), triangles,
  })) };
}

function part(shape, color, center, size) {
  return { shape, material: id(color), center, size, yaw: 0, tilt: 0, repeat: 1, taper: 1 };
}

/** Compile once per pack. All placements of a sign, including different sizes,
 * can use the same GPU model. Only captions with site-specific text are meshes. */
export function signModels(art) {
  if (!Number.isInteger(art.segments) || art.segments < 8 || art.segments > 64)
    throw new RangeError('Invalid panel resolution');
  const materials = {}, finishes = {}, models = {};
  for (const [key, { reflective, ...material }] of Object.entries(art.colors)) {
    materials[id(key)] = material;
    if (reflective) finishes[id(key)] = 'retroreflective';
  }
  const d = art.diameter;
  models[id('post')] = { parts: [
    { ...part('stem', art.back, [0,0,0.5], [d,d,1]), sides: 8 },
    part('box', art.back, [0,0,0.994], [d,d,0.012]),
  ] };
  for (const [key, { face, variants }] of Object.entries(art.panels)) {
    if (variants) for (const text of variants) models[id(key + '-' + text)] = panel(art, face, text);
    else models[id(key)] = panel(art, face, '');
  }
  return { materials, finishes, models };
}
