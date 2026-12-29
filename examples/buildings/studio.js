import * as engine from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { conditions, stageFrame, Tiles } from '@map3d/kit';
import { mapBuildingEvidence } from '@map3d/osm';
import { manifest, source } from '@map3d/buildings-pl';
import { catalogueCity } from './catalogue.js';

export async function studio(canvas) {
  const seed = 20261220, packs = [source('high')];
  const site = engine.buildingSite(catalogueCity(mapBuildingEvidence, 300), { release: 'sample-1', frame: 'metres' });
  const program = await engine.readBuildingProgram(manifest('lowlands', 'high'), packs);
  let result;
  try { result = await engine.compileBuildings(site, program, seed); }
  finally { program.dispose(); }
  const buildings = engine.buildingEntries(site, result);
  const board = new Tiles(4096);
  board.at(0, 0).polygon('base', [[-420, -420, 0], [2400, -420, 0], [2400, 1500, 0], [-420, 1500, 0]]);
  const tiles = board.list('studio');
  for (let i = 0; i < buildings.length; i++) {
    const id = 'b/' + i;
    const one = new Buildings({ buildings: [buildings[i]] }, undefined, { profile: 'high' });
    tiles.push({ id, meshes: one.meshes(id), instances: [] });
  }
  const renderer = await engine.createRenderer(canvas, { ...engine.tierRendererOptions('medium'), samples: 4 });
  renderer.load({ format: 1, generator: 1, seed, packs, models: {}, tiles,
    materials: { base: { color: [0.85, 0.83, 0.76], roughness: 1, metallic: 0 } } });
  const now = conditions({ season: 'summer', hour: 10.1, weather: 'clear' }, { latitude: 0.91 });
  function draw(pose) {
    const frame = stageFrame({ ...pose, aspect: canvas.width / canvas.height, near: 0.2, far: 225,
      fovY: 0.68, time: 4, now, blur: 0, effects: { shadowRange: 158, nearShadowRange: 42,
        vignette: 0, groundVariation: 0, warmth: 0 } });
    const view = engine.applyLook('outdoor-v1', frame, { tier: 'medium', facts: renderer.facts });
    if (!renderer.draw(view)) throw new Error('Empty catalogue frame');
  }
  return { buildings, plans: result.plans, draw, dispose: () => renderer.dispose() };
}
