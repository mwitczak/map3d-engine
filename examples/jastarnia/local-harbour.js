import { ways, nodes } from './map.js';

const baseHeight = 3.2;
const palette = {
  localTimber: [0.57, 0.47, 0.36], localPile: [0.23, 0.2, 0.16], localRock: [0.35, 0.33, 0.3],
  localWhite: [0.94, 0.94, 0.9], localRed: [0.76, 0.12, 0.07], localGreenLight: [0.09, 0.48, 0.28],
  localWine: [0.55, 0.13, 0.1], localHull: [0.06, 0.19, 0.32], localYellow: [0.91, 0.57, 0.09],
  localGlass: [0.24, 0.32, 0.34], localSteel: [0.61, 0.63, 0.63], localIron: [0.16, 0.18, 0.17],
  localCoping: [0.67, 0.65, 0.59], localApron: [0.423, 0.414, 0.393], localRubber: [0.087, 0.086, 0.085],
  localAlgae: [0.223, 0.263, 0.183], localNet: [0.19, 0.385, 0.36],
  localPorthole: [0.29, 0.37, 0.41], localDeckLamp: [0.93, 0.88, 0.78], localLantern: [0.95, 0.93, 0.89],
};

function fleet({ boat, part, model, tower, mast }) {
  const box = (m, at, size) => part('box', m, at, size);
  const sailing = hull => boat({ hull, deck: 'localWhite', trim: 'localSteel', sail: 'localWhite', length: 9.5, width: 3.2, height: 1 });
  const furled = (hull, cabin = 'localGlass') => model([
    sailing(hull).parts.filter(p => p.shape !== 'taperedBox'),
    part('frustum', hull === 'localWhite' ? 'localHull' : 'localWhite', [0, 0, 0.883], [3.2, 9.5, 0.096]),
    part('taperedBox', 'localWhite', [0, 0.44, 1.21], [2.4, 3.3, 0.56], { taper: 0.85 }),
    box(cabin, [0, 0.35, 1.37], [2.29, 2.71, 0.16]),
    box(hull === 'localWhite' ? 'localHull' : 'localWine', [0, -1.1, 1.73], [0.2, 4.5, 0.28]),
  ]);
  const cutter = (hull, cabin, arch) => {
    const panes = hull === 'localYellow' ? 'localPorthole' : 'localGlass';
    const pole = (x, y, z, width, length) =>
      part('stem', 'localSteel', [x, y, z], [width, width, length], { sides: 6 });
    return model([
      // Keel and deck fittings. The plating follows the hull sections below.
      part('frustum', 'localIron', [0, 0, -0.31], [2.78, 9.9, 1.23], { taper: 1.24 }),
      box('localWhite', [0, cabin, 2.65], [3.08, 3.62, 1.89]),
      box(panes, [0, cabin, 3.42], [3.17, 3.69, 0.83]),
      box('localWhite', [0, cabin, 3.91], [3.23, 3.76, 0.21]),
      box(hull, [0, cabin, 4.09], [3.55, 4.02, 0.18]),
      [-1, 1].map(k => [
        [-1.83, -0.9, 0.02, 0.9, 1.83].map(y => box('localWhite', [1.59*k,cabin+y,3.43], [0.097,0.12,0.89])),
        [-0.56, 0.56].map(x => box('localWhite', [x,cabin+1.85*k,3.43], [0.11,0.084,0.89])),
        box('localGlass', [1.55*k,cabin-1.11,2.38], [0.06,0.61,0.74]),
        pole(1.58*k,-4.7,1.81+arch/2,0.145,arch),
        box('localNet', [k*1.03,-2.61,2.18], [1.23,1.98,0.68]),
        box('localYellow', [k*1.03,-2.45,2.61], [1.34,1.61,0.25]),
        [-2.4,0.1,2.29].map((y,i) => [
          part('crown', i === 1 ? 'localRubber' : 'localIron', [k*2.35,y,1.03], [0.37,0.64,0.86]),
          box('localSteel', [k*2.38,y,1.61], [0.047,0.047,0.71]),
          pole(k*2.32,y,2.13,0.054,0.69),
        ]),
        box('localWhite', [k*2.32,0,2.45], [0.056,4.78,0.053]),
        box('localIron', [1.16*k,-4.7,1.62+arch], [0.29,0.39,0.47]),
      ]),
      box('localSteel', [0,-4.7,1.81+arch], [3.37,0.16,0.2]),
      pole(0,cabin-0.8,6.12,0.147,4.05),
      box('localIron', [0,cabin-0.8,6.44], [2.36,0.098,0.14]),
      box('localWhite', [0,cabin-0.8,7.88], [1.16,0.2,0.21]),
      pole(0.73,cabin+0.9,5.25,0.054,2.34),
      pole(-1.02,cabin-1.27,4.71,0.47,1.11),
      box('localIron', [-1.02,cabin-1.27,5.32], [0.45,0.45,0.14]),
    ]);
  };
  const buoy = paint => model([
    part('frustum', paint, [0, 0, 0.25], [2, 2, 1.5], { taper: 0.78 }),
    part('stem', paint, [0, 0, 1.98], [0.48, 0.48, 2]),
    part('frustum', paint, [0, 0, 3.14], [0.88, 0.88, 0.78], { taper: paint === 'localRed' ? 1 : 0.05 }),
  ]);
  const marker = pole => mast({ height: 7.3, width: 0.82, pole, lamp: 'localWhite' });
  const light = nodes.find(n => n.tags.man_made === 'lighthouse');
  return {
    localYacht: furled('localWhite'), localSloop: furled('localHull'), localSailboat: sailing('localWhite'),
    localCruiser: furled('localWhite', 'localPorthole'),
    localPost: model([
      box('localIron', [0, 0, 3.6], [0.148, 0.148, 7.2]),
      box('localSteel', [0, -0.75, 7.19], [0.24, 1.65, 0.18]),
      box('localDeckLamp', [0, -1.32, 7.0], [0.46, 0.74, 0.28]),
    ]),
    localRunabout: boat({ style: 'motorboat', hull: 'localWhite', trim: 'localIron', glass: 'localGlass' }),
    localFishingBoat: cutter('localYellow', 1.4, 4.12), localCutter: cutter('localWine', 1.13, 3.49),
    localTrawler: cutter('localHull', 1.87, 4.68),
    localPort: marker('localRed'), localStarboard: marker('localGreenLight'),
    localRedBuoy: buoy('localRed'), localGreenBuoy: buoy('localGreenLight'),
    localSector: tower({ bands: ['localRed', 'localWhite'], roof: 'localRed', lamp: 'localWhite', width: 1.5, height: 9, rows: 3 }),
    localLighthouse: tower({ bands: ['localWhite', 'localRed'], roof: 'localRed', gallery: 'localRed',
      lamp: 'localLantern', width: 1.6, height: +light.tags.height - baseHeight, rows: 5, taper: 1 }),
  };
}

// A closed pier can have a narrow, hooked head. Sweep its actual deck outline
// in vertical strips to cover only solid parts, then close each exposed edge.
function deck(out, { frame }, ring, material, z, bottom, rail) {
  const at = p => [p[0], p[1], z], edges = ring.slice(1).map((b, i) => [ring[i], b]);
  const xs = [...new Set(ring.map(p => p[0]))].sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) {
    const l = xs[i - 1], r = xs[i], mid = (l + r) / 2;
    const cuts = edges.filter(([a, b]) => (a[0] < mid) !== (b[0] < mid))
      .map(([a, b]) => x => [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]), z])
      .sort((a, b) => a(mid)[1] - b(mid)[1]);
    for (let k = 0; k < cuts.length; k += 2) {
      const [a, b] = [cuts[k], cuts[k + 1]];
      // At a pointed end the two edges meet. Emit a triangle there.
      const top = [a(l), a(r)];
      if (b(r)[1] - top[1][1] > 0.0001) top.push(b(r));
      if (b(l)[1] - top[0][1] > 0.0001) top.push(b(l));
      out.polygon(material, top);
      if (bottom > 0) out.polygon(material, top.reverse().map(([x, y]) => [x, y, bottom]));
    }
  }
  const reverse = edges.reduce((d, [a, b]) => d + a[0] * b[1] - a[1] * b[0], 0) < 0;
  for (const [a, b] of edges) {
    const side = [[...a, bottom], [...b, bottom], at(b), at(a)];
    out.polygon(material, reverse ? side.reverse() : side);
    if (bottom < 0) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const local = frame(at(a), Math.atan2(dy, dx));
    for (let x = 1.5; x < length; x += 6) out.box('localPile', local, [x, 0, -2], [0.29, 0.29, 4]);
    if (rail && length > 14) {
      for (let x = 0; x <= length; x += 3) out.box('localSteel', local, [x, 0, 0.47], [0.1, 0.1, 1.02]);
      out.box('localWhite', local, [length / 2, 0, 0.98], [length, 0.12, 0.1]);
    }
  }
}

// Waterline, rubbing strake and raised stem of a Baltic fishing cutter.
// Each section gives distance along the keel, half beam and sheer.
function plating(out, local, scale, paint) {
  const sections = [
    [-7.21, 1.27, 0.13], [-6.74, 1.78, 0.08], [-5.37, 2.17, 0.04],
    [-2.32, 2.4, 0], [1.62, 2.4, 0], [3.7, 2.21, 0.13], [5.21, 1.81, 0.32],
    [6.41, 1.16, 0.53], [7.28, 0.44, 0.72], [7.64, 0.075, 0.84],
  ];
  const point = (x, y, z) => local(x*scale,y*scale,z*scale);
  const surfaces = ['localWine', 'localIron', paint, 'localWhite', paint, 'localRubber'];
  const section = ([y, x, rise], k) => [
    point(k*x*0.73,y*0.87,-0.65), point(k*x*0.92,y*0.944,0.14),
    point(k*x*0.94,y*0.954,0.27), point(k*x*0.98,y*0.992,1.24+0.61*rise),
    point(k*x*0.99,y*0.995,1.35+0.61*rise), point(k*x,y,1.72+rise), point(k*x,y,1.86+rise),
  ];
  const plates = (a,b) => surfaces.forEach((m,i) =>
    out.polygon(m,[a[i],b[i],b[i+1],a[i+1]]));
  let prev;
  for (const shape of sections) {
    const left = section(shape,-1), right = section(shape,1);
    if (!prev) plates(left,right);
    else {
      plates(left,prev.left);
      plates(prev.right,right);
      out.polygon('localTimber',[prev.left.at(-1),prev.right.at(-1),right.at(-1),left.at(-1)]);
    }
    prev = { left, right };
  }
  plates(prev.right,prev.left);
  // Braces from the upright mast to the working deck.
  for (const k of [-1,1]) {
    const mast = paint === 'localWine' ? 0.33 : paint === 'localYellow' ? 0.6 : 1.07;
    for (const y of [-5.3,5.4]) {
      const a = 1.68*k;
      out.polygon('localSteel',[point(a,y,2.14),point(a+0.04,y,2.14),
        point(0.04,mast,7.64),point(0,mast,7.64)]);
    }
  }
}

// The dock is clockwise, so positive local Y leads away from the water.
function quays(kit, tiles, ground, clear, place) {
  const dock = ways.find(w => w.tags.waterway === 'dock').line;
  const next = kit.random(331);
  for (let j = 1; j < dock.length; j++) {
    const [x, y] = dock[j], [u, v] = dock[j - 1];
    const length = Math.hypot(x - u, y - v);
    if (length < 21 || Math.min(y, v) < -730) continue;
    const out = tiles.at(u, v), yaw = Math.atan2(y - v, x - u);
    const along = kit.frame([u, v, 0], yaw);
    const paved = (d, t) => {
      const [a, b] = along(d, t, 0);
      return [a, b, ground(a, b) + 0.068];
    };
    out.box('localCoping', along, [length / 2, 0.26, 1.69], [length, 1.06, 0.26]);
    out.box('localAlgae', along, [length / 2, -0.02, -0.16], [length, 0.09, 1.06]);
    for (let d = 13; d < length - 10; d += 43) {
      const [a, b, z] = paved(d, 1.4);
      if (z > 1.35) place('localPost', a, b, yaw, 1, z);
    }
    for (let d = 0; d < length; d += 4.5) {
      const end = Math.min(d + 4.5, length);
      const panel = [paved(d, 0.7), paved(end, 0.7), paved(end, 6), paved(d, 6)];
      if (panel.every(p => p[2] > 0.5)) {
        const shade = next() * 0.31;
        out.polygon('localApron', panel, ['localCoping', [shade, shade, shade, shade]]);
      }
      out.box('localRubber', along, [d, -0.18, 0.72], [0.55, 0.42, 1.55]);
      out.box('localSteel', along, [d, -0.163, 1.47], [0.42, 0.25, 0.18]);
    }
    for (let d = length - 9; d > 2; d -= 9) {
      out.box('localIron', along, [d, 0.25, 1.99], [0.29, 0.25, 0.47]);
      out.box('localYellow', along, [d, 0.25, 2.19], [0.58, 0.29, 0.117]);
      const [a, b, z] = paved(d, 3.2);
      if (next() < 0.52 && z > 1 && clear.free(a, b, 1.5)) {
        const group = kit.frame([a, b, z], yaw + next() * 0.32);
        out.box('localNet', group, [0, 0, 0.38], [1.32, 1.06, 0.78]);
        out.box('localYellow', group, [1.33, 0, 0.22], [1.16, 1.04, 0.46]);
        out.box('localRubber', group, [1.33, 0, 0.45], [1, 0.91, 0.09]);
      }
    }
    // The northbound quays serve the fishing fleet. Keep the entrance open.
    if (y - v < 100) continue;
    for (let i = 0; i < (x - u > 100 ? 5 : 6); i++) {
      const d = length - 18 - 18 * i, [a, b] = along(d, -3.32, 0);
      const scale = 0.89 + next() * 0.23;
      const direction = yaw - Math.PI / 2 + i % 2 * Math.PI;
      place(['localCutter', 'localFishingBoat', 'localTrawler'][i % 3], a, b, direction, scale);
      const local = kit.frame([a,b,-(a*a + b*b)/(2*6371000)], direction);
      plating(out, local, scale, ['localWine','localYellow','localHull'][i % 3]);
      for (const sign of [-1, 1]) {
        const x1 = d + sign * 9, x2 = d + sign * 5.2 * scale;
        const line = [along(x1, 0.25, 2.1), along(x1 + 0.056, 0.25, 2.1),
          along(x2 + 0.056, -2.04, 1.77 * scale), along(x2, -2.04, 1.77 * scale)];
        out.polygon('localPile', line.reverse());
      }
    }
  }
}

export function harbour(kit, tiles, ground, clear) {
  const next = kit.random(336);
  const place = (model, x, y, yaw = 0, scale = 1, high = 0) =>
    tiles.plant(model, [x, y, high - (x * x + y * y) / (2 * 6371000)], yaw, [scale, scale, scale]);
  const marina = ways.find(w => w.tags.leisure === 'marina');
  const piers = ways.filter(w => w.tags.man_made === 'pier');
  for (const { line, tags, id } of ways) {
    const kind = tags.man_made;
    if (tags.natural === 'coastline' || !['pier', 'breakwater', 'groyne'].includes(kind)) continue;
    const out = tiles.at(...line[0]);
    if (id === 1190449836) continue; // Footway centreline of the mapped wooden promenade.
    if (tags.area === 'yes') {
      if (kind === 'pier') deck(out, kit, line, 'localTimber', 1.89, 1.54, tags.tourism === 'attraction');
      else if (kind === 'breakwater') deck(out, kit, line, 'localWall', 2.08, -1.2);
      else deck(out, kit, line, 'localRock', 0.96, -0.8);
      continue;
    }
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1], dx = line[i][0] - x, dy = line[i][1] - y;
      const yaw = Math.atan2(dy, dx), length = Math.hypot(dx, dy);
      const pier = kind === 'pier', local = kit.frame([x, y, 0], yaw);
      if (pier) out.box('localIron', local, [length / 2, 0, 0.26], [length, 2.28, 0.34]);
      out.box(pier ? 'localTimber' : 'localWall', local, [length / 2, 0, pier ? 0.57 : -0.2],
        [length, pier ? 2.25 : 3.5, pier ? 0.34 : 2.2]);
      if (!pier) continue;
      for (let d = 2; d < length; d += 9) out.box('localPile', local, [d, 0, -0.85], [0.28, 1.96, 2.54]);
      if (length < 70 || !kit.inside(marina.line, ...line.at(-1))) continue;
      for (let d = 6.35; d < length - 3; d += 10.6) for (const k of [-1, 1]) {
        out.box('localSteel', local, [d, k * 4.28, 0.47], [0.36, 6.4, 0.31]);
        out.box('localHull', local, [d, k * 6.85, 0.18], [0.43, 1.17, 0.5]);
      }
      for (let d = 9; d < length - 3; d += 5.3) for (const k of [-1, 1]) {
        if (next() < 0.33) continue;
        const model = next() < 0.68 ? 'localYacht' : next() < 0.75 ? 'localSloop' : 'localRunabout';
        const scale = 0.75 + next() * 0.4, reach = model === 'localRunabout' ? 3 : 4.75;
        const [u, v] = local(d, k * (1.65 + reach * scale), 0);
        if (ground(u, v) >= 0 || piers.some(w => w.id !== id && kit.toLine(u, v, w.line) < 1.2 + reach * scale)) continue;
        const lit = model === 'localYacht' && Math.cos(u * 1.1 + v) > 0.89;
        place(lit ? 'localCruiser' : model, u, v, yaw + (k === 1 ? 0 : Math.PI), scale);
      }
    }
  }

  quays(kit, tiles, ground, clear, place);
  place('localSailboat', -902, -850, 0.73);
  place('localSailboat', -137, -1150, -1.36, 1.34);
  place('localSailboat', -1295, -1673, 0.65, 1.45);

  for (const { tags, at: [x, y] } of nodes) {
    if (tags['seamark:type'] === 'buoy_lateral') place(x < -380 ? 'localRedBuoy' : 'localGreenBuoy', x, y);
    if (tags['seamark:type'] === 'light_minor' && y < -1200) place('localSector', x, y);
    if (tags['seamark:type'] === 'light_minor' && y < -700 && y > -900)
      place(x < -380 ? 'localPort' : 'localStarboard', x, y, 0, 1, 2.08);
    if (tags.man_made === 'lighthouse') {
      const footprint = ways.find(w => w.tags.building && kit.inside(w.line, x, y));
      const { at, size: [width, depth], yaw } = kit.orientedBox(footprint.line);
      const roof = ground(x, y) + baseHeight, base = kit.frame([...at, roof], yaw), out = tiles.at(x, y);
      const height = roof - Math.min(...footprint.line.map(([a, b]) => ground(a, b))) + 0.3;
      out.box('localWhite', base, [0, 0, -height / 2], [width, depth, height]);
      out.box('localWall', base, [0, 0, -0.06], [width + 0.28, depth + 0.28, 0.16]);
      out.box('localIron', base, [0, -depth / 2, -2.04], [1.12, 0.08, 2.32]);
      tiles.plant('localLighthouse', [x, y, roof], 0, [1, 1, 1]);
    }
  }
  const materials = Object.fromEntries(Object.entries(palette).map(([id, color]) =>
    [id, { color, roughness: id === 'localGlass' ? 0.14 : 0.66, metallic: id === 'localSteel' ? 0.65 : 0 }]));
  return {
    materials, models: fleet(kit),
    finishes: { localRock: 'rock', localTimber: 'planks', localPile: 'timber',
      localCoping: 'concrete', localApron: 'weatheredConcrete', localAlgae: 'wetland' },
  };
}

// Hull shadows sit in the mean waterline. Ripples can rise through them.
export function moorings(tiles) {
  const size = {
    localCutter: [7.6,19.5], localTrawler: [7.6,19.5], localFishingBoat: [7.6,19.5],
    localYacht: [5.4,13], localSloop: [5.4,13], localCruiser: [5.4,13], localRunabout: [4.6,9],
  };
  const result = [];
  for (const tile of tiles) for (const { model, at, yaw, scale } of tile.instances) {
    if (!size[model]) continue;
    const [width, length] = size[model];
    result.push({
      at: [at[0], at[1], at[2] + 0.04], shape: 'ellipse', yaw, bias: 0.025,
      width: width * scale[0], length: length * scale[1], alpha: 0.78, softness: 0.73,
    });
  }
  return result;
}
