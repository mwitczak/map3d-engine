import { clamp } from '@map3d/kit';
import { sites } from './sites.js';
import { loadCatalogue } from './land.js';
import { cloudContrast,frame,seasonOf,weather } from './weather.js';
import { project,summits } from './sightlines.js';
import { rad } from './geodesy.js';

const get = id=>document.querySelector(id);
const canvas=get('canvas'), progress=get('#progress'), output=get('output'), bar=get('progress');
const play=get('#play'), peaks=get('#peaks'), dialog=get('dialog');
const icons={
  clear:'M12 7a5 5 0 1 0 .01 0M12 1v3m8 0-2 2m5 6h-3m0 8-2-2m-6 5v-3m-8 0 2-2m-5-6h3M4 4l2 2',
  cumulus:'M7 18a4 4 0 1 1 0-8A6 6 0 0 1 19 11a3.5 3.5 0 1 1 0 7Z',
  morning:'M2 12h20M6 9a6 6 0 0 1 12 0M4 16h13M8 20h12',
  front:'M7 15a4 4 0 1 1 0-8A6 6 0 0 1 18 8a3.5 3.5 0 1 1 0 7M14 10l-4 6h4l-4 6',
  clearing:'M7 14a4 4 0 1 1 0-8a6 6 0 0 1 11 1a3.5 3.5 0 1 1 0 7ZM9 17l-2 4m7-4-2 4m7-4-2 4',
  autumn:'M19 3C14 6 3 2 4 14c.5 8 18 10 15-11ZM2 22l13-12',
  winter:'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3M5 5l1 4-4 1m20 4-4 1 1 4M2 14l4 1-1 4M19 5l-1 4 4 1',
  dusk:'M2 16h20M5 20h14M6 16a6 6 0 0 1 12 0M3 7l2 2m14 0 2-2M12 3v3',
};
const labels=['Noon','Cumulus','Mist','Storm','Clearing','Autumn','Winter','Dusk'];
const selected=new URLSearchParams(location.search);
const choice=(obj,name,fallback)=>Object.hasOwn(obj,selected.get(name))?selected.get(name):fallback;
let key=choice(sites,'site','carynska'), mode=choice(weather,'weather','cumulus');
let show, land, renderer, current, photo, lastPhoto, failure, view, time=0;
let busy=true, playing=false, queued=false, pending=false, reset=true, last;
const icon=(button,d)=>button.querySelector('path').setAttribute('d',d);

function options(root,values) {
  for (const [i,[value,name]] of Object.entries(values).entries()) {
    const b=document.createElement('button');
    if (root.id==='sites') {
      b.textContent=name.title;
      b.onclick=()=>load(value,mode);
    } else {
      b.title=name+' ('+(i+1)+')';
      b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[value]+'"/></svg>'+labels[i];
      b.onclick=()=>load(key,value);
    }
    b.dataset.name=value;
    root.append(b);
  }
}
options(get('#sites'),sites);
options(get('#weather'),weather);

function selection() {
  for (const b of document.querySelectorAll('[data-name]'))
    b.ariaPressed=String(b.dataset.name===key||b.dataset.name===mode);
  history.replaceState(null,'','?site='+key+'&weather='+mode);
}

function block(label) {
  busy=Boolean(label);
  output.value=label;
  progress.hidden=!busy;
  for (const b of document.querySelectorAll('main button:not(#cancel)')) b.disabled=busy;
  if (busy) delete document.body.dataset.ready;
  else document.body.dataset.ready=key+'/'+mode;
}

function pause() {
  playing=false;
  play.ariaPressed='false';
  get('#play span').textContent='Play wind';
  icon(play,'M7 4v16l12-8Z');
}

function fail(error) {
  pause();
  failure=error?.message??String(error);
  block(failure);
  bar.hidden=true;
  const button=get('#cancel');
  button.hidden=false;
  button.textContent='Reload';
  button.onclick=()=>location.reload();
  document.body.dataset.error=failure;
}

function markers() {
  if (!land || !current) return;
  const eye=current.camera.eye;
  const az=(view.azimuth+360)%360;
  const compass=['N','NE','E','SE','S','SW','W','NW'][Math.round(az/45)%8];
  get('#reading strong').textContent=land.site.region;
  get('#reading span').textContent=Math.round(eye[2])+' m · '+Math.round(az)+'° '+compass+' · '+Math.round(view.vertical)+'° FOV';
  if (peaks.hidden) return;
  const width=canvas.clientWidth, height=canvas.clientHeight, nodes=[];
  for (const peak of summits(land.site,land.mesh,eye)) {
    const point=project(peak.point,eye,view,16/9);
    if (!point) continue;
    const [u,v]=point;
    if (u<=0 || u>=1 || v<=0 || v>=1) continue;
    const pin=document.createElement('div'), label=document.createElement('small');
    pin.className='marker';
    pin.textContent=peak.name;
    label.textContent=peak.height+' m · '+(peak.distance/1000).toFixed(1)+' km';
    pin.append(label);
    pin.title=peak.bearing.toFixed(2)+'° / '+peak.elevation.toFixed(2)+'°';
    nodes.push({ pin,x:u*width,y:v*height });
  }
  peaks.replaceChildren(...nodes.map(n=>n.pin));
  // Move the text, keeping each dot over its projected survey point.
  const placed=[];
  for (const {pin,x,y} of nodes) {
    const w=pin.offsetWidth, h=pin.offsetHeight, centre=clamp(x,w/2+4,width-w/2-4);
    const rise=Math.max(14,height*0.082);
    let above=y-rise, below=y+rise;
    for (const label of placed) if (Math.abs(label.centre-centre)<(label.w+w)/2+4) {
      above=Math.min(above,label.top-4);
      below=Math.max(below,label.top+label.h+4);
    }
    const under=above<h+3;
    const top=under?below:above-h;
    placed.push({centre,w,h,top});
    pin.classList.toggle('below',under);
    pin.style.left=centre+'px';
    pin.style.top=top+'px';
    pin.style.setProperty('--axis',w/2+x-centre+'px');
    pin.style.setProperty('--rise',(under?top-y:y-above)+'px');
  }
}

function describe() {
  const centre=land.site.origin.map((v,i)=>v.toFixed(5)+'° '+(i?'E':'N')).join(', ');
  get('#where').textContent=land.site.title+' · '+centre+' · '+land.site.above+' m above the surveyed ground at the starting point.';
  const d=renderer.drawRanges().main, mib=b=>(b/1048576).toFixed(1)+' MiB';
  get('#cost').textContent=(renderer.tileCorners()/3).toLocaleString('en')+' resident triangles · '+
    (d.building+d.ground+d.model+d.foliage)+' main draws · '+mib(renderer.tileMemory().liveBytes)+' tiles · '+
    mib(renderer.weatherMemory().allocatedBytes)+' weather';
  const still=get('#still');
  still.hidden=!lastPhoto;
  if (lastPhoto) still.textContent=lastPhoto.place+' · '+lastPhoto.sky+' · 1920 × 1080 · 32 samples · '+
    mib(lastPhoto.bytes)+' peak photo buffers.';
  get('#download').href='data/'+key+'.osm.gz';
}

// Keep at most one submitted frame in flight. A paused view is completely
// idle until a camera, weather or viewport change.
function request() {
  pending=true;
  if (!queued && !busy && !document.hidden) {
    queued=true;
    requestAnimationFrame(present);
  }
}

async function present(now) {
  try {
    if (busy || document.hidden) return;
    pending=false;
    const w=16*clamp(Math.round(canvas.clientWidth*devicePixelRatio/16),24,96);
    if (canvas.width!==w) {
      canvas.width=w; canvas.height=w*9/16;
      reset=true;
    }
    if (playing && last) time+=Math.min(0.2,(now-last)/1000);
    last=now;
    current=frame(land,mode,view,time,16/9,reset);
    reset=false;
    renderer.draw(current);
    markers();
    await canvas.getContext('webgpu').getConfiguration().device.queue.onSubmittedWorkDone();
  } catch (e) { fail(e); }
  finally {
    queued=false;
    if (playing||pending) request();
  }
}

function home() {
  view={...sites[key],x:0,y:0};
  reset=true;
  request();
}

async function load(site,sky) {
  if (failure || photo) return;
  try {
    pause();
    const change=!land || land.key!==site;
    const season=seasonOf(sky);
    key=site; mode=sky; time=0; reset=true;
    selection();
    if (change || land.season!==season) {
      block('Reading elevations…');
      await new Promise(requestAnimationFrame);
      land=await show(renderer,key,season,label=>{output.value=label+'…';},land);
    }
    if (failure) return;
    if (change) home();
    block('');
    request();
  } catch (e) { fail(e); }
}

async function capture() {
  if (busy || !current) return;
  pause();
  block('Preparing photograph…');
  get('#cancel').hidden=false;
  photo=new AbortController();
  try {
    const input=frame(land,mode,view,time);
    const {png,stats}=await renderer.capture(input,{
      samples:32, seed:42, format:'png', signal:photo.signal,
      onProgress({stage,completed,total}) {
        output.value=stage==='accumulating'?'Exposing · '+completed+' / '+total:'Finishing photograph…';
        bar.max=total||1; bar.value=completed;
      },
    });
    lastPhoto={place:land.site.title,sky:weather[mode],bytes:stats.peakBytes};
    const link=document.createElement('a');
    link.download=key+'-'+mode+'.png';
    link.href=URL.createObjectURL(png);
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  } catch (e) { if (e.name!=='AbortError') fail(e); }
  finally {
    photo=null;
    if (!failure) {
      bar.removeAttribute('value');
      get('#cancel').hidden=true;
      block(''); reset=true; request();
    }
  }
}

function pan(dx,dy,zoom=1) {
  if (busy) return;
  const site=sites[key];
  view.azimuth=clamp(view.azimuth+dx,site.azimuth-28,site.azimuth+28);
  view.pitch=clamp(view.pitch+dy,-33,12);
  view.vertical=clamp(view.vertical*zoom,19,site.vertical+7);
  request();
}

const pointers=new Map();
canvas.onpointerdown=e=>{
  if (busy) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
};
canvas.onpointermove=e=>{
  const old=pointers.get(e.pointerId);
  if (!old || busy) return;
  const x=e.clientX,y=e.clientY;
  if (pointers.size===2) {
    const [a,b]=[...pointers.values()].find(p=>p!==old);
    pan(0,0,Math.hypot(old[0]-a,old[1]-b)/Math.max(1,Math.hypot(x-a,y-b)));
  } else {
    const scale=view.vertical/canvas.clientHeight;
    pan((old[0]-x)*scale,(y-old[1])*scale);
  }
  pointers.set(e.pointerId,[x,y]);
};
canvas.onlostpointercapture=e=>pointers.delete(e.pointerId);
canvas.addEventListener('wheel',e=>{
  e.preventDefault();
  pan(0,0,Math.exp(clamp(e.deltaY,-140,140)*0.0014));
},{passive:false});

get('#out').onclick=()=>pan(0,0,1.15);
get('#in').onclick=()=>pan(0,0,1/1.15);
get('#reset').onclick=home;
get('#save').onclick=capture;
get('#cancel').onclick=()=>photo?.abort();
get('#info').onclick=()=>{ pause(); describe(); dialog.showModal(); };
get('#names').onclick=()=>{
  peaks.hidden=!peaks.hidden;
  get('#names').ariaPressed=String(!peaks.hidden);
  markers();
};
play.onclick=()=>{
  if (playing) return pause();
  playing=true; last=0;
  play.ariaPressed='true';
  get('#play span').textContent='Pause';
  icon(play,'M8 5v14m8-14v14');
  request();
};

window.addEventListener('keydown',e=>{
  if (dialog.open || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key==='Escape') photo?.abort();
  if (busy) return;
  const k=e.key.toLowerCase();
  if (k===' ' && e.target.tagName==='BUTTON') return;
  if (/^[1-8]$/.test(k)) get('#weather').children[Number(k)-1].click();
  else if (['a','d','w','s'].includes(k)) {
    const angle=(view.azimuth+({w:0,d:90,s:180,a:270})[k])*rad;
    const stride=key==='gladyszow'?1:0.33;
    view.x=clamp(view.x+stride*Math.sin(angle),-6,6);
    view.y=clamp(view.y+stride*Math.cos(angle),-6,6);
    request();
  } else if (k.startsWith('arrow')) {
    pan(k==='arrowleft'?-1:k==='arrowright'?1:0,k==='arrowdown'?-1:k==='arrowup'?1:0);
  } else {
    const id=({p:'names',r:'reset',' ':'play','+':'in','=':'in','-':'out'})[k];
    if (!id) return;
    get('#'+id).click();
  }
  e.preventDefault();
});

new ResizeObserver(()=>request()).observe(canvas);
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) pause();
  else request();
});
window.addEventListener('pagehide',e=>{
  if (!e.persisted) renderer?.dispose();
});
try {
  block('Checking local data…');
  const catalogue=await loadCatalogue();
  if (!selected.has('site') && !catalogue[key]) key=Object.keys(catalogue)[0] ?? key;
  block('Starting WebGPU…');
  const { createLut,createRenderer }=await import('@map3d/engine');
  ({show}=await import('./scene.js'));
  renderer=await createRenderer(canvas,{samples:4,shadowSize:3072,nearShadowSize:2048,
    vertexLimit:24_000_000,uploadBudgetMs:26,onDeviceLost:fail});
  renderer.setLut(createLut(32,cloudContrast));
  await load(key,mode);
} catch (e) { fail(e); }
