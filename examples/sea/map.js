import survey from './coast.json' with { type: 'json' };
import { decodeLine } from '../viewer/lines.js';

export const { timestamp, origin } = survey;

export const ways = survey.ways.map(([id, tags, line, ...holes]) =>
  ({ id, tags, line: decodeLine(line), holes: holes.map(decodeLine) }));
export const nodes = (survey.nodes ?? []).map(([id, tags, at]) => ({ id, tags, at: decodeLine(at)[0] }));
