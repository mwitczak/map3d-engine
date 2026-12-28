export function ageingFor({ weatheringStrength }) {
  return ({ provenance, archetype = '', panelSeed = 128, attachments = [] }) => {
    const year = provenance.year?.value;
    const age = Number.isFinite(year) ? Math.min(1, Math.max(0, (1995 - year) / 55))
      : archetype.startsWith('historic.') ? 1
      : archetype === 'rural.house' && attachments.some(a => a.op === 'roofLight' && a.at) ? 0.28
      : ['rural.house', 'farm.barn', 'farm.byre'].includes(archetype) ? 0.8
      : archetype.startsWith('panel.') || archetype === 'house.cube' ? 0.45 : 0;
    return Math.min(1, weatheringStrength * age * (0.8 + (panelSeed & 255) / 510));
  };
}
