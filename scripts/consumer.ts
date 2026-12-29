import { Buildings, GeometryLimitError, Streets, Tracks, flatGround, streetDecals, streetWear, type City, type Ground, type Solid } from '@map3d/city';
import {
  Tiles, attach, attachOrbit, boat, broadleafTree, cameraFrom, car, chaseStep, clearTerrain, convoy, deciduous, finish, fleet, flock, lightbar,
  model, orbitPose, part, polyline, screenToGround, strobeLights, strobeSignals, sunAt, sway, sweepLights, tramSections, wagon, withDistance,
  advanceOffset, extinctionPerM, physicalEnvironment, precipitationRate, stageFrame, windVelocity, type Orbit,
} from '@map3d/kit';
import { bake, createFrameTimer, createLut, createRenderer, createTileStreamer, packSource, packTile, readPack, readRegion, validateFrame, type Frame, type Pack, type Scene, type TileLight } from '@map3d/engine';
import { CAPABILITIES, compileFoliage, readFoliage, unpackFoliage, type FoliageSite, type VegetatedTile } from '@map3d/engine';
import {
  applyLook, AtlasBudgetError, createGeometryMeter, limitFrame, scaleLens, tierCanvasSize, tierRendererOptions,
  type Atlas, type Renderer,
  type CaptureOptions, type CaptureProgress, type CaptureResult, type CaptureSamples,
  type FrameDynamicsV2, type Medium, type PhysicalEnvironment, type WeatherMemory, type WeatherTerrain,
} from '@map3d/engine';
import { PRESETS, assetUrl, look, manifest, source } from '@map3d/trees-pl';
import { manifest as roads } from '@map3d/roads-pl';

export async function painted(renderer: Renderer, scene: Scene, atlas: Atlas) {
  const { atlasBudgetBytes } = tierRendererOptions('medium');
  const meter = await createGeometryMeter(scene, atlas === false ? { atlas: false } : { atlasBudgetBytes });
  try {
    for (const issue of meter.validate(scene.tiles)) {
      if (issue.code === 'unsupportedAtlas') return [issue.packId, issue.material, issue.reason];
      if (issue.code === 'invalidUv') return [issue.meshId, issue.vertex, issue.pairs];
    }
    renderer.load(scene, { atlas });
    return [meter.atlasPages, meter.atlasBytes, meter.atlasBudgetBytes];
  } catch (error) {
    if (!(error instanceof AtlasBudgetError)) throw error;
    return error.code === 'atlasBudget' ? [error.sha256, error.neededBytes] : [error.pages, error.limit];
  } finally { meter.dispose(); }
}

export async function photograph(canvas: HTMLCanvasElement, scene: Scene, signal: AbortSignal,
  continueCapture: (progress: CaptureProgress) => boolean) {
  const { width, height, ratio } = tierCanvasSize('ultra', 3840, 2160);
  Object.assign(canvas, { width, height });
  const options = tierRendererOptions('ultra');
  const renderer = await createRenderer(canvas, { ...options, clamp1080p: options.clamp1080p, timings: true, closeView: true });
  try {
    renderer.load(scene);
    const terrain: WeatherTerrain = { centerEN: [0, 0], spanM: 4000, heights: new Float32Array(512 ** 2) };
    renderer.setWeatherTerrain(terrain);
    const windEN = windVelocity(6, Math.PI);
    const medium: Medium = {
      quality: 'volume', seed: 11, windEN, mistOffsetEN: advanceOffset([0, 0], windEN, windEN, 15),
      rainRate: precipitationRate(0.0004, 600),
      layers: [{ kind: 'cumulus', baseZ: 750, topZ: 1600, cover: 0.5, tau: 6,
        offsetEN: advanceOffset([0, 0], windEN, windEN, 15) }],
      mist: [{ baseZ: 2, scaleM: 7, sigmaPerM: extinctionPerM(2000, 0.05), terrain: true }],
    };
    const environment: PhysicalEnvironment = physicalEnvironment({
      sunAzimuth: 1, sunElevation: 0.6, daylight: 1, night: 0, wetness: 0.3,
    }, medium);
    const frame = stageFrame({ environment, effects: { sky: 1, depthOfField: { radius: 8 } },
      time: 15, aspect: width / height, eye: [0, -50, 20], target: [0, 0, 1] });
    const view = scaleLens(limitFrame('ultra', frame), ratio);
    const outdoor: Frame = applyLook('outdoor-v1', frame, {
      tier: 'medium', facts: { ...renderer.facts, waterPlane: 0 }, disable: ['bloom'],
    });
    await validateFrame(outdoor);
    if (view.dynamics?.version !== 2) throw new Error('Expected physical weather');
    const dynamics: FrameDynamicsV2 = view.dynamics;
    await validateFrame({ ...view, dynamics });
    renderer.draw(view);
    const memory: WeatherMemory = renderer.weatherMemory();
    const samples: CaptureSamples = 32;
    const capture: CaptureOptions = {
      samples, format: 'png', signal, seed: 21, lens: { sensorHeightM: 0.0088, fNumber: 4 },
      onProgress(progress) {
        if (progress.stage === 'accumulating' && !continueCapture(progress)) renderer.cancelCapture();
      },
    };
    const result: CaptureResult = await renderer.capture(view, capture);
    return { png: result.png, rgba: result.rgba, stats: result.stats,
      bytes: renderer.captureBytes(), weatherBytes: memory.netBytes };
  } finally {
    renderer.dispose();
  }
}

export async function draw(canvas: HTMLCanvasElement, pack: string) {
  const renderer = await createRenderer(canvas, { samples: 4, indirectLight: true });
  renderer.setLut(createLut(16, ([r, g, b]) => [r, g, b]));
  const scene: Scene = {
    format: 1, generator: 1, seed: 1, packs: [await packSource(pack)],
    materials: {}, models: {}, tiles: [{
      id: 'guest', instances: [{
        id: 'site', at: [0,0,0], model: 'palm', scale: [1,1,1], yaw: 0, variation: 0.4,
      }], meshes: [],
    }],
  };
  const frame: Frame = {
    actors: [], seconds: 0, tick: 0,
    camera: { eye: [3,-4,6], target: [0,0,1], up: [0,0,1], fovY: 1, near: 0.1, far: 100, focus: 6, blur: 1 },
  };
  scene.materials.linen = { color: [0.8, 0.7, 0.52], roughness: 0.8, metallic: 0 };
  scene.models.shade = { parts: [{
    shape: 'taperedBox', material: 'linen', center: [0,0,1.5], size: [2,2,1],
    taper: 0.4, repeat: 1, yaw: 0, tilt: 0, fixedColor: true,
  }] };
  const maple = broadleafTree(1, { bark: 'linen', leaves: 'leaf', width: 8, low: 0.2, sprays: 30, size: 3 });
  const woods: Pack = {
    format: 1, id: 'woods', version: '1.0.0',
    materials: { linen: { color: [1, 1, 1], roughness: 1, metallic: 0 }, leaf: { color: [0.3, 0.4, 0.1], roughness: 1, metallic: 0 } },
    models: withDistance({ maple }, [{ from: 100, every: 2, grow: 1.3 }]),
    cards: { leaf: deciduous([[0.7, 0.4, 0.1]]) },
  };
  scene.packs.push(await packSource(JSON.stringify(woods)));
  const shelter: Pack = {
    format: 1, id: 'shelter', version: '1',
    materials: {
      pane: { color: [0.8, 0.9, 1], roughness: 0.1, metallic: 0 },
      bench: { color: [0.4, 0.2, 0.1], roughness: 0.8, metallic: 0 },
    },
    glass: { pane: 0.94 }, skyVisibility: { bench: 0.35 },
    models: { shelter: model([
      part('box', 'bench', [0, 0, 0.5], [2, 0.6, 0.1]),
      part('facets', 'pane', [0, 0.4, 1], [1, 1, 1], {
        triangles: [[[-1,0,-1],[1,0,-1],[1,0,1]], [[-1,0,-1],[1,0,1],[-1,0,1]]],
      }),
    ]) },
  };
  scene.packs.push(await packSource(JSON.stringify(shelter)));
  const planted = new Tiles(100);
  planted.plant('maple', [0, 0, 0], sunAt({ latitude: 0.9, tilt: 0, hour: 9 }).azimuth, [1, 1, 1]);
  scene.tiles.push(...planted.list('woods'));
  const { streets, regions, architecture } = await readPack(scene.packs[0]);
  const city = {
    buildings: [{ key: 'mill', outer: [[0,0],[12,0],[12,9],[0,9]], levels: 3, ageing: 0.6, roof: { shape: 'gabled' } }],
    streets: [{ key: 'main', line: [[-20,-8],[30,-8]], width: 7, walks: { left: 2 }, lanes: { forward: 1, backward: 1 }, turns: { forward: ['straight-left'] } }],
    paths: [{ key: 'park', line: [[0,-30],[0,20]], width: 2, kind: 'cycleway' }],
    crossings: [{ at: [10,-8] }],
  } satisfies City;
  const ground: Ground = flatGround([-50,-50], [50,50]);
  const bridge: Solid = { outer: [[20,-20],[28,-20],[28,20],[20,20]], base: 4, top: 6 };
  if (architecture) {
    const light: TileLight | undefined = new Buildings(city, architecture).light([-50,-50,50,50], { materials: woods.materials, solids: [bridge] });
    if (light) scene.tiles[0].light = light;
  }
  if (streets) {
    const style = { ...streets, markings: roads('compact').patterns };
    const surfaces = new Streets(city, style).meshes('quarter', { ground, margin: 60, detail: 'middle' });
    const worn = streetWear(surfaces, { tier: 'medium', seed: scene.seed, asphalt: style.road, paving: [style.sidewalk] });
    scene.tiles[0].meshes.push(...worn.meshes);
    frame.dynamics = { version: 1, signals: {}, decals: streetDecals(worn.decals, frame) };
  }
  const { bridges, rail } = await readPack(scene.packs[0]);
  if (rail && streets) {
    const rails = new Tracks({ tracks: [{ key: 'tram', line: [[-28,3],[28,3]], wire: true }] }, rail);
    const bridgesAbove = new Streets({ streets: [{ key: 'over', line: [[10,-28],[10,12]], width: 6 }] }, streets).outline({ ground });
    scene.tiles[0].meshes.push(...rails.meshes('quarter/rail', { ground, bridgesAbove, detail: 'middle' }));
    scene.tiles[0].instances.push(...rails.masts('quarter/rail', { ground, bridgesAbove, free: ([x], [u]) => x > 0 && u > 0 }));
  }
  if (streets && bridges) scene.tiles[0].meshes.push(...new Streets({ streets: [{ key: 'over', line: [[10,-28],[10,12]], width: 6 }] }, streets)
    .bridge('quarter/over', { ground, height: (x, y, z) => z + 6, style: bridges, piers: { free: ([x, y], radius) => Math.abs(y + 8) > 6 + radius } }));
  if (architecture) try {
    scene.tiles[0].meshes.push(...new Buildings(city, architecture, { seed: 7 }).meshes('quarter', { limit: 100000 }));
  } catch (error) {
    if (!(error instanceof GeometryLimitError)) throw error;
  }
  if (regions?.oasis) {
    const { placements } = await readRegion(scene.packs[0], 'oasis');
    scene.tiles[0].instances[0].model = placements.bank;
  }
  if (streets) scene.tiles[0].meshes.push({
    id: 'path', material: streets.sidewalk,
    vertices: [[0,0,0],[1,0,0],[0,streets.sidewalkWidth,0]], indices: [0,1,2],
  });
  const line = polyline([[0, 0], [80, 0, 4], [80, 60, 4]], { closed: true });
  const [lead] = fleet(line, 2, { count: 3, speed: 12, base: 2.7 });
  const paint = { body: 'linen', glass: 'linen', tyre: 'linen', frame: 'linen' };
  Object.assign(woods.models, {
    car: car({ ...paint, style: 'estate', left: 'linen' }), coach: wagon(paint), bar: lightbar({ base: 'linen', left: 'linen' }), bird: boat({ hull: 'linen' }),
    box: model([part('box', 'linen', [0, 0, 1], [1, 1, 1]), null], { distant: { model: 'coach', from: 200 } }),
  });
  woods.finishes = Object.fromEntries(finish('plaster', ['linen']));
  const cars = convoy(line, 20, [...tramSections(2, { ...paint, length: 9 }).map(() => 9), { length: 12, base: 7 }], { gap: 0.5 });
  if (lead) await validateFrame({
    ...frame,
    actors: [{ id: 'bar', model: 'bar', at: attach(lead, [0, 0, 1.5]), yaw: lead.yaw, scale: [1, 1, 1], tint: [1, 1, 1] }, ...flock(2, { count: cars.length })],
    dynamics: {
      version: 1, signals: { bar: strobeSignals('double', 2) }, tilts: { bar: sway(2).tilt },
      lights: [...strobeLights('triple', 2, [{ at: [0, 0, 1], radiance: [0, 1, 8], reach: 9, channel: 1 }], { pose: lead }), ...sweepLights(2, { at: [0, 0, 9], radiance: [4, 4, 3], reach: 60 })],
    },
  });
  await bake(scene);
  await validateFrame(frame);
  await validateFrame({
    ...frame,
    actors: [{ id: 'guest', model: 'palm', at: [0,0,0], yaw: 0, scale: [1,1,1], tint: [1,1,1] }],
    dynamics: {
      effects: { bloom: 0.25, sky: 1, reflections: 1, srgbInput: true, relief: 0.8, volumetrics: { density: 0.004 }, giProbes: { nightBoost: 2 }, surfaceDetail: true },
      version: 1, signals: {}, tilts: { guest: [0.2, -0.1] },
      environment: {
        sunAzimuth: 1, sunElevation: -0.2, night: 1, daylight: 0,
        heightFog: { base: 0, scale: 10 },
        seasons: { spring: 0, summer: 0, autumn: 0, winter: 1 },
        clouds: { cover: 0.8, storm: 1, flash: 0.5, flashAt: [300, -200] },
        atmosphere: { fog: 0.5, wind: 0.6, snowCover: 0.25, sunScale: 0.8 },
        rain: 0, snow: 0.3, wetness: 0.1, moon: { azimuth: 2, elevation: 0.5, strength: 0.7 },
      },
    },
  });
  renderer.setDisplayPeak(renderer.displayPeak);
  renderer.setSamples(renderer.samples);
  renderer.load(scene);
  const tile = { id: 'guest-2', meshes: [], instances: [] };
  await renderer.addTile(tile);
  await renderer.replaceTile(tile);
  renderer.removeTile(tile.id);
  await Promise.all([tile].map(renderer.addTile));
  await Promise.all([tile].map(renderer.replaceTile));
  renderer.removeTile(tile.id);
  const { signal } = new AbortController();
  await renderer.addTile(tile, { signal });
  await renderer.replaceTile(tile, { signal });
  await renderer.replaceTiles(
    [tile.id, 'guest'],
    id => id === tile.id ? tile : scene.tiles[0]!,
    { signal },
  );
  await renderer.replaceTile({ id: tile.id, json: JSON.stringify(tile) });
  await renderer.replaceTile({ id: tile.id, packed: packTile(tile) });
  await renderer.replaceTiles([tile.id], async id => ({ id, json: JSON.stringify(tile) }), { signal });
  renderer.removeTile(tile.id);
  let orbit: Orbit = { target: [0,0,0], yaw: 1, pitch: 0.5, distance: 20 };
  const detach = attachOrbit(canvas, { read: () => orbit, write: next => { orbit = next; }, limits: { maxDistance: 90 } });
  const chase = chaseStep(undefined, { at: [0,0,0], heading: 0 }, 0, { back: 6, follow: 8 });
  const camera = cameraFrom(clearTerrain(orbitPose(orbit), () => 0), { fovY: 0.8 });
  const place = screenToGround(camera, { width: 640, height: 360 }, [320, 180]);
  const timer = createFrameTimer({ budgetMs: 8 });
  const shown: boolean = timer.measure('draw', () => renderer.draw({ ...frame, camera: place ? camera : cameraFrom(chase.pose) }));
  timer.frame();
  if (shown && timer.stats().phases.draw!.p95 > 8) renderer.setSamples(1);
  if (CAPABILITIES.includes('foliageV1')) {
    const plants = manifest(PRESETS[0], 'high');
    const { forms, rules } = await readFoliage(plants);
    const site: FoliageSite = {
      id: 'wood', revision: '1', terrainRevision: '1', originId: 'guest', bounds: [0, 0, 64, 64],
      stands: [{ key: 'w', role: rules.habitats[0]!.role, rings: [[[0, 0], [64, 0], [64, 64], [0, 64]]] }],
      plants: [{ key: 'one', at: [3, 4], kind: forms[0]!.key, landmark: true }],
    };
    const { bytes, count } = await compileFoliage(site, plants, 7);
    const wood: VegetatedTile = { id: site.id, base: { id: site.id, meshes: [], instances: [] }, foliageV1: bytes };
    await renderer.loadWithFoliage({ ...scene, packs: [...scene.packs, source('high')] }, plants, async role => (await fetch(assetUrl(role, 'high'))).arrayBuffer(), { signal });
    await renderer.addTile(wood);
    await renderer.replaceTiles([wood.id], () => wood);
    const seen = renderer.foliageStats();
    if (seen && seen.plants !== count && (await unpackFoliage(bytes)).plants.length !== count) throw new Error('lost plants');
    frame.dynamics!.environment!.atmosphere = look().atmosphere;
    const streamer = createTileStreamer({ canvas, scene, rendererOptions: { closeView: true },
      foliage: { manifest: plants, open: async (role, asset) => new Uint8Array(role === 'A' ? asset.bytes : 0) }, buildTile: () => wood });
    streamer.dispose();
  }
  detach();
  renderer.dispose();
}
