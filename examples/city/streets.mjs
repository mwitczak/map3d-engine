export function mapSignShape(tags) {
  if (tags.highway === 'give_way') return 'yield';
  if (tags.highway === 'stop') return 'octagon';
  const raw = String(tags.traffic_sign ?? '').toUpperCase();
  if (/\bB-20\b/.test(raw)) return 'octagon';
  if (/\bA-7\b/.test(raw)) return 'yield';
  if (/\bD-1\b/.test(raw)) return 'diamond';
  if (/^(?:[A-Z]{2}:)?A-/.test(raw)) return 'triangle';
  if (/^(?:[A-Z]{2}:)?[DEFG]-/.test(raw)) return 'square';
  return 'circle';
}

export function wayKey(points) {
  const forward = points.join('|'), reverse = [...points].reverse().join('|');
  return forward < reverse ? forward : reverse;
}
