import { Obstacles, Tiles } from '@map3d/kit';
import { ways } from './map.js';
import { neighbourhoods } from './town-buildings.js';
import { streets, streetModels } from './town-streets.js';

const colours = {
  townIvory: [0xd8d2c8, 'weatheredPlaster'],
  townChalk: [0xd6d7d4, 'weatheredPlaster'],
  townOchre: [0xc1ac8e, 'weatheredPlaster'],
  townSand: [0xb5b0a7, 'weatheredPlaster'],
  townSalmon: [0xbea89d, 'weatheredPlaster'],
  townBrick: [0x805646, 'weatheredBrick'],
  townWood: [0x826956, 'planks'],
  townClay: [0x995c48, 'tiles'],
  townRed: [0x81473d, 'tiles'],
  townBrown: [0x6a4940, 'tiles'],
  townUmber: [0x60524c, 'tiles'],
  townGraphite: [0x434342, 'tiles'],
  townFaded: [0x907062, 'tiles'],
  townSlate: [0x4b5155, 'standingSeam', 0.54, 0.16],
  townZinc: [0x73797b, 'standingSeam', 0.5, 0.32],
  townCopper: [0x529584, 'standingSeam', 0.6, 0.12],
  townFelt: [0x797875, 'roofingFelt'],
  townStraw: [0x988264, 'grain'],
  townGlass: [0x43535c, 'window', 0.22],
  townShade: [0x353e45, 'window', 0.27],
  townBalustrade: [0x576369, null, 0.38, 0.22],
  townArch: [0x303236, 'archedWindow', 0.45],
  townTrim: [0xe2ded0, 'concrete'],
  townRoad: [0x545353, 'wornAsphalt'],
  townAsphalt: [0x46474a, 'asphalt'],
  townGranite: [0x968f87, 'pavingBlocks'],
  townPavers: [0x87726a, 'pavingBlocks'],
  townConcrete: [0x8b8881, 'weatheredConcrete'],
  townSoil: [0x4b463d, 'dirt'],
  townYard: [0x817c70, 'gravel'],
  townLawn: [0x616644, 'lawn'],
  townGarden: [0x545e43, 'lawn'],
  townHedge: [0x36432b, 'foliage'],
  townFence: [0x68594d, 'planks'],
  townTrail: [0xb9a686, 'dirt'],
  townPlanks: [0xa58c72, 'planks'],
  townBallast: [0x706963, 'gravel'],
  townTies: [0x483e35, 'timber'],
  townTurf: [0x537947, 'lawn'],
  townCourt: [0xa65237, 'dirt'],
  townSteel: [0x8c9395, null, 0.37, 0.48],
  townTyre: [0x232327],
  townPaint: [0xdad7ca],
  townBlue: [0x274771, null, 0.3, 0.18],
  townWhite: [0xe4e5e3, null, 0.3],
  townBulb: [0xe4e5e3, null, 0.3],
  townScarlet: [0xb63829, null, 0.3],
  townYellow: [0xffc33e, null, 0.42],
};

/** Town geometry uses the same local metres as the beach, docks and dunes. */
export function town() {
  const materials = {}, finishes = {};
  for (const [id, [rgb, finish, roughness = 0.84, metallic = 0]] of Object.entries(colours)) {
    const color = [16, 8, 0].map(shift => ((rgb >> shift) & 255) / 255);
    materials[id] = { color, roughness, metallic };
    if (finish) finishes[id] = finish;
  }
  const blocked = new Obstacles();
  for (const { line, holes, tags } of ways) {
    if (tags.building || tags.leisure === 'pitch' || tags.railway === 'platform') blocked.area([line, ...holes]);
  }
  const size = 256;
  const details = new Tiles(size);
  const { roads, lamps } = streets(details, blocked);
  const houses = neighbourhoods(details, blocked, roads);
  const streetTiles = details.list('town/street');
  const byId = new Map(streetTiles.map(tile => [tile.id, tile]));
  for (const lamp of lamps) {
    const [x, y] = lamp.at;
    const tile = byId.get(`town/street/${Math.floor(x / size)}:${Math.floor(y / size)}`);
    if (tile) (tile.lamps ??= []).push(lamp);
  }
  return {
    materials, finishes, models: streetModels(),
    windowGrids: { townGrid: { glazing: 'townShade', occupied: { glazing: 'townGlass', fraction: 0.32 } } },
    tiles: [...houses, ...streetTiles],
  };
}
