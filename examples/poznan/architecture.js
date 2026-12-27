import { buildingSite } from '@map3d/engine';
import observations from './observations.json' with { type: 'json' };

// The old export mixes LoD1, mapped heights and level estimates. Only a
// separately matched observation or a new direct export can override them.
const derived = value => ({ value, origin: 'derived', source: 'poznan.json' });

export async function district(data, ground) {
  const bytes = new TextEncoder().encode(JSON.stringify([data.lon, data.lat, data.buildings]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const revision = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  const overlay = revision === observations.buildingsSha256 ? observations : undefined;
  const buildings = data.buildings.map(({ key, outer, holes, height, levels, kind, roof, facade, evidence: direct }) => {
    const mapped = direct ?? overlay?.facts[key];
    const z = outer.map(([x, y]) => ground(x, y));
    // The historical 'apartments' code also included plain residential use.
    const type = kind === 'apartments' ? 'residential' : kind;
    const evidence = {
      ...mapped, sourceKey: key,
      attributes: mapped?.attributes ?? (type ? { type } : {}),
      heightCm: mapped?.heightCm ?? derived(Math.round(height * 100)),
      levels10: mapped?.levels10 ?? derived(levels * 10),
      baseCm: Math.round(Math.max(...z) * 100), footCm: Math.round((Math.min(...z) - 1.5) * 100),
      roof: { ...mapped?.roof }, wall: { ...mapped?.wall },
    };
    if (roof && !roof.assumed) evidence.roof.form ??= derived(roof.shape);
    if (roof?.height) evidence.roof.heightCm ??= derived(Math.round(roof.height * 100));
    if (roof?.material) evidence.roof.material ??= derived(roof.material);
    if (facade) evidence.wall.material ??= derived(facade);
    return { key, outer, holes, evidence };
  });
  return buildingSite({ buildings, streets: data.streets, tracks: data.rails }, {
    frame: 'poznan-local', release: revision + (overlay ? '/' + overlay.sourceSha256 : ''),
    registerStatus: 'missing', landStatus: 'missing',
  });
}
