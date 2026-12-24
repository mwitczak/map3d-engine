import { Tiles, broadleafTree, deciduous, sunAt, withDistance } from '@map3d/kit';
import { bake, createRenderer, packSource, packTile, readPack, readRegion, validateFrame, type Frame, type Pack, type Scene } from '@map3d/engine';

export async function draw(canvas: HTMLCanvasElement, pack: string) {
  const renderer = await createRenderer(canvas, { samples: 4, indirectLight: true });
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
  const planted = new Tiles(100);
  planted.plant('maple', [0, 0, 0], sunAt({ latitude: 0.9, tilt: 0, hour: 9 }).azimuth, [1, 1, 1]);
  scene.tiles.push(...planted.list('woods'));
  const { streets, regions } = await readPack(scene.packs[0]);
  if (regions?.oasis) {
    const { placements } = await readRegion(scene.packs[0], 'oasis');
    scene.tiles[0].instances[0].model = placements.bank;
  }
  if (streets) scene.tiles[0].meshes.push({
    id: 'path', material: streets.sidewalk,
    vertices: [[0,0,0],[1,0,0],[0,streets.sidewalkWidth,0]], indices: [0,1,2],
  });
  await bake(scene);
  await validateFrame(frame);
  await validateFrame({
    ...frame,
    actors: [{ id: 'guest', model: 'palm', at: [0,0,0], yaw: 0, scale: [1,1,1], tint: [1,1,1] }],
    dynamics: {
      effects: { bloom: 0.25, sky: 1, reflections: 1, srgbInput: true, relief: 0.8 },
      version: 1, signals: {}, tilts: { guest: [0.2, -0.1] },
      environment: {
        sunAzimuth: 1, sunElevation: -0.2, night: 1, daylight: 0,
        heightFog: { base: 0, scale: 10 },
        seasons: { spring: 0, summer: 0, autumn: 0, winter: 1 },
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
  renderer.draw(frame);
  renderer.dispose();
}
