// An independent author can supply all the architecture through a JSON file.
import * as engine from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { Tiles, attachOrbit, conditions, orbitFrom, orbitPose, stageFrame } from '@map3d/kit';
import { author } from './author.js';

const canvas = document.querySelector('canvas'), save = document.querySelector('#save');
const output = document.querySelector('output');
const reveal = new URLSearchParams(location.search).has('cutaway');
const views = {
  quay: { eye: [93, -96, 42], target: [49, 7, 4] },
  court: { eye: [-4, -26, 42], target: [17, 12, 4] },
  passage: { eye: [87, -14, 2.2], target: [90, 8, 3.2] },
};

function waterfront() {
  const tiles = new Tiles(512), quay = tiles.at(0, 0);
  const surface = (name, x, y, w, d, z) => quay.polygon(name,
    [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]]);
  surface('water', -450, -360, 900, 600, -0.5);
  surface('paving', -24, -14, 170, 72, 0);
  surface('road', -24, -10.5, 170, 5, 0.02);
  for (let x = -24; x < 144; x += 8) surface('render', x, -8, 2.4, 0.11, 0.029);
  return tiles.list('port');
}

async function start() {
  const recipe = await (await fetch('../harbour.json')).json();
  const { manifest, source } = await author(engine, recipe);
  const program = await engine.readBuildingProgram(manifest, [source]);
  const site = engine.buildingSite(recipe.city, { release: 'port-1', frame: 'quay' });
  let compiled;
  try { compiled = await engine.compileBuildings(site, program, 7); }
  finally { program.dispose(); }
  const buildings = new Buildings({ buildings: engine.buildingEntries(site, compiled) });
  const tiles = waterfront();
  tiles.push({ id: 'houses', meshes: buildings.meshes('houses'), instances: [] });
  const material = color => ({ color, metallic: 0, roughness: 0.8 });
  const scene = { format: 1, generator: 1, seed: 7, packs: [source], tiles, models: {}, materials: {
    paving: material([0.75, 0.72, 0.65]), road: material([0.38, 0.37, 0.36]), water: material([0.21, 0.4, 0.44]),
  } };
  const renderer = await engine.createRenderer(canvas, engine.tierRendererOptions('medium'));
  addEventListener('pagehide', event => { if (!event.persisted) renderer.dispose(); });
  renderer.load(scene);
  const now = conditions({ season: 'summer', hour: 10, weather: 'clear' }, { latitude: 0.9 });
  let orbit;
  function show(value) {
    orbit = value;
    const frame = stageFrame({ ...orbitPose(orbit), aspect: 16 / 9, time: 4, now, blur: 0, effects: { surfaceDetail: true } });
    if (reveal) frame.camera.cutaway = { center: [12, 9, 0.6], radius: 2, path: [[21, 9, 0.6], [21, 15, 0.6]] };
    if (!renderer.draw(engine.limitFrame('medium', frame))) throw new Error('Empty drawing buffer');
  }
  const stops = document.querySelectorAll('nav button');
  for (const stop of stops) stop.onclick = () => {
    for (const b of stops) b.setAttribute('aria-pressed', String(stop === b));
    show(orbitFrom(views[stop.value]));
  };
  attachOrbit(canvas, { read: () => orbit, write: show, limits: { minDistance: 3, maxDistance: 300 } });
  stops[reveal ? 1 : 0].click();
  output.textContent = '';
  save.disabled = false;
  save.onclick = () => {
    show(orbit);
    const link = document.createElement('a');
    link.download = 'harbour.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  };
}

start().catch(error => { output.textContent = error.message || String(error); });
