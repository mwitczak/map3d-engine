import { buildingRelease, compileBuildings, createBuildingStream, loadScene, packSource, readBuildingProgram } from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { screenRay } from '@map3d/kit';
import { look, manifest, source } from '@map3d/buildings-pl';
import { consumeTiles, tileGroups } from '../viewer/tiles.js';
import { ageingFor } from './ageing.js';
import { dispatch } from './dispatch.js';

export async function prepare(site, pack, { preset = 'lowlands', profile = 'medium', tier = 'medium', seed = 7, ground, colorLimit = 0 } = {}) {
  const packs = [await packSource(JSON.stringify(pack), 1), source(profile)];
  const scene = { format: 1, generator: 1, seed, packs, materials: {}, models: {}, tiles: [] };
  const program = await readBuildingProgram(manifest(preset, profile), packs);
  try {
    const compiled = await compileBuildings(site, program, seed, { colorLimit });
    if (compiled.colorSource) packs.push(compiled.colorSource);
    const ageing = tier === 'low' ? undefined : ageingFor(look(preset));
    return { scene, release: buildingRelease(site, compiled, { ground, ageing }), plans: compiled.plans };
  } finally { program.dispose(); }
}

export async function openDistrict(renderer, architecture, tiles, { worker = false, signal, compact = false, ...options } = {}) {
  const { scene, release } = architecture;
  signal?.throwIfAborted();
  const remote = worker ? dispatch(scene) : undefined;
  if (remote) signal?.addEventListener('abort', () => remote.close(), { once: true });
  try {
    await loadScene(renderer, { ...scene, tiles: compact ? consumeTiles(tiles) : tileGroups(tiles), signal });
    const stream = await createBuildingStream(renderer, {
      scene: compact ? scene : { ...scene, tiles }, Buildings, build: remote?.build, concurrency: compact ? 1 : 2, ...options,
    });
    const close = () => stream.dispose().catch(error => { if (!signal?.aborted) throw error; });
    if (signal?.aborted) { await close(); signal.throwIfAborted(); }
    signal?.addEventListener('abort', close, { once: true });
    return {
      stream,
      update: view => stream.update(release, { lighting: !compact, signal, ...view }),
      async dispose() { signal?.removeEventListener('abort', close); remote?.close(); await close(); },
    };
  } catch (error) {
    remote?.close();
    throw error;
  }
}

export function follow(district, onError, spacing = 8) {
  let running, queued, last;
  async function drain() {
    while (queued) {
      last = queued;
      queued = undefined;
      await district.update({ focus: last });
    }
  }
  return ([x, y]) => {
    queued = last && Math.hypot(x - last[0], y - last[1]) < spacing ? undefined : [x, y];
    if (!running && queued) running = drain().catch(onError).finally(() => { running = undefined; });
    return running;
  };
}

const names = new Map(Object.entries({
  'historic.main': 'Tenement', 'historic.rear': 'Rear wing', 'historic.brick': 'Brick tenement',
  'house.row': 'Terraced house', 'service.market': 'Market', 'service.pavilion': 'Shop',
  'public.school': 'School', 'public.gym': 'Sports hall', 'farm.barn': 'Barn', 'farm.byre': 'Cowshed',
  estate: 'Apartment block', panel: 'Apartment block', house: 'House', rural: 'House', garage: 'Garage',
  farm: 'Farm building', industrial: 'Industrial building', public: 'Public building',
}));

// Supply the last displayed camera. Drags over four CSS pixels do not select a building.
export function selectBuilding(canvas, district, plans, currentCamera, label, { signal, phone, sourceKey, onSelect }) {
  const index = new Map(plans.map(p => [p.key, p]));
  let down, timer;
  function hide() {
    clearTimeout(timer);
    label.textContent = '';
  }
  if (phone) {
    signal.addEventListener('abort', hide, { once: true });
    label.addEventListener('click', hide, { signal });
  }
  canvas.addEventListener('pointerdown', e => { down = e.isPrimary && [e.clientX, e.clientY]; }, { signal });
  canvas.addEventListener('click', event => {
    const camera = currentCamera();
    if (!camera || !down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 4) return;
    down = undefined;
    if (phone && label.textContent) return hide();
    const rect = canvas.getBoundingClientRect();
    const ray = screenRay(camera, rect, [event.clientX - rect.x, event.clientY - rect.y]);
    const pick = district.stream.pickRay(ray)?.building;
    onSelect?.();
    const plan = pick && index.get(pick.key);
    if (!plan) return hide();
    const floors = plan.levels + (plan.levels === 1 ? ' floor' : ' floors');
    if (phone) {
      const name = names.get(pick.archetype) ?? names.get(pick.archetype.split('.')[0]) ?? 'Building';
      clearTimeout(timer);
      label.textContent = name + ' · ' + floors;
      timer = setTimeout(hide, 3200);
    } else {
      label.textContent = (sourceKey ? pick.sourceKey + ' · ' : '') +
        [pick.archetype, floors, plan.roof.shape, pick.detail].join(' · ');
    }
  }, { signal });
}
