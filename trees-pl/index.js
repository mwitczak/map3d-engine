import medium from './medium.json' with { type: 'json' };
import high from './high.json' with { type: 'json' };
import presets from './presets.json' with { type: 'json' };

const profiles = { medium, high };
const pick = (from, name, what) => {
  if (!Object.hasOwn(from, name)) throw new RangeError(`Unknown ${what} ${name}`);
  return from[name];
};

export const PROFILES = Object.freeze(Object.keys(profiles));
export const PRESETS = Object.freeze(Object.keys(presets));

export const source = (profile = 'medium') => ({ ...pick(profiles, profile, 'profile').source });
/** Use the same foliage profile as the scene source. */
export function manifest(preset = 'lowlandVillage', profile = 'medium') {
  const { rules, rulesHash } = pick(presets, preset, 'preset');
  return { ...structuredClone(pick(profiles, profile, 'profile').manifest), preset, rules, rulesHash };
}
export const look = (preset = 'lowlandVillage') => structuredClone(pick(presets, preset, 'preset').look);
/** Returns a URL. The caller loads the asset. */
export const assetUrl = (role, profile = 'medium') => {
  pick(profiles, profile, 'profile');
  if (!['A', 'B', 'C', 'D'].includes(role)) throw new RangeError(`Unknown asset ${role}`);
  return new URL(`./assets/${profile}-${role.toLowerCase()}.bin`, import.meta.url);
};
