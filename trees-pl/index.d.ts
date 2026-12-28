import type { Atmosphere, FoliageManifest, Seasonal, Source } from '@map3d/engine';

export type Profile = 'medium' | 'high';
export type Preset = 'lowlandVillage' | 'lakeMargin';
export const PROFILES: readonly Profile[];
export const PRESETS: readonly Preset[];
/** For `scene.packs`, use `medium` with one sample per pixel or `high` with four. */
export function source(profile?: Profile): Source;
/** Use the same profile as the scene source. */
export function manifest(preset?: Preset, profile?: Profile): FoliageManifest;
export function look(preset?: Preset): { atmosphere: Atmosphere; wetness: number; seasons: Seasonal<number>; crownShading: number };
/** Returns a URL. The caller loads the asset. */
export function assetUrl(role: 'A' | 'B' | 'C' | 'D', profile?: Profile): URL;
