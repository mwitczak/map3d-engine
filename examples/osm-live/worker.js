import { createBuilder } from './district.js';
import { DENSE } from './tiles.js';

// Module workers do not inherit the document's import map.
async function open({ urls, scene, style }) {
  const [engine, osm, city, kit, pl] = await Promise.all(urls.map(url => import(url)));
  return createBuilder({ engine, osm, city, kit, pl, scene, style });
}

let ready;
self.onmessage = async ({ data }) => {
  try {
    ready ??= open(data.setup);
    const build = await ready;
    const result = await build(data);
    self.postMessage({ result }, result.changes.map(c => c.packed));
  } catch (error) {
    const dense = error.code === 'MAP3D_GEOMETRY_LIMIT' || /too many|vertex limit/i.test(String(error));
    self.postMessage({ error: dense ? DENSE : error.message ?? String(error) });
  }
};
