// Terrarium stores each elevation across the three PNG colour channels.
const SIZE = 256;
const invalid = () => { throw new Error('Invalid Terrarium PNG.'); };

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function predictor(filter, left, above, corner) {
  switch (filter) {
    case 0: return 0;
    case 1: return left;
    case 2: return above;
    case 3: return (left + above) >>> 1;
    case 4: {
      const p = left + above - corner;
      const a = Math.abs(p - left), b = Math.abs(p - above), c = Math.abs(p - corner);
      return a <= b && a <= c ? left : b <= c ? above : corner;
    }
    default: invalid();
  }
}

export async function decodeTerrarium(blob) {
  if (blob.size > 1024 * 1024) invalid();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) invalid();
  const data = [];
  let channels, transparent, end = false;
  for (let i = 8; i < bytes.length;) {
    if (i + 12 > bytes.length || end) invalid();
    const length = view.getUint32(i), start = i + 8, stop = start + length;
    if (stop + 4 > bytes.length) invalid();
    let crc = -1;
    for (let j = i + 4; j < stop; j++) crc = crcTable[(crc ^ bytes[j]) & 255] ^ (crc >>> 8);
    if ((~crc >>> 0) !== view.getUint32(stop)) invalid();
    const type = String.fromCharCode(...bytes.subarray(i + 4, start));
    if (type === 'IHDR') {
      if (i !== 8 || length !== 13 || view.getUint32(start) !== SIZE || view.getUint32(start + 4) !== SIZE ||
          bytes[start + 8] !== 8 || bytes[start + 10] || bytes[start + 11] || bytes[start + 12]) invalid();
      const colour = bytes[start + 9];
      if (colour !== 2 && colour !== 6) invalid();
      channels = colour === 2 ? 3 : 4;
    } else if (!channels) invalid();
    else if (type === 'IDAT') data.push(bytes.subarray(start, stop));
    else if (type === 'IEND') {
      if (length || !data.length) invalid();
      end = true;
    } else if (type === 'tRNS') {
      if (channels !== 3 || length !== 6) invalid();
      transparent = [0, 2, 4].map(n => view.getUint16(start + n));
    } else if (type !== 'PLTE' && !(bytes[i + 4] & 32)) invalid();
    i = stop + 4;
  }
  if (!end) invalid();

  const stride = SIZE * channels + 1;
  const raw = new Uint8Array(SIZE * stride);
  const reader = new Blob(data).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let used = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (used + value.length > raw.length) {
      await reader.cancel();
      invalid();
    }
    raw.set(value, used);
    used += value.length;
  }
  if (used !== raw.length) invalid();
  const heights = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    const start = row * stride + 1, filter = raw[start - 1];
    for (let i = start; i < start + stride - 1; i++) {
      const left = i >= start + channels;
      raw[i] += predictor(filter, left ? raw[i - channels] : 0, row ? raw[i - stride] : 0,
        row && left ? raw[i - stride - channels] : 0);
    }
    for (let x = 0, i = start; x < SIZE; x++, i += channels) {
      const missing = channels === 4 ? raw[i + 3] === 0 : transparent?.every((v, k) => raw[i + k] === v);
      heights[row * SIZE + x] = missing ? NaN : raw[i] * 256 + raw[i + 1] + raw[i + 2] / 256 - 32768;
    }
  }
  return heights;
}

// XYZ pixel centres lie half a pixel inside the raster. Longitude wraps at the antimeridian.
function pixel({ lat, lon }, zoom) {
  const size = SIZE * 2 ** zoom;
  if (!(Math.abs(lat) < 90 && Number.isFinite(lon))) throw new RangeError('Outside the height raster.');
  const x = (lon / 360 + 0.5) * size - 0.5;
  const y = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * size / 2 - 0.5;
  if (y < 0 || y >= size - 1) throw new RangeError('Outside the height raster.');
  return [x, y];
}

function address(x, y, zoom) {
  const n = 2 ** zoom;
  return zoom + '/' + ((Math.floor(x / SIZE) % n + n) % n) + '/' + Math.floor(y / SIZE);
}

function sample(tiles, zoom, [x, y]) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  const read = (a, b) => {
    const z = tiles.get(address(a, b, zoom))?.[(b & 255) * SIZE + (a & 255)];
    // Terrarium RGB zero decodes to −32768 m, outside the terrain range.
    if (!(z >= -12000 && z <= 10000)) throw new Error('Missing elevation sample.');
    return z;
  };
  const row = b => read(i, b) * (1 - u) + read(i + 1, b) * u;
  return row(j) * (1 - v) + row(j + 1) * v;
}

export function sampleTerrarium(tiles, zoom, place) {
  return sample(tiles, zoom, pixel(place, zoom));
}

const CELL = 10;
function smooth(points, width, height, read) {
  const raw = Float64Array.from(points, read);
  const clean = new Float64Array(raw.length);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    const a = raw[i - 1], b = raw[i + 1], c = raw[i - width], d = raw[i + width];
    const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
    clean[i] = Math.max(lo, Math.min(hi, raw[i]));
  }
  const values = new Float64Array((width - 4) * (height - 4));
  const row = i => clean[i - 1] + 2 * clean[i] + clean[i + 1];
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    const i = y * width + x;
    values[(y - 2) * (width - 4) + x - 2] = (row(i - width) + 2 * row(i) + row(i + width)) / 16;
  }
  return values;
}

export async function terrainField(projection, [[west, south], [east, north]], load, level) {
  const latitude = Math.abs(projection.origin.lat) * Math.PI / 180;
  const zoom = Math.min(14, 15 + Math.floor(Math.log2(Math.cos(latitude))));
  const columns = (east - west) / CELL + 1, rows = (north - south) / CELL + 1;
  if (zoom < 0 || ![columns, rows].every(n => Number.isInteger(n) && n > 1 && n <= 128))
    throw new RangeError('Invalid terrain window.');
  const keys = new Set();
  function grid(x, y, w, h) {
    const points = [];
    for (let j = -2; j < h + 2; j++) for (let i = -2; i < w + 2; i++) {
      const p = pixel(projection.toLatLon([x + i * CELL, y + j * CELL]), zoom);
      points.push(p);
      const a = Math.floor(p[0]), b = Math.floor(p[1]);
      keys.add(address(a, b, zoom));
      if ((a & 255) === 255) keys.add(address(a + 1, b, zoom));
      if ((b & 255) === 255) {
        keys.add(address(a, b + 1, zoom));
        if ((a & 255) === 255) keys.add(address(a + 1, b + 1, zoom));
      }
    }
    return points;
  }
  const points = grid(west, south, columns, rows);
  const origin = level === undefined && grid(0, 0, 1, 1);
  const tiles = await load(keys);
  const read = p => sample(tiles, zoom, p);
  level ??= smooth(origin, 5, 5, read)[0];
  const values = smooth(points, columns + 4, rows + 4, read);
  return { west, south, columns, rows, cell: CELL, level, values: Float32Array.from(values, z => z - level) };
}

// Clamps outside the full window and its margin, including for outlines that cross the boundary.
export function terrainHeight(field, { triangles = false } = {}) {
  if (!field) return () => 0;
  const { columns, rows, cell, west, south, values } = field;
  return (x, y) => {
    const px = Math.max(0, Math.min(columns - 1, (x - west) / cell));
    const py = Math.max(0, Math.min(rows - 1, (y - south) / cell));
    const i = Math.min(columns - 2, Math.floor(px)), j = Math.min(rows - 2, Math.floor(py));
    const k = j * columns + i, u = px - i, v = py - j;
    const sw = values[k], se = values[k + 1], nw = values[k + columns], ne = values[k + columns + 1];
    if (triangles) return u + v <= 1 ? sw + u * (se - sw) + v * (nw - sw) :
      ne + (1 - u) * (nw - ne) + (1 - v) * (se - ne);
    return (sw * (1 - u) + se * u) * (1 - v) + (nw * (1 - u) + ne * u) * v;
  };
}
