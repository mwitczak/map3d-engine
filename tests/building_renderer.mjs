import { createRenderer, limitFrame, packSource, packTile, tierRendererOptions } from '@map3d/engine';
import { Buildings } from '@map3d/city';
import { record } from './building_record.mjs';

const now = () => performance.now();
const next = () => new Promise(requestAnimationFrame);
const aspect = 16 / 9;
const seed = 7;

// Exercise the real specialization, frustum culling and instance uploads in
// addition to the worker's pre-cull estimate. No unrelated scene geometry.
export async function equipment() {
  const engine = await import('@map3d/engine');
  const { mapBuildingEvidence } = await import('@map3d/osm');
  const { specimen } = await import('../examples/buildings/catalogue.js');
  const pack = await import('@map3d/buildings-pl');
  const seed = 20261220;
  const scene = { format: 1, generator: 1, seed, packs: [pack.source()], materials: {}, models: {}, tiles: [] };
  const program = await engine.readBuildingProgram(pack.manifest(), scene.packs);
  const meter = await engine.createGeometryMeter(scene);
  const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
  const renderer = await createRenderer(canvas, tierRendererOptions('medium'));
  const { device } = canvas.getContext('webgpu').getConfiguration();
  device.pushErrorScope('validation');
  try {
    const buildings = Array.from({ length: 5 }, (_, i) =>
      specimen(mapBuildingEvidence, 24, 5 + i % 2 * 90, 5 + Math.floor(i / 2) * 51, 'h' + i));
    const site = engine.buildingSite({ buildings }, { release: 'layout', frame: 'fixed' });
    const entries = engine.buildingEntries(site, await engine.compileBuildings(site, program, seed));
    const city = new Buildings({ buildings: entries });
    const inspect = async poseLimit => {
      const { meshes, instances } = city.geometry('check', { poseLimit });
      const tile = { id: 'check', meshes, instances };
      const cost = meter.measure(tile);
      renderer.load(scene);
      await renderer.addTile({ id: tile.id, packed: packTile(tile), expectedCost: cost });
      const ranges = [];
      for (const [eye, target] of [
        [[80, -110, 150], [80, 72, 0]],
        [[-22, -30, 22], [15, 17, 7]],
        [[105, 117, 18], [62, 115, 3]],
      ]) {
        const camera = { eye, target, up: [0, 0, 1], fovY: 0.9, near: 0.1, far: 550, focus: 100, blur: 0 };
        if (!renderer.draw({ tick: 0, seconds: 0, camera, actors: [] })) throw new Error('Empty equipment frame');
        ranges.push(renderer.drawRanges());
      }
      await device.queue.onSubmittedWorkDone();
      return { ranges, cost, corners: renderer.tileCorners(), bytes: renderer.tileMemory().liveBytes };
    };
    const plain = await inspect(0), shared = await inspect(35);
    const error = await device.popErrorScope();
    if (error) throw new Error(error.message);
    return { plain, shared, model: meter.sharedModelBytes };
  } finally { meter.dispose(); program.dispose(); renderer.dispose(); await device.lost; }
}

// Matched architecture control with the same scene, lighting, outlines,
// resolved heights and primary materials. No grid or attachment work.
class Shells extends Buildings {
  geometry(name, options) {
    const members = new Map([...options.members.keys()].map(id => [id, { detail: 'far', reduction: 10 }]));
    return super.geometry(name, { ...options, members, landmarks: false });
  }
}

async function valley(mode, preset) {
  const place = (await import('../examples/buildings/place.js')).place(preset);
  if (mode !== 'legacy') return place;
  const { mapBuilding } = await import('@map3d/osm');
  const buildings = place.survey.buildings.map(({ key, outer, evidence: e }) => ({
    key, outer, ...mapBuilding({ building: e.attributes.type, 'building:levels': e.levels10?.value / 10,
      'roof:shape': e.roof.form?.value, 'roof:height': e.roof.heightCm?.value / 100, 'roof:material': e.roof.material?.value,
      'building:material': e.wall?.material?.value, height: e.heightCm?.value / 100, min_height: e.minHeightCm?.value / 100 }),
  }));
  const style = {
    wallPalette: ['cream', 'white', 'ochre'], facades: { brick: 'brick' }, glazing: 'window', trim: 'trim',
    roofMaterials: { tile: 'tiles', chimney: 'brick' }, flatRoof: 'slate', pitchedRoof: 'tiles',
    balconyKinds: ['apartments'], balconyEvery: 2, balconyDepth: 0.9, bayWidth: 3, storeyHeight: 3,
    windowWidth: 1.2, windowHeight: 1.4, sillHeight: 0.9, roofSlope: 0.5,
  };
  const city = new Buildings({ buildings }, style, { seed });
  place.tiles.push({ id: 'legacy', meshes: city.meshes('legacy'), instances: [] });
  return place;
}

async function poznan(mode) {
  const { createCity } = await import('../examples/poznan/city.js');
  const { pack } = await import('../examples/poznan/pack.js');
  const { frameAt } = await import('../examples/poznan/film.js');
  const data = await (await fetch('/examples/poznan/poznan.json')).json();
  const { tiles, ...city } = createCity(data, { separateBuildings: mode !== 'legacy' });
  return { pack, tiles, ground: city.ground, frame: ({ time = 3, choice, camera }) => frameAt(city, time, aspect, choice, camera).frame,
    site: async () => (await import('../examples/poznan/architecture.js')).district(data, city.ground) };
}

function snapshot(s) {
  return s && {
    generation: s.generation, picks: s.picks.length, corners: s.corners, bytes: s.bytes,
    staged: s.staged, peak: s.peak, borrowed: s.borrowed, bins: s.bins,
    changed: s.owners.filter(o => o.changed).map(o => ({ id: o.id, cost: o.cost, timings: o.timings, cached: o.lightCached })),
  };
}

export async function setup({ mode = 'regional', tier = 'medium', profile = tier === 'ultra' ? 'high' : 'medium',
  samples, indirectLight, worker = true, preset = 'urban',
  site = 'poznan', width = 1920, focus = [-90, -214], lighting = true, grid = 600 } = {}) {
  const start = now();
  const canvas = Object.assign(document.createElement('canvas'), { width, height: width / aspect });
  document.body.append(canvas);
  if (!['legacy', 'regional', 'shell', 'empty'].includes(mode)) throw new Error('Unknown building comparison');
  const options = { ...tierRendererOptions(tier), timings: true,
    drawTilePrefix: mode === 'regional' || mode === 'shell' ? 'buildings/' : '' };
  if (site === 'poznan') options.vertexLimit = 24_000_000;
  if (samples !== undefined) options.samples = samples;
  if (indirectLight !== undefined) options.indirectLight = indirectLight;
  const renderer = await createRenderer(canvas, options);
  const { device } = canvas.getContext('webgpu').getConfiguration();
  const { vendor, architecture, description, isFallbackAdapter } = device.adapterInfo;
  const errors = [];
  device.pushErrorScope('validation');
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const created = now();
  const app = site === 'poznan' ? await poznan(mode) : await valley(mode, preset);
  const district = now();
  let world, prepared, planned, opened;
  if (mode === 'regional' || mode === 'shell') {
    const { prepare, openDistrict } = await import('../examples/buildings/prepare.js');
    const evidence = await app.site();
    prepared = now();
    const arc = await prepare(evidence, app.pack, { preset, seed, ground: app.ground, profile, colorLimit: site === 'poznan' ? 0 : 16 });
    planned = now();
    world = await openDistrict(renderer, arc, app.tiles, { worker: worker && mode !== 'shell', grid, tier,
      Buildings: mode === 'shell' ? Shells : Buildings, limits: { sceneCorners: options.vertexLimit } });
    opened = now();
    await world.update({ focus, lighting });
  } else {
    prepared = planned = now();
    renderer.load({ format: 1, generator: 1, seed, packs: [await packSource(JSON.stringify(app.pack))],
      materials: {}, models: {}, tiles: [] });
    for (const tile of app.tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
    opened = now();
  }
  await device.queue.onSubmittedWorkDone();
  const startup = {
    create: created - start, context: district - created, site: prepared - district, plans: planned - prepared,
    load: opened - planned, replace: now() - opened, total: now() - start,
  };
  const report = { site, mode, tier, profile, seed, options, adapter: { vendor, architecture, description, isFallbackAdapter },
    samples: renderer.samples, timestamps: device.features.has('timestamp-query'), size: [canvas.width, canvas.height], startup,
    resident: snapshot(world?.stream.presented), memory: renderer.tileMemory() };
  const frame = view => {
    const frame = app.frame(view);
    Object.assign(frame.dynamics.effects, { surfaceDetail: true, wallShelter: 0.6, wallBounce: 0.4 }, view.effects);
    if (view.cameraOptions) Object.assign(frame.camera, view.cameraOptions);
    return limitFrame(tier, frame);
  };
  const draw = frame => { if (!renderer.draw(frame)) throw new Error('Expected rendered frame'); };
  function update(f, stream) {
    const { camera } = f;
    const overview = camera.eye[2] > 420 ? { camera, aspect } : undefined;
    return world?.update({ focus: camera.eye, lighting, overview, ...stream });
  }
  // Keep the surroundings in place. Measure the complete ring first and
  // then each standalone owner at the same camera. Its bin allowance may
  // differ from the shared one, so the two experiments are independent.
  async function ranges(view) {
    const f = frame(view);
    async function count(owners) {
      const state = await update(f, { owners, lighting: false });
      draw(f);
      await device.queue.onSubmittedWorkDone();
      const { main } = renderer.drawRanges();
      const levels = new Set(state.picks.map(p => p.requested));
      const detail = levels.has('near') ? 'near' : levels.has('middle') ? 'middle' : 'far';
      return { cell: owners?.[0], detail, features: state.picks.length, main, buffers: state.owners.length };
    }
    const ring = await count();
    const cells = new Map();
    for (const p of world.stream.presented.picks) {
      const cell = grid === 256 ? p.bin : p.owner;
      cells.set(cell.join(','), cell);
    }
    const records = [ring];
    for (const cell of cells.values()) records.push(await count([cell]));
    return records;
  }
  async function picture(view, shift = 0) {
    const f = frame(view);
    // Apply the control offset to the actual evaluated camera, including
    // cameras that come from an animation rather than the named view.
    f.camera.eye = [...f.camera.eye];
    f.camera.eye[0] += shift;
    const bytes = new TextEncoder().encode(JSON.stringify(f));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const frameSha256 = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    const resident = snapshot(await update(f, view.stream));
    const warm = 4;
    for (let i = 0; i < warm; i++) { draw(f); await next(); }
    draw(f);
    const png = canvas.toDataURL();
    await device.queue.onSubmittedWorkDone();
    return { png, resident, warm, frameSha256, camera: f.camera, ranges: renderer.drawRanges?.(), actors: f.actors.length,
      memory: renderer.tileMemory(), gpu: renderer.timings(), first: renderer.frameLog()[0] };
  }
  async function close() {
    try {
      await device.queue.onSubmittedWorkDone();
      const error = await device.popErrorScope();
      if (error || errors.length) throw new Error([error?.message, ...errors].join(' '));
      await world?.dispose();
    } finally { renderer.dispose(); canvas.remove(); await device.lost; }
  }
  return { report, picture, ranges, close, measure: options => record({ frame, update, draw, renderer, device, world }, options) };
}
