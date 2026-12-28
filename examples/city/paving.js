export function roadMaterials(streets, paving) {
  const nodes = new Map();
  for (const road of streets) for (const at of road.line) {
    const node = at.join(',');
    if (!nodes.has(node) || nodes.get(node).width < road.width) nodes.set(node, road);
  }
  return meshes => {
    for (const mesh of meshes) {
      if (mesh.material !== 'asphalt') continue;
      const match = /\/(road|node)\/([^/]+)\//.exec(mesh.id);
      if (!match) continue;
      const key = match[1] === 'road' ? match[2] : nodes.get(match[2])?.key;
      mesh.material = paving[key] ?? mesh.material;
    }
    return meshes;
  };
}
