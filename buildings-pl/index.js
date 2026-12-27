import medium from './medium.json' with { type: 'json' };
import high from './high.json' with { type: 'json' };
import presets from './presets.json' with { type: 'json' };

const profiles = { medium, high };
function select(list, key, kind) {
  if (!Object.hasOwn(list, key)) throw new RangeError('Unknown building ' + kind + ' ' + key);
  return list[key];
}

export const PROFILES = Object.freeze(Object.keys(profiles));
export const PRESETS = Object.freeze(Object.keys(presets));

export const source = (profile = 'medium') => ({ ...select(profiles, profile, 'profile').source });
export const look = (preset = 'lowlands') => structuredClone(select(presets, preset, 'preset').look);
export function manifest(preset = 'lowlands', profile = 'medium') {
  const { rules, rulesHash } = select(presets, preset, 'preset');
  return { ...select(profiles, profile, 'profile').manifest, preset, rules, rulesHash };
}
