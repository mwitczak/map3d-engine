// An invented village, suburban street, estate and market square. These are
// observations in metres, independent of the selected architecture program.
import { buildingSite } from '@map3d/engine';
import { conditions, stageFrame } from '@map3d/kit';
import { mapBuildingEvidence } from '@map3d/osm';
import { rectangle } from './catalogue.js';
import { landscape, pack, traffic } from './land.js';

const equipment = (kind, key, x, y, sizeCm, columns = 1, rows = 1) =>
  ({ kind, key, atCm: [x * 100, y * 100], sizeCm, columns, rows });

function survey() {
  const buildings = [], parcels = [];
  function plot(key, x, y, width, depth) { parcels.push({ key, outer: rectangle(x, y, width, depth) }); }
  function put(key, x, y, w, d, type, levels, roof, tags, items) {
    const evidence = mapBuildingEvidence({ building: type, 'building:levels': levels, 'roof:shape': roof, ...tags });
    if (items) evidence.equipment = items;
    const building = { key, outer: rectangle(x, y, w, d), evidence };
    buildings.push(building);
    return building;
  }

  const yard = { landuse: 'farmyard' };
  const clay = { 'roof:material': 'tiles', 'roof:colour': '#99513c' };
  const brick = { 'building:material': 'brick' };
  plot('orchard', -18, 5, 48, 62);
  const house = put('orchard/home', -10, 9, 19, 12, 'farm', 1, 'gabled',
    { ...yard, ...clay, 'building:colour': '#e5d7bd', 'roof:height': 3.8, 'roof:levels': 1 }, [
      equipment('stack', 'west', -7, 15, [78, 64, 154]),
      equipment('stack', 'kitchen', 5.75, 15.75, [90, 68, 148]),
      equipment('window', 'loft', 2, 14, [275, 94, 12], 2),
    ]);
  house.outer = [[-10, 9], [-3, 9], [-3, 12], [9, 12], [9, 21], [-10, 21]];
  put('orchard/smithy', 16, 11, 10, 6, 'workshop', 1, 'gabled', { ...yard, ...brick, 'roof:material': 'slate' });
  put('orchard/hay', -9, 35, 21, 9, 'barn', 1, 'gabled', { ...yard, 'building:material': 'wood' });
  put('orchard/cattle', 19, 22, 9, 30, 'cowshed', 1, 'gabled', { ...yard, ...brick });
  put('orchard/shed', -16, 26, 6, 5, 'shed', 1, 'skillion', yard);
  put('garden', -48, 11, 16, 10, 'house', 2, 'hipped', { ...clay, start_date: '1997' }, [
    equipment('dormer', 'south', -40, 13.25, [184, 134, 172]),
  ]);
  put('garden/garage', -30, 13, 7, 6, 'garage', 1, 'flat');
  put('garden/hay', -52, 33, 24, 9, 'barn', 1, 'gabled', { ...yard, ...brick });
  plot('garden', -56, 6, 36, 58);
  put('renewal', 39, 10, 16, 10, 'house', 2, 'hipped', { start_date: '2016', 'roof:material': 'slate' }, [
    equipment('solar', 'array', 47, 12.5, [630, 248, 15], 6, 2),
  ]);
  put('renewal/barn', 40, 33, 20, 10, 'barn', 1, 'gabled', yard);
  plot('renewal', 33, 6, 36, 55);

  for (const x of [-283, -239, -194, -146, -94, 79, 119, 164]) {
    put('farm/' + x, x, 11, 14, 8, 'farm', 1, 'gabled', { ...yard, ...(x % 2 ? clay : brick) });
    put('farm/' + x + '/store', x + 3, 32, 19, 9, 'barn', 1, 'gabled', { ...yard, 'building:material': x % 2 ? 'wood' : 'brick' });
    plot('farm/' + x, x - 3, 6, 33, 60);
  }
  for (let x = -273; x < 475; x += 38) {
    if (Math.abs(x) < 52) continue;
    put('south/' + x, x, -23, 14, 9, 'house', 2, x % 3 ? 'gabled' : 'hipped');
  }
  for (let i = 0; i < 9; i++) {
    const x = 211 + i * 31;
    const key = 'orchard-road/' + i;
    const barn = i % 4 === 1;
    put(key, x, 10 + i % 3, barn ? 18 : 13, barn ? 8 : 10, 'detached', barn ? 1 : 2,
      barn ? 'gabled' : ['hipped', 'gabled', 'flat'][i % 3],
      barn ? { 'roof:material': 'standing_seam', start_date: '2021' } : i % 3 === 2 ? { start_date: '1974' } : { start_date: '2014' });
    put(key + '/garage', x + 16, 23, 7, 6, 'garage', 1, 'skillion');
    plot(key, x - 4, 6, 30, 38);
  }

  const concrete = { start_date: '1976' };
  for (const [x, y, levels] of [[504, 24, 5], [568, 14, 5], [570, 62, 11], [649, 22, 5], [655, 68, 5],
    [580, -63, 5], [668, -54, 11]]) {
    put('estate/' + x, x, y, 56, 12, 'apartments', levels, 'flat', concrete);
  }
  for (const x of [515, 547, 706]) put('tower/' + x, x, 80, 19, 19, 'apartments', 11, 'flat', concrete);
  put('pre-estate', 630, 10, 10.6, 9.8, 'house', 2, 'flat', { ...concrete, height: 6.7 });
  put('villa', 625, -23, 11, 10, 'house', 2, 'flat', concrete);
  put('kiosk', 700, -23, 24, 11, 'pavilion', 1, 'flat');
  put('teaching', 733, 30, 56, 13, 'school', 3, 'flat', { ...concrete, amenity: 'school' });
  put('sports', 762, 47, 31, 16, 'sports_hall', 1, 'flat');
  put('garages', 510, -41, 28, 6, 'garages', 1, 'flat');

  let x = 816;
  for (const [i, width] of [19, 22, 24, 20, 8, 24, 19, 23].entries()) {
    const key = 'market/' + i;
    const shop = { start_date: String(1888 + i * 3), shop: i % 2 ? 'bakery' : 'florist' };
    const passage = i === 4;
    put(key, x, 8, width, 14, 'apartments', i === 0 || i === 6 ? 3 : 4,
      ['hipped', 'gabled', 'mansard', 'gabled', 'flat', 'gambrel', 'gabled', 'hipped'][i],
      { ...shop, ...(i % 3 === 0 ? brick : {}), ...(i === 2 || i === 6 ? clay : {}),
        ...(passage ? { min_height: 4.2, height: 15.4, 'building:min_level': 1 } : {}) });
    if (!passage) {
      const rear = put(key + '/rear', x, 22, 7, 22, 'apartments', 3, 'skillion', { start_date: shop.start_date });
      rear.evidence.attributes.rear = true;
      put(key + '/coach', x + 7, 37, width - 7, 7, 'apartments', 2, 'gabled', { ...brick, start_date: shop.start_date });
    }
    x += width;
  }
  put('market/produce', 924, -40, 47, 26, 'supermarket', 1, 'flat', { shop: 'supermarket' });
  put('market/store', 995, 19, 72, 35, 'warehouse', 1, 'flat');
  put('market/works', 1002, -30, 29, 17, 'industrial', 1, 'gabled', { 'building:material': 'metal' });
  for (let i = 0; i < 8; i++) put('courts/' + i, 813 + 21 * i, 63, 21, 13, 'apartments', 4, 'hipped', { start_date: '1910' });
  for (let i = 0; i < 6; i++) put('row/' + i, 746 + 9 * i, -22, 9, 8, 'terrace', 2, 'gabled');

  // Sparse settlements beyond the ordinary nine owners are only visible in flight.
  for (const start of [-1110, -690, 1280, 1740]) for (let i = 0; i < 9; i++) {
    const x = start + i * 28;
    put('outlying/' + x, x, i % 2 ? 10 : -19, 13, 8, 'house', i % 2 + 1, i % 3 ? 'gabled' : 'hipped');
  }
  return { buildings, parcels, streets: [{ line: [[-2100, 0], [2400, 0]] }, { line: [[502, 51], [718, 51]] },
    { line: [[812, 54], [980, 54]] }] };
}

export const cameras = {
  farm: { eye: [25, -18, 16], target: [0, 15, 4] },
  estate: { eye: [645, -38, 21], target: [610, 21, 9] },
  square: { eye: [822, -21, 14], target: [859, 12, 10] },
  suburb: { eye: [333, -21, 16], target: [298, 20, 3] },
  flight: { eye: [395, -380, 1500], target: [395, 0, 0], up: [0, 0, 1], fovY: 1.07 },
};

function frame({ camera = cameras.farm, time = 3, choice = {}, aspect = 16 / 9 } = {}) {
  const state = { season: 'summer', hour: 15.8, weather: 'clear', ...choice };
  const now = conditions(state, { latitude: 52 * Math.PI / 180, clear: 1.7 });
  const high = camera.eye[2] > 230;
  return stageFrame({ ...camera, aspect, time, now, high, near: 0.27, blur: 0, ...traffic(time, camera.eye[0], now.environment),
    effects: { shadowRange: high ? 480 : 180, nearShadowRange: 40, surfaceDetail: true,
      wallShelter: 0.6, wallBounce: 0.4, weatherShelter: 70, wetMirror: now.environment.rain > 0.2 ? 0.04 : 0 } });
}

export function place(preset = 'lowlands') {
  const surveyData = survey();
  const tileField = landscape(preset);
  return { pack, tiles: tileField, frame, survey: surveyData,
    site: () => buildingSite(surveyData, {
      release: 'authored-1', frame: 'street', landCover: (x, y) => Math.abs(y) > (x < 210 ? 40 : 100) ? 'field' : 'residential',
      parcels: surveyData.parcels, landStatus: 'ready', registerStatus: 'missing',
    }) };
}
