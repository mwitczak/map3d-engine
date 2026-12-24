import { wgs84ToEpsg2180 } from './projection.js';

const NAMES = new Set(['ncols', 'nrows', 'xllcorner', 'xllcenter', 'yllcorner', 'yllcenter', 'cellsize', 'nodata_value']);

function fail(message) {
  throw new TypeError('ASCII grid: ' + message);
}

export function parseAsciiGrid(input) {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input);
  let at = 0;
  /** The next word, or nothing at the end. All characters up to the space count as blank, and so does a byte order mark. */
  function next() {
    let code;
    while (at < text.length && ((code = text.charCodeAt(at)) <= 32 || code === 0xfeff)) at++;
    const from = at;
    while (at < text.length && text.charCodeAt(at) > 32) at++;
    return text.slice(from, at);
  }

  const head = {};
  for (;;) {
    const start = at, name = next().toLowerCase();
    if (!/^[a-z]/.test(name) || name === 'nan') {
      at = start;
      break;
    }
    if (!NAMES.has(name)) fail(`unknown header field ${name}`);
    const word = next(), value = Number(word);
    if (!word || (Number.isNaN(value) && !(name === 'nodata_value' && /^nan$/i.test(word)))) fail(`${name} must be a number`);
    head[name] = value;
  }
  const { ncols: columns, nrows: rows, cellsize: cell, nodata_value: noData = -9999 } = head;
  for (const [name, value] of [['ncols', columns], ['nrows', rows]])
    if (!(Number.isInteger(value) && value > 0)) fail(`${name} must be a whole number from 1`);
  if (!(cell > 0 && Number.isFinite(cell))) fail('cellsize must be a positive number');
  const west = head.xllcorner ?? head.xllcenter - cell / 2, south = head.yllcorner ?? head.yllcenter - cell / 2;
  if (!Number.isFinite(west)) fail('xllcorner or xllcenter is missing');
  if (!Number.isFinite(south)) fail('yllcorner or yllcenter is missing');

  // Each value takes at least one character and one blank, so a wrong header cannot ask for more memory than the text.
  if (columns * rows > text.length) fail(`expected ${columns * rows} values`);
  const values = new Float32Array(columns * rows);
  for (let i = 0; i < values.length; i++) {
    const word = next();
    if (!word) fail(`expected ${values.length} values, found ${i}`);
    const value = Number(word);
    if (Number.isNaN(value) && !/^[+-]?nan$/i.test(word))
      fail(`${JSON.stringify(word)} in row ${Math.floor(i / columns)}, column ${i % columns} is not a number`);
    values[i] = value === noData || !Number.isFinite(value) ? NaN : value;
  }
  if (next()) fail(`more than ${values.length} values`);
  return { columns, rows, cell, west, south, values };
}

/** Column and row of the cell that holds a place, or nothing outside the grid. The outer edges belong to the grid. */
function cellAt({ columns, rows, cell, west, south }, x, y) {
  const u = (x - west) / cell, v = rows - (y - south) / cell;
  if (!(u >= 0 && u <= columns && v >= 0 && v <= rows)) return;
  return { u, v, column: Math.min(columns - 1, Math.floor(u)), row: Math.min(rows - 1, Math.floor(v)) };
}

export function sampleNearest(grid, x, y) {
  const hit = cellAt(grid, x, y);
  return hit ? grid.values[hit.row * grid.columns + hit.column] : NaN;
}

export function sampleBilinear(grid, x, y) {
  const hit = cellAt(grid, x, y);
  if (!hit) return NaN;
  const { columns, rows, values } = grid;
  if (Number.isNaN(values[hit.row * columns + hit.column])) return NaN;
  // Values belong to the centres of the cells. Beyond the outermost centres the height stays level.
  const u = Math.min(columns - 1, Math.max(0, hit.u - 0.5)), v = Math.min(rows - 1, Math.max(0, hit.v - 0.5));
  const i = Math.floor(u), j = Math.floor(v), fx = u - i, fy = v - j;
  let sum = 0, weight = 0;
  for (const [column, row, w] of [
    [i, j, (1 - fx) * (1 - fy)], [i + 1, j, fx * (1 - fy)], [i, j + 1, (1 - fx) * fy], [i + 1, j + 1, fx * fy],
  ]) {
    if (!w) continue;
    const value = values[row * columns + column];
    if (Number.isNaN(value)) continue;
    sum += w * value;
    weight += w;
  }
  return sum / weight;
}

export function createHeights(grids, { projection, crs = projection ? 'epsg2180' : 'local', method = 'bilinear', level = 0 } = {}) {
  if (!['local', 'epsg2180', 'wgs84'].includes(crs)) throw new TypeError('Heights: crs must be one of local, epsg2180, wgs84');
  if (method !== 'bilinear' && method !== 'nearest') throw new TypeError('Heights: method must be one of bilinear, nearest');
  if (crs !== 'local' && !projection) throw new TypeError(`Heights: ${crs} needs a projection`);
  const list = Array.isArray(grids) ? grids : [grids];
  const sample = method === 'nearest' ? sampleNearest : sampleBilinear;
  const { gridOrigin } = projection ?? {};
  function place(x, y) {
    if (crs === 'local') return [x, y];
    if (crs === 'epsg2180' && gridOrigin) return [x + gridOrigin[0], y + gridOrigin[1]];
    const { lat, lon } = projection.toLatLon([x, y]);
    return crs === 'wgs84' ? [lon, lat] : wgs84ToEpsg2180(lon, lat);
  }
  return (x, y) => {
    const [u, v] = place(x, y);
    for (const grid of list) {
      const height = sample(grid, u, v);
      if (!Number.isNaN(height)) return height - level;
    }
    return NaN;
  };
}

export function groundFromHeights(height, [[west, south], [east, north]], cell, { missing } = {}) {
  if (!(west < east && south < north)) throw new RangeError('Ground: bounds must be the south-western and the north-eastern corner');
  if (!(cell > 0)) throw new RangeError('Ground: cell must be a positive number');
  const columns = Math.max(1, Math.round((east - west) / cell)), rows = Math.max(1, Math.round((north - south) / cell));
  const points = [];
  for (let row = 0; row <= rows; row++) {
    const y = north + ((south - north) * row) / rows;
    for (let column = 0; column <= columns; column++) {
      const x = west + ((east - west) * column) / columns;
      let z = height(x, y);
      if (!Number.isFinite(z)) z = missing;
      if (z === undefined) throw new RangeError(`Ground: no height at ${x}, ${y}`);
      points.push([x, y, z]);
    }
  }
  return { columns, rows, points };
}
