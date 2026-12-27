import { packSource } from '@map3d/engine';
import { source } from '@map3d/buildings-pl';
import { pack, furnitureStyle, land, streetDetails, TREE } from '../poznan/pack.js';

export async function districtScene() {
  const local = {
    ...pack, id: 'example.osm-live',
    materials: {
      ...pack.materials,
      wheat: { color: [0.72, 0.62, 0.34], roughness: 0.9, metallic: 0 },
      sand: { color: [0.8, 0.74, 0.57], roughness: 0.92, metallic: 0 },
      setts: { color: [0.47, 0.43, 0.39], roughness: 0.8, metallic: 0 },
      gravel: { color: [0.48, 0.4, 0.31], roughness: 0.95, metallic: 0 },
    },
    finishes: { ...pack.finishes, wheat: 'crops', sand: 'grain', sidewalk: 'pavingBlocks', parking: 'wornAsphalt',
      gravel: 'gravel', setts: 'cobblestone' },
    weather: { ...pack.weather, snow: [...pack.weather.snow, 'wheat', 'sand', 'setts', 'gravel'],
      wet: [...pack.weather.wet, 'setts', 'gravel'] },
  };
  const packs = [await packSource(JSON.stringify(local), 1), source()];
  const scene = { format: 1, generator: 1, seed: 7, packs, materials: {}, models: {}, tiles: [] };
  const style = {
    streets: { ...pack.streets, ...streetDetails },
    land: { ...land, cover: { ...land.cover, farmland: 'wheat', orchard: 'park', wetland: 'meadow',
      homeLawn: 'meadow', scrub: 'meadow', sand: 'sand', rock: 'stone' } },
    furniture: furnitureStyle, tree: TREE, bridges: pack.bridges, rail: pack.rail,
    architecture: { ...pack.architecture,
      inferredRoof: { ...pack.architecture.inferredRoof, palette: ['clayRoof', 'slateRoof'] } },
  };
  return { scene, style };
}
