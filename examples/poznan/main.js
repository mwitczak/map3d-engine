import { packSource, packTile } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { createCity } from './city.js';
import { LENGTH, LOOP, frameAt } from './film.js';
import { pack } from './pack.js';

run({
  scene: LENGTH,
  loop: LOOP,
  reach: 1400,
  area: 360,
  vertexLimit: 24_000_000,
  frameAt,
  async open(renderer, say) {
    await say('Reading the map…');
    const data = await (await fetch('./poznan.json')).json();
    await say('Building Poznań…');
    const { tiles, ...city } = createCity(data);
    renderer.load({ format: 1, generator: 1, seed: 7, packs: [await packSource(JSON.stringify(pack))], materials: {}, models: {}, tiles: [] });
    for (const tile of tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    return city;
  },
});
