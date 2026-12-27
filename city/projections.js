import { supported } from './relief.js';

const SLAB = 0.13;

function clear(drawing, side, l, r, depth, low, high, inside) {
  const { at, ux, uy } = side;
  const [x, y] = at((l + r) / 2, (inside ? -1 : 1) * depth / 2, 0);
  const box = { x, y, ux, uy, w: r - l, d: depth - 0.002 };
  if (!supported(box, drawing.volume.rings, inside)) return false;
  return !drawing.context?.buildings.some(({ rings, building, profile, base }) =>
    base + (building.minHeight ?? 0) < high && profile.eaves + profile.frame.rise > low && !supported(box, rings, false));
}

function parapet(d, at, op, l, r, depth, low, top, inset) {
  const rail = op.secondaryMaterial ?? op.material;
  const front = inset ? 0.038 : depth;
  if (!d.near || d.reduction >= 6 || op.style !== 'railing') {
    d.panel('balconies', op.material, at, l, r, front, low, top);
    if (d.near && d.reduction < 6) {
      d.quad('rails', rail, at(l, front, top), at(r, front, top), at(r, front - 0.1, top), at(l, front - 0.1, top));
      if (!inset) for (const [u, a, b] of [[l, 0, depth], [r, depth, 0]])
        d.quad('balconies', op.material, at(u, a, low), at(u, b, low), at(u, b, top), at(u, a, top));
    }
    return;
  }
  // Narrow uprights are concentrated in the close tier. The rail and slab
  // have thickness even from a low camera. Exclude hidden faces at the wall.
  const posts = d.high && d.reduction < 2 ? Math.max(3, Math.round((r - l) / 0.7) + 1) : 2;
  d.panel('rails', rail, at, l, r, front, top - 0.074, top);
  if (d.high) d.quad('rails', rail, at(l, front, top), at(r, front, top), at(r, front - 0.075, top), at(l, front - 0.075, top));
  if (d.high) d.panel('rails', rail, at, l, r, front - 0.012, low + 0.38, low + 0.43);
  for (let i = 0; i < posts; ++i) {
    const x = l + 0.03 + (r - l - 0.06) * i / (posts - 1);
    d.panel('rails', rail, at, x - 0.036, x + 0.036, front - 0.018, low, top - 0.074);
    if (d.high)
      d.quad('rails', rail, at(x, front - 0.065, low), at(x, front, low), at(x, front, top), at(x, front - 0.065, top));
  }
  if (!inset) for (const [u, a, b] of [[l, 0, depth], [r, depth, 0]])
    d.quad('rails', rail, at(u, a, top - 0.085), at(u, b, top - 0.085), at(u, b, top), at(u, a, top));
}

function recess(d, side, op, cell, l, r, depth, low, top) {
  const { at } = side;
  side.holes.push({ l, r, low, top });
  d.panel('recesses', op.material, at, l, r, -depth, low, top);
  for (const [x, a, b] of [[l, 0, -depth], [r, -depth, 0]]) {
    d.quad('returns', op.material, at(x, a, low), at(x, b, low), at(x, b, top), at(x, a, top));
  }
  d.quad('slabs', op.material, at(l, 0, low), at(r, 0, low), at(r, -depth, low), at(l, -depth, low));
  d.quad('soffits', op.material, at(l, -depth, top), at(r, -depth, top), at(r, 0, top), at(l, 0, top));
}

// On a stack of aligned loggias the middle view keeps the whole inset, including
// the top and bottom, with one continuous pair of returns and individual spandrels.
export function closeRecesses(d, side) {
  for (const stack of side.stacks.values()) {
    for (let i = 0, end; i < stack.length; i = end) {
      const { op, cell, l, r, front, low } = stack[i];
      end = i + 1;
      while (!d.near && end < stack.length && stack[end].cell.floor === stack[end - 1].cell.floor + 1 &&
          Math.abs(stack[end].low - stack[end - 1].top) < 0.8) ++end;
      if (d.far) {
        const high = stack[end - 1].top, at = side.at;
        if (op.op === 'recess') d.panel('recesses', op.material, at, l, r, 0.03 * d.layerScale, low, high);
        else if (end === i + 1) continue;
        else if (high - low < 12 && l > 4 && r < side.length - 4)
          d.panel('balconies', op.material, at, l, r, 0.032 * d.layerScale, low, high);
        else {
          for (const [x, a, b] of [[l, 0, front], [r, front, 0]])
            d.quad('balconies', op.material, at(x, a, low), at(x, b, low), at(x, b, high), at(x, a, high));
        }
        continue;
      }
      recess(d, side, op, cell, l, r, front, low, stack[end - 1].top);
      for (let j = i; j < end; j++) {
        const { low, top } = stack[j];
        const from = j === i ? low : stack[j - 1].top;
        parapet(d, side.at, op, l, r, front, from, low + Math.min(1.02, (top - low) * 0.44), true);
      }
    }
  }
}

function balcony(d, side, op, cell, l, r, depth, low, top) {
  const { at } = side;
  if (op.style === 'enclosed') {
    d.box('bays', op.material, at, l, r, 0, depth, low, cell.ceiling - 0.09);
    cell.depth = depth;
    cell.wall = op.material;
    return;
  }
  const floor = low + SLAB;
  if (!d.near) {
    // At range the slab edge and spandrel read as one surface.
    d.quad('slabs', op.material, at(l, depth, floor), at(r, depth, floor), at(r, 0, floor), at(l, 0, floor));
    d.panel('balconies', op.material, at, l, r, depth, low, top);
    return;
  }
  d.quad('slabs', op.material, at(l, depth, floor), at(r, depth, floor), at(r, 0, floor), at(l, 0, floor));
  d.quad('slabs', op.material, at(l, 0, low), at(r, 0, low), at(r, depth, low), at(l, depth, low));
  d.panel('slabs', op.material, at, l, r, depth, low, floor);
  if (d.near && d.high) for (const [u, a, b] of [[l, 0, depth], [r, depth, 0]])
    d.quad('slabs', op.material, at(u, a, low), at(u, b, low), at(u, b, floor), at(u, a, floor));
  parapet(d, at, op, l, r, depth, floor, top, false);
}

/** Apply a resolved operation to an actual fitted opening. Return insets to the
 * wall cutter and the new depth to the panel allocator before either emits geometry. */
export function project(d, side, cell, op) {
  const { at, face } = side;
  if (!op || (op.faces && !op.faces.includes(face.role)) ||
      cell.floor < op.firstFloor || (cell.floor - op.firstFloor) % op.every) return;
  const [dx, dy, dz] = op.offset;
  const [w, depth, h] = op.size;
  if (op.op === 'column') {
    // Section columns are the two supports of an accepted canopy. Keep
    // both out of the doorway and seat their tops on the actual underside.
    const cover = cell.cover;
    if (!cover || dy < 0 || dy + depth > cover.front) return;
    const low = (cell.floor ? cell.bottom : cell.threshold) + dz;
    if (low >= cover.low || low + h < cover.low || low < cell.threshold) return;
    for (const [i, l] of [cover.l + op.clearance + dx, cover.r - op.clearance - w - dx].entries()) {
      const r = l + w;
      if (l < cover.l || r > cover.r || (l < cell.r && r > cell.l)) continue;
      if (d.admit(op, [face.ring, face.edge, cell.floor, cell.slot, i].join('/')))
        d.box('columns', op.material, at, l, r, dy, dy + depth, low, cover.low, { bottom: false, top: false });
    }
    return;
  }
  const inset = op.op === 'recess', mid = cell.u + dx;
  const half = Math.min(w * 0.5, cell.width * 0.5 - op.clearance - Math.abs(dx));
  const l = mid - half, r = mid + half, front = depth + dy;
  if (half < 0.12 || front <= 0.01 || l < cell.span[0] || r > cell.span[1]) return;
  let low = cell.bottom + dz;
  if (op.op === 'canopy' || op.op === 'box') low = cell.high + 0.075 + dz;
  if (inset) low += 0.03;
  const top = Math.min(cell.ceiling - 0.045, low + h);
  if (top - low < 0.05 || low < cell.bottom - 0.2) return;
  const access = cell.role === 'balcony' && op.op === 'balcony' && op.style !== 'enclosed';
  const threshold = low + SLAB + 0.02;
  if (access && (threshold < cell.bottom || threshold >= cell.high - 0.2)) return;
  if ((inset || op.style === 'enclosed') && (l + 0.04 > cell.l || r - 0.04 < cell.r || cell.low <= low || (inset && cell.high >= top))) return;
  if (!clear(d, side, l, r, front, low, top, inset)) return;
  if (!d.admit(op, [face.ring, face.edge, cell.floor, cell.slot].join('/'))) return;
  // Only bays with an actual balcony need a door. Keep the lintel aligned
  // with the other windows and the sill just above the walking surface.
  if (access) cell.low = threshold;
  if (inset || (d.far && op.op === 'balcony')) {
    if (inset) cell.wall = op.material;
    if (!d.far) cell.depth = -front;
    const key = JSON.stringify([op.key, l, r]);
    if (!side.stacks.has(key)) side.stacks.set(key, []);
    side.stacks.get(key).push({ op, cell, l, r, front, low, top: d.far ? cell.ceiling : top });
    return;
  }
  switch (op.op) {
    case 'balcony':
      balcony(d, side, op, cell, l, r, front, low, top);
      break;
    case 'canopy':
      cell.cover = { l, r, front, low };
      if (d.near) d.box('canopies', op.material, at, l, r, 0, front, low, top);
      else {
        d.quad('canopies', op.material, at(l, front, top), at(r, front, top), at(r, 0, top), at(l, 0, top));
        d.panel('canopies', op.material, at, l, r, front, low, top);
      }
      if (d.near && op.secondaryMaterial)
        d.panel('fascia', op.secondaryMaterial, at, l, r, front + 0.012, low + 0.02, top - 0.02);
      break;
    default:
      d.box('fixtures', op.material, at, l, r, dy, front, low, top);
  }
}
