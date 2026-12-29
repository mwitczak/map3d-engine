import { tierChanges } from './tiers.js';

const textDecoder = new TextDecoder();

function descriptor(data) {
  if (typeof data === 'string') return JSON.parse(data);
  if (!(data instanceof Uint8Array)) return data;
  const length = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4, true);
  return JSON.parse(textDecoder.decode(data.subarray(8, 8 + length)));
}

export function sceneFacts() {
  const heads = new Set(), grass = new Set();
  const light = new Set(), lamps = new Set(), blades = new Set();
  let facts = Object.freeze({ lut: false, tileLight: false, lamps: false, blades: false,
    finishes: false, weatherMaterials: false, waterMaterials: false });

  function inspect(input) {
    const tile = descriptor(input);
    return {
      tileLight: !!tile.light,
      lamps: !!tile.lamps?.length || (heads.size > 0 && tile.instances.some(i => heads.has(i.model))),
      blades: grass.size > 0 && tile.instances.some(i => grass.has(i.model)),
    };
  }

  function commit(changes) {
    for (const [id, tile] of changes) {
      if (tile?.tileLight) light.add(id); else light.delete(id);
      if (tile?.lamps) lamps.add(id); else lamps.delete(id);
      if (tile?.blades) blades.add(id); else blades.delete(id);
    }
    facts = Object.freeze({ ...facts, tileLight: !!light.size, lamps: !!lamps.size, blades: !!blades.size });
  }

  function load(scene) {
    heads.clear();
    grass.clear();
    light.clear();
    lamps.clear();
    blades.clear();
    const materials = new Map(), models = new Map(Object.entries(scene.models));
    for (const source of [...scene.packs].sort((a, b) => a.priority - b.priority)) {
      const pack = JSON.parse(source.text);
      const weather = new Set([...(pack.weather?.wet ?? []), ...(pack.weather?.snow ?? [])]);
      for (const id of Object.keys(pack.materials)) {
        const emitter = pack.lighting?.emitters[id];
        materials.set(id, {
          lamp: emitter?.trigger === 'downlight' && emitter.reach > 0 && emitter.reach <= 64 && emitter.radiance.some(v => v > 0),
          finish: pack.finishes?.[id], weather: weather.has(id),
        });
      }
      for (const [id, model] of Object.entries(pack.models)) models.set(id, model);
    }
    for (const [id, model] of models) {
      if (model.reach > 0) grass.add(id);
      if (model.parts.some(p => materials.get(p.material)?.lamp)) heads.add(id);
    }
    const tags = [...materials.values()];
    facts = { lut: facts.lut, finishes: tags.some(m => !!m.finish), weatherMaterials: tags.some(m => m.weather),
      waterMaterials: tags.some(m => m.finish === 'water' || m.finish === 'sea') };
    commit(scene.tiles.map(tile => [tile.id, inspect(tile)]));
  }
  return { load, inspect, commit, get current() { return facts; },
    setLut(lut) { facts = Object.freeze({ ...facts, lut: lut !== null }); } };
}

function logWarning({ option, cause, message }) {
  if (cause === 'tier') return;
  console.warn(`Map3D ${option} (${cause}): ${message}`);
}

export function frameWarnings(onWarning = logWarning) {
  if (onWarning === false) return;
  if (typeof onWarning !== 'function') throw new TypeError('Expected onWarning to be a function or false');
  const sent = { tier: new Set(), input: new Set(), replaced: new Set() };
  function warn(option, cause, message) {
    if (sent[cause].has(option)) return;
    sent[cause].add(option);
    try { onWarning({ option, cause, message }); }
    catch (error) { globalThis.reportError?.(error); }
  }
  return (frame, facts, photo = false) => {
    const changes = tierChanges.get(frame);
    if (changes) for (const option of changes.removed) {
      if (!sent.tier.has(option)) warn(option, 'tier',
        `The ${changes.name} tier removed this request. Choose a tier that allows it or adjust resolveTier.`);
    }
    const d = frame.dynamics, fx = d?.effects;
    if (photo) {
      if (frame.camera?.blur > 0) warn('camera.blur', 'replaced', 'Capture uses its own lens. Set lens.fNumber on capture.');
      if (fx?.depthOfField) warn('depthOfField', 'replaced', 'Capture uses camera.focus and lens.fNumber.');
      if (fx?.autoExposure) warn('autoExposure', 'replaced', 'Capture uses fixed exposure. Set effects.exposure.');
      if (fx?.softShadows > 0) warn('softShadows', 'replaced', 'Capture samples the sun. Set samples on capture.');
    } else if (fx?.depthOfField && frame.camera?.blur > 0) {
      warn('camera.blur', 'replaced', 'depthOfField replaces simple blur. Omit it or set depthOfField.radius.');
    }
    if (fx?.lut > 0 && !facts.lut) warn('lut', 'input', 'No colour table. Call renderer.setLut(table) before drawing.');
    if (facts.lut && !fx?.lut) warn('setLut', 'input', 'The table has zero weight. Set effects.lut above zero to use it.');
    if (!facts.tileLight) {
      const message = 'No resident tile has light data. Supply tile.light from Buildings.light(bounds).';
      if (fx?.wallShelter > 0) warn('wallShelter', 'input', message);
      if (fx?.wallBounce > 0) warn('wallBounce', 'input', message);
    }
    if (fx?.groundCover > 0 && !changes?.implicitCover && !facts.blades)
      warn('groundCover', 'input', 'No resident blades. Place instances of a blade model with reach, such as kit turf.');
    if (fx?.mirror !== undefined && !fx.ocean && (!fx.reflections || !facts.waterMaterials))
      warn('mirror', 'input', 'For a water mirror, set reflections above zero and use a water or sea finish at the plane.');
    if (fx?.wetMirror !== undefined && (!fx.reflections || !facts.weatherMaterials))
      warn('wetMirror', 'input', 'Set reflections above zero and list receiving surfaces in pack.weather.wet or snow.');
    const env = d?.environment;
    if (fx?.weatherShelter && !facts.weatherMaterials && !env?.rain && !env?.snow && !env?.medium?.rainRate && !env?.medium?.snowWaterRate)
      warn('weatherShelter', 'input', 'Supply falling rain or snow, or tag receiving surfaces in pack.weather.wet or snow.');
    if (d?.version === 2) {
      if (fx?.shadeTint > 0) warn('shadeTint', 'replaced', 'Physical lighting replaces shadeTint. Use environment.medium.air.');
      if (fx?.sky !== undefined && fx.sky !== 1) warn('sky', 'replaced', 'V2 draws a physical sky. Use environment.medium.air or a V1 frame for the sky blend.');
    } else {
      if (fx?.sunVeil > 0 && !fx.sky) warn('sunVeil', 'input', 'Set effects.sky above zero for the V1 solar disc.');
      if (fx?.shadeTint > 0 && !env) warn('shadeTint', 'input', 'Supply a V1 environment with daylight and sun angles.');
      if (env?.clouds && !fx?.sky) warn('environment.clouds', 'input', 'Set effects.sky above zero to see the V1 cloud deck. Shadows and flash can still apply.');
      if (env?.clouds && fx?.clouds > 0) warn('clouds', 'replaced', 'The V1 deck replaces flat clouds. Set environment.clouds.cover.');
    }
  };
}
