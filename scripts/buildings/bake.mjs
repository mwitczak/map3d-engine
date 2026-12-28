import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initialize, readBuildingProgram } from '../../sdk/index.js';
import { calibrate } from './calibration.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const map = (obj, convert) => Object.fromEntries(Object.entries(obj).map(([id, value]) => [id, convert(value, id)]));
function reference(from, key) {
  if (!Object.hasOwn(from, key)) throw new RangeError('Unknown recipe ' + key);
  return structuredClone(from[key]);
}
const weighted = (list, resolve = value => value) => list.map(([value, weight, randomKey]) =>
  ({ value: resolve(value), weight, randomKey }));

function familyChoices(choice, families) {
  if (choice.familyValues) return families.map(({ value }) => ({ when: ['eq', choice.familyValues, value], value }));
  const field = choice.familyLabels;
  if (!field) return choice;
  return families.flatMap(({ value, labels, before }) => {
    const match = { when: ['in', field, labels], value };
    return before?.[field] ? [{ when: before[field], value }, match] : [match];
  });
}

function expand(program, definitions) {
  const vocabulary = new Set();
  function expression(raw, stack = []) {
    if (typeof raw === 'string') {
      if (stack.includes(raw)) throw new Error('Recursive predicate ' + raw);
      return expression(reference(definitions, raw), [...stack, raw]);
    }
    const [op, field, value] = raw;
    if (op === 'all' || op === 'any') return { op, terms: raw.slice(1).map(p => expression(p, stack)) };
    if (op === 'not') return { op, term: expression(field, stack) };
    vocabulary.add(field);
    return { op, field, [op === 'in' ? 'values' : 'value']: value };
  }
  function visit(item) {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== 'object') return item;
    return map(item, (value, key) => {
      if (['eligible', 'when', 'protected', 'tie', 'member', 'pair'].includes(key) ||
          (key === 'anchor' && item.mode === 'anchorAssignment')) return expression(value);
      if (key === 'terms') return value.map(([when, points, reason]) => ({ when: expression(when), points, reason }));
      if (key === 'variants') return weighted(value);
      return visit(value);
    });
  }
  const expanded = visit(program);
  return { ...expanded, vocabulary: [...vocabulary].sort() };
}

export function bake(directory) {
  const read = name => JSON.parse(readFileSync(join(directory, 'recipes', name + '.json'), 'utf8'));
  const { priority, profiles, ...pack } = read('pack');
  const materials = read('materials');
  pack.materials = map(materials, ([rgb, roughness, metallic]) => ({ color: rgb.map(c => c / 255), roughness, metallic }));
  pack.finishes = map(materials, row => row[3]);
  pack.windowGrids = read('grids');
  const text = JSON.stringify(pack);
  const source = { text, sha256: digest(text), priority };
  const output = {};
  for (const profile of profiles) output[profile] = { source, manifest: {
    format: 1, generator: 1, packId: pack.id, packHash: source.sha256, minEngine: pack.minEngine, profile,
  } };
  const { definitions, families, ...inference } = read('inference');
  if (families) for (const field of inference.fields) field.choices = field.choices.flatMap(choice => familyChoices(choice, families));
  const contexts = read('contexts'), groups = read('groups'), classes = read('classes');
  const facades = read('facades'), operations = read('attachments'), catalogue = read('archetypes');
  const basePalettes = read('palettes');
  const train = join(directory, 'survey', 'train.json');
  if (existsSync(train)) calibrate({ catalogue, palettes: basePalettes }, read('calibration'), JSON.parse(readFileSync(train, 'utf8')));
  output.presets = map(read('presets'), ({ look, randomKey, palettes = {}, roofs = {}, walls = {}, scores = {} }) => {
    const sets = { ...basePalettes, ...palettes };
    const qualify = id => Object.hasOwn(sets, id) ? pack.id + '.palette.' + id : id;
    const forms = map({ ...read('roofs'), ...roofs }, roof => ({ ...roof, materialSet: qualify(roof.materialSet) }));
    for (const id of Object.keys(walls)) {
      if (!Object.hasOwn(catalogue, id)) throw new RangeError('Unknown wall template ' + id);
    }
    const templates = map(catalogue, ({ bands, attachments, walls: defaults, roofs, ...values }, id) => ({
      id, ...values, walls: weighted(walls[id] ?? defaults, qualify), roofs: weighted(roofs, name => reference(forms, name)),
      bands: bands.flatMap(name => reference(facades, name)),
      attachments: attachments.map(name => reference(operations, name)),
    }));
    const apply = rule => ({ ...rule, base: rule.base + (scores[rule.id] ?? 0) });
    const rules = JSON.stringify(expand({
      format: 1, randomKey, ...inference, contexts: contexts.map(apply), classes: classes.map(apply), groups,
      flatSet: qualify(inference.flatSet), pitchedSet: qualify(inference.pitchedSet),
      wallMaterials: map(inference.wallMaterials, qualify), roofMaterials: map(inference.roofMaterials, qualify),
      palettes: Object.fromEntries(Object.entries(sets).map(([id, list]) => [qualify(id), weighted(list)])), templates,
    }, definitions));
    return { rules, rulesHash: digest(rules), look };
  });
  return output;
}

export async function publish(directory, check) {
  const data = bake(directory);
  await initialize(readFileSync(new URL('../../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
  for (const [file, value] of Object.entries(data)) {
    if (file !== 'presets') for (const [preset, { rules, rulesHash }] of Object.entries(data.presets)) {
      const p = await readBuildingProgram({ ...value.manifest, preset, rules, rulesHash }, [value.source]);
      p.dispose();
    }
    const name = join(directory, file + '.json'), text = JSON.stringify(value) + '\n';
    if (!check) writeFileSync(name, text);
    else if (text !== readFileSync(name, 'utf8')) throw new Error('Stale building data ' + file);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await publish(process.argv[2], process.argv.includes('--check'));
