import { tangent } from './geodesy.js';

// Nested east/north grids share aligned boundaries.
export const rings = [
  [1, 80], [5, 540], [10, 1470], [30, 4500],
  [60, 10560], [120, 21120], [240, 41040],
].map(([step, radius]) => ({ step, radius }));

// Subsets of the same measured lattice. Each boundary is divisible by the
// next pitch, including the transition across the 15 m forest inset.
export const phoneRings = [
  [1, 40], [5, 180], [10, 540], [30, 1440],
  [60, 4440], [120, 10560], [240, 41040],
].map(([step, radius]) => ({ step, radius }));

const norm = (x, y) => Math.max(Math.abs(x), Math.abs(y));

const inside=(r,x,y)=>x>=r.west && x<=r.east && y>=r.south && y<=r.north;

export function samples(visit,detail,layout=rings) {
  let inner = -1, index = 0;
  for (const { step, radius } of layout) {
    for (let y = -radius; y <= radius; y += step)
      for (let x = -radius; x <= radius; x += step)
        if (norm(x,y)>inner && !(detail && step===detail.parent && inside(detail,x,y))) visit(x,y,step,index++);
    inner = radius;
  }
  if (detail) {
    for (let y=detail.south;y<=detail.north;y+=detail.step)
      for (let x=detail.west;x<=detail.east;x+=detail.step)
        visit(x,y,detail.step,index++);
  }
  return index;
}

export function pointCount(detail,layout=rings) {
  const count = layout.reduce((sum, { radius, step }, i) => sum +
    (2*radius/step+1)**2 - (i ? (2*layout[i-1].radius/step+1)**2 : 0), 0);
  if (!detail) return count;
  const {east,west,north,south,parent,step}=detail;
  const n=d=>((east-west)/d+1)*((north-south)/d+1);
  return count+n(step)-n(parent);
}

function grid(step, west,south,east,north) {
  const size=(east-west)/step+1, ids=new Uint32Array(size*((north-south)/step+1));
  const index=(a,b)=>(a-west)/step+size*((b-south)/step);
  return {step,index,ids,id:(a,b)=>ids[index(a,b)]};
}

export function terrain(origin, heights, sourceCover, sourceDetail, sourceLayout=rings, compact=false) {
  const expected=pointCount(sourceDetail,sourceLayout);
  if (heights.byteLength !== expected*2 || sourceCover.length !== expected)
    throw Error('Wrong grid size');
  const detail=compact ? undefined : sourceDetail, layout=compact ? phoneRings : sourceLayout;
  const count=compact ? pointCount(detail,layout) : expected;
  const cover=compact ? new Uint8Array(count) : sourceCover;
  const data = new DataView(heights.buffer,heights.byteOffset,heights.byteLength);
  const x = new Int32Array(count), y = new Int32Array(count);
  const z = new Float32Array(count), spacing = new Uint8Array(count);
  const { drop } = tangent(...origin);
  const levels = layout.map(({step, radius:r}, i) => ({
    ...grid(step,-r,-r,r,r), radius:r, inner:layout[i-1]?.radius ?? -1,
  }));
  const extra=detail && grid(detail.step,detail.west,detail.south,detail.east,detail.north);
  let level = 0, last = 0, used = 0;
  samples((a,b,step,source) => {
    // Delta decoding must visit even the samples we discard.
    last = (last+data.getInt16(source*2,true)) & 65535;
    let g;
    if (compact) {
      const r=norm(a,b);
      g=levels.find(grid=>r<=grid.radius);
      if (a%g.step || b%g.step) return;
      cover[used]=sourceCover[source];
    } else {
      if (level+1 < levels.length && levels[level].step !== step) ++level;
      g = levels[level].step===step ? levels[level] : extra;
    }
    const i=used++;
    g.ids[g.index(a,b)] = i;
    x[i] = a; y[i] = b; spacing[i] = g.step;
    z[i] = last/25 - drop(a,b);
  },sourceDetail,sourceLayout);
  if (used!==count) throw Error('Missing samples in terrain grid');

  function regular(id,a,b,d,face) {
    const sw=id(a,b), se=id(a+d,b), ne=id(a+d,b+d), nw=id(a,b+d);
    face(sw,se,nw);
    face(se,ne,nw);
  }

  function cell(i, a, b, face) {
    const { inner, step: d, id } = levels[i];
    const u = a+d, v = b+d;
    let fine, shared;
    if (detail && d===detail.parent && u>=detail.west && a<=detail.east &&
        v>=detail.south && b<=detail.north) {
      if (inside(detail,a,b) && inside(detail,u,v)) {
        const s=detail.step;
        for (let y=b;y<v;y+=s) for (let x=a;x<u;x+=s) regular(extra.id,x,y,s,face);
        return;
      }
      fine=extra;
      shared=(p,q)=>inside(detail,p,q);
    } else if (i && norm(a+d/2,b+d/2)<inner+d) {
      fine=levels[i-1];
      shared=(p,q)=>norm(p,q)===inner;
    }
    if (fine) {
      const at = (p,q) => shared(p,q) ? fine.id(p,q) : id(p,q);
      const corners = [at(a,b),at(u,b),at(u,v),at(a,v)];
      for (let j = 0; j < 4; ++j) {
        const first = corners[j], end = corners[(j+1)%4];
        if (spacing[first] === d || spacing[end] === d) continue;
        const across = corners[(j+3)%4], n = d/fine.step;
        const dx = (x[end]-x[first])/n, dy = (y[end]-y[first])/n;
        let prev = first;
        for (let k = 1; k <= n; k++) {
          const next = fine.id(x[first]+k*dx,y[first]+k*dy);
          face(prev,next,across);
          prev = next;
        }
        face(end,corners[(j+2)%4],across);
        return;
      }
      face(corners[0],corners[1],corners[3]);
      face(corners[1],corners[2],corners[3]);
    } else {
      regular(id,a,b,d,face);
    }
  }

  function triangles(visit) {
    for (const [i,{ step, radius, inner }] of levels.entries()) {
      for (let b = -radius; b < radius; b += step)
        for (let a = -radius; a < radius; a += step)
          if (norm(a+step/2,b+step/2) > inner) cell(i,a,b,visit);
    }
  }

  function cellsIn(x0,y0,x1,y1,visit) {
    for (let i=0;i<levels.length;i++) {
      const { step:d, inner, radius }=levels[i];
      if (norm(x0,y0)<=inner && norm(x1,y1)<=inner) break;
      const start = value => Math.max(-radius,Math.floor(value/d)*d);
      for (let b=start(y0);b<Math.min(y1,radius);b+=d)
        for (let a=start(x0);a<Math.min(x1,radius);a+=d)
          if (norm(a+d/2,b+d/2)>inner) cell(i,a,b,visit);
    }
  }

  function height(east,north) {
    const r = norm(east,north);
    const i = levels.findIndex(l => r <= l.radius);
    if (i < 0) return NaN;
    const { step, radius } = levels[i];
    const start = value => Math.min(radius-step,Math.floor(value/step)*step);
    let result = NaN;
    cell(i,start(east),start(north),(a,b,c) => {
      const u = x[b]-x[a], v = y[b]-y[a], p = x[c]-x[a], q = y[c]-y[a];
      const dx = east-x[a], dy = north-y[a], det = u*q-v*p;
      const s = (dx*q-dy*p)/det, t = (dy*u-dx*v)/det;
      if (s >= -1e-8 && t >= -1e-8 && s+t <= 1+1e-8)
        result = z[a] + (z[b]-z[a])*s + (z[c]-z[a])*t;
    });
    return result;
  }
  function nearest(east,north) {
    const r = norm(east,north);
    if (detail && inside(detail,east,north)) {
      const s=detail.step;
      return extra.id(Math.round(east/s)*s,Math.round(north/s)*s);
    }
    const i = levels.findIndex(l=>r<=l.radius);
    if (i<0) return -1;
    const { step, inner, id } = levels[i];
    const a = Math.round(east/step)*step, b = Math.round(north/step)*step;
    if (detail && step===detail.parent && inside(detail,a,b)) return extra.id(a,b);
    return norm(a,b) === inner ? levels[i-1].id(a,b) : id(a,b);
  }
  return { x, y, z, spacing, cover, triangles, height, nearest, cellsIn };
}
