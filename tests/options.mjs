import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLook, limitFrame, packTile, resolveTier } from '../sdk/index.js';
import { frameWarnings, sceneFacts } from '../sdk/options.js';

const empty = { id: 'a', instances: [], meshes: [] };
const frame = effects => ({ camera: { blur: 2, focus: 15 }, dynamics: { version: 1, signals: {}, effects } });

test('outdoor-v1 fills only missing inputs and resolves shadows before limiting', () => {
  const bare = Object.freeze({ camera: Object.freeze({ focus: 300, blur: 0 }) });
  const facts = { tileLight: true, lamps: true, blades: true, finishes: true, lut: true, waterPlane: 0 };
  const view = applyLook('outdoor-v1', bare, { facts });
  assert.equal(view.dynamics.version, 1);
  assert.deepEqual(view.dynamics.signals, {});
  const fx = view.dynamics.effects;
  assert.equal(fx.shadowRange, 180);
  assert.equal(fx.groundCover, 0.7);
  assert.deepEqual(fx.cityLights, { quality: 'medium' });
  assert.ok(fx.sky && fx.bloom && fx.surfaceDetail && fx.wallShelter && fx.wallBounce);
  for (const key of ['mirror', 'lut', 'exposure', 'autoExposure', 'depthOfField', 'agx', 'warmth', 'saturation'])
    assert.equal(fx[key], undefined);
  assert.equal(view.camera.blur, 0);
  const low = applyLook('outdoor-v1', frame(), { tier: 'low', facts });
  assert.equal(low.camera.blur, 0);
  assert.equal(low.dynamics.effects.shadowRange, 19.5);
  assert.equal(low.dynamics.effects.bloom, undefined);
  assert.equal(low.dynamics.effects.wireAa, false);
  assert.equal(low.dynamics.effects.groundCover, 0);
  assert.deepEqual(low.dynamics.effects.cityLights, { quality: 'low' });
  assert.throws(() => applyLook('outdoor', bare), /outdoor-v1/);
});

test('look facts gate added passes, with explicit author choices and disables taking precedence', () => {
  const facts = { waterPlane: 0, allowHistory: true, lamps: true, blades: true, tileLight: true, finishes: true };
  const high = (effects, options) => applyLook('outdoor-v1', frame(effects), { tier: 'high', facts, ...options }).dynamics.effects;
  assert.equal(high().mirror, 0);
  assert.equal(high().reflections, 1);
  assert.equal(high().giProbes, undefined);
  assert.equal(high({ wetMirror: 0 }).mirror, undefined);
  assert.equal(high({ reflections: 0 }).mirror, undefined);
  const plain = high({}, { facts: { waterMaterials: true, hour: 23 } });
  for (const key of ['mirror', 'giProbes', 'cityLights', 'wallBounce', 'wallShelter', 'softShadows', 'surfaceDetail'])
    assert.equal(plain[key], undefined);
  assert.equal(high({}, { tier: 'ultra' }).giProbes, true);
  assert.equal(high({}, { tier: 'ultra', facts: {} }).giProbes, undefined);
  const authored = Object.freeze({ exposure: -1, bloom: 0, sky: 0, wallBounce: 0, groundCover: 0, softShadows: 0,
    surfaceDetail: false, wireAa: false, giProbes: false, mirror: 0, cityLights: { outsideLmPerM2: 0.2 } });
  const film = high(authored, { tier: 'ultra' });
  for (const key of Object.keys(authored)) assert.deepEqual(film[key], authored[key]);
  const off = high({ reflections: 1, mirror: 0, wetMirror: 0, wireAa: true, groundCover: 1, bloom: 1 },
    { disable: ['reflections', 'wireAa', 'groundCover', 'bloom', 'cityLights'] });
  assert.equal(off.wireAa, false);
  assert.equal(off.groundCover, 0);
  for (const key of ['mirror', 'wetMirror', 'reflections', 'bloom', 'cityLights']) assert.ok(!(key in off));
  const tier = resolveTier('high', { effects: { shadowRange: 10, mirror: false } });
  assert.equal(high({}, { tier }).shadowRange, 10);
  assert.equal(high({}, { tier }).mirror, undefined);
});

test('a physical look preserves replay data and weather choices without legacy fields', () => {
  const medium = Object.freeze({ quality: 'fast', totalCover: 0.7, layers: [] });
  const input = frame();
  input.dynamics = { version: 2, signals: {}, environment: { medium, night: 1 } };
  const result = applyLook('outdoor-v1', input, { tier: 'ultra', facts: { lamps: true, hour: 12 } });
  assert.deepEqual(result.dynamics.environment.medium, medium);
  assert.deepEqual(result.dynamics.effects.cityLights, {});
  for (const key of ['clouds', 'cloudDepth', 'fogGlow', 'volumetrics', 'softShadows'])
    assert.ok(!(key in result.dynamics.effects));
  assert.equal(input.dynamics.effects, undefined);
});

test('facts follow committed plain, JSON and packed tiles, replacement, removal and table lifetime', () => {
  const facts = sceneFacts();
  const pack = {
    materials: { bulb: {} }, lighting: { emitters: { bulb: { trigger: 'downlight', reach: 18, radiance: [1, 1, 1] } } },
    models: { post: { parts: [{ material: 'bulb' }] }, turf: { parts: [], reach: 30 } },
  };
  const scene = { models: {}, packs: [{ text: JSON.stringify(pack), priority: 0 }], tiles: [empty] };
  facts.load(scene);
  facts.setLut({});
  const first = facts.current;
  const staged = facts.inspect({ ...empty, light: {}, instances: [{ model: 'post' }, { model: 'turf' }] });
  assert.deepEqual(staged, { lamps: true, blades: true, tileLight: true });
  assert.equal(first, facts.current);
  facts.commit([['a', staged], ['b', facts.inspect(JSON.stringify({ ...empty, light: {} }))]]);
  assert.ok(facts.current.lamps && facts.current.blades && facts.current.tileLight);
  assert.ok(!first.lamps && !first.blades && !first.tileLight);
  const packed = packTile({ ...empty, lamps: [{ material: 'bulb', at: [0, 0, 7] }] });
  facts.commit([['a', facts.inspect(new Uint8Array(packed))]]);
  assert.ok(facts.current.lamps && !facts.current.blades && facts.current.tileLight);
  facts.commit([['b', null]]);
  assert.ok(!facts.current.tileLight);
  facts.load(scene);
  assert.ok(!facts.current.lamps && facts.current.lut);
  facts.setLut(null);
  assert.ok(!facts.current.lut);
});

test('only callbacks receive tier reports while the console keeps input and replacement warnings', t => {
  const logged = [], received = [];
  t.mock.method(console, 'warn', message => logged.push(message));
  const facts = sceneFacts().current;
  const limited = limitFrame('medium', frame({ mirror: 0, cloudDepth: 1, lut: 0.3 }));
  const both = frame({ depthOfField: {} });
  for (const warn of [frameWarnings(), frameWarnings(w => received.push(w))]) {
    warn(limited, facts);
    warn(limited, facts);
    warn(both, facts);
    warn(both, facts);
  }
  assert.equal(logged.length, 2);
  assert.match(logged[0], /lut \(input\)/);
  assert.match(logged[1], /camera\.blur \(replaced\)/);
  assert.deepEqual(received.filter(w => w.cause === 'tier').map(w => w.option).sort(), ['cloudDepth', 'mirror']);
  assert.deepEqual(received.filter(w => w.cause !== 'tier').map(w => w.cause), ['input', 'replaced']);
});

test('warnings distinguish removed requests, missing data and replacement per renderer', () => {
  const messages = [], record = warning => messages.push(warning);
  const warn = frameWarnings(record), facts = sceneFacts().current;
  const source = frame({ mirror: 0, wallShelter: 1, wallBounce: 1, lut: 1, groundCover: 1, depthOfField: {}, bloom: 0 });
  const limited = limitFrame('low', limitFrame('low', source));
  warn(limited, facts);
  warn(limited, facts);
  assert.deepEqual(messages.filter(w => w.cause === 'input').map(w => w.option), ['lut']);
  assert.match(messages.find(w => w.option === 'lut').message, /setLut/);
  assert.ok(messages.some(w => w.option === 'mirror' && w.cause === 'tier'));
  assert.ok(!messages.some(w => w.option === 'bloom'));
  warn(source, facts);
  warn(source, facts);
  for (const option of ['mirror', 'wallBounce', 'wallShelter', 'groundCover'])
    assert.deepEqual(messages.filter(w => w.option === option).map(w => w.cause), ['tier', 'input']);
  assert.ok(messages.some(w => w.option === 'camera.blur' && w.cause === 'replaced'));
  const other = frameWarnings(record);
  other(frame({ lut: 1 }), facts);
  assert.equal(messages.filter(w => w.option === 'lut').length, 2);
  assert.equal(frameWarnings(false), undefined);
  assert.throws(() => frameWarnings(true), /onWarning/);
});

test('default grass caps and satisfied inputs produce no warnings', () => {
  const messages = [], warn = frameWarnings(w => messages.push(w));
  warn(limitFrame('medium', frame({})), sceneFacts().current);
  warn(frame({ lut: 0.4, groundCover: 1, wallBounce: 1, mirror: 0, reflections: 1 }),
    { lut: true, tileLight: true, blades: true, waterMaterials: true });
  assert.deepEqual(messages, []);
});
