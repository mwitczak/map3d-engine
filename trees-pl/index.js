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

/** The pack for `scene.packs`. */
export const source = (profile = 'medium') => ({ ...pick(profiles, profile, 'profile').source });
/** The manifest for `loadWithFoliage` and `compileFoliage`. The hash of the rules is part of the data. */
export function manifest(preset = 'lowlandVillage', profile = 'medium') {
  const { rules, rulesHash } = pick(presets, preset, 'preset');
  return { ...structuredClone(pick(profiles, profile, 'profile').manifest), preset, rules, rulesHash };
}
/** Weather, seasons and shading that suit a preset. */
export const look = (preset = 'lowlandVillage') => structuredClone(pick(presets, preset, 'preset').look);
/** Where the bytes of an asset lie. The application opens them. */
export const assetUrl = (role, profile = 'medium') => {
  pick(profiles, profile, 'profile');
  if (!['A', 'B', 'C', 'D'].includes(role)) throw new RangeError(`Unknown asset ${role}`);
  return new URL(`./assets/${profile}-${role.toLowerCase()}.bin`, import.meta.url);
};
