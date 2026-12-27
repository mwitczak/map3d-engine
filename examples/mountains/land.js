import { Shapes, clamp, cut, inside, noise, random, step, toSegment } from '@map3d/kit';
import { terrain } from './terrain.js';
import { sites } from './sites.js';

const prepare='Run node examples/mountains/prepare.mjs --fetch from the repository root, then reload this page.';
let catalogue;

export async function loadCatalogue() {
  const response=await fetch(new URL('data/index.json',import.meta.url),{cache:'no-store'});
  if (!response.ok) throw Error(prepare);
  catalogue=await response.json();
  return catalogue;
}

async function read(entry) {
  const response = await fetch(new URL('data/'+entry.file,import.meta.url));
  if (!response.ok) throw Error(prepare);
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if (bytes.byteLength!==entry.bytes || Array.from(hash,v=>v.toString(16).padStart(2,'0')).join('')!==entry.sha256)
    throw Error('Checksum mismatch in '+entry.file);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function landscape(key) {
  if (!catalogue[key]?.peaks) throw Error(prepare);
  const { ground, land, map, objects, peaks } = catalogue[key];
  const [heights, cover, vectors, tops] = await Promise.all([ground,land,map,objects].map(read));
  const site = { ...sites[key], peaks };
  const mesh = terrain(site.origin,heights,cover,site.detail);
  const features = JSON.parse(new TextDecoder().decode(vectors)).map(([type,id,line])=>{
    let x=0, y=0;
    const points = [];
    for (let i=0;i<line.length;i+=2) points.push([(x+=line[i])/10,(y+=line[i+1])/10]);
    return { type, id, points };
  });
  return { key, site, mesh, features, ...surface(key,mesh,features,tops) };
}

const GRASS=1, WOOD=2, ROCK=3, SHRUB=4, LAKE=5, FIELD=6;
export const meadowTone=id=>[2,6,9,4,3,7,10][id%7];
const tags = {
  grassland:GRASS, meadow:GRASS, pasture:GRASS, forest:WOOD, wood:WOOD,
  scrub:SHRUB, heath:SHRUB, orchard:SHRUB, bare_rock:ROCK, scree:ROCK, water:LAKE, farmland:FIELD,
};

// Scan-convert the mapped outlines into a local two-metre lookup. Small
// enclosed clearings take priority over surrounding woodland and vice versa.
function outlines(features,farm) {
  const radius = 4200, cells = new Uint8Array(radius*radius);
  const coord = x => Math.ceil((x+radius-1)/2);
  const areas = [];
  for (const { type,id,points:p } of features) {
    if (!tags[type] || p.length<4) continue;
    let area=0, low=radius, high=-radius;
    for (let i=1;i<p.length;++i) {
      area += p[i-1][0]*p[i][1]-p[i][0]*p[i-1][1];
      low = Math.min(low,p[i][1]);
      high = Math.max(high,p[i][1]);
    }
    const kind=tags[type];
    areas.push({ p, area:Math.abs(area), low, high, kind, id });
  }
  for (const { p, low, high, kind, id } of areas.sort((a,b)=>b.area-a.area)) {
    // Use the upper nibble for a crop or mowing tone. Estimate the long
    // axis of each mapped parcel from its outline, then run broad swaths
    // along that axis. Cultivation and harvest dates are illustrative.
    const field = farm && (kind===FIELD || kind===GRASS);
    let c,s,tone;
    if (field) {
      const mx=p.reduce((sum,v)=>sum+v[0],0)/p.length, my=p.reduce((sum,v)=>sum+v[1],0)/p.length;
      let a=0, b=0;
      for (const [x,y] of p) {
        a+=(x-mx)**2-(y-my)**2;
        b+=2*(x-mx)*(y-my);
      }
      const angle=Math.atan2(b,a)*0.5, width=13+id%8;
      c=Math.cos(angle)/width; s=Math.sin(angle)/width;
      tone=kind===FIELD ? [13,4,11,6,14,9,3][id%7] : meadowTone(id);
    }
    const edges = Array.from({length:Math.max(0,Math.min(radius,coord(high))-Math.max(0,coord(low)))},()=>[]);
    const first = Math.max(0,coord(low));
    for (let i=1;i<p.length;++i) {
      const [x,y]=p[i-1], [u,v]=p[i];
      const start = Math.max(0,coord(Math.min(y,v))), end = Math.min(radius,coord(Math.max(y,v)));
      for (let j=start;j<end;++j) edges[j-first].push(coord(x+(u-x)*(2*j+1-radius-y)/(v-y)));
    }
    for (let j=0;j<edges.length;j++) {
      const line = edges[j].sort((a,b)=>a-b), row = radius*(first+j);
      for (let i=1;i<line.length;i+=2) {
        const a = Math.max(0,line[i-1]), b = Math.min(radius,line[i]);
        if (field) {
          const across=(2*(first+j)+1-radius)*c;
          for (let k=a;k<b;k++) {
            const light = Math.floor(across-(2*k+1-radius)*s)&1;
            cells[row+k]=kind+16*(tone+light);
          }
        } else if (b>a) cells.fill(kind,row+a,row+b);
      }
    }
  }
  return (x,y) => Math.max(Math.abs(x),Math.abs(y))<radius ?
    cells[Math.floor((x+radius)/2)+radius*Math.floor((y+radius)/2)] : 0;
}

// Estimate field strips only where no land-use polygon was recorded.
// Connected clearings stop at surveyed hedges, tracks and streams.
// The swath follows each clearing's major axis, not a world-space grid.
function clearings(features,tops,mapped) {
  const size=1024, cells=new Uint8Array(size*size), queue=new Uint32Array(cells.length);
  const x=i=>4*(i%size)-2046, y=i=>4*Math.floor(i/size)-2046;
  for (let i=0;i<cells.length;i++)
    if (tops[i]>2 || mapped(x(i),y(i))) cells[i]=255;
  for (const {type,points} of features) {
    if (!['track','road','path','stream'].includes(type)) continue;
    for (let j=1;j<points.length;j++) {
      const [a,b]=points[j-1], [c,d]=points[j];
      const n=Math.max(1,Math.ceil(Math.hypot(c-a,d-b)/2));
      for (let k=0;k<=n;k++) {
        const u=Math.floor((a+(c-a)*k/n)/4+512), v=Math.floor((b+(d-b)*k/n)/4+512);
        if (u>=0 && v>=0 && u<size && v<size) cells[u+v*size]=255;
      }
    }
  }
  for (let i=0;i<cells.length;i++) {
    if (cells[i]) continue;
    queue[0]=i; cells[i]=255;
    let n=1, sx=0, sy=0, xx=0, yy=0, xy=0;
    for (let k=0;k<n;k++) {
      const a=queue[k], u=x(a), v=y(a);
      sx+=u; sy+=v; xx+=u*u; yy+=v*v; xy+=u*v;
      for (const b of [a-1,a+1,a-size,a+size]) {
        if (cells[b]!==0 || Math.abs(x(b)-u)>4) continue;
        cells[b]=255;
        queue[n++]=b;
      }
    }
    if (n<210) continue;
    const axis=Math.atan2(2*(xy-sx*sy/n),xx-yy+(sy*sy-sx*sx)/n)*0.5;
    const c=Math.cos(axis), s=Math.sin(axis);
    for (let k=0;k<n;k++) {
      const j=queue[k], across=c*(y(j)-sy/n)-s*(x(j)-sx/n);
      const strip=Math.floor(0.5+across/(68+i%63));
      const tone=[28,61,83,45,19,64,76,39,55][Math.abs(i+strip*5)%9];
      cells[j]=tone+5*(Math.floor(across/16)&1);
    }
  }
  return (a,b)=>{
    if (Math.max(Math.abs(a),Math.abs(b))>=2048) return;
    const t=cells[Math.floor(a/4+512)+size*Math.floor(b/4+512)];
    return t===255?undefined:t/100;
  };
}

const patch = noise(927), speckle = noise(1288);
// Broad swaths survive the five and ten metre grids. Finer streaks
// pick out individual tussocks in the same drying pattern.
export const dryness = (x,y) => clamp(0.52 + patch(x/75,y/48)*0.93 +
  speckle((x+0.38*y)/26,y/16)*0.77 + speckle((x+0.38*y)/8,y/4)*0.46 +
  0.16*patch(x/1.5,y/2,1));

// Keep one level across the tarn, including the boundary. Intersect the
// measured relief with a level plane, constraining mixed bank returns with
// the signed distance to the mapped shoreline.
function shore(mesh,outline) {
  const { x,y,z }=mesh, bed=new Shapes(), lake=new Set();
  const east=outline.map(p=>p[0]), north=outline.map(p=>p[1]);
  const x0=Math.min(...east)-8, y0=Math.min(...north)-8;
  const x1=Math.max(...east)+8, y1=Math.max(...north)+8;
  const bank=[];
  for (let i=0;i<z.length;++i) {
    if (x[i]<x0 || x[i]>x1 || y[i]<y0 || y[i]>y1) continue;
    if (inside(outline,x[i],y[i])) lake.add(i);
    bank.push(i);
  }
  // Round the median water return to a decimetre to reject shoreline outliers.
  const levels=Array.from(lake,i=>z[i]).sort((a,b)=>a-b);
  if (!levels.length) throw Error('No elevations inside lake outline');
  const lakeZ=Math.round(10*levels[Math.floor(levels.length/2)])/10;
  for (const i of bank) {
    let dist=8;
    for (let j=1;j<outline.length;j++)
      dist=Math.min(dist,toSegment(x[i],y[i],outline[j-1],outline[j]));
    if (lake.has(i)) z[i]=lakeZ-0.18*dist-0.02;
    else if (dist<7) z[i]=Math.max(z[i],lakeZ+0.18*dist+0.02);
  }
  const point=i=>[x[i],y[i],z[i]];
  mesh.cellsIn(x0,y0,x1,y1,(a,b,c)=>{
    if (!lake.has(a) && !lake.has(b) && !lake.has(c)) return;
    const wet=cut([point(a),point(b),point(c)],p=>lakeZ-p[2])[0];
    if (wet.length>2) bed.polygon('water',wet.map(([u,v])=>[u,v,lakeZ+0.025]));
  });
  return bed.meshes('tarn');
}

function surface(key,mesh,features,tops) {
  const alpine = key==='karpacz', farm = key==='gladyszow';
  const mapped = outlines(features,farm);
  const { x, y, z, spacing, cover, nearest } = mesh;
  const water = alpine ? shore(mesh,features.find(f=>f.id===26715296).points) : [];
  const gradients=slopes(mesh);
  const type = new Uint8Array(z.length), canopy = new Float32Array(z.length);
  const variation = new Float32Array(z.length);
  const treeline = alpine ? 1190 : 1140;
  if (tops.length!==1024*1024) throw Error('Wrong object grid size');
  const strip=farm && clearings(features,tops,mapped);
  function above(a,b) {
    if (Math.max(Math.abs(a),Math.abs(b))>=2048) return -1;
    const h=tops[Math.floor(a/4+512)+1024*Math.floor(b/4+512)];
    return h===255 ? -1 : h/4;
  }
  function growth(height,map) {
    if (map===LAKE) return LAKE;
    if (height>=4.5) return WOOD;
    if (height>=(alpine?0.65:1.15)) return SHRUB;
    return map===SHRUB || map===WOOD ? GRASS : map;
  }
  function fieldTone(a,b,d,kind) {
    // Pre-filter boundaries to the mesh footprint to keep oblique cuts
    // through fields from following the stair steps of the sampling grid.
    const tone=(u,v)=>{
      const sward=mapped(u,v)>>4;
      return sward ? (sward-1)/14 : strip(u,v) ?? (kind===GRASS ? 0.24 : 0.56);
    };
    const t=tone(a,b);
    if (d>10 || d===1) return t;
    const r=0.46*d;
    return (3*t+tone(a+r,b+r)+tone(a-r,b-r)+tone(a-r,b+r)+tone(a+r,b-r))/7;
  }
  for (let i=0;i<z.length;++i) {
    const a=x[i], b=y[i], d=spacing[i], packed=mapped(a,b), map=packed&15;
    const cls = cover[i]>>4;
    const rough = patch(a/152,b/160,2);
    const limit = treeline+rough*115;
    let wood = (cover[i]&15)/15;
    let kind = map || (cls===3 ? ROCK : cls===2 && farm ? FIELD : cls===5 ? SHRUB : cls===4 ? LAKE : GRASS);
    if (map) wood = map===WOOD ? 1 : 0;
    if (alpine && z[i]>limit && (wood>0.3 || kind===WOOD)) kind = SHRUB;
    else if (!map && wood>=0.5) kind = WOOD;
    if (alpine && z[i]>1480+rough*45 && kind!==LAKE) kind = ROCK;
    const h=above(a,b);
    if (h>=0) {
      kind=growth(h,kind);
      wood=step(0.52,4.5,h);
    }
    if (alpine && kind===GRASS && Math.hypot(gradients.east[i],gradients.north[i])>0.63+0.2*rough) kind=ROCK;
    type[i]=kind;
    canopy[i]=wood;
    let tone=d<=30 ? dryness(a,b) : clamp(0.53+rough*0.68+speckle(a/800,b/770,2)*0.45);
    if (farm && (kind===GRASS || kind>=FIELD)) {
      const sward=packed>>4;
      const basis=fieldTone(a,b,d,kind);
      // Interpolate the finish in linear light. Keep a middle-valued
      // meadow green when it meets the much brighter straw.
      tone=clamp(basis+(sward?0.18:0.235)*(tone-0.5)+0.05*speckle(a/22,b/66))**1.74;
    }
    variation[i]=tone;
  }
  function at(a,b) {
    const m=mapped(a,b)&15, k=nearest(a,b), h=above(a,b);
    if (h>=0) return growth(h,m || type[k]);
    return m && m!==WOOD ? m : type[k];
  }
  return { type,canopy,variation,at,above,water,gradients };
}

const palettes = [
  ['floor','hay'], ['sod','hay'], ['floor','leafLitter'], ['rock','shale'], ['pine','scrub'],
  ['water'], ['clover','ripe'], ['floor','hay'], ['pine','sod'], ['shale','sod'], ['rock','pine'],
];

// Average incident slopes for snow deposition on a west wind. A lee slope
// retains more than an exposed crest. Very steep faces shed the snow.
function slopes({ x,y,z,triangles }) {
  const east = new Float32Array(z.length), north = new Float32Array(z.length), count = new Uint8Array(z.length);
  triangles((a,b,c)=>{
    const dx=x[b]-x[a], dy=y[b]-y[a], du=x[c]-x[a], dv=y[c]-y[a], det=dx*dv-du*dy;
    const e=((z[b]-z[a])*dv-(z[c]-z[a])*dy)/det, n=((z[c]-z[a])*dx-(z[b]-z[a])*du)/det;
    for (const i of [a,b,c]) {
      east[i]+=e; north[i]+=n; count[i]++;
    }
  });
  for (let i=0;i<z.length;i++) {
    east[i]/=count[i]; north[i]/=count[i];
  }
  return {east,north};
}

export function deposits({key,mesh:{x,y,z},gradients:{east,north}}) {
  const snow=new Float32Array(z.length);
  const line = key==='gladyszow' ? 510 : key==='carynska' ? 805 : 920;
  for (let i=0;i<z.length;i++) {
    const a=east[i], b=north[i];
    const drift = 0.18*patch(x[i]/43,y[i]/37)+0.13*speckle(x[i]/9,y[i]/5);
    snow[i]=clamp(0.09+0.9*step(line-195,line+245,z[i])-0.62*clamp(a+0.22*b,-0.5,0.8)+drift)
      *step(1.34,0.46,Math.hypot(a,b));
  }
  return snow;
}

// A soft snow surface over the grass immediately around the ridge observer.
// Smooth the measured metre grid with a cubic B-spline, then fill hollows
// and sculpt shallow streaks along the same west wind as the snow mask.
// Leave the ground intact. The margin disappears beneath it at every edge.
function drifts(mesh,snow) {
  const basis=t=>[(1-t)**3/6,(4-6*t*t+3*t**3)/6,(1+3*t+3*t*t-3*t**3)/6,t**3/6];
  const radius=18, side=249, vertices=[], indices=[], next=random(682);
  // Concentrate the irregular net around the eye. Offsetting a vertex
  // by at most 18% of one cell preserves each triangle's winding.
  function coordinate(i) {
    const t=2*(i+0.36*(next()-0.5))/(side-1)-1;
    return radius*t*(0.62+0.38*t*t);
  }
  for (let j=0;j<side;++j) for (let i=0;i<side;++i) {
    const p=coordinate(i), q=coordinate(j);
    const x=0.8*p-0.6*q, y=0.6*p+0.8*q;
    const a=Math.floor(x), b=Math.floor(y), u=basis(x-a), v=basis(y-b);
    let level=0, cover=0;
    for (let s=0;s<4;++s) for (let t=0;t<4;++t) {
      const k=mesh.nearest(a+t-1,b+s-1), w=u[t]*v[s];
      level+=mesh.z[k]*w;
      cover+=snow[k]*w;
    }
    const along=x+0.22*y, across=y-0.22*x;
    const ridge=patch(along/4,across/1.35,2);
    const ripple=speckle(along/1.8,across/0.37+ridge*0.7,2);
    const thickness=cover*(0.165+0.11*ridge+0.018*ripple);
    const edge=step(radius-5,radius,Math.max(Math.abs(p),Math.abs(q)));
    const k=vertices.length;
    vertices.push([x,y,level+thickness-0.6*edge]);
    if (i && j) indices.push(k-side-1,k-side,k-1,k-side,k,k-1);
  }
  return { id:'drifts', meshes:[{id:'crust',material:'snow',vertices,indices}], instances:[] };
}

export function groundTiles(land, snow) {
  const { key, mesh, type, canopy, variation } = land;
  const { x, y, z, spacing } = mesh;
  const farm=key==='gladyszow', alpine=key==='karpacz';
  const groupOf=type.map(k=>k>=FIELD || (farm && k===GRASS)?FIELD:k);
  const localPalettes=palettes.slice();
  if (farm) localPalettes[7]=['floor','ripe'];
  if (alpine) localPalettes[LAKE]=['stone','shale'];
  const tiles = new Map();
  function point(group,i) {
    const { lookup, mesh:m, kind } = group;
    const old = lookup.get(i);
    if (old!==undefined) return old;
    const id = m.vertices.length;
    lookup.set(i,id);
    m.vertices.push([x[i],y[i],z[i]]);
    if (m.blend) {
      let u = variation[i];
      if (kind===0) u = clamp(0.34+0.46*u-canopy[i]*0.51);
      if (kind===WOOD) u = clamp((u-0.18)*0.87);
      if (kind===7 || kind===8) {
        const growing=type[i]===WOOD || type[i]===SHRUB;
        u = growing ? 0.06+0.17*u : farm ? 0.25+u*0.75 : 0.42+u*0.58;
      }
      if (kind===9 || kind===10) u=type[i]===ROCK?0.18:0.87;
      if (alpine && kind===GRASS) u=0.16+u*0.52;
      if (snow) u = snow[i]*(kind===WOOD ? 0.36 : kind===SHRUB ? 0.82 : 1);
      m.blend.weights.push(u);
    }
    return id;
  }
  mesh.triangles((a,b,c)=>{
    const d = Math.max(spacing[a],spacing[b],spacing[c]);
    const j = d*4+Number(x[a]+x[b]+x[c]>0)+2*Number(y[a]+y[b]+y[c]>0);
    let tile = tiles.get(j);
    if (!tile) tiles.set(j,tile={ id:'ground/'+j, meshes:[], instances:[], groups:[] });
    const u=groupOf[a], v=groupOf[b], w=groupOf[c];
    let kind=u===v || u===w ? u : v;
    if (u!==v || u!==w) {
      const both=k=>u===k || v===k || w===k;
      if (both(LAKE)) kind=u!==LAKE ? u : v!==LAKE ? v : w;
      else if (both(ROCK)) kind=both(GRASS)?9:10;
      else if (both(GRASS)||both(FIELD)) kind=alpine?8:7;
    }
    if (d>=60 && (kind===GRASS || kind===WOOD)) kind=0;
    let group=tile.groups[kind];
    if (!group) {
      let [material,second] = localPalettes[kind];
      if (snow && second) second='snow';
      const m = { id:tile.id+'/'+kind, material, vertices:[], indices:[] };
      if (second) m.blend = { material:second, weights:[] };
      tile.meshes.push(m);
      tile.groups[kind]=group={ mesh:m, lookup:new Map(), kind };
    }
    group.mesh.indices.push(point(group,a),point(group,b),point(group,c));
  });
  const result=[...tiles.values()].map(({groups,...data})=>data);
  if (snow && key==='carynska') result.push(drifts(mesh,snow));
  if (land.water.length) result.push({id:'lake',meshes:land.water,instances:[]});
  return result;
}

export function weatherField(ground) {
  const spanM=5120, heights=new Float32Array(512*512);
  for (let j=0;j<512;j++) for (let i=0;i<512;i++)
    heights[i+j*512]=ground.height((i-255.5)*10,(j-255.5)*10);
  return { centerEN:[0,0], spanM, heights };
}

export const coverType = { GRASS, WOOD, ROCK, SHRUB, LAKE, FIELD };
