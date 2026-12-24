import { packSource, packTile } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { LENGTH, LOOP, frameAt } from './film.js';
import { createLand } from './land.js';
import { pack } from './pack.js';

/** Fields look different in every season, so the ground is replaced with it. */
async function open(renderer, say, fail) {
  renderer.load({ format: 1, generator: 1, seed: 5, packs: [await packSource(JSON.stringify(pack))], materials: {}, models: {}, tiles: [] });
  const world = { season: undefined };
  let changing = false, first = true;
  async function change(season) {
    world.season = undefined;
    // Let the page go dark before the work starts.
    await new Promise(done => setTimeout(done, 50));
    for (const tile of createLand(season).tiles) await (first ? renderer.addTile : renderer.replaceTile)({ id: tile.id, packed: packTile(tile) });
    first = false;
    world.season = season;
  }
  world.show = season => {
    if (changing || world.season === season) return;
    changing = true;
    change(season).then(() => { changing = false; }, fail);
  };
  return world;
}

run({ scene: LENGTH, loop: LOOP, reach: 2600, area: 1100, vertexLimit: 32_000_000, waiting: 'Sowing the fields…', frameAt, open });
