import { Shapes, cut, frame, house, inside, random, toSegment } from '@map3d/kit';
import { rad } from './geodesy.js';
import { meadowTone } from './land.js';

// Fit a rectangle to the local axes of the mapped footprint. Use the best
// edge, not the first edge, since it is often a porch or a bay window.
function footprint(points) {
  let best=Infinity, rect;
  for (let i=1;i<points.length;i++) {
    const [x,y]=points[i], [u,v]=points[i-1];
    const yaw=Math.atan2(y-v,x-u), c=Math.cos(yaw), s=Math.sin(yaw);
    let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
    for (const [a,h] of points) {
      const X=c*a+s*h, Y=c*h-s*a;
      l=Math.min(l,X); r=Math.max(r,X);
      b=Math.min(b,Y); t=Math.max(t,Y);
    }
    const w=r-l, d=t-b;
    if (w*d>=best) continue;
    const at=frame([0,0,0],yaw)((l+r)/2,(b+t)/2,0);
    best=w*d;
    rect={ x:at[0], y:at[1], w:Math.max(w,d), d:Math.min(w,d), yaw:yaw+(w<d?Math.PI/2:0) };
  }
  return rect;
}

// Surfaces of revolution for belfries and the observatory on Śnieżka.
function turn(out,place,x,y,sides,levels) {
  for (let j=1;j<levels.length;j++) {
    const [bottom,base]=levels[j-1], [top,r,material]=levels[j];
    const p=(i,w,z)=>place(x+w*Math.cos(i*2*Math.PI/sides),y+w*Math.sin(i*2*Math.PI/sides),z);
    for (let i=0;i<sides;i++)
      out.polygon(material,[p(i,base,bottom),p(i+1,base,bottom),p(i+1,r,top),p(i,r,top)]);
  }
}

function building(out,{type,id,points},height) {
  const { x,y,w,d,yaw }=footprint(points);
  if (d<1.6 || w>120 || Math.hypot(x,y)>3800) return;
  const ground=points.map(([a,b])=>height(a,b));
  const z=height(x,y), low=Math.min(...ground,z)-0.55;
  const place=frame([x,y,z],yaw);
  if (id===367760210) {
    for (const [a,b,t,r] of [[-11,0,8,11],[4,2,14,9],[9,-4,23,7]])
      turn(out,place,a,b,16,[[low-z,4],[t-4,4,'stone'],[t-2.8,r,'zinc'],[t-1.6,r,'glass'],[t,r*0.68,'zinc'],[t+0.9,0,'slate']]);
    return [x,y,18];
  }
  const church=type==='church' || id===332586308;
  const lodge=id===128601809 || id===128601808 || id===19921121;
  const rng=random(id), shed=w*d<49;
  const roof=church||lodge?'slate':['red','slate','zinc','red','copper'][Math.floor(rng()*5)];
  const wall=church?'timber':lodge?'render':['render','timber','ochre','render'][Math.floor(rng()*4)];
  const tall=church?6.7:lodge?6.4:shed?2.45:rng()<0.34?5.25:3.26;
  const pitch=church?1.18:lodge?0.76:0.54+0.44*rng();
  const depth=Math.min(d,lodge?17:14);
  out.box('stone',place,[0,0,(low-z+0.34)/2],[w,depth,z-low+0.34]);
  house(out,place,{ w,d:depth,tall,pitch,wall,roof,trim:'trim',
    window:shed||Math.hypot(x,y)>1900?null:'glass',chimney:shed||church?null:'brick' });
  if (church) {
    for (const [a,h,r] of [[0.35*w,14,2.1],[-0.22*w,10,1.66]]) {
      turn(out,place,a,0,8,[[4,r],[h,r,'timber'],[h+1,r*1.17,'slate'],[h+3,r*0.36,'slate'],
        [h+4,r*0.58,'copper'],[h+5.2,r*0.55,'copper'],[h+7,0,'copper']]);
      out.box('timber',place,[a,0,h+7],[0.12,0.12,2.5]);
      out.box('timber',place,[a,0,h+7.5],[1.13,0.12,0.12]);
    }
  }
  return [x,y,0.54*Math.hypot(w,d)];
}

const widths={ path:1.04,track:2.9,road:5.8,stream:1.55 };
const materials={path:'path',track:'gravel',road:'road',stream:'brook'};

// Clip the actual ground triangles to four half-planes of a strip. This
// follows steep and concave slopes, even where a way crosses grid levels.
function drape(out,mesh,a,b,type,width) {
  const dx=b[0]-a[0], dy=b[1]-a[1], len=Math.hypot(dx,dy);
  const c=dx/len, s=dy/len, half=width/2;
  const along=p=>c*(p[0]-a[0])+s*(p[1]-a[1]), across=p=>c*(p[1]-a[1])-s*(p[0]-a[0]);
  const {x,y,z}=mesh;
  const pad=type==='stream'?0.008:type==='road'?0.035:0.021;
  function point(i) {
    const r=Math.hypot(x[i],y[i]);
    return [x[i],y[i],z[i]+pad+0.000034*r+0.000000012*r*r];
  }
  mesh.cellsIn(Math.min(a[0],b[0])-width,Math.min(a[1],b[1])-width,
    Math.max(a[0],b[0])+width,Math.max(a[1],b[1])+width,(i,j,k)=>{
      let poly=[point(i),point(j),point(k)];
      for (const field of [p=>along(p)+half*0.27,p=>len+half*0.27-along(p),p=>half+across(p),p=>half-across(p)]) {
        poly=cut(poly,field)[0];
        if (poly.length<3) return;
      }
      out.polygon(materials[type],poly);
    });
}

// A few windrows of round bales in the driest mapped hay meadows.
// Leave headlands at the polygon boundary, roads and planted margins.
function hay(out,land,cleared) {
  let count=0;
  for (const {type,id,points} of land.features) {
    if (type!=='meadow' || meadowTone(id)<9) continue;
    if (!points.some(([x,y])=>Math.hypot(x,y)<900)) continue;
    const {x,y,w,d,yaw}=footprint(points), next=random(id);
    const position=frame([x,y,0],yaw);
    for (let j=15-d/2;j<d/2;j+=23) {
      for (let i=23-w/2;i<w/2;i+=31+next()*24) {
        const [u,v]=position(i+next()*14,j+next()*3,0);
        if (!inside(points,u,v) || land.above(u,v)!==0 || cleared(u,v,4)) continue;
        const place=frame([u,v,land.mesh.height(u,v)],yaw+0.3*next());
        const rim=a=>Array.from({length:8},(_,k)=>
          place(a,0.72*Math.cos(k*Math.PI/4),0.63+0.72*Math.sin(k*Math.PI/4)));
        const a=rim(-0.74), b=rim(0.74);
        for (let k=0;k<8;k++)
          out.polygon('bale',[a[k],a[(k+1)%8],b[(k+1)%8],b[k]]);
        out.polygon('straw',a.reverse());
        out.polygon('straw',b);
        count++;
      }
    }
  }
  return count;
}

export function settlement(land,season) {
  const {mesh,features,site,key}=land;
  const out=new Shapes(), avoidance=new Map(), avenues=[];
  const east=Math.sin(site.azimuth*rad), north=Math.cos(site.azimuth*rad);
  const cell=(x,y)=>Math.floor(x/20)+1000*Math.floor(y/20);
  let buildings=0, metres=0;
  function keepClear(a,b,r) {
    const x0=Math.min(a[0],b[0])-r-3, x1=Math.max(a[0],b[0])+r+3;
    const y0=Math.min(a[1],b[1])-r-3, y1=Math.max(a[1],b[1])+r+3;
    for (let y=y0;y<y1+20;y+=20) for (let x=x0;x<x1+20;x+=20) {
      const k=cell(x,y);
      if (!avoidance.has(k)) avoidance.set(k,[]);
      avoidance.get(k).push([a,b,r]);
    }
  }
  function cleared(x,y,extra) {
    return avoidance.get(cell(x,y))?.some(([a,b,r])=>toSegment(x,y,a,b)<r+extra) ?? false;
  }
  for (const feature of features) {
    const {type,points}=feature;
    if (type==='building'||type==='church') {
      const h=building(out,feature,mesh.height);
      if (h) {
        keepClear(h,h,h[2]);
        buildings++;
      }
      continue;
    }
    if (!widths[type]) continue;
    for (let i=1;i<points.length;i++) {
      const a=points[i-1], b=points[i], r=Math.hypot(...a);
      const distance=type==='stream'?1420:type==='path'?1870:3030;
      if (r>distance || a[0]*east+a[1]*north< -90) continue;
      const dx=b[0]-a[0], dy=b[1]-a[1], d=Math.hypot(dx,dy);
      const n=Math.ceil(d/Math.min(24,3+0.06*r));
      const width=widths[type];
      let p=a;
      for (let j=1;j<=n;j++) {
        const q=[a[0]+dx*j/n,a[1]+dy*j/n];
        drape(out,mesh,p,q,type,width);
        keepClear(p,q,width/2);
        metres+=d/n;
        p=q;
      }
      if (key==='gladyszow' && type==='stream') avenues.push([a,b]);
    }
  }
  const bales=key==='gladyszow' && season==='summer' ? hay(out,land,cleared) : 0;
  return { bales, tiles:out.groups.size?[{ id:'works',meshes:out.meshes('works'),instances:[] }]:[],
    cleared, avenues, buildings, metres:Math.round(metres) };
}
