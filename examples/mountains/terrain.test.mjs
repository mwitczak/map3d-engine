import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync as read } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import '../../scripts/buildings/examples.mjs';
import { sites } from './sites.js';
import { terrain, rings, phoneRings, samples, pointCount } from './terrain.js';
import { tangent, rad, national } from './geodesy.js';
import { grid, acrossSheets, joinSurface } from './rasters.mjs';
import { mosaic } from './survey.mjs';
import { observer, summits, project } from './sightlines.js';

const dir = new URL('data/',import.meta.url);
const catalogue = new URL('index.json',dir);
const index = existsSync(catalogue) ? JSON.parse(read(catalogue)) : {};
const missing = 'Local data absent. Run node examples/mountains/prepare.mjs --fetch from the repository root.';
const sha = data => createHash('sha256').update(data).digest('hex');
function bytes({ file, bytes, sha256, rawSha256 }) {
  const compressed = read(new URL(file,dir));
  assert.equal(compressed.length,bytes);
  assert.equal(sha(compressed),sha256);
  const raw = gunzipSync(compressed);
  assert.equal(sha(raw),rawSha256);
  return raw;
}
function load(key) {
  const { ground, land } = index[key];
  return terrain(sites[key].origin,bytes(ground),bytes(land),sites[key].detail);
}

test('prepared layers have the declared sizes, source identities and hashes',
  { skip: !existsSync(catalogue) && missing }, ()=>{
  const sources=JSON.parse(read(new URL('../inputs.json',dir)));
  const peaks=[];
  assert.ok(Object.keys(index).length);
  for (const [key,{ground,land,map,objects,uses,overlap,peaks:records}] of Object.entries(index)) {
    const count=pointCount(sites[key].detail);
    for (const [name,entry] of Object.entries({ground,land,objects})) {
      assert.equal(entry.rawSha256,sources.preparedSha256[key][name]);
      assert.equal(bytes(entry).length, name==='objects' ? 1024**2 : count*(name==='ground' ? 2 : 1));
    }
    assert.equal(sha(bytes(map)),sources[key+'.json'].preparedSha256);
    assert.equal(uses.sheets+uses.survey+uses.global,count);
    assert.ok(uses.sheets>0 && uses.global>0 && overlap.corrected>0);
    if (key==='karpacz') assert.ok(uses.survey>0);
    assert.equal(records.length,3);
    peaks.push(...records);
  }
  if (Object.keys(sites).every(key=>index[key])) {
    peaks.sort((a,b)=>a[0]-b[0]);
    assert.equal(sha(JSON.stringify(peaks)),sources['peaks.json'].preparedSha256);
  }
});

test('ASCII rows run southward and NoData is never interpolated into terrain', ()=>{
  const header='ncols 3\r\nnrows 3\r\nxllcorner 100\r\nyllcorner 200\r\ncellsize 5\r\nNODATA_value -9999\r\n';
  const at=grid(Buffer.from(header+'8 9 -9999\r\n4 5 6\r\n0 1 2\r\n'));
  assert.equal(at(102.5,202.5),0);
  assert.equal(at(105,205),2.5);
  assert.ok(Number.isNaN(at(110,210)) && Number.isNaN(at(102,202)));
  // EPSG:2180 uses a 19° E central meridian and 500,000 m false easting.
  assert.equal(national(50,19)[0],500000);
});

test('four measured neighbours can span a rotated boundary between sheets', ()=>{
  const header='ncols 3\nnrows 2\nxllcenter 100\nyllcenter 200\ncellsize 1\nnodata_value -9999\n';
  const west=grid(Buffer.from(header+'4 5 -9999\n0 -9999 -9999\n'));
  const east=grid(Buffer.from(header+'-9999 -9999 6\n-9999 1 2\n'));
  assert.ok(Number.isNaN(west(100.5,200.5)) && Number.isNaN(east(100.5,200.5)));
  assert.equal(acrossSheets([west,east],100.5,200.5),2.5);
  assert.ok(Number.isNaN(acrossSheets([west],100.5,200.5)));
  const source=(d,sample)=>({lattice:{d},sample});
  const height=mosaic([
    source(5,(x,y)=>x===0 && y===0 ? 50 : NaN),
    source(1,(x,y)=>x<5 ? 10+x+y : NaN),
    source(1,(x,y)=>x>=5 && x<8 ? 10+x+y : NaN),
  ]);
  assert.equal(height(2.5,2.5),(50+15+15+20)/4);
  assert.ok(Number.isNaN(height(7.5,2.5)));
});

test('only the surface side of an overlap is tapered', ()=>{
  const mesh={x:[0,0,10,110,210,310],y:[0,10,0,10,0,10],triangles:visit=>visit(0,1,2)};
  const z=[90,95,100,100,100,100], bare=[1,1,0,0,0,0];
  const info=joinSurface(mesh,z,bare,(_x,y)=>100+0.5*y);
  assert.equal(info.boundary,2);
  assert.equal(info.corrected,2);
  assert.deepEqual(z.slice(0,2),[90,95]);
  assert.ok(90<z[2] && z[2]<91 && z[2]<z[3] && z[3]<100);
  assert.deepEqual(z.slice(4),[100,100]);
});

const small=[{step:1,radius:4},{step:2,radius:12},{step:6,radius:48}];
function synthetic(detail) {
  const count=pointCount(detail,small), heights=Buffer.alloc(2*count);
  const origin=[45,15], { drop }=tangent(...origin);
  const expected=new Float32Array(count);
  let previous=0;
  const n=samples((x,y,d,i)=>{
    const value=9000+3*x-5*y+(x*y)%19;
    heights.writeUInt16LE((value-previous)&65535,i*2);
    expected[i]=value/25-drop(x,y);
    previous=value;
  },detail,small);
  assert.equal(n,count);
  const mesh=terrain(origin,heights,new Uint8Array(count),detail,small);
  assert.deepEqual(mesh.z,expected);
  return mesh;
}

test('hay keeps four metres from a road across a cell boundary', async ()=>{
  const { settlement }=await import('./settlement.js');
  const { random }=await import('@map3d/kit');
  const id=2, next=random(id), x=19.9-23-14*next(), y=5-15-3*next();
  const meadow={type:'meadow',id,points:[[x,y],[x+40,y],[x+40,y+20],[x,y+20]]};
  const road={type:'road',points:[[26.4,0],[26.4,10]]};
  const land={key:'gladyszow',site:sites.gladyszow,mesh:synthetic(),above:()=>0,features:[meadow]};
  assert.equal(settlement(land,'summer').bales,1);
  const { bales, cleared }=settlement({...land,features:[meadow,road]},'summer');
  assert.equal(bales,0);
  assert.ok(cleared(19.9,5,4));
  assert.ok(!cleared(19.9,5,3));
  assert.ok(!cleared(19.4,5,4));
});

for (const key of ['karpacz','carynska']) test(key+' layout has two opposite traversals of every internal edge', () => {
  const patch={west:24,east:36,south:-12,north:12,step:3,parent:6};
  checkMesh(synthetic(sites[key].detail && patch),small);
  assert.ok(rings.at(-1).radius>=40000);
  if (index[key]) checkMesh(load(key),rings);
});

test('phone terrain selects source deltas and cover across every ring and the forest inset', async ()=>{
  const {origin,detail}=sites.carynska, {drop}=tangent(...origin);
  const count=pointCount(detail), heights=Buffer.alloc(count*2), cover=new Uint8Array(count);
  const level=(x,y)=>20000+Math.round(x/10)-Math.round(y/20)+(x+y)%31;
  let prior=0;
  samples((x,y,d,i)=>{
    const h=level(x,y);
    heights.writeUInt16LE((h-prior)&65535,i*2);
    cover[i]=h&255;
    prior=h;
  },detail);
  const mesh=terrain(origin,heights,cover,detail,rings,true);
  assert.equal(mesh.z.length,pointCount(undefined,phoneRings));
  assert.ok(mesh.z.length<count/2);
  for (let i=0;i<mesh.z.length;i++) {
    const x=mesh.x[i], y=mesh.y[i], h=level(x,y);
    assert.equal(mesh.z[i],Math.fround(h/25-drop(x,y)));
    assert.equal(mesh.cover[i],h&255);
  }
  checkMesh(mesh,phoneRings);
  const {groundBatches}=await import('./land.js');
  const type=new Uint8Array(mesh.z.length).fill(1), ids=new Set();
  const land={mesh,key:'carynska',type,canopy:type,variation:type,water:[]};
  let groups=0, faces=0;
  for (const tiles of groundBatches(land,null,true)) {
    groups++;
    for (const tile of tiles) {
      assert.ok(!ids.has(tile.id),tile.id);
      ids.add(tile.id);
      for (const m of tile.meshes) faces+=m.indices.length/3;
    }
  }
  const {radius,step}=phoneRings.at(-1);
  assert.equal(groups,4);
  assert.equal(faces,2*mesh.z.length-8*radius/step-2);
});

function checkMesh(mesh,layout) {
  const { x, y, z, spacing, triangles, height, cellsIn, nearest } = mesh;
  const edges = new Map(), visits = new Uint8Array(z.length);
  let faces = 0, area = 0, boundary = 0, transition = 0;
  function edge(i,j) {
    const key = Math.min(i,j)*z.length+Math.max(i,j);
    const previous = edges.get(key) || 0, bit = i<j ? 1 : 2;
    if (previous & bit) assert.fail('Overlapping triangles');
    edges.set(key,previous|bit);
    visits[i]++;
  }
  triangles((a,b,c)=>{
    const double = (x[b]-x[a])*(y[c]-y[a])-(y[b]-y[a])*(x[c]-x[a]);
    if (double<=0) assert.fail('Reversed or empty triangle');
    area += double/2;
    edge(a,b); edge(b,c); edge(c,a);
    ++faces;
    if (spacing[a]!==spacing[b] || spacing[a]!==spacing[c]) {
      const centre = values => (values[a]+values[b]+values[c])/3;
      const u=centre(x), v=centre(y), k=nearest(u,v);
      assert.ok(Math.abs(height(u,v)-centre(z))<1e-6);
      assert.ok(Math.hypot(u-x[k],v-y[k])<Math.max(spacing[a],spacing[b],spacing[c]));
      let found=0;
      cellsIn(u-0.01,v-0.01,u+0.01,v+0.01,(i,j,k)=>{
        if (a===i && b===j && c===k) found++;
      });
      assert.equal(found,1);
      ++transition;
    }
  });
  const { radius, step } = layout.at(-1);
  assert.ok(visits.every(v=>v>0));
  for (const [k,v] of edges) if (v!==3) {
    const a = Math.floor(k/z.length), b = k%z.length;
    assert.ok((x[a]===x[b] && Math.abs(x[a])===radius) ||
      (y[a]===y[b] && Math.abs(y[a])===radius));
    ++boundary;
  }
  assert.equal(boundary,8*radius/step);
  assert.equal(area,(2*radius)**2);
  assert.equal(z.length-edges.size+faces,1);
  assert.ok(transition>0);
  console.log({ vertices:z.length, faces, area, edges:edges.size, boundary, transition });
}

test('orthographic coordinates round-trip at corners and at the observer', ()=>{
  for (const site of Object.values(sites)) {
    const f = tangent(...site.origin);
    for (const x of [-41040,0,41040]) for (const y of [-41040,0,41040]) {
      const [u,v] = f.toPlane(...f.geographic(x,y));
      assert.ok(Math.hypot(x-u,y-v)<1e-6);
      assert.ok(Math.abs(f.drop(x,y)-(x*x+y*y)/(2*6371000))<1.5);
    }
  }
});

function expected([lat,lon], height, [, ,latitude,longitude,h]) {
  const xyz = (p,l,z) => {
    const n = 6378137/Math.sqrt(1-0.00669437999014*Math.sin(p*rad)**2);
    const r = (n+z)*Math.cos(p*rad);
    return [r*Math.cos(l*rad),r*Math.sin(l*rad),(0.99330562000986*n+z)*Math.sin(p*rad)];
  };
  const origin = xyz(lat,lon,height);
  const [x,y,z] = xyz(latitude,longitude,h).map((v,i)=>v-origin[i]);
  const r = x*Math.cos(lon*rad)+y*Math.sin(lon*rad);
  const e = y*Math.cos(lon*rad)-x*Math.sin(lon*rad);
  const n = z*Math.cos(lat*rad)-r*Math.sin(lat*rad);
  const up = z*Math.sin(lat*rad)+r*Math.cos(lat*rad);
  return [(Math.atan2(e,n)/rad+360)%360, Math.atan2(up,Math.hypot(e,n))/rad];
}

for (const key of Object.keys(sites)) test(key+' checks three mapped summits against ECEF',
  { skip: !index[key] && missing }, ()=>{
  const site={ ...sites[key], peaks:index[key].peaks };
  const ground = load(key), eye = observer(site,ground);
  assert.equal(site.peaks.length,3);
  for (const [i,peak] of summits(site,ground).entries()) {
    const [az,el] = expected(site.origin,eye[2],site.peaks[i]);
    const [x,y] = peak.point, d = peak.distance;
    const [u,v] = project(peak.point,eye,site,16/9);
    let highest = -90;
    for (let r=0.5;r<d-120;r+=r<550 ? 1 : 3)
      highest = Math.max(highest,Math.atan2(ground.height(x*r/d,y*r/d)-eye[2],r)/rad);
    console.log(peak.name,[d,peak.height,peak.sampled,az,peak.bearing,el,peak.elevation,highest,u,v].map(a=>a.toFixed(5)).join(' '));
    assert.ok(peak.elevation>highest,peak.name+' behind a nearer ridge');
    assert.ok(u>0 && u<1 && v>0 && v<1);
    assert.ok(Math.abs(peak.bearing-az)<0.001);
    assert.ok(Math.abs(peak.elevation-el)<0.1);
    assert.ok(Math.abs(peak.sampled-peak.height)<10);
  }
});
