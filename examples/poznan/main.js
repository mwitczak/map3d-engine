import { packSource, packTile } from '@map3d/engine';
import { run } from '../viewer/viewer.js';
import { createCity } from './city.js';
import { LENGTH, LOOP, frameAt } from './film.js';
import { pack } from './pack.js';

const query = new URLSearchParams(location.search);
const regional = query.get('buildings') === 'urban';

run({
  tier: regional ? 'medium' : undefined,
  scene: LENGTH,
  loop: LOOP,
  reach: 320,
  area: 260,
  vertexLimit: 24_000_000,
  frameAt(city, ...args) {
    const result = frameAt(city, ...args);
    if (city.follow) {
      Object.assign(result.frame.dynamics.effects, { surfaceDetail: true, wallShelter: 0.6, wallBounce: 0.4 });
      city.camera = result.frame.camera;
      city.follow(city.camera.eye);
    }
    return result;
  },
  async open(renderer, say, fail, { time, choice }) {
    await say('Reading the map…');
    const data = await (await fetch('./poznan.json')).json();
    await say('Building Poznań…');
    const { tiles, ...city } = createCity(data, { separateBuildings: regional });
    if (regional) {
      await say('Laying out the streets of Jeżyce…');
      const { district } = await import('./architecture.js');
      const { follow, openDistrict, prepare, selectBuilding } = await import('../buildings/prepare.js');
      const architecture = await prepare(await district(data, city.ground), pack, { preset: 'urban', ground: city.ground });
      const buildings = await openDistrict(renderer, architecture, tiles, {
        worker: !query.has('sync'), limits: { sceneCorners: 24_000_000 },
      });
      const eye = frameAt(city, time, 1.6, choice).frame.camera.eye;
      await buildings.update({ focus: eye });
      city.follow = follow(buildings, fail);
      const label = document.querySelector('#building');
      selectBuilding(document.querySelector('canvas'), buildings, architecture.plans, () => city.camera, (text, pick) => {
        label.textContent = pick ? pick.sourceKey + ' · ' + text : '';
      });
      return city;
    }
    renderer.load({ format: 1, generator: 1, seed: 7, packs: [await packSource(JSON.stringify(pack))], materials: {}, models: {}, tiles: [] });
    for (const tile of tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    return city;
  },
});
