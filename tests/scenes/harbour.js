import * as engine from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { Tiles, attachOrbit, conditions, orbitFrom, orbitPose, stageFrame } from '@map3d/kit';
import { viewer } from '../../examples/viewer/ui.js';
import { author } from '../../examples/buildings/author.js';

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

export async function harbour() {
  document.body.innerHTML = `<link rel="stylesheet" href="/examples/viewer/viewer.css">
    <canvas width="1920" height="1080"></canvas><output>Opening…</output>
    <nav><button value="quay">Quay</button><button value="court">Courtyard</button><button value="passage">Passage</button></nav>`;
  const ui = viewer('Harbour');
  const canvas = document.querySelector('canvas'), save = document.querySelector('#save');
  const recipe = await (await fetch('/fixtures/harbour.json')).json();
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
  let orbit, selected;
  function show(value) {
    orbit = value;
    const frame = stageFrame({ ...orbitPose(orbit), aspect: 16 / 9, time: 4, now, blur: 0 });
    if (selected === 'court') frame.camera.cutaway = { center: [12, 9, 0.6], radius: 2, path: [[21, 9, 0.6], [21, 15, 0.6]] };
    const view = engine.applyLook('outdoor-v1', frame, { tier: 'medium', facts: renderer.facts });
    if (!renderer.draw(view)) throw new Error('Empty drawing buffer');
  }
  for (const stop of document.querySelectorAll('nav button')) stop.onclick = () => {
    selected = stop.value;
    show(orbitFrom(views[selected]));
  };
  attachOrbit(canvas, { read: () => orbit, write: show, limits: { minDistance: 3, maxDistance: 300 } });
  document.querySelector('nav [value=quay]').click();
  ui.busy('');
  save.onclick = () => {
    show(orbit);
    engine.savePicture('harbour.png', { canvas }).catch(ui.fail);
  };
}
