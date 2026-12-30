import { loadScene } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { estate } from './estate.js';
import { frameAt, LENGTH, scenes } from './film.js';

run({
  title: 'Housing estate', scenes, tier: 'medium', look: 'outdoor-v1', cityLights: true,
  scene: LENGTH, loop: scenes.length * LENGTH, reach: 1050, area: 750, frameAt,
  async open(renderer, say, fail, { signal, compact, phone }) {
    await say('Reading Przymorze…');
    const response = await fetch('./estate.json', { signal });
    if (!response.ok) throw new Error('Cannot read estate.json (HTTP ' + response.status + ')');
    const data = await response.json(), seed = 54;
    await say('Laying out the blocks…');
    const { tiles, packs, route } = await estate(data, seed, compact, phone);
    await say('Building streets and courtyards…');
    await loadScene(renderer, { tiles, packs, seed, signal });
    return { route, latitude: data.origin.lat * Math.PI / 180 };
  },
});
