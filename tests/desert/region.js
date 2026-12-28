export function desert(source, region) {
  const { terrain, placements } = region;
  const tiles = [-1, 0].map(side => {
    const x = side * 16;
    return {
      id: 'cell/' + side,
      meshes: [{
        id: 'sandbed/' + side, material: terrain,
        vertices: [[x,-16,0],[x+16,-16,0],[x+16,16,0],[x,16,0]],
        indices: [0,1,2,0,2,3],
      }],
      instances: [],
    };
  });
  function plant(id, x, y, model) {
    tiles[x < 0 ? 0 : 1].instances.push({
      id, model, at: [x,y,0], yaw: 0, scale: [1,1,1], variation: model === placements.pool ? 0 : 0.62,
    });
  }
  for (let x = -10; x <= 10; x += 5) {
    for (let y = -8; y <= 8; y += 4) {
      if (Math.hypot(x, y) < 4 || (x === 0 && y === -4)) continue;
      const role = Math.hypot(x, y) <= 5 ? 'bank' : 'open';
      plant('site/' + x + '/' + y, x, y, placements[role]);
    }
  }
  if (placements.pool) plant('water', 0, 0, placements.pool);
  return { format: 1, generator: 1, seed: 812, packs: [source], materials: {}, models: {}, tiles };
}
