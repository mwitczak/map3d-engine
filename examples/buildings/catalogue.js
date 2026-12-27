/** A small, authored identification key. Dimensions are metres. No class overrides. */
export const catalogue = [
  ['historic.main', 'apartments', 21, 14, 4, 'mansard', { shop: 'bakery', start_date: '1906' }],
  ['historic.rear', 'apartments', 19, 7, 3, 'skillion', { start_date: '1908' }, { rear: true }],
  ['historic.brick', 'apartments', 25, 12, 3, 'gabled', { start_date: '1890', 'building:material': 'brick' }, { converted: true }],
  ['panel.low', 'apartments', 56, 12, 5, 'flat', { start_date: '1973' }],
  ['panel.tall', 'apartments', 49, 13, 11, 'flat', { start_date: '1982' }],
  ['panel.point', 'apartments', 19, 18, 11, 'flat', { start_date: '1984' }],
  ['estate.new', 'apartments', 28, 17, 5, 'flat', { start_date: '2019' }],
  ['house.cube', 'house', 10.5, 9.8, 2, 'flat', { height: '6.4' }],
  ['house.transition', 'house', 13, 9, 2, 'hipped', { start_date: '1993' }],
  ['house.modern', 'detached', 16, 11, 2, 'hipped', { start_date: '2021', 'roof:material': 'slate' }],
  ['house.barn', 'house', 17, 8, 1, 'gabled', { start_date: '2020', 'roof:material': 'standing_seam' }],
  ['house.row', 'terrace', 9, 7, 2, 'gabled'],
  ['rural.house', 'farm', 14, 8, 1, 'gabled', { 'roof:levels': '1', 'building:material': 'brick', landuse: 'farmyard' }],
  ['rural.renewed', 'house', 14, 9, 2, 'gabled', { 'building:material': 'plaster', landuse: 'farmyard' }],
  ['farm.barn', 'barn', 17, 8, 1, 'gabled', { 'building:material': 'wood', landuse: 'farmyard' }],
  ['farm.byre', 'cowshed', 34, 10, 1, 'gabled', { landuse: 'farmyard' }],
  ['farm.utility', 'shed', 8, 4, 1, 'skillion'],
  ['garage.single', 'garage', 6, 4, 1, 'flat'],
  ['garage.row', 'garages', 27, 6, 1, 'flat'],
  ['service.pavilion', 'pavilion', 24, 11, 1, 'flat'],
  ['service.market', 'supermarket', 47, 26, 1, 'flat'],
  ['public.school', 'school', 56, 12, 3, 'flat', { amenity: 'school' }],
  ['public.gym', 'sports_hall', 33, 17, 1, 'flat'],
  ['industrial.small', 'industrial', 29, 17, 1, 'gabled', { 'building:material': 'metal' }],
  ['industrial.large', 'warehouse', 72, 35, 1, 'flat'],
  ['office', 'office', 31, 16, 4, 'flat'],
  ['public.other', 'library', 19, 13, 2, 'gabled'],
  ['neutral', 'yes', 9, 8],
];

export const rectangle = (x, y, width, depth) => [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]];

export function specimen(map, index, x, y, key = 'sample/' + String(index).padStart(2, '0')) {
  const [, building, w, h, levels, roof, tags, attributes] = catalogue[index];
  const evidence = map({ building, 'building:levels': levels, 'roof:shape': roof, ...tags });
  Object.assign(evidence.attributes, attributes);
  return { key, outer: rectangle(x, y, w, h), evidence };
}

export function catalogueCity(map, spacing = 105) {
  const buildings = catalogue.map((_, i) => specimen(map, i, (i % 7) * spacing, Math.floor(i / 7) * spacing));
  const streets = Array.from({ length: 4 }, (_, i) => ({ key: 'access' + i,
    line: [[-10, i * spacing - 7], [7 * spacing, i * spacing - 7]], width: 5.5 }));
  return { buildings, streets };
}
