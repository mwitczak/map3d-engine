const parts = [
  'atmosphereLut', 'cloudShadow', 'skyEnvironment', 'rootMap', 'shadow', 'probes', 'mirror', 'scene', 'light',
  'weatherDepth', 'fogGrid', 'clouds', 'cloudHistory', 'weatherResolve', 'weatherOverlay', 'volumetrics',
  'sunVeil', 'bloom', 'contact', 'focus', 'exposure', 'photo',
];
const photo = parts.map(name => name === 'exposure' ? 'accumulate' : name);

export function validTimings(values, capture = false) {
  const expected = capture ? photo : parts;
  const keys = Object.keys(values);
  return keys.length === expected.length && keys.every((key, i) =>
    key === expected[i] && Number.isFinite(values[key]) && values[key] >= 0);
}
