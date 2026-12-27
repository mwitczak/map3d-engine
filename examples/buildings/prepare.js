import { buildingRelease, compileBuildings, createBuildingStream, packSource, packTile, readBuildingProgram } from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { screenRay } from '@map3d/kit';
import { manifest, source } from '@map3d/buildings-pl';
import { dispatch } from './dispatch.js';

export async function prepare(site, pack, { preset = 'lowlands', profile = 'medium', seed = 7, ground, colorLimit = 0 } = {}) {
  const packs = [await packSource(JSON.stringify(pack), 1), source(profile)];
  const scene = { format: 1, generator: 1, seed, packs, materials: {}, models: {}, tiles: [] };
  const program = await readBuildingProgram(manifest(preset, profile), packs);
  try {
    const compiled = await compileBuildings(site, program, seed, { colorLimit });
    if (compiled.colorSource) packs.push(compiled.colorSource);
    return { scene, release: buildingRelease(site, compiled, { ground }), plans: compiled.plans };
  } finally { program.dispose(); }
}

// Install the shared context first, then give a single writer the building namespace.
export async function openDistrict(renderer, architecture, tiles, { worker = false, ...options } = {}) {
  const { scene, release } = architecture;
  const remote = worker ? dispatch(scene) : undefined;
  try {
    renderer.load(scene);
    for (const tile of tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    const stream = await createBuildingStream(renderer, {
      scene: { ...scene, tiles }, Buildings, build: remote?.build, ...options,
    });
    return {
      stream,
      update: view => stream.update(release, view),
      async dispose() { remote?.close(); await stream.dispose(); },
    };
  } catch (error) {
    remote?.close();
    throw error;
  }
}

// Keep the last complete exchange visible while the next one is in flight.
// Coalesce intermediate positions instead of restarting slow work every frame.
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

// Use the last displayed camera and the stream's committed feature table.
// Ignore orbit drags, even when the browser emits a click on release.
export function selectBuilding(canvas, district, plans, currentCamera, show) {
  const index = new Map(plans.map(p => [p.key, p]));
  let down;
  canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('click', event => {
    const camera = currentCamera();
    if (!camera || !down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 4) return;
    const rect = canvas.getBoundingClientRect();
    const ray = screenRay(camera, rect, [event.clientX - rect.x, event.clientY - rect.y]);
    const pick = district.stream.pickRay(ray)?.building;
    if (!pick) return show('');
    const plan = index.get(pick.key);
    show([pick.archetype, plan.levels + (plan.levels === 1 ? ' floor' : ' floors'), plan.roof.shape, pick.detail].join(' · '), pick);
  });
}
