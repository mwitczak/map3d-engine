import { GeometryLimitError, MAX_INDICES, OPEN, quad, spend } from './shape.js';

const MAX_PANES = 16;
const MAX_SECTIONS = 128;
const same = (a, b) => Math.abs(a - b) < 1e-6;

/** Keep complete sections where possible. If a single section is too wide, shorten
 * it symmetrically around the entrance or stair. Never stretch a bay to fill a gap. */
export function fitBays(band, length, rows) {
  const available = length - band.margin * 2;
  if (available <= 0) return [];
  let pattern = band.pattern;
  const span = () => pattern.reduce((sum, b) => sum + b.width, 0);
  let width = span();
  if (width * 0.82 > available) {
    const centre = pattern.findIndex(b => ['entrance', 'stair', 'door'].includes(b.role));
    const i = centre < 0 ? Math.floor(pattern.length / 2) : centre;
    let a = i, b = i;
    width = pattern[i].width;
    if (width * 0.82 > available) return [];
    for (let n = 1; n < pattern.length; ++n) {
      for (const j of [i - n, i + n]) {
        if (j < 0 || j >= pattern.length || j < a - 1 || j > b + 1) continue;
        if ((width + pattern[j].width) * 0.82 > available) continue;
        width += pattern[j].width;
        a = Math.min(a, j);
        b = Math.max(b, j);
      }
    }
    pattern = pattern.slice(a, b + 1);
  }
  const pitch = band.repeat === 'fit' ? band.nominalBay * pattern.length : width;
  let count = band.repeat === 'once' ? 1 : Math.max(1, Math.round(available / pitch));
  count = Math.min(MAX_SECTIONS, count, Math.floor(available / (0.82 * width) + 1e-9));
  if (count * pattern.length * rows * 6 > MAX_INDICES) throw new GeometryLimitError('Too many planned bays on one wall');
  const scale = Math.min(band.repeat === 'once' ? 1 : 1.18, available / (count * width));
  const pad = (available - width * count * scale) * (band.align === 'start' ? 0 : band.align === 'end' ? 1 : 0.5);
  const bays = [];
  let x = band.margin + pad;
  for (let section = 0; section < count; ++section) for (const bay of pattern) {
    const w = bay.width * scale;
    bays.push({ bay, section, left: x, right: x + w, u: x + w / 2, width: w });
    x += w;
  }
  return bays;
}

function adjacent(a, b) {
  return a.grid && a.grid === b.grid && a.wall === b.wall && a.depth === b.depth &&
    a.role === b.role && a.slot + 1 === b.slot && a.span === b.span && same(a.low, b.low) &&
    same(a.high, b.high) && same(a.r - a.l, b.r - b.l) && a.r < b.l;
}

// Subpixel width differences may share a distant panel. Never widen a pane,
// move its centre, or bridge a door, missing bay or interrupted exposure.
function distantRow(row) {
  for (let i = 0, j; i < row.length; i = j) {
    const p = row[i];
    j = i + 1;
    if (p.role !== 'window' || !p.grid) continue;
    let half = p.half;
    while (j < row.length && row[j].role === p.role && row[j].grid === p.grid && row[j].wall === p.wall &&
        row[j].span === p.span && row[j].slot === row[j - 1].slot + 1 && Math.abs(p.half - row[j].half) < 0.17) {
      half = Math.min(row[j].half, half);
      ++j;
    }
    for (let k = i; k < j; k++) {
      row[k].l = row[k].u - half;
      row[k].r = row[k].u + half;
    }
  }
}

function horizontal(row) {
  const blocks = [];
  for (let j = 0, end; j < row.length; j = end) {
    const start = row[j];
    end = j + 1;
    while (end < row.length && end - j < MAX_PANES && adjacent(row[end - 1], row[end]) &&
        (end === j + 1 || same(row[end].l - row[end - 1].l, row[j + 1].l - start.l))) ++end;
    blocks.push({ ...start, right: row[end - 1].r, xStep: row[end - 1 === j ? j : j + 1].l - start.l || start.r - start.l,
      top: start.high, rows: 1, step: start.high - start.low });
  }
  return blocks;
}

function write(drawing, side, p) {
  const { at, crease } = side;
  const { l, low, right, top, grid, wall, depth } = p;
  const d = depth + drawing.openingDepth(grid);
  const a = at(l, d, low), b = at(right, d, low), c = at(right, d, top), e = at(l, d, top);
  if ((Math.fround(a[0]) === Math.fround(b[0]) && Math.fround(a[1]) === Math.fround(b[1])) ||
      Math.fround(low) >= Math.fround(top)) throw new RangeError('Indistinguishable opening in ' + drawing.id);
  if (!grid) {
    drawing.quad(p.role === 'door' ? 'doors' : 'windows', p.glass, a, b, c, e);
    return;
  }
  const mesh = drawing.grid(grid + '/' + wall, [side.face.ring, side.face.edge, p.floor, p.slot]);
  spend(drawing.budget, 6);
  quad(mesh, a, b, c, e);
  mesh.creases.push(crease(l, low), crease(right, low), crease(right, top), crease(l, top));
  // The unindexed pair is part of the existing six-vertex window-panel encoding.
  mesh.vertices.push(at(p.r, d, p.high), at(l + p.xStep, d, low + p.step));
  mesh.creases.push([OPEN, OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN, OPEN]);
}

/** A run ends on a material, spacing, exposure, occupancy or depth change. No large
 * backing panel spans a door, a recess, a hidden interval or an irregular floor. */
export function emitPanels(drawing, side, rows) {
  const all = [];
  let previous = new Map();
  for (const row of rows) {
    if (drawing.far) distantRow(row);
    const next = new Map();
    for (const p of horizontal(row)) {
      const key = p.slot, upper = previous.get(key);
      if (p.grid && upper && upper.rows < MAX_PANES && p.grid === upper.grid && p.wall === upper.wall &&
          p.role === upper.role && same(upper.depth, p.depth) && same(p.l, upper.l) && same(p.right, upper.right) &&
          same(p.xStep, upper.xStep) && same(p.r, upper.r) && same(p.high - p.low, upper.high - upper.low) &&
          upper.top < p.low && (upper.rows === 1 || same(p.high - upper.top, upper.step))) {
        upper.step = p.high - upper.top;
        upper.top = p.high;
        ++upper.rows;
        next.set(key, upper);
      } else {
        all.push(p);
        next.set(key, p);
      }
    }
    previous = next;
  }
  for (const panel of all) write(drawing, side, panel);
}
