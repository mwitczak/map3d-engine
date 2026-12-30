import { model } from '@map3d/kit';
import { pack } from './pack.js';

// Keep the full balcony rails, wheels and crowns around Street and Facade.
function foreground([x, y], radius) {
  return Math.min(Math.hypot(x + 370, y + 131), Math.hypot(x - 50, y + 80)) < radius;
}

export function phonePack() {
  const models = { ...pack.models };
  for (const screen of ['porcelain', 'mist', 'harbour']) {
    const id = 'balcony-' + screen + '-far';
    // At a distance the slab and the coloured front screen define the silhouette.
    models[id] = model(models[id].parts.slice(0, 2));
  }
  return { ...pack, models };
}

export function phoneDetail(x, y, distance, floors) {
  if (foreground([x, y], 95)) return { detail: 'middle', reduction: 2 };
  const keepWindows = distance < 265 || floors >= 8;
  return { detail: 'far', reduction: keepWindows ? 7 : 10 };
}

export function phoneInstances(instances, tileId) {
  let count = 0;
  for (const item of instances) {
    const { id, model, at } = item;
    if (model.startsWith('balcony-') || id.startsWith('car/')) {
      if (!model.endsWith('-far') && !foreground(at, 52)) item.model += '-far';
    } else if (id.startsWith('tree/') || id.startsWith('sapling/')) {
      if (!foreground(at, 42)) item.model = model.split('/')[0] + (foreground(at, 120) ? '/1' : '/2');
    } else if (id.startsWith('shrub/') && !foreground(at, 125) && Number(id.slice(6)) % 2) continue;
    // Feature IDs determine order across the whole scene. Keep a sheet's
    // poses together, then one contiguous run per model. The old ID still
    // distinguishes equal models and gives each tree its own variation.
    if (tileId) item.id = tileId + '/poses/' + item.model + ':' + id;
    instances[count++] = item;
  }
  instances.length = count;
}
