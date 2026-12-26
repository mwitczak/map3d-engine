// Two synthetic sites. The same elevation function drives the mesh and the
// bare-earth upload, independently of buildings, wires and the tree canopy.
import { packSource } from '../../sdk/index.js';
import {
  Tiles, broadleafTree, car, clamp, clump, deciduous, evergreen, frame as local,
  grove, house, meadow, noise, part, random, reeds, shrub, stageFrame, turf, withDistance,
} from '../../kit/index.js';

const material = (color, roughness = 0.88) => ({ color, roughness, metallic: 0 });
const sward = { straw: 'straw', leaves: 'herb', flowers: 'bloom', seeds: 'seed', reach: 30, tall: 0.78 };
// Branches hang from successive rings. Overlapping sprays hide the trunk
// behind the near needles, particularly when the outer branches are edge-on.
function spruce(seed) {
  const next = random(seed);
  const parts = [part('stem', 'bark', [0,0,6.6], [0.4,0.4,14], { sides: 8, taper: 0.06 })];
  for (let k = 0; k < 18; k++) {
    const t = k / 18, h = 2.3 + 11.4*t;
    const spread = 3.65 * (1 - 0.88*t) * (0.84 + 0.28*next());
    for (let j = 0; j < 6; j++) {
      const yaw = k*2.4 + j*Math.PI/3 + 0.45*next();
      const long = spread*(0.89 + 0.24*next());
      parts.push(part('card', 'needle', [0.51*long,0,h - long*0.19 + 0.48*next()],
        [1.32*long,1.03*long,1], { yaw, tilt: 0.42 + 0.44*next() }));
      if (j % 2 === 0) {
        const size = 0.87*long + 0.54;
        parts.push(part('card', 'firLeaf', [long*0.33,0,h + 0.09],
          [size*1.17,size,1], { yaw, tilt: 1.15 + 0.8*next() }));
      }
    }
  }
  return { parts };
}

const pack = {
  format: 1, id: 'example.weather', version: '1.0.0',
  materials: {
    pasture: material([0.31, 0.375, 0.22]), dry: material([0.59, 0.52, 0.36]),
    earth: material([0.345, 0.265, 0.185]), oat: material([0.69, 0.59, 0.39]),
    rush: material([0.41, 0.45, 0.24]), deep: material([0.21, 0.28, 0.19]),
    paint: material([0.47, 0.53, 0.57], 0.38), rubber: material([0.11, 0.115, 0.13]),
    marker: material([0.84, 0.8, 0.69]), reflector: material([0.72, 0.23, 0.1]),
    sash: material([0.64, 0.61, 0.54]), zinc: material([0.31, 0.33, 0.35], 0.49),
    shadowLeaf: material([0.125, 0.172, 0.162]), firLeaf: material([0.044, 0.07, 0.064]),
    straw: material([0.795, 0.71, 0.555]), herb: material([0.325, 0.38, 0.276]),
    bloom: material([0.94, 0.9, 0.74]), seed: material([0.47, 0.23, 0.12]),
    tar: material([0.3, 0.31, 0.33], 0.76), gravel: material([0.49, 0.43, 0.35]),
    render: material([0.77, 0.745, 0.69]), ochre: material([0.78, 0.66, 0.47]),
    brick: material([0.45, 0.28, 0.225]), pane: material([0.15, 0.2, 0.24], 0.26),
    clay: material([0.51, 0.267, 0.229], 0.68), slate: material([0.25, 0.27, 0.31]),
    fascia: material([0.24, 0.16, 0.12]), stone: material([0.41, 0.38, 0.34]),
    timber: material([0.39, 0.32, 0.24]), cable: material([0.08, 0.08, 0.08]),
    bark: material([0.29, 0.25, 0.2]), needle: material([0.079, 0.126, 0.1]),
    leaf: material([0.24, 0.32, 0.205]), hedge: material([0.27, 0.33, 0.185]),
  },
  finishes: {
    earth: 'soil', oat: 'crops', deep: 'forestFloor',
    pasture: 'meadow', dry: 'stubble', herb: 'grass', tar: 'wornAsphalt', gravel: 'gravel',
    render: 'weatheredPlaster', ochre: 'plaster', brick: 'weatheredBrick', clay: 'tiles',
    slate: 'standingSeam', stone: 'concrete', timber: 'timber', cable: 'wire', bark: 'bark',
  },
  weather: { wet: ['tar', 'clay', 'slate'], snow: ['pasture', 'dry', 'clay', 'slate'] },
  cards: {
    firLeaf: deciduous([[0.12, 0.2, 0.18]]),
    shadowLeaf: deciduous([[0.17, 0.25, 0.18]]), rush: reeds(undefined, [0.7, 0.61, 0.43]),
    leaf: deciduous([[0.55, 0.32, 0.11]]), needle: evergreen(), hedge: deciduous([[0.45, 0.27, 0.09]]) },
  models: {
    ...withDistance({
      spruce: spruce(11),
      ash: broadleafTree(92, { bark: 'bark', leaves: 'leaf', height: 16, width: 11, low: 0.17, sprays: 76, size: 3.9 }),
    }, [{ from: 94, every: 2, grow: 1.32, trunk: true }]),
    wood: grove(1, { leaves: 'leaf', count: 9, spread: 10, height: 19 }),
    thicket: grove(29, { leaves: 'shadowLeaf', count: 7, spread: 7, height: 10 }),
    estate: car({ style: 'estate', body: 'paint', glass: 'pane', tyre: 'rubber', headlight: 'marker', taillight: 'reflector' }),
    tussock: clump('rush', 1.9, 0.89),
    tuft: turf(16, 'herb', { radius: 0.73, blades: 114, tall: [0.26, 0.65], reach: 17 }),
    rye: meadow(82, 'dry', { ...sward, blades: 29, stalks: 67, herbs: 1, tall: 0.98 }),
    bush: shrub(3, 'hedge'),
    heads: meadow(52, 'pasture', { ...sward, blades: 85, stalks: 18, herbs: 6, heads: 8 }),
    grass: meadow(68, 'pasture', { ...sward, blades: 104, stalks: 39, herbs: 3, spikes: 2 }),
  },
};

function elevation(site) {
  if (site === 'meadow') return (x, y) => 1.7 * Math.sin(x / 58) * Math.sin(y / 74) + 2.8 * Math.sin(y / 164);
  if (site === 'valley') return (x, y) => 4 * (1 - Math.cos(x / 105)) - 3 * Math.sin(y / 158) + 1.3 * Math.sin((x + y) / 81);
  throw new RangeError('Choose valley or meadow');
}

export function terrain(site = 'valley') {
  const z = elevation(site);
  const coord = i => (i + 0.5) * 4000 / 512 - 2000;
  const heights = new Float32Array(512 * 512);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++)
    heights[y * 512 + x] = z(coord(x), coord(y));
  const field = { centerEN: [0, 0], spanM: 4000, datumZ: 0, heights };
  if (site === 'valley') {
    // Low ground and the watercourse have a higher condensation potential
    // than the drier shoulders of the valley. The mask is fixed in world space.
    field.moisture = heights.map((height, i) => {
      const east = coord(i % 512), north = coord(i >> 9);
      const bank = (north - 203 + 28*Math.cos(east/114) - 45*Math.sin(east/92)) / 72;
      return Math.min(1, 0.004 + 0.94*Math.exp(-bank*bank) + 0.11*Math.max(0, -height-1.6));
    });
  }
  return field;
}

function fields(tiles, z, site) {
  // Closely spaced vertices in the foreground for the grass and its colour blend.
  const distances = [0];
  for (let d = 0; d < 1450;) distances.push(d += d < 24 ? 2 : d < 140 ? 7 : d < 400 ? 23 : 55);
  const xs = [...distances.slice(1).reverse().map(d => -d), ...distances];
  const ys = [-60, -8, ...distances];
  const dry = noise(441);
  for (let j = 1; j < ys.length; j++) for (let i = 1; i < xs.length; i++) {
    const x = xs[i-1], y = ys[j-1], u = xs[i], v = ys[j];
    if (x > v + 80 || u < -v - 80) continue;
    const points = [[x,y], [u,y], [u,v], [x,v]].map(([a,b]) => [a,b,z(a,b)]);
    const blend = points.map(([a,b]) => clamp(0.42 + dry(a / 9, b / 14) + 0.23*Math.sin(a / 23)));
    const parcel = Math.floor(y / 53) + 3*Math.floor((x+38) / 74);
    const crop = site === 'valley' && y > 68 && Math.abs(x) > 24 ?
      ['oat','pasture','earth','pasture','deep'][Math.abs(parcel) % 5] : 'pasture';
    tiles.at(x,y).polygon(crop, points, ['dry', blend]);
  }
}

function settlement(tiles, z, plant, next) {
  const place = (x, y, yaw = 0) => local([x,y,z(x,y)], yaw);
  const home = (x, y, yaw, roof, wall, tall, w = 12, d = 9) => {
    const out = tiles.at(x, y), here = place(x, y, yaw);
    house(out, here, { w, d, tall, pitch: 0.65, wall, roof, trim: 'fascia', chimney: 'brick',
      plinth: 'stone', window: 'pane', canopy: 'slate' });
    out.box(roof, here, [0,0,tall + 0.42 + d * 0.325], [w + 1.2, 0.24, 0.15]);
    if (y > 140) return;
    const box = (material, center, size) => out.box(material, here, center, size);
    const top = 0.4 + tall, eave = top - 0.65*0.55;
    // Chimney coping and flue, half-round gutter, vertical leaders.
    box('stone', [0.18*w,0.07*d,(top+d*0.325)*0.95+0.87], [0.86,0.73,0.14]);
    box('rubber', [0.18*w,0.07*d,(top+d*0.325)*0.95+1], [0.4,0.38,0.15]);
    box('zinc', [0,-d/2-0.54,eave-0.1], [w+1.18,0.18,0.18]);
    for (const sign of [-1,1]) box('zinc', [sign*(w/2-0.28),-d/2-0.08,eave/2], [0.13,0.14,eave]);
    for (let h = 1.75; h < tall; h += 2.6) for (let u = -w/2 + 1.5; u < w/2 - 0.9; u += 2.5) {
      box('sash', [u,-d/2-0.06,h], [0.066,0.06,1.35]);
      box('sash', [u,-d/2-0.06,h+0.22], [1.08,0.06,0.065]);
      box('stone', [u,-d/2-0.1,h-0.71], [1.26,0.25,0.095]);
    }
    const door = -w/2 + 2.75;
    box('fascia', [door,-d/2-0.06,1.46], [1.04,0.15,2.25]);
    box('pane', [door,-d/2-0.15,1.91], [0.7,0.04,0.8]);
    box('zinc', [door,-d/2-0.53,2.77], [1.76,1.32,0.14]);
    box('stone', [door,-d/2-0.54,0.14], [1.65,1.15,0.42]);
    if (y < 65 && roof === 'clay') {
      // Flush skylights sit on the south roof plane with raised flashing.
      const pane = (u, radius, dz, material) => {
        const points = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j]) => {
          const v = -d*0.22 + radius*j;
          return here(u + radius*i, v, top + (d/2 + v)*0.65 + dz);
        });
        out.polygon(material, points);
      };
      for (const u of [-0.29*w,-0.29*w+1.63]) {
        pane(u,0.68,0.045,'zinc');
        pane(u,0.58,0.075,'pane');
      }
      const u = 0.135*w, v = -0.29*d, level = top + (d/2+v)*0.65;
      box('brick', [u,v,level+0.38], [0.83,0.71,1.66]);
      box('zinc', [u,v,level+1.24], [0.94,0.8,0.1]);
      for (const dx of [-0.19,0.19]) box('rubber', [u+dx,v,level+1.38], [0.27,0.31,0.21]);
    }
    for (const side of [-1,1]) {
      const px = side*(w/2 + 1.8);
      for (let i = 0; i <= 8; i++) box('timber', [px,-8+2*i,0.51], [0.12,0.12,1.36]);
      for (const h of [0.42,0.94]) box('timber', [px,0,h], [0.08,16.12,0.13]);
      for (let i = 0; i < 9; i++) {
        const [u,v] = here(px - side*0.8, -8 + 1.85*i, 0);
        plant('bush',u,v,0.52+0.35*next());
      }
    }
  };
  // Reference roof at 29 m, trees at 17 and 62 m, a second clay roof at 155 m.
  home(-11.3, 27, -0.36, 'clay', 'render', 5.5, 15, 10);
  home(22.8, 29, -0.37, 'slate', 'brick', 3.1, 11, 8);
  home(-11, 77, -0.21, 'slate', 'render', 5.7);
  home(42, 88, 1.27, 'clay', 'ochre', 5.4);
  home(-57, 110, 0.3, 'clay', 'ochre', 3.1);
  home(8, 155, 0.21, 'clay', 'render', 5.7);
  home(-31, 137, 0.9, 'slate', 'render', 3.6);
  home(62, 115, -0.46, 'slate', 'render', 4.9);
  home(35, 57, -0.24, 'clay', 'render', 3.1, 10, 7);
  // A low workshop behind the garden shares the clay of the main house.
  house(tiles.at(3,43), place(3,43,-0.48), { w: 8, d: 6, tall: 2.7, pitch: 0.43,
    roof: 'clay', wall: 'ochre', trim: 'fascia', window: 'pane', plinth: 'stone' });
  for (const [x,y,h] of [[-8,11,0.65],[-5.4,13,0.68],[-2.2,15,0.71],[0.6,17,0.83],
      [3.1,20,0.72],[2,13,0.67],[-23,58,1.1],[-28,62,1.08],[-18,64,1],[-14,55,0.83],
      [28,69,0.86],[56,98,1.1],[-39,88,0.92],[-35,65,0.74],[-32,59,1.1],[-27,51,0.86],
      [33,74,0.95],[35,103,0.86],[49,105,1.14],[50,96,0.84]]) plant('spruce',x,y,h);
  for (const [x,y] of [[-28,43],[-4,53],[6,64],[20,106],[-39,129],[68,129],[-42,74],
      [23,45],[28,49],[11,85],[-32,94],[59,90],[3,86],[-52,96],[7,125]]) {
    plant('ash',x,y,0.6 + 0.48*next());
    for (let i = 0; i < 4; i++) plant('bush',x+6*next()-3,y+6*next()-3,0.67+next());
  }
  for (let i = 0; i < 28; i++) plant('bush', -32+1.37*i,36+3*next(),0.55+0.55*next());
  for (let i = 0; i < 40; i++) plant('bush', -48+1.48*i,91+5*next(),0.61+next());
  const road = y => 3 + 0.23 * y + 3 * Math.sin(y / 48);
  for (let y = 0; y < 490; y += 5) {
    for (const [left, right, material] of [[-3.65,-2.85,'gravel'],[-2.85,2.85,'tar'],[2.85,3.65,'gravel'],
        [-2.7,-2.61,'marker'],[2.61,2.7,'marker']]) {
      const strip = [[left,y],[right,y],[right,y+5],[left,y+5]].map(([off,v]) => {
        const x = road(v) + off;
        return [x,v,z(x,v) + (material === 'marker' ? 0.084 : 0.07)];
      });
      tiles.at(road(y),y).polygon(material,strip);
    }
  }
  // Narrow grass shoulders and low hedges, interrupted at the entrance drives.
  for (const side of [-1,1]) {
    const verge = noise(side*739);
    for (let y = 15; y < 170; y += 0.92) {
      if ((side < 0 && (Math.abs(y-41)<2 || Math.abs(y-73)<3)) ||
          (side > 0 && [34,56,86].some(d => Math.abs(y-d)<3))) continue;
      const x = road(y) + side*(3.97 + 0.37*next());
      plant('tussock', x, y, 0.45+0.39*next());
      if (verge(1,y/13) > -0.16) plant('bush', x+side*(1.9+next()), y, 0.42 + 0.54*next());
    }
  }
  for (const [v,side] of [[34,1],[41,-1],[56,1],[73,-1],[86,1]]) {
    const points = [[3.5,-1.7],[10,-1.7],[10,1.7],[3.5,1.7]].map(([off,dy]) => {
      const y = v + dy, x = road(y) + side*off;
      return [x,y,z(x,y)+0.085];
    });
    tiles.at(road(v),v).polygon('gravel', side > 0 ? points : points.reverse());
  }
  for (const y of [51,131]) {
    const x = road(y) + (y === 51 ? -1.32 : 1.32);
    tiles.plant('estate', [x,y,z(x,y)+0.075], (y === 51 ? Math.PI : 0)-0.25,[1,1,1]);
  }
  for (let y = 42; y < 210; y += 33) for (const side of [-1,1]) {
    const x = road(y)+side*3.53, out = tiles.at(x,y), here = place(x,y,-0.24);
    out.box('marker', here, [0,0,0.55], [0.14,0.1,1.12]);
    out.box('rubber', here, [0,0,0.87], [0.15,0.11,0.21]);
    out.box('reflector', here, [0,-0.06,0.87], [0.09,0.02,0.1]);
  }
  for (let y = 47; y < 350; y += 37) {
    const x = road(y) - 4.6, out = tiles.at(x,y);
    out.box('timber', place(x,y), [0,0,3.6], [0.2,0.2,7.5]);
    out.box('timber', place(x,y), [0,0,7.1], [1.65,0.13,0.14]);
    if (y + 37 >= 350) break;
    for (const side of [-0.7,0.7]) {
      const wire = (t, h) => [x + side + t * (road(y+37)-road(y)), y + 37*t,
        z(x,y) * (1-t) + z(road(y+37)-4.6,y+37)*t + 7.19 - 2.5*t*(1-t) + h];
      for (let i = 0; i < 6; i++) {
        const a = i / 6, b = (i+1) / 6;
        out.polygon('cable',[wire(a,0), wire(b,0), wire(b,0.022), wire(a,0.022)]);
      }
    }
  }
  for (let i = 0; i < 15; i++) {
    const side = i % 2 ? 1 : -1;
    const y = 167 + 16*i + 8*next(), x = road(y) + side*(12+10*next());
    home(x,y,1.13 + 0.42 * next(), i % 3 ? 'slate' : 'clay', 'render', 3 + 3 * next());
    plant('wood', x+side*14, y+5, 0.53+0.48*next());
    plant('thicket', x, y+13, 0.55+0.31*next());
  }
  for (const [x,y,count] of [[-87,128,6],[-14,181,4],[119,198,9],[-151,305,13],[-47,282,5],[27,331,8]]) {
    for (let i = 0; i < count; i++) {
      const u = x + 8*i, v = y + 23*next();
      plant('wood',u,v,0.6+0.56*next());
      plant('thicket',u,v-7,0.8+0.44*next());
    }
  }
  for (const [x,y,h] of [[-3.8,12,0.64],[-6.9,14,0.61],[3.3,15,0.65]]) plant('spruce',x,y,h);
}

export async function scene(site = 'valley') {
  const z = elevation(site), next = random(site === 'valley' ? 77 : 91);
  const tiles = new Tiles(256);
  const plant = (model, x, y, scale) => {
    const tree = model === 'spruce';
    const width = tree ? scale * (1.14 + 0.18*next()) : scale;
    const height = scale * (tree ? 0.96 + 0.08*next() : 0.89 + 0.22*next());
    tiles.plant(model, [x,y,z(x,y)], next()*Math.PI*2, [width,width,height], 0.12*next());
  };
  fields(tiles,z,site);
  if (site === 'valley') settlement(tiles,z,plant,next);
  else {
    // Tall swathes alternate with lower, greener patches. Only stems in the
    // foreground need individual geometry. Farther away use crossed tufts.
    const ripeness = noise(441), height = noise(93), grazing = noise(728);
    const lengthAt = (x,y) => clamp(0.94 + height(x/2.6,y/4)*0.61 + grazing(x/3,y/7)*0.66, 0.4, 1.28);
    for (let y = 0.8; y < 22; y += 1.53) for (let x = -y; x < y; x += 1.39) {
      const u = x + next(), v = y + next();
      const long = ripeness(u/3, v/4) + 0.18*next();
      const scale = lengthAt(u,v) * (0.87 + 0.27*next());
      plant(long > 0.32 ? 'rye' : long < -0.05 ? 'heads' : 'grass',u,v,scale);
      if (v < 11) {
        plant('tuft',u-0.44,v,0.87+0.28*next());
        plant('tuft',u+0.41,v-0.68,0.85+0.42*next());
      }
    }
    for (let i = 0; i < 245; i++) {
      const v = 3 + next()*20, u = (2*next()-1)*v;
      plant('tussock', u,v,lengthAt(u,v));
    }
    // Continue the swathes past the blade fade with patchy crossed cards.
    const distant = random(370);
    for (let i = 0; i < 364; i++) {
      const v = 18 + 39*distant(), u = (2*distant()-1)*v;
      const scale = 1.21 + 0.94*distant();
      tiles.plant('tussock', [u,v,z(u,v)], Math.PI*distant(), [scale,scale,0.65+0.5*lengthAt(u,v)], 0.09);
    }
    // Jagged margins, a few taller trees on open ground and wooded spurs
    // receding into the gap instead of two straight edges at the same range.
    plant('ash',46,96,1.21);
    plant('spruce',-58,103,1.13);
    for (const side of [-1,1]) {
      for (let i = 0; i < 12; i++) {
        const u = side*(70 - i*2.7) + 16*next(), v = 178 + 12*i + 16*next();
        plant('wood',u,v,0.9 + 0.21*next());
        plant('thicket',u,v-12,0.72 + 0.34*next());
      }
      for (let i = 0; i < 66; i++) {
        const x = side * (51 + next()*103), y = 110 + next()*49 + 0.36*(140-Math.abs(x));
        plant(i % 5 ? 'ash' : 'spruce', x,y,0.8 + next()*0.49);
      }
      for (let i = 0; i < 25; i++) {
        const x = side*(46 + 4*i), y = 113 + 0.36*(140-Math.abs(x)) + 11*next();
        plant('thicket', x, y, 0.65+0.38*next());
        plant('wood', x, y+31, 0.85+0.48*next());
      }
    }
  }
  for (let i = 0; i < 114; i++) {
    const x = -510 + 9*i, y = 455 + 96*Math.cos(x/101) + 42*next();
    const scale = 0.88 + 0.32*Math.sin(x/39) + 0.31*next();
    plant('wood',x,y,scale);
    plant('thicket',x,y-9,scale);
    if (i % 2) plant('wood',x*1.6,y+255+50*next(),1.42+0.48*next());
  }
  return { format: 1, generator: 1, seed: 457, materials: {}, models: {},
    packs: [await packSource(JSON.stringify(pack))], tiles: tiles.list(site) };
}

export function frame(mode = 'clear', quality = 'volume', sampleIndex = 0, site = 'valley') {
  const time = sampleIndex / 60;
  const layers = {
    clear: [],
    cumulus: [
      { kind: 'cumulus', baseZ: 720, topZ: 1400, cover: 0.46, tau: 5, offsetEN: [844 + 10*time, 978 + 2*time] },
      { kind: 'cirrus', baseZ: 6400, topZ: 6650, cover: 0.1, tau: 0.035, offsetEN: [-527 + 19*time, 1254 - 6*time] },
    ],
    overcast: [{ kind: 'closed', baseZ: 185, topZ: 515, cover: 1, tau: 8, erosion: 0 }],
  }[mode];
  if (!layers) throw new RangeError('Choose clear, cumulus or overcast');
  const low = site === 'meadow', fog = mode === 'overcast';
  const fair = low && !fog;
  const medium = {
    quality, seed: 45, sampleIndex, timeS: time, layers, windEN: [3,0.8], mistOffsetEN: [3*time,0.8*time],
    direct: fog ? 0 : fair ? 0.80 : 0.72, diffuse: fog ? 0.73 : fair ? 1.05 : 0.8,
    air: fog ? {} : fair ? {
      molecularPerM: [2.8e-6, 7.4e-6, 34e-6], aerosolPerM: [3.8e-6, 3.8e-6, 3.8e-6],
      groundAlbedo: 0.13,
    } : {
      molecularPerM: [4.1e-6, 10.8e-6, 34e-6], aerosolPerM: [3.3e-6, 3.3e-6, 3.3e-6],
      groundAlbedo: 0.105,
    },
    mist: fog ? [
      { baseZ: 22, scaleM: 150, sigmaPerM: 0.00075, haze: 0.02 },
      { baseZ: 6, scaleM: 12, sigmaPerM: low ? 0.0015 : 0.013, terrain: true },
    ] : [{ baseZ: fair ? 1.5 : 0, scaleM: fair ? 10 : 140, sigmaPerM: fair ? 0.000152 : 0.000009, haze: 0.01 }],
  };
  return stageFrame({
    time, aspect: 16/9, eye: [0,0,low ? 1.53 : 13.8], target: [0,90,low ? 2.4 : 12.7],
    near: 0.22, far: 2300, focus: low ? 9 : 39, fovY: low ? 0.96 : 0.87, blur: 0,
    environment: { sunAzimuth: fair ? 4.1 : 4.17, sunElevation: fog ? 0.73 : fair ? 0.59 : 0.65, daylight: 1, night: 0, wetness: 0.16, medium },
    effects: { sky: 1, srgbInput: true, tilt: 0, exposure: fog ? 1.08 : fair ? 0.84 : 0.53,
      saturation: fog ? 1.012 : fair ? 1.07 : 1.026, warmth: fog ? -0.28 : fair ? -0.81 : -0.46, wireAa: true,
      shadowRange: 171, groundVariation: 1, groundContact: 0.9, crownShading: 1, surfaceDetail: true, agx: true },
  });
}
