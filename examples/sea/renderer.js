import { loadScene } from '@map3d/engine';
import { tileGroups } from '../viewer/tiles.js';
import { coastScene } from './scene.js';
import { moorings } from './local-harbour.js';

export async function loadCoast(renderer, status, signal) {
  status('Tracing the shoreline…');
  await new Promise(requestAnimationFrame);
  signal.throwIfAborted();
  const scene = coastScene();
  status('Placing the village…');
  await new Promise(requestAnimationFrame);
  await loadScene(renderer, { ...scene, seed: 1410, tiles: tileGroups(scene.tiles), signal });
  const shadows = moorings(scene.tiles);
  return frame => {
    const [x, y] = frame.camera.eye;
    if (shadows.some(({ at }) => (x - at[0]) ** 2 + (y - at[1]) ** 2 < 750 ** 2)) frame.dynamics.decals = shadows;
    return frame;
  };
}
