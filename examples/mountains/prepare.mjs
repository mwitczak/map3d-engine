// Run with Node 22+ and a directory outside the site for source rasters.
// See README for the download policy, registration and data licences.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { setTimeout as pause } from 'node:timers/promises';
import { sites } from './sites.js';
import { tangent, national } from './geodesy.js';
import { cog, grid, acrossSheets, joinSurface } from './rasters.mjs';
import { samples, pointCount, terrain } from './terrain.js';
import { surveyPatch } from './survey.mjs';

const args = process.argv.slice(2);
const option = key => args.find(v => v.startsWith('--'+key+'='))?.split('=').slice(1).join('=');
const cache = option('cache') || join(homedir(),'.cache','map3d','mountains');
const fetchMissing = args.includes('--fetch');
const dir = new URL('data/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sources = JSON.parse(read(new URL('inputs.json', import.meta.url)));
const catalogue = new URL('index.json',dir);
const index = existsSync(catalogue) ? JSON.parse(read(catalogue)) : {};
const ua = { 'user-agent': 'Geographic Data Reader/1.0' };

async function source(name, metadata = sources[name]) {
  const { url, sha256, bytes } = metadata, path = join(cache,name);
  if (!existsSync(path)) {
    if (!fetchMissing) throw Error('Missing input '+name+' (use --fetch for anonymous download)');
    console.log('Downloading',name);
    await pause(1500);
    const response = await fetch(url,{headers:ua,redirect:'error',signal:AbortSignal.timeout(360000)});
    if (!response.ok) throw Error(name+' HTTP '+response.status);
    const content = Buffer.from(await response.arrayBuffer());
    if (sha256 && (content.length !== bytes || sha(content) !== sha256)) throw Error('Source changed: '+name);
    write(path,content,{flag:'wx'});
  }
  const content = read(path);
  if (sha256 && (content.length !== bytes || sha(content) !== sha256)) throw Error('Corrupt input '+name);
  return content;
}

function save(name,bytes,expected) {
  const rawSha256=sha(bytes);
  if (rawSha256!==expected) throw Error('Prepared layer changed: '+name);
  const compressed = gzipSync(bytes,{level:9});
  write(new URL(name,dir),compressed);
  return { file:name, bytes:compressed.length, sha256:sha(compressed), rawSha256 };
}

// Only the survey recipe and the expected digest are shipped. Rebuild
// the intermediate grid in memory from the original public sheets.
async function survey(frame) {
  const sheets=[];
  for (const input of sources.survey.sheets) {
    const name=new URL(input.url).pathname.split('/').pop();
    sheets.push(grid(await source(name,input)));
  }
  const patch=surveyPatch(frame,sheets);
  if (sha(patch)!==sources.survey.sha256) throw Error('Survey changed');
  console.log('Survey',sheets.length,'sheets',sources.survey.sha256);
  return patch;
}

const inputs = {
  carynska: {
    summits:[8181300107,5242393109,513454991],
    sheets:[1393151,1393162,1393149,1393160,1393157,1393168,1393161,1393163,1393164,1393166], surface:[1392945,1392956,1392943,1392954],
    tiles:['N49E022','N48E022','N49E023','N48E023'], cover:['N48E021'] },
  karpacz: {
    summits:[292521318,366823344,1850303773],
    sheets:[1102681,1104487], surface:[1102538,1104400],
    tiles:['N50E015','N50E016','N51E015','N51E016'], cover:['N48E015','N51E015'] },
  gladyszow: {
    summits:[7237427601,3296629806,7231303179],
    sheets:[1411843,1411841,1411830,1411832,1218893,1218867,1218869,1218872,1218866,1218874],
    surface:[1411712,1411710,1411699,1411701],
    tiles:['N49E021','N49E020'], cover:['N48E021','N48E018'] },
};

async function sheet(id) {
  const name=Object.keys(sources).find(n=>n.includes('_'+id+'_'));
  if (!name) throw Error('Missing sheet metadata '+id);
  return grid(await source(name));
}

// Matched 1 m laser surveys, same footprint, date and height datum. A 4 m
// cell keeps the second-highest of five surface heights above bare earth.
// This removes isolated high returns. Roofs are excluded when planting.
async function objects(site,frame,bare) {
  const tops = [];
  for (const id of inputs[site].surface) tops.push(await sheet(id));
  const size=1024, cells=Buffer.alloc(size*size,255);
  const offsets=[[0,0],[1,1],[-1,-1],[-1,1],[1,-1]];
  let valid=0, low=0, high=0;
  for (let j=0;j<size;++j) for (let i=0;i<size;++i) {
    const [e,n]=national(...frame.geographic(i*4-2046,j*4-2046));
    let k=0;
    while (k<tops.length && !Number.isFinite(tops[k](e,n))) ++k;
    if (k===tops.length) continue;
    let first=-Infinity, second=-Infinity;
    for (const [a,b] of offsets) {
      const h=tops[k](e+a,n+b)-bare[k](e+a,n+b);
      if (h>first) { second=first; first=h; }
      else if (h>second) second=h;
    }
    if (!Number.isFinite(second)) continue;
    valid++;
    if (second>=4) high++;
    else if (second>0.5) low++;
    cells[i+j*size]=second<0.44 ? 0 : Math.min(254,Math.round(second*4));
  }
  if (valid<240000 || high<5000) throw Error('Check surface registration for '+site);
  console.log(site,'4 m object grid',{valid,low,high});
  return save(site+'.objects.gz',cells,sources.preparedSha256[site].objects);
}

async function relief(site,frame) {
  const { sheets,tiles,cover: maps } = inputs[site];
  const surveyGrid = site === 'karpacz' ? await survey(frame) : null;
  const nmt = [], dem = new Map();
  for (const id of sheets) nmt.push(await sheet(id));
  const objectsLayer=await objects(site,frame,nmt);
  for (const id of tiles) dem.set(id,cog(await source(id+'.tif')));
  const classes = [];
  for (const id of maps) classes.push(cog(await source('ESA_WorldCover_10m_2021_v200_'+id+'_Map.tif')));
  function land(lat,lon) {
    for (const classify of classes) {
      const cls = classify(lat,lon);
      if (Number.isFinite(cls)) return cls;
    }
    throw Error('Missing land cover at '+[lat,lon]);
  }
  const detail=sites[site].detail, count=pointCount(detail);
  const heights = Buffer.alloc(count*2), cover = Buffer.alloc(count);
  const uses = { sheets:0, survey:0, global:0 };
  const bare=new Uint8Array(count), values=new Float64Array(count);
  function globe(lat,lon) {
    const name='N'+Math.floor(lat)+'E0'+Math.floor(lon);
    return dem.get(name)?.(lat,lon);
  }
  samples((x,y,d,k) => {
    const [lat,lon] = frame.geographic(x,y);
    const r = Math.max(Math.abs(x),Math.abs(y));
    let z = NaN;
    if (r <= 8300) {
      const [e,n] = national(lat,lon);
      for (const lookup of nmt) {
        z = lookup(e,n);
        if (Number.isFinite(z)) break;
      }
      if (!Number.isFinite(z) && (d<=5 || d===detail?.step)) z=acrossSheets(nmt,e,n);
    }
    bare[k]=1;
    if (Number.isFinite(z)) uses.sheets++;
    else if (surveyGrid?.readUInt16LE(k*2)) {
      z = surveyGrid.readUInt16LE(k*2)/25;
      uses.survey++;
    } else {
      if (d<=5 || d===detail?.step) throw Error('Missing surveyed ground at '+[x,y]);
      z = globe(lat,lon);
      bare[k]=0;
      uses.global++;
    }
    if (!(z>0 && z<2600)) throw Error('Missing elevation at '+[lat,lon]);
    values[k]=z;
    // Keep an independent land classification so no map feature has to be
    // folded into either height dataset. At long range average tree cover.
    const cls = land(lat,lon);
    const u = d*0.36/111200, v = u/Math.cos(lat*Math.PI/180);
    let wood = cls === 10 ? 1 : 0;
    if (d>=10) wood = (wood + (land(lat+u,lon)===10) + (land(lat-u,lon)===10)
      + (land(lat,lon+v)===10) + (land(lat,lon-v)===10))/5;
    const type = cls === 40 ? 2 : cls === 60 ? 3 : cls === 80 ? 4 : cls === 20 ? 5 : 1;
    cover[k] = type*16+Math.round(15*wood);
  },detail);
  const mesh=terrain(sites[site].origin,heights,cover,detail);
  const overlap=joinSurface(mesh,values,bare,(x,y)=>globe(...frame.geographic(x,y)));
  let last=0;
  for (let i=0;i<count;++i) {
    const q=Math.round(25*values[i]);
    if (!(q>0 && q<=65535)) throw Error('Height outside storage range');
    heights.writeUInt16LE((q-last)&65535,2*i);
    last=q;
  }
  console.log(site,uses,overlap);
  const hashes=sources.preparedSha256[site];
  return { ground:save(site+'.height.gz',heights,hashes.ground), land:save(site+'.cover.gz',cover,hashes.land),
    objects:objectsLayer, uses, overlap };
}

// Read names, coordinates and heights from a dated public snapshot.
// Border nodes can have multiple names separated by a slash.
async function summits() {
  const name='peaks.json';
  const ids=new Set(Object.values(inputs).flatMap(input=>input.summits));
  const { elements }=JSON.parse(await source(name));
  const records=elements.filter(p=>ids.has(p.id))
    .map(p=>[p.id,p.tags.name.split(' / ')[0],p.lat,p.lon,Number(p.tags.ele)])
    .sort((a,b)=>a[0]-b[0]);
  if (sha(JSON.stringify(records))!==sources[name].preparedSha256)
    throw Error('Summits differ from the map snapshot');
  return new Map(records.map(row=>[row[0],row]));
}

// Retain only the geometry, feature id and class. Discard addresses, names
// and other unrelated attributes. Buildings use the closed outline.
async function vectors(site,frame) {
  const name = site+'.json';
  const { elements } = JSON.parse(await source(name));
  const result = [];
  for (const { id, tags:t, geometry, nodes } of elements) {
    if (!geometry || geometry.length < 2) continue;
    const closed = nodes[0] === nodes.at(-1);
    let type = t.natural || t.landuse;
    if (t.building && closed && t.building !== 'collapsed')
      type = t.building === 'church' ? 'church' : 'building';
    else if (t.waterway) type = 'stream';
    else if (t.highway) {
      type = ['path','footway','steps'].includes(t.highway) ? 'path'
        : ['service','track'].includes(t.highway) ? 'track' : 'road';
    } else if (!type || !closed) continue;
    const p = geometry.map(v => frame.toPlane(v.lat,v.lon).map(x=>Math.round(x*10)));
    const range = type==='building' || type==='church' ? 3900 : 5100;
    if (!p.some(([x,y])=>Math.max(Math.abs(x),Math.abs(y))<10*range)) continue;
    const line = [];
    let a=0, b=0;
    for (const [x,y] of p) {
      if (line.length && x===a && y===b) continue;
      line.push(x-a,y-b);
      a=x; b=y;
    }
    if (line.length>=4) result.push([type,id,line]);
  }
  result.sort((a,b)=>a[1]-b[1]);
  const bytes = Buffer.from(JSON.stringify(result));
  return save(site+'.osm.gz',bytes,sources[name].preparedSha256);
}

mkdirSync(resolve(cache),{recursive:true});
mkdirSync(dir,{recursive:true});
const selected=option('site');
if (selected && !Object.hasOwn(sites,selected)) throw Error('Unknown site '+selected);
const peaks=await summits();
for (const name of selected ? [selected] : Object.keys(sites)) {
  const frame = tangent(...sites[name].origin);
  const map = await vectors(name,frame);
  const layers = await relief(name,frame);
  index[name] = { ...layers, map, peaks:inputs[name].summits.map(id=>peaks.get(id)) };
  write(catalogue,JSON.stringify(index,null,2)+'\n');
  console.log(name, 'prepared',layers.ground.bytes+layers.land.bytes+layers.objects.bytes+map.bytes,'bytes');
}
