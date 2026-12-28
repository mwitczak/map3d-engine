export const decimetres = point => point.map(m => Math.round(m * 10));

export function encodeLine(points) {
  const deltas = [];
  let x = 0, y = 0;
  for (const [east, north] of points) {
    if (deltas.length && x === east && y === north) continue;
    deltas.push(east - x, north - y);
    x = east; y = north;
  }
  return deltas;
}

// The first pair gives the origin and the rest are offsets, all in decimetres. Output is in metres.
export function decodeLine(deltas) {
  const line = [];
  for (let i = 0, x = 0, y = 0; i < deltas.length; i += 2)
    line.push([(x += deltas[i]) / 10, (y += deltas[i + 1]) / 10]);
  return line;
}
