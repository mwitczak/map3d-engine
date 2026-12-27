import type { BuildingManifest, Source } from '@map3d/engine';

export type BuildingProfile = 'medium' | 'high';
export type BuildingPreset = 'lowlands' | 'foothills' | 'urban' | 'rural';
export const PROFILES: readonly BuildingProfile[];
export const PRESETS: readonly BuildingPreset[];
export function source(profile?: BuildingProfile): Source;
export function manifest(preset?: BuildingPreset, profile?: BuildingProfile): BuildingManifest;
export function look(preset?: BuildingPreset): Readonly<{ paletteStrength: number; weatheringStrength: number }>;
