import { fromBase64 } from '@map3d/kit';

export function heightRows(columns, rows, lines) {
  if (lines.length !== rows) throw new RangeError('Invalid survey row count');
  const ground = new Uint16Array(columns * rows), tops = new Uint8Array(ground.length);
  for (let row = 0; row < rows; row++) {
    const [offset, encoded] = lines[row], bytes = fromBase64(encoded);
    if (!Number.isInteger(offset) || offset < 0 || bytes.length % 3 || offset + bytes.length / 3 > columns)
      throw new RangeError('Invalid survey row');
    for (let i = 0, k = row * columns + offset; i < bytes.length; i += 3, k++) {
      ground[k] = bytes[i] + 256 * bytes[i + 1];
      tops[k] = bytes[i + 2];
    }
  }
  return { ground, tops };
}
