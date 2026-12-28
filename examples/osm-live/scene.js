import { packSource } from '@map3d/engine';
import { source } from '@map3d/buildings-pl';
import { pack, roads, furnitureStyle, land, streetDetails, TREE } from '../city/pack.js';
import { windowLighting } from './lighting.js';

export async function districtScene() {
  const local = {
    ...pack, id: 'example.osm-live',
    models: { ...pack.models },
    materials: {
      ...pack.materials,
      wheat: { color: [0.72, 0.62, 0.34], roughness: 0.9, metallic: 0 },
      sand: { color: [0.8, 0.74, 0.57], roughness: 0.92, metallic: 0 },
      setts: { color: [0.47, 0.43, 0.39], roughness: 0.8, metallic: 0 },
      gravel: { color: [0.48, 0.4, 0.31], roughness: 0.95, metallic: 0 },
      dirt: { color: [0.48, 0.4, 0.31], roughness: 0.95, metallic: 0 },
      wetland: pack.materials.meadow, homeLawn: pack.materials.meadow,
    },
    finishes: { ...pack.finishes, wheat: 'crops', sand: 'grain', sidewalk: 'pavingBlocks', parking: 'wornAsphalt',
      gravel: 'gravel', dirt: 'dirt', setts: 'cobblestone', wetland: 'wetland', homeLawn: 'lawn' },
    weather: { ...pack.weather, snow: [...pack.weather.snow, 'wheat', 'sand', 'setts', 'gravel', 'dirt', 'wetland', 'homeLawn'],
      wet: [...pack.weather.wet, 'setts', 'gravel', 'dirt'] },
  };
  const unlit = {};
  for (const [model, bulb] of [['lampRoad', 'lampSodium'], ['lampMajor', 'lampLed']]) {
    unlit[model] = model + 'Off';
    local.materials[bulb + 'Off'] = pack.materials[bulb];
    local.models[unlit[model]] = { ...pack.models[model], parts: pack.models[model].parts.map(p =>
      p.material === bulb ? { ...p, material: bulb + 'Off' } : p) };
  }
  const regional = source();
  const windows = windowLighting(local, JSON.parse(regional.text));
  const packs = [await packSource(JSON.stringify(local), 1), regional,
    await packSource(JSON.stringify(windows), regional.priority + 1)];
  const scene = { format: 1, generator: 1, seed: 7, packs, materials: {}, models: {}, tiles: [] };
  const style = {
    wear: { tier: 'medium', asphalt: 'asphalt', paving: ['sidewalk', 'setts'] },
    streets: { ...pack.streets, ...streetDetails }, roads,
    land: { ...land, rock: undefined, cover: { ...land.cover, farmland: 'wheat', orchard: 'park', wetland: 'wetland',
      homeLawn: 'homeLawn', scrub: 'meadow', sand: 'sand', rock: 'stone' } },
    furniture: furnitureStyle, unlit, tree: TREE, bridges: pack.bridges, rail: pack.rail,
    architecture: { ...pack.architecture,
      inferredRoof: { ...pack.architecture.inferredRoof, palette: ['clayRoof', 'slateRoof'] } },
  };
  return { scene, style };
}
