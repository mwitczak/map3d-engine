const UNITS = new Map([
  ['', 1], ['m', 1], ['meter', 1], ['meters', 1], ['metre', 1], ['metres', 1],
  ['mm', 0.001], ['cm', 0.01], ['km', 1000], ['ft', 0.3048], ["'", 0.3048], ['in', 0.0254], ['"', 0.0254],
]);

export const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits + 0;

export const word = value => String(value ?? '').split(';')[0].trim().toLowerCase();

export function parseMeasure(value) {
  const text = word(value);
  const feet = /^(\d+(?:\.\d+)?)\s*(?:'|ft)\s*(\d+(?:\.\d+)?)\s*(?:"|in)$/.exec(text);
  if (feet) return round(feet[1] * 0.3048 + feet[2] * 0.0254, 4);
  const plain = /^([+-]?\d+(?:[.,]\d+)?)\s*([a-z'"]*)$/.exec(text);
  const unit = plain && UNITS.get(plain[2]);
  return unit ? round(plain[1].replace(',', '.') * unit, 4) : undefined;
}

export function measure(tags, names, least, most) {
  for (const name of names) {
    const value = parseMeasure(tags[name]);
    if (value >= least && value <= most) return value;
  }
}

export function number(value) {
  const text = word(value).replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : undefined;
}

export const defined = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

const yes = value => value !== '' && value !== 'no';

export function structureOf(tags) {
  const layer = number(tags.layer);
  const whole = Number.isInteger(layer) ? layer : undefined;
  const tunnel = word(tags.tunnel);
  // The OpenStreetMap tunnel values building_passage and avalanche_protector can describe roads at grade.
  if ((yes(tunnel) && tunnel !== 'building_passage' && tunnel !== 'avalanche_protector') || word(tags.location) === 'underground')
    return { kind: 'tunnel', layer: whole ?? -1 };
  if (yes(word(tags.bridge))) return { kind: 'bridge', layer: whole ?? 1 };
  return { kind: 'ground', layer: whole ?? 0 };
}
