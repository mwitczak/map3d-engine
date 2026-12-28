// The DSM uses GeoTIFF PixelIsPoint registration.
import { inflateSync } from 'node:zlib';

function bilinear(x, y, get) {
  const i = Math.floor(x), j = Math.floor(y), u = x-i, v = y-j;
  return (1-v)*((1-u)*get(i,j)+u*get(i+1,j)) + v*((1-u)*get(i,j+1)+u*get(i+1,j+1));
}

export function cog(bytes) {
  if (bytes.readUInt32LE(0) !== 0x002a4949) throw Error('Expected little-endian TIFF');
  const ifd = bytes.readUInt32LE(4), tags = new Map();
  for (let k = 0; k < bytes.readUInt16LE(ifd); ++k) {
    const p = ifd + 2 + 12*k, tag = bytes.readUInt16LE(p), type = bytes.readUInt16LE(p+2);
    const n = bytes.readUInt32LE(p+4), size = ({ 3: 2, 4: 4, 12: 8 })[type];
    if (!size) continue;
    const at = n*size <= 4 ? p+8 : bytes.readUInt32LE(p+8);
    if (at+n*size > bytes.length) throw Error('Invalid TIFF index');
    tags.set(tag, Array.from({ length: n }, (_, j) =>
      size === 8 ? bytes.readDoubleLE(at+j*size) : bytes.readUIntLE(at+j*size,size)));
  }
  const first = tag => tags.get(tag)?.[0];
  const w = first(256), h = first(257), tile = first(322), float = first(258) === 32;
  if (first(259) !== 8 || first(277) !== 1 || tile !== 1024 || first(323) !== tile ||
      !(float ? first(339) === 3 && first(317) === 3 : first(258) === 8 && first(317) === 1))
    throw Error('Unexpected compression or sample format');
  const [, , , west, north] = tags.get(33922), [dx, dy] = tags.get(33550);
  const blocks = new Map();
  function decode(id) {
    const start = tags.get(324)[id], length = tags.get(325)[id];
    const expected = tile*tile*(float ? 4 : 1);
    const raw = inflateSync(bytes.subarray(start, start + length), { maxOutputLength: expected });
    if (raw.length !== expected) throw Error('Truncated tile');
    if (!float) return raw;
    // TIFF predictor 3 differences bytes across the shuffled scanline, most significant byte plane first.
    const values = new Float32Array(tile*tile), view = new DataView(values.buffer);
    for (let row = 0; row < tile; ++row) {
      const o = 4*tile*row;
      for (let i = o+1; i < o+4*tile; ++i) raw[i] += raw[i-1];
      for (let i = o; i < o+tile; ++i)
        view.setUint32(o+4*(i-o), raw[i]<<24 | raw[i+tile]<<16 | raw[i+2*tile]<<8 | raw[i+3*tile], true);
    }
    return values;
  }
  function pixel(x,y) {
    x = Math.min(w-1,Math.max(0,x));
    y = Math.min(h-1,Math.max(0,y));
    const id = Math.floor(y/tile)*Math.ceil(w/tile) + Math.floor(x/tile);
    if (!blocks.has(id)) blocks.set(id, decode(id));
    return blocks.get(id)[y%tile*tile + x%tile];
  }
  return (lat, lon) => {
    const x = (lon-west)/dx, y = (north-lat)/dy;
    if (x < -1e-6 || y < -1e-6 || x > w+1e-6 || y > h+1e-6) return NaN;
    return float ? bilinear(x,y,pixel) : pixel(Math.floor(x),Math.floor(y));
  };
}

// Arc/Info rows run north to south. A corner origin is half a cell from the first sample centre.
export function grid(bytes) {
  const header = {}, lines = bytes.toString('ascii', 0, 512).split('\n');
  let offset = 0;
  for (const line of lines.slice(0,6)) {
    const [key, value] = line.trim().toLowerCase().split(/\s+/);
    header[key] = Number(value);
    offset += line.length + 1;
  }
  const { ncols: w, nrows: h, cellsize: d, nodata_value: missing } = header;
  const x = header.xllcenter ?? header.xllcorner + d/2;
  const y = header.yllcenter ?? header.yllcorner + d/2;
  if (!(w*h > 0 && w*h <= bytes.length && d > 0 && Number.isFinite(x+y+missing)))
    throw Error('Bad elevation header');
  const heights = new Float32Array(w*h);
  let count = 0;
  for (const line of bytes.toString('ascii',offset).split('\n')) {
    if (!line.trim()) continue;
    for (const str of line.trim().split(/\s+/)) {
      const z = Number(str);
      heights[count++] = z === missing ? NaN : z;
    }
  }
  if (count !== w*h) throw Error('Incomplete elevation grid');
  const get = (i,j) => heights[(h-1-j)*w+i];
  const at = (east,north) => {
    const u = (east-x)/d, v = (north-y)/d;
    return u < 0 || v < 0 || u >= w-1 || v >= h-1 ? NaN : bilinear(u,v,get);
  };
  at.sample = (east,north) => {
    const i=(east-x)/d, j=(north-y)/d;
    return Number.isInteger(i) && Number.isInteger(j) && i>=0 && j>=0 && i<w && j<h
      ? get(i,j) : NaN;
  };
  at.lattice = { x,y,d };
  return at;
}

export function acrossSheets(sheets,east,north) {
  const { x,y,d }=sheets[0].lattice;
  return bilinear((east-x)/d,(north-y)/d,(i,j)=>{
    for (const sheet of sheets) {
      if (sheet.lattice.d!==d) continue;
      const z=sheet.sample(x+i*d,y+j*d);
      if (Number.isFinite(z)) return z;
    }
    return NaN;
  });
}

// GLO-30 includes tree tops where the local elevation grid measures bare earth.
export function joinSurface(mesh,heights,bare,globalAt) {
  const { x,y,triangles }=mesh, radius=210;
  const boundary=new Set(), buckets=new Map();
  triangles((a,b,c)=>{
    if (bare[a]===bare[b] && bare[b]===bare[c]) return;
    if (bare[a]) boundary.add(a);
    if (bare[b]) boundary.add(b);
    if (bare[c]) boundary.add(c);
  });
  const bucket=i=>Math.floor(x[i]/radius)+1000*Math.floor(y[i]/radius);
  for (const i of boundary) {
    const key=bucket(i);
    if (!buckets.has(key)) buckets.set(key,[]);
    const dz=heights[i]-globalAt(x[i],y[i]);
    if (!Number.isFinite(dz)) throw Error('Missing surface overlap');
    buckets.get(key).push([x[i],y[i],dz]);
  }
  let corrected=0, maximum=0;
  for (let i=0;i<heights.length;i++) {
    if (bare[i]) continue;
    const k=bucket(i);
    let sum=0, weight=0, nearest=radius*radius;
    for (let b=-1000;b<=1000;b+=1000) for (let a=-1;a<=1;a++) {
      const points=buckets.get(k+a+b);
      if (!points) continue;
      for (const [e,n,dz] of points) {
        const d2=(x[i]-e)**2+(y[i]-n)**2;
        if (d2>=radius*radius) continue;
        nearest=Math.min(nearest,d2);
        const w=((1-d2/(radius*radius))/(d2+225))**2;
        sum+=w*dz;
        weight+=w;
      }
    }
    if (!weight) continue;
    const t=Math.sqrt(nearest)/radius;
    const correction=(1-t)**2*(1+2*t)*sum/weight;
    heights[i]+=correction;
    maximum=Math.max(maximum,Math.abs(correction));
    corrected++;
  }
  return { boundary:boundary.size, corrected, maximum };
}
