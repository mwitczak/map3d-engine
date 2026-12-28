import { Buildings, type City } from '@map3d/city';
import { createProjection, mapBuildingEvidence, osmToCity, buildingRegister, type OsmElement } from '@map3d/osm';
import { look, manifest, source, type BuildingPreset, type BuildingProfile } from '@map3d/buildings-pl';
import {
  buildingSite, buildingEntries, buildingRelease, buildingOverview, compileBuildings, createBuildingBuilder,
  createBuildingStream, createGeometryMeter, createRenderer, packTile, readBuildingProgram, tierRendererOptions,
  type BuildingGeometryConstructor, type BuildingProgram, type BuildingSourceEvidence, type BuildingTask, type Camera, type Scene,
} from '@map3d/engine';
import { screenRay } from '@map3d/kit';

export async function district(canvas: HTMLCanvasElement, elements: OsmElement[], camera: Camera,
  preset: BuildingPreset, profile: BuildingProfile = 'medium') {
  const projection = createProjection({ lat: 52.4, lon: 16.9 });
  const register = buildingRegister([], { source: 'survey-1' });
  const { city } = osmToCity(elements, { projection, evidence: { register } });
  const evidence: BuildingSourceEvidence = mapBuildingEvidence({ building: 'house' });
  evidence.equipment = [{ key: 'main', kind: 'solar', sizeCm: [320, 210, 14], atCm: [710, 210] }];
  const site = buildingSite(city, { frame: 'port', release: 'r1', landStatus: 'empty' });
  const packs = [source(profile)];
  const declaration = manifest(preset, profile);
  const rules: BuildingProgram = JSON.parse(declaration.rules);
  const program = await readBuildingProgram(declaration, packs);
  const compiled = await compileBuildings(site, program, 7, { colorLimit: 16 });
  program.dispose();
  if (compiled.colorSource) packs.push(compiled.colorSource);
  const scene: Scene = { format: 1, generator: 1, seed: 7, packs, materials: {}, models: {}, tiles: [] };
  const buildings: City = { buildings: buildingEntries(site, compiled) };
  const geometry = new Buildings(buildings, undefined, { profile });
  geometry.meshes('skyline', { overview: true, overviewTolerance: 2 });
  geometry.meshes('exact', { overview: true, landmarks: true });
  const { meshes, instances } = geometry.geometry('sample', { poseLimit: 128, detail: 'near' });
  const meter = await createGeometryMeter(scene);
  const packed = packTile({ id: 'one', meshes, instances });
  const expectedCost = meter.measure(packed);
  const { parts } = meter.measureParts(packed, [[meshes.length, instances.length]]);
  if (parts[0].logicalCorners !== expectedCost.logicalCorners) throw new Error('inconsistent tile charges');
  meter.dispose();
  const renderer = await createRenderer(canvas, { ...tierRendererOptions('medium'), drawTilePrefix: 'port/' });
  renderer.load(scene);
  await renderer.addTile({ id: 'one', packed, expectedCost });
  renderer.removeTile('one');
  const provider: BuildingGeometryConstructor = Buildings;
  const builder = await createBuildingBuilder({ scene, Buildings: provider });
  const stream = await createBuildingStream(renderer, {
    scene, Buildings, namespace: 'port', build: async (job: BuildingTask) => builder.build(job),
  });
  const release = buildingRelease(site, compiled, { ground: () => 0,
    ageing: plan => (plan.provenance.year?.value ?? Infinity) < 1960 ? look(preset).weatheringStrength : 0 });
  const result = await stream.update(release, { focus: camera.eye });
  const cover = buildingOverview(camera, 16 / 9);
  const ray = screenRay(camera, { width: canvas.width, height: canvas.height }, [0, 0]);
  const picked = stream.pickRay(ray)?.building;
  const counts = renderer.drawRanges().main;
  await stream.dispose();
  builder.dispose();
  renderer.dispose();
  return { rules, result, cover, picked, counts, palette: look(preset).paletteStrength };
}
