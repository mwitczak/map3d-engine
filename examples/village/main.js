import { loadScene, packTile } from '@map3d/engine';
import { seasonalWorld } from '../viewer/film.js';
import { tileGroups } from '../viewer/tiles.js';
import { run } from '../viewer/viewer.js';
import { LENGTH, LOOP, SCENES, frameAt } from './film.js';
import { createLand, phoneLand } from './land.js';
import { pack, phonePack } from './pack.js';

async function open(renderer, say, fail, { signal, compact, phone }) {
  await loadScene(renderer, { seed: 5, pack: phone ? phonePack() : pack, signal });
  const live = new Set();
  let lastSeason;
  return seasonalWorld(async season => {
    signal.throwIfAborted();
    const autumnWinter = (lastSeason === 'autumn' && season === 'winter') || (lastSeason === 'winter' && season === 'autumn');
    if (compact) {
      // Only IDs survive the upload. A field or a stand can cross a tile boundary
      // in one season and leave it empty in another.
      const stale = new Set([...live].filter(id => autumnWinter ? id.startsWith('far/') : !id.startsWith('fixed/')));
      for (const group of phoneLand(season, { phone, farOnly: autumnWinter, initial: lastSeason === undefined })) {
        const byId = new Map(group.map(tile => [tile.id, tile]));
        const ids = [...byId.keys()], add = ids.filter(id => !live.has(id));
        await renderer.replaceTiles(ids, id => ({ id, packed: packTile(byId.get(id)) }), { add, signal });
        signal.throwIfAborted();
        for (const id of ids) { stale.delete(id); live.add(id); }
      }
      for (const id of stale) { renderer.removeTile(id); live.delete(id); }
    } else {
      const { tiles } = createLand(season);
      const upload = autumnWinter ? tiles.filter(t => t.id.startsWith('far/')) : tiles;
      await loadScene(renderer, { mode: lastSeason === undefined ? 'add' : 'replace', tiles: tileGroups(upload), signal });
    }
    lastSeason = season;
  }, fail);
}

const title = 'Village';
const query = new URLSearchParams(location.search);
const region = document.querySelector('#region');
const stops = [...document.querySelectorAll('nav button')];
const start = stops.find(stop => stop.value === query.get('view'));
region.value = query.get('region') === 'foothills' ? 'foothills' : 'lowlands';

function choose(view) {
  const next = new URLSearchParams(location.search);
  next.delete('scene');
  next.set('view', view);
  next.set('region', region.value);
  location.search = next;
}
region.onchange = () => choose(query.get('view') ?? 'farm');
if (start || (query.has('region') && !query.has('scene'))) {
  const { drive } = await import('./drive.js');
  drive(title, stops, start ?? stops[0], region.value, query);
} else {
  for (const stop of stops) stop.onclick = () => choose(stop.value);
  run({ title, scenes: SCENES, scene: LENGTH, loop: LOOP, reach: 2600, area: 1100,
    vertexLimit: 32_000_000, waiting: 'Sowing the fields…', frameAt, open });
}
