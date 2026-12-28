export function* triangles({ indices, vertices }) {
  for (let i = 0; i < indices.length; i += 3)
    yield [vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]];
}

export const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

export function signedArea(mesh) {
  let sum = 0;
  for (const [a, b, c] of triangles(mesh)) sum += cross(a, b, c) / 2;
  return sum;
}

export function barycentric([a, b, c], x, y) {
  const det = cross(a, b, c);
  if (Math.abs(det) < 1e-9) return;
  const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det;
  const v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
  return { u, v, det, z: a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]) };
}
