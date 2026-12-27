import survey from './coast.json' with { type: 'json' };

export const { timestamp, origin } = survey;

// The first pair gives the position. Each subsequent pair is a step in decimetres.
function decode(deltas) {
  const line = [];
  for (let i = 0, x = 0, y = 0; i < deltas.length; i += 2) {
    x += deltas[i];
    y += deltas[i + 1];
    line.push([x / 10, y / 10]);
  }
  return line;
}

export const ways = survey.ways.map(([id, tags, line, ...holes]) =>
  ({ id, tags, line: decode(line), holes: holes.map(decode) }));
export const nodes = (survey.nodes ?? []).map(([id, tags, at]) => ({ id, tags, at: decode(at)[0] }));
