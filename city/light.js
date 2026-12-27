/** Side of a cell in metres, and heights above the ground that hold a probe in each cell. The engine expects both. */
const CELL = 2.5;
const HEIGHTS = [0.5, 3.5, 9.5, 21.5];
/** Cells to a side of the map of roofs that make up one cell of light. */
const FINE = 2;
/** The sky is searched in this many directions, at these distances in metres. */
const DIRECTIONS = 12;
const RINGS = [1.6, 2.8, 4.4, 6.8, 10.5, 16, 24, 36, 54];
/** Buildings further away than this from a tile add nothing to its light. */
export const LIGHT_REACH = 56;
/** Cells inside buildings take the mean of others up to this many cells away. */
const FILL = 2;
/** Most cells to a side of a tile. */
const MOST = 1024;
/** Light walls, for buildings without a known colour. */
const PLAIN = [0.74, 0.71, 0.66];

/** The cells whose middle lies between two opposite corners. */
export function cellsOf([x0, y0, x1, y1]) {
  const first = v => Math.ceil(v / CELL - 0.5);
  const at = [first(x0), first(y0)];
  return { at, columns: first(x1) - at[0], rows: first(y1) - at[1] };
}

export const fits = ({ columns, rows }) => columns > 0 && rows > 0 && columns <= MOST && rows <= MOST;

/** Writes the tops of the solids into a fine map. A place under two of them belongs to the higher one. */
function roofs(solids, [left, low], wide, high) {
  const tops = new Float32Array(wide * high).fill(-Infinity);
  const owners = new Uint32Array(wide * high);
  const fine = CELL / FINE;
  solids.forEach(({ rings, top, box }, index) => {
    const from = Math.max(0, Math.ceil((box[1] - low) / fine - 0.5));
    const to = Math.min(high, Math.ceil((box[3] - low) / fine - 0.5));
    for (let j = from; j < to; j++) {
      const y = low + (j + 0.5) * fine;
      const cuts = [];
      for (const ring of rings) for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
        if (ay > y !== by > y) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      cuts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const end = Math.min(wide, Math.ceil((cuts[k + 1] - left) / fine - 0.5));
        for (let i = Math.max(0, Math.ceil((cuts[k] - left) / fine - 0.5)); i < end; i++) {
          const z = top([left + (i + 0.5) * fine, y]), at = j * wide + i;
          if (z > tops[at]) { tops[at] = z; owners[at] = index; }
        }
      }
    }
  });
  return { tops, owners };
}

/** Height of the ground in each cell, from the solids around it. The nearest ones count most. */
function grounds(solids, [column, row], columns, rows) {
  const sum = new Float32Array(columns * rows), weights = new Float32Array(columns * rows);
  for (const { base, box } of solids) {
    const range = (v, first, count, side) =>
      Math.min(count, Math.max(0, Math.ceil((v + side * LIGHT_REACH) / CELL - 0.5) - first));
    const x0 = range(box[0], column, columns, -1), x1 = range(box[2], column, columns, 1);
    const y0 = range(box[1], row, rows, -1), y1 = range(box[3], row, rows, 1);
    for (let j = y0; j < y1; j++) {
      const y = (row + j + 0.5) * CELL, dy = Math.max(0, box[1] - y, y - box[3]);
      for (let i = x0; i < x1; i++) {
        const x = (column + i + 0.5) * CELL, dx = Math.max(0, box[0] - x, x - box[2]);
        const w = 1 / (dx * dx + dy * dy + 4) ** 2;
        sum[j * columns + i] += w * base;
        weights[j * columns + i] += w;
      }
    }
  }
  for (let i = 0; i < sum.length; i++) sum[i] = weights[i] ? sum[i] / weights[i] : NaN;
  return sum;
}

/**
 * The sky that a place below a wide roof or bridge sees past its edges: the open share, then its lean. A solid tells
 * nothing about its underside, so that its top stands for it. `ways` walk away from the place in steps of a cell.
 */
function beneath(tops, middle, z, ways) {
  const seen = [0, 0, 0], up = rise => rise / Math.sqrt(1 + rise * rise);
  for (const { x, y, walk } of ways) {
    let edge = (tops[middle] - z) / (0.5 * CELL), hidden = 0, out = false;
    for (let k = 0; k < walk.length; k++) {
      const rise = tops[middle + walk[k]] - z;
      out ||= rise <= 0;
      if (!out) edge = Math.min(edge, rise / ((k + 1.5) * CELL));
      else if (rise > 0) hidden = Math.max(hidden, rise / ((k + 1) * CELL));
    }
    // Light comes in between what stands beyond the edge and the edge itself.
    if (!out || edge <= hidden) continue;
    const open = (up(edge) - up(hidden)) / DIRECTIONS;
    seen[0] += open;
    seen[1] += 2 * x * open;
    seen[2] += 2 * y * open;
  }
  // Cells at the edge count as beside a wall, which hides half of the sky. No place further in is brighter.
  const most = Math.min(1, 0.5 / seen[0]);
  return seen.map(v => v * most);
}

/**
 * How much of the sky solids hide around each cell of a tile, on which side, and the colour of the walls there.
 * A solid is `{ rings, box, base, top, color }`: `top` gives the height of its roof at a place.
 */
export function lightAround(cells, solids) {
  // Cells beyond the border help to fill those inside buildings, so that both tiles at a border agree.
  const columns = cells.columns + 2 * FILL, rows = cells.rows + 2 * FILL;
  const first = [cells.at[0] - FILL, cells.at[1] - FILL];
  const fine = CELL / FINE, margin = FINE * Math.ceil(LIGHT_REACH / CELL);
  const wide = columns * FINE + 2 * margin, high = rows * FINE + 2 * margin;
  const corner = first.map(c => c * CELL - margin * fine);
  const { tops, owners } = roofs(solids, corner, wide, high);
  const ground = grounds(solids, first, columns, rows);
  const layers = HEIGHTS.length;
  const sky = new Float32Array(columns * rows * layers * 3), inside = new Uint8Array(columns * rows * layers);
  const colors = new Float32Array(columns * rows * 3), shown = new Float32Array(columns * rows);
  const ways = Array.from({ length: DIRECTIONS }, (_, k) => {
    const angle = 2 * Math.PI * (k + 0.5) / DIRECTIONS, x = Math.cos(angle), y = Math.sin(angle);
    const step = r => Math.floor(y * r / fine) * wide + Math.floor(x * r / fine);
    const walk = Array.from({ length: Math.floor(RINGS.at(-1) / CELL) }, (_, i) => step((i + 1) * CELL));
    return { x, y, steps: RINGS.map(step), walk };
  });
  const z = new Float64Array(layers), hidden = new Float64Array(layers);
  const steepest = new Float64Array(layers);
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const cell = j * columns + i;
    if (Number.isNaN(ground[cell])) {
      for (let l = 0; l < layers; l++) sky[3 * (cell * layers + l)] = 1;
      continue;
    }
    // The middle of the cell is the corner that `middle` shares with the three before it.
    const corners = (margin + j * FINE) * wide + margin + i * FINE, middle = corners + wide + 1;
    // The lowest place counts, so that a lane between two houses stays open.
    const own = Math.min(tops[corners], tops[corners + 1], tops[corners + wide], tops[middle]);
    for (let l = 0; l < layers; l++) {
      const wanted = ground[cell] + HEIGHTS[l];
      inside[cell * layers + l] = own > wanted && l < layers - 1 && (l > 0 || own - ground[cell] > 2.5) ? 1 : 0;
      z[l] = Math.max(wanted, own + 0.4);
    }
    // Inside probes are replaced in pack(), and never contribute to
    // another probe. Trace only the open heights above them.
    let firstOpen = 0;
    while (inside[cell * layers + firstOpen]) firstOpen++;
    const floor = z[firstOpen];
    for (let k = 0; k < DIRECTIONS; k++) {
      const { x, y, steps } = ways[k];
      for (let l = firstOpen; l < layers; l++) steepest[l] = hidden[l] = 0;
      for (let i = 0; i < steps.length; i++) {
        const index = middle + steps[i], top = tops[index];
        if (top <= floor) continue;
        const away = RINGS[i], color = solids[owners[index]].color;
        for (let l = firstOpen; l < layers && top > z[l]; l++) {
          const rise = (top - z[l]) / away;
          if (rise <= steepest[l]) continue;
          steepest[l] = rise;
          const up = rise / Math.sqrt(1 + rise * rise), amount = up - hidden[l];
          colors[3 * cell] += color[0] * amount;
          colors[3 * cell + 1] += color[1] * amount;
          colors[3 * cell + 2] += color[2] * amount;
          shown[cell] += amount;
          hidden[l] = up;
        }
      }
      for (let l = firstOpen; l < layers; l++) {
        const at = 3 * (cell * layers + l), open = (1 - hidden[l]) / DIRECTIONS;
        sky[at] += open;
        sky[at + 1] += 2 * x * open;
        sky[at + 2] += 2 * y * open;
      }
    }
  }
  const middle = cell => (margin + Math.floor(cell / columns) * FINE + 1) * wide + margin + (cell % columns) * FINE + 1;
  const below = (cell, l) => beneath(tops, middle(cell), ground[cell] + HEIGHTS[l], ways);
  const cover = cell => solids[owners[middle(cell)]].color;
  return pack(cells, { columns, ground, sky, inside, colors, shown, below, cover });
}

/**
 * The cells of the tile itself in bytes. Those inside buildings or below bridges take the light of open neighbours.
 * Without any, as in the middle below a wide bridge, they keep what comes in from its sides.
 */
function pack({ at, columns: width, rows: height }, { columns, ground, sky, inside, colors, shown, below, cover }) {
  const layers = HEIGHTS.length;
  const cells = width * height;
  const light = { at, columns: width, rows: height,
    ground: new Array(cells), walls: new Array(3 * cells), sky: new Array(3 * layers * cells) };
  const byte = v => Math.round(255 * Math.min(1, Math.max(0, v)));
  // 128 stands for zero, which has to stay exact.
  const signed = v => 128 + Math.round(127 * Math.min(1, Math.max(-1, v)));
  const mean = new Float64Array(3);
  const neighbours = [], weights = [];
  for (let y = -FILL; y <= FILL; y++) for (let x = -FILL; x <= FILL; x++) {
    neighbours.push(y * columns + x);
    weights.push(1 / Math.max(1, x * x + y * y));
  }
  // A wall colour is visibility-weighted. A height probe borrows only
  // the sky of open probes at the very same height.
  const around = (cell, layer) => {
    let total = 0;
    mean[0] = mean[1] = mean[2] = 0;
    for (let i = 0; i < neighbours.length; i++) {
      const other = cell + neighbours[i], w = weights[i];
      if (layer < 0) {
        if (!shown[other]) continue;
        for (let c = 0; c < 3; c++) mean[c] += w * colors[3 * other + c] / shown[other];
      } else {
        const probe = other * layers + layer;
        if (inside[probe]) continue;
        for (let c = 0; c < 3; c++) mean[c] += w * sky[3 * probe + c];
      }
      total += w;
    }
    if (total) for (let c = 0; c < 3; c++) mean[c] /= total;
    return total > 0;
  };
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const cell = (j + FILL) * columns + i + FILL;
    const target = j * width + i;
    light.ground[target] = Number.isNaN(ground[cell]) ? null : Math.round(100 * ground[cell]) / 100;
    if (shown[cell]) {
      // Round as in the floating-point colour map, without a view or
      // intermediate array for each cell.
      for (let c = 0; c < 3; c++) light.walls[3 * target + c] = byte(Math.fround(colors[3 * cell + c] / shown[cell]));
    } else {
      const seen = around(cell, -1) ? mean : inside[cell * layers] ? cover(cell) : PLAIN;
      for (let c = 0; c < 3; c++) light.walls[3 * target + c] = byte(seen[c]);
    }
    for (let l = 0; l < layers; l++) {
      let from = sky, start = 3 * (cell * layers + l);
      if (inside[cell * layers + l]) {
        from = around(cell, l) ? mean : below(cell, l);
        start = 0;
      }
      const out = 3 * (target * layers + l);
      light.sky[out] = byte(from[start]);
      light.sky[out + 1] = signed(from[start + 1]);
      light.sky[out + 2] = signed(from[start + 2]);
    }
  }
  return light;
}

export { PLAIN };
