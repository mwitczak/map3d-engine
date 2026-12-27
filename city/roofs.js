import { earcut } from './earcut.js';
import { OPEN, quad, reach, spend, split, surface } from './shape.js';
import { broken, wingProfile } from './wings.js';

/**
 * Axes and extents of a roof over a counter-clockwise outline. A direction of
 * the slope comes before `across`, then the shared ridge, then the longest edge.
 */
export function roofFrame(outer, direction, acrossEdge, ridge, surveyed = false) {
  let front = 0, length = 0, longest = 0, ux = 1, uy = 0;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i], b = outer[(i + 1) % outer.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    const weight = surveyed ? Math.round(dx * 100) ** 2 + Math.round(dy * 100) ** 2 : d;
    if (weight > longest) {
      longest = weight;
      front = i;
      length = d;
      ux = dx / d;
      uy = dy / d;
    }
  }
  if (direction !== undefined) {
    ux = Math.cos(direction);
    uy = Math.sin(direction);
  } else if (acrossEdge) {
    [ux, uy] = [-uy, ux];
  } else if (ridge) {
    [ux, uy] = ridge.axis;
  }
  const along = ([x, y]) => x * ux + y * uy;
  const across = ([x, y]) => y * ux - x * uy;
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  if (ridge?.extent) {
    [u0, u1] = ridge.extent.along;
    [v0, v1] = ridge.extent.across;
  } else {
    for (const p of outer) {
      u0 = Math.min(u0, along(p));
      u1 = Math.max(u1, along(p));
      v0 = Math.min(v0, across(p));
      v1 = Math.max(v1, across(p));
    }
  }
  const width = v1 - v0, span = u1 - u0;
  const compact = Math.max(width, span) < 1.5 * Math.min(width, span);
  const houseShape = compact && (!ridge || ridge.extent) ? 'hipped' : 'gabled';
  return { front, length, ux, uy, along, across, u0, u1, v0, v1, width, span, houseShape };
}

/** The style's rules for a guessed roof. Any measured fact about the roof switches them off. */
export function inferredRoof({ roof }, style) {
  if (roof.assumed && roof.height === undefined && roof.slope === undefined &&
    roof.direction === undefined && roof.orientation === undefined) return style.inferredRoof;
}

/** Eaves height, roof planes (heights above the eaves) and the longest edge of one building. */
export function roofProfile(outer, building, style, base, rings = [outer, ...(building.holes ?? [])]) {
  const inferred = inferredRoof(building, style);
  const r = building.roof;
  const frame = roofFrame(
    outer,
    r.direction === undefined ? undefined : -r.direction,
    r.orientation === 'across',
    r.ridge,
    !!building.layout && r.orientation !== undefined
  );
  const { front, length, ux, uy, along, across, u0, u1, v0, v1, width, span } = frame;
  const resolved = !!building.layout;
  const height = Math.max(resolved ? 0 : 2, building.height ?? building.wallHeight ?? building.levels * style.storeyHeight);
  const flatFrame = { ux, uy, u0, u1, v0, v1, width, span, rise: 0, shape: 'flat' };
  const flat = { eaves: base + height, planes: [], front, frame: flatFrame };
  if (inferred && building.levels >= inferred.flatFromLevel) return flat;
  const shape = r.shape === 'pitched' ? frame.houseShape : r.shape;
  if (shape === 'flat' || length < 0.01 || Math.min(width, span) < 0.01) return flat;
  const single = shape === 'skillion';
  const slope = r.slope ?? style.roofSlope;
  const run = width * (single ? 1 : 0.5);
  // A total height includes the roof.
  const total = building.height !== undefined;
  const rise = Math.min(
    r.height ?? Math.min(inferred?.maxRise ?? 8, slope * run),
    total ? height - (resolved ? (building.minHeight ?? 0) : 2) : Infinity
  );
  if (!(rise > 0)) return flat;
  const eaves = flat.eaves - (total ? rise : 0);
  const top = { ux, uy, u0, u1, v0, v1, width, span, rise, shape };
  if ((r.wings ?? resolved) && !r.ridge?.extent && r.direction === undefined && r.orientation === undefined &&
      ['gabled', 'hipped', 'halfHipped'].includes(shape)) {
    const wings = wingProfile(rings, frame, shape, rise, r.break, r.height === undefined ? slope : Infinity);
    if (wings) return { eaves: flat.eaves - (total ? wings.rise : 0), planes: [wings.height], wings, front,
      frame: { ...top, rise: wings.rise } };
  }
  const planes = [p => ((v1 - across(p)) / run) * rise];
  if (!single) planes.push(p => ((across(p) - v0) / run) * rise);
  if (!single && shape !== 'gabled') {
    const end = shape === 'hipped' || shape === 'halfHipped' ? Math.min(run, span / 2) : span / 2;
    const low = shape === 'halfHipped' ? 0.55 * rise : 0;
    planes.push(p => low + ((u1 - along(p)) / end) * rise, p => low + ((along(p) - u0) / end) * rise);
    if (shape === 'dome') {
      const lower = planes.splice(0);
      for (const f of lower) planes.push(p => f(p) * 1.65, p => rise * 0.5 + f(p) * 0.5);
    }
  }
  return { eaves, planes: broken(planes, rise, r.break), front, frame: top, resolved: resolved || !!r.break };
}

function fan(mesh, points) {
  const start = mesh.vertices.length;
  const [x, y] = points[0];
  for (let i = 2; i < points.length; ++i) {
    const [a, b] = points[i - 1], [c, d] = points[i];
    if ((a - x) * (d - y) - (b - y) * (c - x) <= 1e-10) continue;
    mesh.indices.push(start, start + i - 1, start + i);
  }
  if (mesh.indices.at(-1) >= start) mesh.vertices.push(...points);
}

/** Fills the mesh with the roof surface: the lowest of the planes over the outline. */
export function cover(mesh, rings, roof) {
  if (roof.wings) {
    for (const facet of roof.wings.facets) fan(mesh, facet.map(([x, y, z]) => [x, y, z + roof.eaves]));
    return;
  }
  const points = [], holes = [];
  for (const ring of rings) {
    if (points.length) holes.push(points.length);
    for (const p of ring) points.push(p);
  }
  const indices = earcut(points.flat(), holes);
  const { planes, eaves } = roof;
  if (!planes.length) {
    mesh.vertices = points.map(([x, y]) => [x, y, eaves]);
    mesh.indices = indices;
    return;
  }
  // Clip a convex plan as one face. This avoids an artificial diagonal through each roof plane.
  const convex = roof.resolved && !holes.length && !hollowsOrReflex(points);
  for (let i = 0; i < indices.length; i += convex ? indices.length : 3) {
    const triangle = convex ? points : indices.slice(i, i + 3).map(j => points[j]);
    for (const f of planes) {
      let face = triangle;
      for (const other of planes) {
        if (other !== f) face = split(face, p => f(p) - other(p), 0)[0];
        if (face.length < 3) break;
      }
      if (face.length < 3) continue;
      if (roof.resolved) {
        fan(mesh, face.map(p => [p[0], p[1], eaves + f(p)]));
        continue;
      }
      const start = mesh.vertices.length;
      for (const p of face) mesh.vertices.push([p[0], p[1], eaves + f(p)]);
      for (let j = 2; j < face.length; j++) mesh.indices.push(start, start + j - 1, start + j);
    }
  }
}

function hollowsOrReflex(points) {
  return points.some(([x, y], i) => {
    const [u, v] = points.at(i - 1), [s, t] = points[(i + 1) % points.length];
    return (x - u) * (t - y) < (y - v) * (s - x);
  });
}

/**
 * One wall from `bottom` up to the roof. `near` tells the height of the ground and of an overhang,
 * and whether another wall meets this one at either end.
 */
export function wall(mesh, a, b, bottom, roof, near) {
  const { eaves, planes } = roof;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const overhang = near.over(a, b);
  const face = (...corners) => {
    if (near.cut) {
      near.cut(...corners);
      return;
    }
    quad(mesh, ...corners);
    for (const [x, y, z] of corners) {
      const u = Math.hypot(x - a[0], y - a[1]);
      mesh.creases.push([reach(z - near.ground), reach(overhang - z), near.left ? reach(u) : OPEN, near.right ? reach(length - u) : OPEN]);
    }
  };
  if (roof.wings) {
    const points = roof.wings.boundary(a, b);
    for (let i = 1; i < points.length; ++i) {
      const l = points[i - 1], r = points[i];
      face([...l, bottom], [...r, bottom], [...r, eaves + roof.wings.height(r)], [...l, eaves + roof.wings.height(l)]);
    }
    return;
  }
  if (!planes.length) {
    face([...a, bottom], [...b, bottom], [...b, eaves], [...a, eaves]);
    return;
  }
  for (const f of planes) {
    let lo = 0, hi = 1;
    for (const other of planes) {
      if (f === other) continue;
      const da = f(a) - other(a);
      const db = f(b) - other(b);
      if (da === 0 && db === 0) {
        if (planes.indexOf(f) > planes.indexOf(other)) hi = 0;
      } else if (da >= 0 && db >= 0) hi = 0;
      else if (da > 0) lo = Math.max(lo, da / (da - db));
      else if (db > 0) hi = Math.min(hi, da / (da - db));
      if (hi <= lo) break;
    }
    if (hi <= lo) continue;
    const at = u => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    const l = at(lo), r = at(hi);
    // At a hip corner two computed planes can differ by a rounding error.
    // The encoder sees identical f32 endpoints and cannot draw that sliver.
    if (roof.resolved && Math.fround(l[0]) === Math.fround(r[0]) && Math.fround(l[1]) === Math.fround(r[1])) continue;
    face([...l, bottom], [...r, bottom], [...r, eaves + f(r)], [...l, eaves + f(l)]);
  }
}

/** Up to two chimneys on the widest roof triangles, turned along the longest edge. */
export function chimneys(meshes, id, roof, profile, shell, body, coping, budget) {
  const halfWidth = 0.82, halfDepth = 0.44, capScale = 1.18;
  const clearance = capScale * Math.hypot(halfWidth, halfDepth) + 0.05;
  const candidates = [];
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const vertex = i => roof.vertices[roof.indices[i]];
  for (let i = 0; i < roof.indices.length; i += 3) {
    const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
    const u = distance(b, c), v = distance(c, a), w = distance(a, b);
    const perimeter = u + v + w;
    const twice = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
    if (twice <= 40) continue;
    const radius = twice / perimeter;
    if (radius < clearance) continue;
    const centre = k => (u * a[k] + v * b[k] + w * c[k]) / perimeter;
    candidates.push({ x: centre(0), y: centre(1), radius });
  }
  if (!candidates.length) return;
  candidates.sort((a, b) => b.radius - a.radius);
  const first = candidates[0];
  const second = candidates.find(({ x, y }) => Math.hypot(x - first.x, y - first.y) >= 10);
  const a = shell[profile.front], b = shell[(profile.front + 1) % shell.length];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const walls = surface(id + '/chimneys', body);
  const caps = surface(id + '/caps', coping);
  for (const { x, y } of second ? [first, second] : [first]) {
    spend(budget, 30);
    const corner = (u, v) => {
      const xy = [x + u * dx - v * dy, y + u * dy + v * dx];
      const rise = profile.planes.length ? Math.min(...profile.planes.map(f => f(xy))) : 0;
      return [...xy, profile.eaves + rise - 0.02];
    };
    const base = [
      corner(-halfWidth, -halfDepth),
      corner(halfWidth, -halfDepth),
      corner(halfWidth, halfDepth),
      corner(-halfWidth, halfDepth),
    ];
    const top = Math.max(...base.map(p => p[2])) + 1.1;
    const rim = base.map(([u, v]) => [u, v, top]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      quad(walls, base[i], base[j], rim[j], rim[i]);
    }
    const cap = rim.map(([u, v]) => [x + capScale * (u - x), y + capScale * (v - y), top]);
    quad(caps, cap[0], cap[1], cap[2], cap[3]);
  }
  meshes.push(walls, caps);
}
