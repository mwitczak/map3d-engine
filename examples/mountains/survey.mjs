// Rebuild the intermediate 30 m bare-earth survey from public NMT sheets.
// Its centimetre rounding precedes interpolation onto the terrain rings.
import { rad } from './geodesy.js';
import { samples, pointCount } from './terrain.js';

// EPSG:2180 on GRS80. The intermediate grid rounds twice, so even a
// sub-millimetre projection error can change which centimetre is chosen.
// Use the sixth-order Krüger series for this step.
const f=1/298.257222101, e=Math.sqrt(f*(2-f)), n=f/(2-f);
const scale=0.9993*6378137/(1+n)*(1+n**2/4+n**4/64+n**6/256);
const alpha=[
  n/2-2*n**2/3+5*n**3/16+41*n**4/180-127*n**5/288+7891*n**6/37800,
  13*n**2/48-3*n**3/5+557*n**4/1440+281*n**5/630-1983433*n**6/1935360,
  61*n**3/240-103*n**4/140+15061*n**5/26880+167603*n**6/181440,
  49561*n**4/161280-179*n**5/168+6601661*n**6/7257600,
  34729*n**5/80640-3418889*n**6/1995840,
  212378941*n**6/319334400,
];

function project(lat,lon) {
  const phi=lat*rad, lambda=(lon-19)*rad;
  const t=Math.sinh(Math.asinh(Math.tan(phi))-e*Math.atanh(e*Math.sin(phi)));
  const xi=Math.atan2(t,Math.cos(lambda));
  const eta=Math.asinh(Math.sin(lambda)/Math.hypot(t,Math.cos(lambda)));
  let x=eta,y=xi;
  for (let j=0;j<alpha.length;j++) {
    const k=2*(j+1);
    x+=alpha[j]*Math.cos(k*xi)*Math.sinh(k*eta);
    y+=alpha[j]*Math.sin(k*xi)*Math.cosh(k*eta);
  }
  return [500000+scale*x,-5300000+scale*y];
}

function first(sheets,x,y) {
  for (const sheet of sheets) {
    const v=sheet.sample(x,y);
    if (Number.isFinite(v)) return v;
  }
  return NaN;
}

// Centre all cells on the national 5 m lattice. Where that survey has
// holes, average the 1 m mosaic over the footprint, across sheet edges.
export function mosaic(sheets) {
  const coarse=sheets.filter(s=>s.lattice.d===5);
  const fine=sheets.filter(s=>s.lattice.d===1);
  function at(x,y) {
    const native=first(coarse,x,y);
    if (Number.isFinite(native)) return native;
    let sum=0,count=0;
    for (let j=2;j>=-2;j--) for (let i=-2;i<=2;i++) {
      const h=first(fine,x+i,y+j);
      if (Number.isFinite(h)) { sum+=h; count++; }
    }
    return Math.fround(sum/count);
  }
  return (east,north)=>{
    const x=5*Math.floor(east/5),y=5*Math.ceil(north/5);
    const u=(east-x)/5,v=(y-north)/5;
    return at(x,y)*(1-u)*(1-v)+at(x+5,y)*u*(1-v)+at(x,y-5)*(1-u)*v+at(x+5,y-5)*u*v;
  };
}

// A single geographic lattice shared by all 600 m cells. Each cell has
// two extra samples on each side and bounds rounded to seven decimals.
const northScale=111320, eastScale=northScale*Math.cos(52*rad);
const degrees=(k,scale)=>Math.round(k*30/scale*1e7)/1e7;
function bounds(i,j) {
  return [degrees(-20*j-12,northScale), degrees(20*i-12,eastScale),
    degrees(-20*j+12,northScale), degrees(20*i+12,eastScale)];
}

export function surveyPatch(frame,sheets) {
  const height=mosaic(sheets), nodes=new Map();
  function node(x,y) {
    const id=x+100000*y;
    if (!nodes.has(id)) {
      const z=height(...project(-y*30/northScale,x*30/eastScale));
      nodes.set(id,Math.round(z*100)/100);
    }
    return nodes.get(id);
  }
  const patch=Buffer.alloc(2*pointCount());
  const [south,west,north,east]=bounds(1793,-9416);
  samples((x,y,d,k)=>{
    if (d<10 || Math.max(Math.abs(x),Math.abs(y))>10560) return;
    const [lat,lon]=frame.geographic(x,y);
    const i=1793+Math.round(((lon-west)/(east-west)-0.5)*1.2);
    const j=-9416+Math.round(((north-lat)/(north-south)-0.5)*1.2);
    if (i<1791 || i>1809 || j< -9429 || j> -9410) return;
    const [s,w,n,e]=bounds(i,j);
    const a=24*(lon-w)/(e-w),b=24*(n-lat)/(n-s);
    const u=Math.floor(a),v=Math.floor(b),col=i*20-12+u,row=j*20-12+v;
    const z=[node(col,row),node(col+1,row),node(col,row+1),node(col+1,row+1)];
    if (!z.every(h=>h>0)) return;
    const fx=a-u,fy=b-v;
    const h=(1-fy)*((1-fx)*z[0]+fx*z[1])+fy*((1-fx)*z[2]+fx*z[3]);
    patch.writeUInt16LE(Math.round(25*h),2*k);
  });
  return patch;
}
