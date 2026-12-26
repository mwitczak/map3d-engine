import type { Atmosphere, FoliageManifest, Seasonal, Source } from '@map3d/engine';

export type Profile = 'medium' | 'high';
export type Preset = 'lowlandVillage' | 'lakeMargin';
export const PROFILES: readonly Profile[];
export const PRESETS: readonly Preset[];
/** The pack for `scene.packs`. `medium` suits one sample per pixel, `high` four. */
export function source(profile?: Profile): Source;
/** The manifest for `loadWithFoliage` and `compileFoliage`. Use the same profile as for the source. */
export function manifest(preset?: Preset, profile?: Profile): FoliageManifest;
/** Weather, seasons and shading that suit a preset. */
export function look(preset?: Preset): { atmosphere: Atmosphere; wetness: number; seasons: Seasonal<number>; crownShading: number };
/** Where the bytes of an asset lie. The package itself opens nothing. */
export function assetUrl(role: 'A' | 'B' | 'C' | 'D', profile?: Profile): URL;
