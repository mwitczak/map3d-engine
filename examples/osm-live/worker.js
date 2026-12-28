import { createBuilder as districtBuilder } from './district.js';
import { DENSE } from './tiles.js';

// Module workers do not inherit the document's import map.
export async function createBuilder({ urls, scene, style }) {
  const [engine, osm, city, kit, pl] = await Promise.all(urls.map(url => import(url)));
  const build = await districtBuilder({ engine, osm, city, kit, pl, scene, style });
  return async input => {
    try {
      const value = await build(input);
      return {
        value,
        signatures: new Map(value.changes.map(c => [c.id, c.signature])),
        transfer: value.changes.map(c => c.packed),
      };
    } catch (error) {
      if (error.code === 'MAP3D_GEOMETRY_LIMIT' || /too many|vertex limit/i.test(String(error))) throw new Error(DENSE);
      throw error;
    }
  };
}
