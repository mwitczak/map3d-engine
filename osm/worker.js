import { TerrainSource } from './terrain.js';
import { projectionAt, readTileWindow, surveyWindow } from './tiles.js';

// Module workers do not inherit the document's import map.
let settings, terrain, ready;
async function open() {
  if (!settings.module) return input => ({ value: surveyWindow(input) });
  const module = await import(settings.module);
  return module.createBuilder(settings.setup);
}

self.onmessage = async ({ data }) => {
  const { id, kind, origin } = data;
  try {
    if (data.setup) {
      settings = data.setup;
      terrain = new TerrainSource(settings.heights);
    }
    if (kind === 'cancel') return terrain.cancel();
    if (kind === 'terrain') {
      const field = await terrain.load(projectionAt(origin), data.bounds, data.refresh);
      self.postMessage({ id, result: field }, field ? [field.values.buffer] : []);
      return;
    }
    ready ??= open();
    const [build, input] = await Promise.all([ready, readTileWindow(data)]);
    const { value, signatures, transfer = [] } = await build(input);
    self.postMessage({ id, result: { value, signatures, stamp: input.tiles[0].stamp } }, transfer);
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
