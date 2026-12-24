import { packSource, packTile } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { LENGTH, LOOP, frameAt } from './film.js';
import { createLandscape } from './landscape.js';
import { pack } from './pack.js';

run({
  scene: LENGTH, loop: LOOP, reach: 2600, area: 1000, vertexLimit: 16_000_000, frameAt,
  async open(renderer, say) {
    await say('Reading the map…');
    const data = await (await fetch('./bielawa.json')).json();
    await say('Planting the forest…');
    const { tiles, ...land } = createLandscape(data);
    renderer.load({ format: 1, generator: 1, seed: 3, packs: [await packSource(JSON.stringify(pack))], materials: {}, models: {}, tiles: [] });
    for (const tile of tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    return land;
  },
});
