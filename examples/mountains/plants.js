import {
  Shapes, broadleafTree, clamp, clump, coniferTree, deciduous, evergreen,
  noise, part, random, reeds, shrub, step, turf,
} from '@map3d/kit';
import { rad } from './geodesy.js';
import { coverType, dryness } from './land.js';

const colors = {
  sod:[0.352,0.389,0.238], hay:[0.619,0.529,0.382], floor:[0.135,0.195,0.154], leafLitter:[0.248,0.311,0.189],
  rock:[0.30,0.295,0.285], shale:[0.52,0.49,0.445], snow:[0.91,0.945,0.98], water:[0.066,0.18,0.155],
  pine:[0.10,0.16,0.11], scrub:[0.255,0.30,0.15], clover:[0.236,0.383,0.208], crop:[0.48,0.54,0.205],
  earth:[0.37,0.28,0.18], ripe:[0.778,0.635,0.364], straw:[0.665,0.556,0.43], stem:[0.425,0.374,0.3],
  tussock:[0.45,0.392,0.277], rush:[0.341,0.351,0.246], blade:[0.335,0.341,0.276], tuft:[0.498,0.425,0.366],
  bale:[0.726,0.585,0.323], husk:[0.45,0.326,0.21],
  leaf:[0.241,0.307,0.183], canopy:[0.295,0.361,0.223], spruce:[0.105,0.205,0.157],
  brush:[0.215,0.305,0.138], needle:[0.104,0.17,0.106], bark:[0.27,0.225,0.18],
  road:[0.365,0.37,0.375], gravel:[0.57,0.49,0.37], path:[0.49,0.412,0.306], brook:[0.175,0.25,0.218],
  render:[0.82,0.79,0.705], ochre:[0.745,0.636,0.495], timber:[0.37,0.235,0.156], zinc:[0.385,0.395,0.41],
  red:[0.59,0.24,0.164], slate:[0.195,0.223,0.24], copper:[0.215,0.37,0.33], trim:[0.215,0.163,0.128],
  glass:[0.12,0.175,0.198], brick:[0.36,0.201,0.163], stone:[0.46,0.441,0.394],
};
const finishes = {
  sod:'meadow', hay:'stubble', floor:'forestFloor', leafLitter:'forestFloor', rock:'rock', shale:'gravel',
  water:'sea', pine:'forestFloor', scrub:'wetland', clover:'meadow', crop:'crops', earth:'soil', ripe:'stubble',
  blade:'grass', tuft:'grass', bale:'stubble', straw:'grass', stem:'grass', road:'wornAsphalt', gravel:'gravel', path:'dirt',
  render:'weatheredPlaster', ochre:'plaster', red:'tiles', slate:'standingSeam', copper:'standingSeam', timber:'timber',
  zinc:'standingSeam', stone:'concrete', trim:'timber', brick:'brick', bark:'bark',
};
// Turned sprays use linear RGB. Earlier beeches thin to reveal dark
// branches as the later, lighter crowns retain pockets of summer green.
const rust = [[0.178,0.047,0.008],[0.294,0.105,0.013],[0.119,0.028,0.006]];
const copper = [[0.238,0.076,0.009],[0.335,0.137,0.018],[0.166,0.057,0.008]];
const twigs = [0.048,0.036,0.024];
const cards = {
  leaf:deciduous(rust,{turning:0.72,shed:0.38,twigs}), canopy:deciduous(copper,{turning:0.5,shed:0.17,twigs}),
  brush:deciduous(rust,{turning:0.5,shed:0.27,twigs}), spruce:evergreen(), needle:evergreen(),
  tussock:reeds([[0.31,0.19,0.071]],[0.34,0.289,0.176]),
  rush:reeds([[0.164,0.124,0.053]],[0.145,0.161,0.071]),
};

// Crossed sprays and an irregular upper canopy. The lower edge of the
// upright pair reaches the mesh even where an individual trunk is subpixel.
function crown(leaves, heavy, fir) {
  const high = fir ? 17 : 15, wide = fir ? 8 : 14;
  const parts = [0,1.52].map(yaw=>part('card',leaves,[0,0,high*0.49],[high*1.04,wide,1],{yaw,tilt:-1.57}));
  if (!fir) parts.push(part('card',leaves,[0.6,0,high*0.72],[wide,wide*0.86,1],{yaw:0.91,tilt:-0.24}));
  if (leaves!=='brush' && leaves!=='needle') {
    // The trunk penetrates the triangle independently of canopy alpha.
    for (const yaw of heavy ? [0.16,1.73] : [0.16])
      parts.push(part('card','bark',[0,0,3.8],[8.1,0.32,1],{yaw,tilt:Math.PI/2}));
  }
  if (heavy) for (let i=0;i<8;i++) {
    const yaw = i*2.4, size=wide*(0.6+0.12*Math.cos(yaw));
    // Broadleaf sprays spread at the sides and close over the top.
    const reach=fir ? 0.23 : 0.32-0.18*step(3,7,i);
    const level=fir ? 0.36+0.047*i : 0.43+0.051*i;
    parts.push(part('card',leaves,[wide*reach,0,high*level],[size,size,1],{yaw,tilt:fir ? 0.52 : -0.75}));
  }
  return { parts };
}

// The foot of each bent leaf stays fixed. The native blade shader takes
// care of gusts, snow, tip illumination and continuous distance fade.
function sedge(seed,green,heads) {
  const next=random(seed), parts=[];
  for (let j=0;j<21;j++) {
    const bearing=2.4*j+seed, r=0.76*Math.sqrt((j+next())/21);
    const x=r*Math.cos(bearing), y=r*Math.sin(bearing);
    const size=0.32+0.47*next();
    for (let k=0;k<10;k++) {
      const yaw=(next()-0.5)*(k<6?2.54:5.72), c=Math.cos(yaw), s=Math.sin(yaw);
      const tall=size*(0.62+0.53*next()), lean=tall*(0.12+0.58*next());
      const base=[x*c+y*s+0.17*(next()-0.5), y*c-x*s+0.17*(next()-0.5), -0.07];
      const width=0.005+next()*0.008;
      const color=next()<green?'blade':next()<0.36?'stem':'tuft';
      if (k===0 && next()<heads) {
        const rise=tall*1.35, over=lean*0.68;
        parts.push(part('blade','stem',base,[over,0.005,rise],{yaw,taper:0.76}));
        parts.push(part('blade',next()<0.83?'straw':'husk',
          [base[0]+over*0.8,base[1],base[2]+rise*0.89],[over*0.27,0.007,rise*0.23],{yaw,taper:1.25}));
      } else {
        parts.push(part('blade',color,base,[lean,width,tall],{yaw,taper:k%3===0?0.76:0}));
      }
    }
  }
  return { parts,reach:35 };
}

function undergrowth(seed,leaves) {
  const { parts }=shrub(seed,leaves);
  parts.push(part('stem','bark',[0,0,0.65],[0.12,0.12,1.58],{ sides:5,taper:0.21 }),
    part('card',leaves,[0,0,0.73],[1.87,2.7,1],{yaw:seed,tilt:-1.55,repeat:3}));
  return { parts };
}

function models() {
  const result = {
    bent:sedge(181,0.12,0.56), fescue:sedge(401,0.66,0.06), oats:sedge(704,0.07,0.86),
    tufts:turf(405,'blade',{radius:0.58,blades:104,tall:[0.18,0.42],wide:0.011,reach:22}),
    stalks:clump('tussock',1.72,0.64), rushes:clump('rush',1.63,0.53),
    young:undergrowth(88,'brush'), dwarf:undergrowth(171,'needle'),
    granite:{parts:[
      part('frustum','rock',[0,0,0.01],[1.52,1.28,0.82],{taper:0.49,tilt:0.21}),
      part('frustum','shale',[0.4,0.12,0.09],[0.83,0.97,0.63],{taper:0.47,tilt:-0.34,yaw:1.04}),
    ]},
    scree:{parts:[
      part('taperedBox','rock',[0,0,0.03],[1.43,0.81,0.79],{taper:0.43,tilt:0.36}),
      part('taperedBox','shale',[0.36,0.05,0.05],[0.92,0.65,0.62],{taper:0.62,tilt:-0.31,yaw:1.04}),
    ]},
    heath:{parts:[
      part('frustum','pine',[0,0,0.19],[1.27,1.1,0.89],{taper:0.58}),
      ...Array.from({length:6},(_,i)=>part('card','needle',[0.31,0,0.5+0.15*Math.sin(i*2.7)],
        [1.32,1.05,1],{yaw:2.4*i,tilt:-0.55+0.41*Math.cos(i*2.7)})),
    ]},
    close:broadleafTree(359,{ bark:'bark', leaves:'leaf', height:14, width:12, low:0.16, sprays:69, size:4.15 }),
    fir:coniferTree(382,{ bark:'bark', needles:'spruce', height:17, width:7.7, low:0.14, whorls:14, each:6 }),
  };
  for (const name of ['leaf','canopy','spruce','brush','needle']) {
    const fir = name==='spruce';
    result[name+'Mid']=crown(name,true,fir);
    result[name+'Far']=crown(name,false,fir);
  }
  return result;
}

export function materials(season,key) {
  const alpine=key==='karpacz';
  const palette = { ...colors };
  if (alpine) {
    palette.sod=[0.367,0.368,0.196];
    palette.hay=[0.56,0.47,0.303];
    palette.pine=[0.177,0.235,0.122];
    palette.needle=[0.17,0.243,0.131];
    palette.spruce=[0.142,0.23,0.158];
  }
  if (season==='autumn') {
    palette.sod=[0.485,0.382,0.19];
    palette.clover=[0.4,0.401,0.195];
    palette.hay=[0.72,0.53,0.305];
    palette.blade=[0.507,0.389,0.205];
    if (!alpine) {
      palette.floor=[0.228,0.171,0.092];
      palette.leafLitter=[0.389,0.228,0.103];
    }
  }
  if (season==='winter') {
    palette.floor=[0.164,0.175,0.18];
    palette.sod=[0.425,0.36,0.273];
    palette.water=[0.58,0.7,0.741];
  }
  const materials = {};
  for (const [name,color] of Object.entries(palette))
    materials[name]={ color, metallic:0, roughness:({ water:0.12, glass:0.18, zinc:0.48 })[name] ?? 0.9 };
  return {
    id:'example.mountains',version:'1.0.0',format:1,materials,
    finishes:season==='winter' && key==='carynska' ? {...finishes,snow:'grain'} : finishes,
    cards,models:models(),
    weather:{
      wet:['road','gravel','path','slate','red','rock','zinc','sod','hay'],
      snow:['road','gravel','path','slate','red','zinc','trim','copper','needle','spruce','tussock','rush','pine','shale'],
    },
    lighting:{ fixtures:{}, emitters:{ glass:{ trigger:'night',radiance:[1.65,0.635,0.19],reach:0 } } },
  };
}

const density = noise(7733), vigour = noise(1819);
const { WOOD, SHRUB, LAKE, GRASS, ROCK } = coverType;
// Cache a conservative horizon per bearing. A tree hidden even from a
// raised eye, with a lateral guard on both sides, needs no GPU instance.
// The cache never changes while the observer moves around the overlook.
function behindRidge({site,mesh}) {
  const count=720, depth=145, step=60;
  const eye=mesh.height(0,0)+site.above+7, angles=new Float32Array(count*depth);
  for (let i=0;i<count;i++) {
    const a=2*Math.PI*i/count, x=Math.sin(a), y=Math.cos(a);
    let slope=-Infinity;
    for (let j=0;j<depth;j++) {
      const d=j*step;
      angles[i*depth+j]=slope;
      if (j<3) continue;
      const h=Math.min(mesh.height(d*x,d*y),mesh.height(d*x+11*y,d*y-11*x),mesh.height(d*x-11*y,d*y+11*x));
      slope=Math.max(slope,(h-eye-2)/d);
    }
  }
  return (x,y,z,r)=>{
    if (r<420) return false;
    const i=Math.round(Math.atan2(x,y)*count/(2*Math.PI))+count, j=Math.floor((r-35)/step);
    const top=(z+34-eye)/r;
    for (let k=i-2;k<=i+2;k++) if (angles[(k%count)*depth+j]<=top) return false;
    return true;
  };
}

// Two uneven, offset rings give the exposed granite a chipped shoulder.
// Bury each rim below the local triangle, even on the lip of the cirque.
function boulder(out,next,height,x,y,yaw,size,winter) {
  const count=5+Math.floor(next()*3), edge=[], rim=[];
  const h=height(x,y), rise=size*(0.14+0.46*next());
  const c=Math.cos(yaw), s=Math.sin(yaw);
  const a=size*(0.36+0.31*next()), b=size*(0.48+0.5*next());
  const dx=(next()-0.5)*a*0.49, dy=(next()-0.5)*b*0.49;
  const point=(u,v)=>[x+c*u-s*v,y+s*u+c*v];
  const material=next()<0.58?'rock':'shale';
  const cap=winter && next()<0.53?'snow':material;
  for (let i=0;i<count;++i) {
    const t=(i+next()*0.43)*Math.PI*2/count, f=0.76+0.37*next();
    const u=f*a*Math.cos(t), v=f*b*Math.sin(t);
    const p=point(u,v), z=height(...p), k=0.42+0.41*next();
    edge.push([...p,z-size*0.14]);
    rim.push([...point(k*u+dx,k*v+dy),h+(z-h)*k*0.68+rise*(0.42+0.51*next())]);
  }
  const top=[...point(dx,dy),h+rise];
  for (let i=0;i<count;++i) {
    const j=(i+1)%count;
    out.polygon(material,[edge[i],edge[j],rim[j],rim[i]]);
    out.polygon(cap,[rim[i],rim[j],top]);
  }
}

export function plants(land,snow,{cleared,avenues}) {
  const { site, mesh, key, at, above } = land;
  const alpine = key==='karpacz', aerial=key==='gladyszow', winter=!!snow;
  const next = random(806), shoots = random(564), tiles=new Map(), { height }=mesh;
  const east=Math.sin(site.azimuth*rad), north=Math.cos(site.azimuth*rad);
  const hidden=behindRidge(land);
  let trees=0, shrubs=0, grass=0, surveyed=0, stones=0;
  function tiltAt(x,y,yaw,amount=1) {
    const i=mesh.nearest(x,y), dx=land.gradients.east[i], dy=land.gradients.north[i];
    const c=Math.cos(yaw), s=Math.sin(yaw), u=dx*c+dy*s, v=dy*c-dx*s;
    return [amount*Math.atan(v/Math.hypot(1,u)),-amount*Math.atan(u)];
  }
  function put(model,x,y,z,width,tall,tilt,yaw=next()*6.283) {
    const cell = Math.hypot(x,y)<90 ? 'near' : Math.floor(x/780)+'/'+Math.floor(y/780);
    let tile=tiles.get(cell);
    if (!tile) tiles.set(cell,tile={id:'plants/'+cell, meshes:[], instances:[]});
    const id=tile.id+'/'+model+'/'+tile.instances.length;
    tile.instances.push({ id,model,at:[x,y,z],yaw,scale:[width,width,tall],variation:0,tilt });
  }
  // Neighbouring shoots share shelter, but each takes root at its own
  // surveyed level. Use the same deposition field as the snow surface.
  function scrub(x,y,r,s,yaw) {
    const h=above(x,y), z=height(x,y);
    const buried=snow && alpine ? 1.52*snow[mesh.nearest(x,y)] : 0;
    const top=(h>=0?h:1.75*s)-buried;
    if (top<0.44) return;
    if (r<265) put(alpine?'dwarf':'young',x,y,z-0.13,s*1.12,top/2.61,tiltAt(x,y,yaw,0.72),yaw);
    else if (alpine && r<1640) put('heath',x,y,z-0.18,1.35+0.82*s,Math.min(top,3.8),tiltAt(x,y,yaw,0.84),yaw);
    else {
      const model=alpine?'needleFar':r<950?'brushMid':'brushFar';
      put(model,x,y,z-0.15,s*0.32,top/14,tiltAt(x,y,yaw,0.58),yaw);
    }
    if (h>0) ++surveyed;
    ++shrubs;
  }
  // These bands are anchored to the survey origin. Moving the observer
  // never rerolls the stand or substitutes a different model.
  for (const [from,to,spacing] of [[0,165,3.8],[165,850,4.8],[850,1710,6.45],[1710,2490,8.6],[2490,4680,12.6],[4680,6870,22]]) {
    for (let j=-to;j<to;j+=spacing) for (let i=-to;i<to;i+=spacing) {
      const x=i+spacing*(next()*1.34-0.17), y=j+spacing*(next()*1.34-0.17), r=Math.hypot(x,y);
      if (r<from || r>=to || east*x+north*y<r*0.21-120) continue;
      const kind=at(x,y);
      if (kind!==WOOD && kind!==SHRUB) continue;
      const z=height(x,y);
      if (hidden(x,y,z,r)) continue;
      const bush = kind===SHRUB;
      const growth=density(x/57,y/84);
      if (next()>0.94+growth*0.67 || cleared(x,y,bush?1.3:2.1)) continue;
      const scale=(0.61+0.68*next())*(1+0.42*growth);
      if (bush && (r>=2700 || (alpine && r>2200 && next()>0.38))) continue;
      if (bush) {
        const yaw=next()*6.283;
        const shelter=growth+0.58*vigour(x/19,y/14);
        const gap=alpine ? 0.11+0.14*step(1280,1450,z) : -0.02;
        if (shoots()>=step(gap-0.11,gap+0.15,shelter)) continue;
        const s=(r<380 ? 1 : r<850 ? 1.65 : 2.45)*scale;
        scrub(x,y,r,s,yaw);
        const count=Math.floor((alpine?3:4)*shoots());
        for (let k=0;k<count;k++) {
          const angle=yaw+2.4*k, offset=spacing*(0.21+0.37*shoots());
          const a=x+offset*Math.cos(angle), b=y+offset*Math.sin(angle);
          if (at(a,b)===SHRUB && !cleared(a,b,1)) scrub(a,b,r,s*(0.51+0.53*shoots()),angle);
        }
      } else {
        const h=above(x,y);
        if (h>0) ++surveyed;
        const fir = alpine || (aerial && vigour(x/180,y/154)>0.21);
        const leaves = fir ? 'spruce' : vigour(x/57,y/84)+0.26*next()>0.34 ? 'canopy' : 'leaf';
        // Along an open margin the crowns branch lower and spread sideways.
        // Keep the measured tree heights and vary the outline in groups.
        const edge=!fir && r<2550 && (at(x-13,y)===GRASS || at(x+13,y)===GRASS ||
          at(x,y-13)===GRASS || at(x,y+13)===GRASS);
        const model = r<150 ? (fir?'fir':'close') : leaves+(r<950 || edge?'Mid':'Far');
        const size = h>0 ? clamp(h/(fir?17:15),0.29,1.86) : scale*(1-0.28*step(915,1160,z));
        const width = h>0 ? 0.24+0.49*size+0.15*next() : size*(1+0.37*step(850,2600,r)+0.43*step(2400,4600,r));
        const spread=fir ? 1 : 0.87+0.33*step(-0.3,0.39,growth)+0.24*vigour(x/11,y/14);
        const margin=edge ? 1.06+0.84*step(-0.31,0.19,density(x/32,y/47)) : 1;
        const wide=edge ? Math.min(0.39+1.23*size,width*spread*margin) : width*spread;
        put(model,x,y,z-0.23,wide,size*(1-0.78*step(4260,6870,r)));
        ++trees;
      }
    }
  }
  // Shorter streamside trees in the village interrupt the open parcels.
  for (const [a,b] of avenues) {
    const d=Math.hypot(a[0]-b[0],a[1]-b[1]);
    for (let k=next()*8;k<d;k+=6+8*next()) {
      const x=a[0]+(b[0]-a[0])*k/d+12*next()-6, y=a[1]+(b[1]-a[1])*k/d+12*next()-6;
      if (above(x,y)>=0 || at(x,y)===LAKE || cleared(x,y,0.85)) continue;
      const size=0.46+0.57*next();
      put('leafMid',x,y,height(x,y)-0.16,size,size);
      ++trees;
    }
  }
  if (alpine) {
    const talus=new Shapes(), chip=random(596);
    // Rock distribution follows grade and the mapped extent of scree. All
    // outcrops intersect the same ground used by the vegetation.
    for (const [from,to,spacing] of [[0,70,0.98],[70,290,2.4],[290,1240,6.1],[2650,3690,11.8]]) {
      for (let j=-to;j<to;j+=spacing) for (let i=-to;i<to;i+=spacing) {
        const x=i+spacing*next(), y=j+spacing*next(), r=Math.hypot(x,y);
        if (r<from || r>to || east*x+north*y<r*0.56-18 || cleared(x,y,0.63)) continue;
        const k=mesh.nearest(x,y), u=land.gradients.east[k], v=land.gradients.north[k];
        const grade=Math.hypot(u,v), kind=at(x,y);
        if (kind!==GRASS && kind!==ROCK) continue;
        const outcrop=(kind===ROCK?0.55:0.035)+0.4*step(0.4,0.84,grade)+0.4*vigour(x/25,y/21);
        const exposed=r<70 ? 1 : step(-0.15,0.24,density(x/47,y/31)+0.36*vigour(x/11,y/14));
        if (next()>outcrop*exposed || hidden(x,y,mesh.z[k],r)) continue;
        const yaw=Math.atan2(v,u)+(next()-0.5)*1.3, size=spacing*(0.14+next()**2*0.82);
        if (r<70) boulder(talus,chip,height,x,y,yaw,size,winter);
        else {
          const tall=size*(0.44+next()*0.83)-(snow ? 1.48*snow[k] : 0);
          if (tall<0.24*size) continue;
          put(r<580?'granite':'scree',x,y,height(x,y)-0.086*size,size,tall,tiltAt(x,y,yaw),yaw);
        }
        stones++;
      }
    }
    tiles.set('talus',{id:'talus',meshes:talus.meshes('talus'),instances:[]});
  }
  if (!aerial) {
    for (const [from,to,spacing] of [[0,14,0.58],[14,31,1.14],[23,58,1.11],[58,154,1.43],[154,319,2.38]]) {
      for (let j=-to;j<to;j+=spacing) for (let i=-to;i<to;i+=spacing) {
        const x=i+spacing*next(), y=j+spacing*next(), r=Math.hypot(x,y);
        if (r<from || r>=to || x*east+y*north< -15 || at(x,y)!==GRASS || cleared(x,y,0.15)) continue;
        const dry=dryness(x,y), patch=vigour(x/6,y/4);
        const tussock = 0.39+0.69*step(-1.4,2.1,0.058*x-y+patch)+0.27*patch;
        const tall=(0.68+0.42*next()+0.38*patch)*(alpine?0.62:r<20?tussock:0.72+0.47*patch);
        const z=height(x,y);
        if (winter && next()>(alpine ? 0.065+patch*0.13 : 0.19+patch*0.28)) continue;
        if (from>=23) {
          // Thin the clumps irregularly into the ground colour, without
          // moving their boundary when the observer steps along the crest.
          const fade=step(72,319,r+48*patch);
          if (next()>=clamp(0.62+0.75*patch)*(1-fade)) continue;
          const yaw=next()*6.283, width=0.82+0.58*next()+0.54*step(96,198,r);
          put(next()<dry?'stalks':'rushes',x,y,z-0.09,width,
            tall*(winter?0.44:0.82)*(1-0.28*fade),tiltAt(x,y,yaw),yaw);
        } else {
          const yaw=-1.24+0.36*patch+(next()-0.5)*1.25, c=Math.cos(yaw), s=Math.sin(yaw);
          const sx=height(x+0.5*c,y+0.5*s)-height(x-0.5*c,y-0.5*s);
          const sy=height(x-0.5*s,y+0.5*c)-height(x+0.5*s,y-0.5*c);
          const tilt=[Math.atan(sy),-Math.atan(sx)];
          const name=next()>dry ? 'fescue' : next()>0.28 ? 'bent' : 'oats';
          put(name,x,y,z-0.024,0.82+0.36*next(),tall*(winter ? (alpine?0.51:0.72) : 1),tilt,yaw);
          if (!winter && r<15) put('tufts',x,y,z-0.034,1.12,tall,tilt,yaw);
        }
        ++grass;
      }
    }
  }
  return { tiles:[...tiles.values()], counts:{trees,shrubs,surveyed,grass,stones} };
}
