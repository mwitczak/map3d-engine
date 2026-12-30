import { loadScene } from '@map3d/engine';
import { consumeTiles, tileGroups } from '../viewer/tiles.js';
import { run } from '../viewer/viewer.js';
import { LENGTH, LOOP, SCENES, TURN_SECONDS, frameAt, turnAt } from './film.js';
import { createLandscape } from './landscape.js';
import { pack, phonePack } from './pack.js';

const query = new URLSearchParams(location.search);
const sunVeil = Number(query.get('sunVeil') ?? 1);
const turn = Number(query.get('turn'));

run({
  title: 'Lake island', scenes: turn ? [] : SCENES,
  scene: LENGTH, loop: turn ? TURN_SECONDS : LOOP, reach: 2600, area: 1000, vertexLimit: 16_000_000,
  frameAt(land, time, aspect, choice, free) {
    const view = turn && turnAt(turn, time, query.get('throughTrees') === '1');
    const picture = frameAt(land, time, aspect, view ? { ...view.choice, ...choice } : choice, free || view?.free);
    if (sunVeil > 0) picture.frame.dynamics.effects.sunVeil = Math.min(1, sunVeil);
    return picture;
  },
  async open(renderer, say, fail, { signal, compact, phone }) {
    await say('Reading the map…');
    const data = await (await fetch('./lake-island.json', { signal })).json();
    await say('Planting the forest…');
    signal.throwIfAborted();
    const { tiles, seaFloor, ...land } = createLandscape(data, compact, phone);
    await loadScene(renderer, { seed: 3, pack: phone ? phonePack() : pack, seaFloor,
      tiles: compact ? consumeTiles(tiles) : tileGroups(tiles), signal });
    return land;
  },
});
