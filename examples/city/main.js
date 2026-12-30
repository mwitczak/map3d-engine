import { run } from '../viewer/viewer.js';
import { follow, openDistrict, prepare, selectBuilding } from '../buildings/prepare.js';
import { district } from './architecture.js';
import { createCity } from './city.js';
import { LENGTH, LOOP, SCENES, frameAt } from './film.js';
import { pack } from './pack.js';

const query = new URLSearchParams(location.search);
const vertexLimit = 24_000_000;

run({
  title: 'City', scenes: SCENES, help: 'Select a building for details.',
  tier: 'medium', look: 'outdoor-v1',
  scene: LENGTH, loop: LOOP, reach: 320, area: 260, vertexLimit,
  frameAt(city, ...args) {
    const result = frameAt(city, ...args);
    city.camera = result.frame.camera;
    city.pending = city.follow(city.camera.eye);
    return result;
  },
  async open(renderer, say, fail, { time, choice, signal, compact }) {
    await say('Reading the map…');
    const data = await (await fetch('./city.json', { signal })).json();
    await say('Building the city…');
    const tier = compact ? 'low' : 'medium';
    const { tiles, ...city } = createCity(data, tier);
    await say('Laying out the streets…');
    const architecture = await prepare(await district(data, city.ground), pack, { preset: 'urban', ground: city.ground, tier });
    const buildings = await openDistrict(renderer, architecture, tiles, {
      worker: !query.has('sync'), signal, compact, limits: { sceneCorners: vertexLimit },
    });
    city.follow = follow(buildings, fail, compact ? 16 : 8);
    await city.follow(frameAt(city, time, 1.6, choice).frame.camera.eye);
    const label = document.querySelector('#building');
    selectBuilding(document.querySelector('canvas'), buildings, architecture.plans, () => city.camera, (text, pick) => {
      label.textContent = pick ? pick.sourceKey + ' · ' + text : '';
    }, signal);
    return city;
  },
});
