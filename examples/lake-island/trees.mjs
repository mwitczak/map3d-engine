export function trees(top, ground, cell, reach) {
  const list = [];
  const height = (i, j) => i < 0 || j < 0 || i >= top.columns || j >= top.rows ? 0 : top.get(j * top.columns + i) - ground(i, j);
  const field = new Float32Array(top.columns * top.rows);
  for (let j = 0; j < top.rows; j++) for (let i = 0; i < top.columns; i++) field[j * top.columns + i] = height(i, j) || 0;
  const blurred = field.map((v, k) => {
    const i = k % top.columns;
    return (v * 2 + (i ? field[k - 1] : 0) + (i + 1 < top.columns ? field[k + 1] : 0)
      + (field[k - top.columns] ?? 0) + (field[k + top.columns] ?? 0)) / 6;
  });
  for (let j = 1; j < top.rows - 1; j++) for (let i = 1; i < top.columns - 1; i++) {
    const k = j * top.columns + i, h = blurred[k];
    if (field[k] < 2.2 || field[k] > 48) continue;
    const r = Math.max(1, Math.round(reach(h) / cell));
    let highest = true;
    for (let y = Math.max(-r, -j); y <= Math.min(r, top.rows - 1 - j) && highest; y++) {
      for (let x = Math.max(-r, -i); x <= Math.min(r, top.columns - 1 - i); x++) {
        if (!(x || y) || x * x + y * y > r * r) continue;
        const o = blurred[(j + y) * top.columns + i + x];
        if (o > h || (o === h && (y < 0 || (y === 0 && x < 0)))) { highest = false; break; }
      }
    }
    if (highest) list.push([i * cell - top.half[0], j * cell - top.half[1], field[k]]);
  }
  return list;
}
