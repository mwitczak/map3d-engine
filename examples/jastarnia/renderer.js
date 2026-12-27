import { createRenderer, packSource, packTile } from '@map3d/engine';
import { coastScene, profiles } from './scene.js';
import { moorings } from './local-harbour.js';

export async function loadCoast(canvas, quality, status, onDeviceLost) {
  const { samples, shadowSize } = profiles[quality];
  const renderer = await createRenderer(canvas, { samples, shadowSize, vertexLimit: 12000000, onDeviceLost });
  try {
    status('Tracing the shoreline…');
    await new Promise(resolve => requestAnimationFrame(resolve));
    const { pack, seaFloor, tiles } = coastScene();
    const source = await packSource(JSON.stringify(pack));
    status('Placing the village…');
    await new Promise(resolve => requestAnimationFrame(resolve));
    renderer.load({ format: 1, generator: 1, seed: 1410, packs: [source], materials: {}, models: {}, seaFloor, tiles: [] });
    for (const tile of tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    const shadows = moorings(tiles);
    return {
      draw(frame) {
        const [x, y] = frame.camera.eye;
        if (!shadows.some(({ at }) => (x - at[0]) ** 2 + (y - at[1]) ** 2 < 750 ** 2)) return renderer.draw(frame);
        return renderer.draw({ ...frame, dynamics: { ...frame.dynamics, decals: shadows } });
      },
      dispose() { renderer.dispose(); },
    };
  } catch (error) {
    renderer.dispose();
    throw error;
  }
}
