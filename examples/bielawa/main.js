import { packSource, packTile } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { LENGTH, LOOP, TURN_SECONDS, frameAt, turnAt } from './film.js';
import { createLandscape } from './landscape.js';
import { pack } from './pack.js';

const query = new URLSearchParams(location.search);
const sunVeil = Number(query.get('sunVeil') ?? 1);
const turn = Number(query.get('turn'));

run({
  scene: LENGTH, loop: turn ? TURN_SECONDS : LOOP, reach: 2600, area: 1000, vertexLimit: 16_000_000,
  frameAt(land, time, aspect, choice, free) {
    const view = turn && turnAt(turn, time, query.get('throughTrees') === '1');
    const picture = frameAt(land, time, aspect, view ? { ...view.choice, ...choice } : choice, free || view?.free);
    if (sunVeil > 0) picture.frame.dynamics.effects.sunVeil = Math.min(1, sunVeil);
    return picture;
  },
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
