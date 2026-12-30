import { attachLook, clamp } from '@map3d/kit';
import { viewer } from '../viewer/ui.js';
import { sites } from './sites.js';
import { loadCatalogue } from './land.js';
import { cloudContrast,frame,seasonOf,weather } from './weather.js';
import { project,summits } from './sightlines.js';
import { rad } from './geodesy.js';

const get = id=>document.querySelector(id);
const ui=viewer('Mountains',{
  dock:`<button id="play"></button>
    <select id="weather" aria-label="Weather" data-icon="weather">${Object.entries(weather)
      .map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}</select>
    <button id="names" data-icon="peaks" aria-pressed="false">Peaks</button>
    <button id="out" data-icon="out" aria-label="Zoom out"></button><button id="in" data-icon="in" aria-label="Zoom in"></button>`,
  help:'Drag or use arrows to look. Scroll or pinch to zoom. WASD moves. P toggles peaks. R resets. Keys 1–8 set weather. Space plays wind.',
  filename:()=>key+'-'+mode+'.png', photoOnly:true,
  onPhoto(stats,samples) {
    lastPhoto={place:land.site.title,sky:weather[mode],bytes:stats.peakBytes,samples};
  },
});
const canvas=get('canvas'), output=get('output');
const play=get('#play'), peaks=get('#peaks');
const selected=new URLSearchParams(location.search);
const choice=(obj,name,fallback)=>Object.hasOwn(obj,selected.get(name))?selected.get(name):fallback;
let key=choice(sites,'site','carynska'), mode=choice(weather,'weather','cumulus');
let engine, page, show, land, renderer, current, lastPhoto, failure, view, session, time=0;
let busy=true, playing=false, reset=true;

for (const [value,site] of Object.entries(sites)) {
  const b=Object.assign(document.createElement('button'),{value,textContent:site.title});
  b.dataset.name=value;
  b.onclick=()=>load(value,mode);
  get('#sites a').before(b);
}
get('#weather').onchange=e=>load(key,e.target.value);

function selection() {
  for (const b of document.querySelectorAll('#sites button')) b.ariaPressed=String(b.value===key);
  ui.place(sites[key].title);
  ui.set('weather',mode);
  selected.set('site',key);
  selected.set('weather',mode);
  if (selected.has('tier') && ui.graphics.choice) selected.set('tier',ui.graphics.choice);
  history.replaceState(null,'','?'+selected+location.hash);
}

function block(label) {
  busy=Boolean(label);
  ui.busy(label);
  if (busy) delete document.body.dataset.ready;
  else document.body.dataset.ready=key+'/'+mode;
}

function pause() {
  playing=false;
  ui.playing(false,'Play wind');
}

function fail(error) {
  page?.dispose();
  pause();
  busy=true;
  delete document.body.dataset.ready;
  failure=error?.message??String(error);
  ui.fail(error);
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
    const point=project(peak.point,eye,view,canvas.width/canvas.height);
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
  if (lastPhoto) still.textContent=lastPhoto.place+' · '+lastPhoto.sky+' · 1920 × 1080 · '+lastPhoto.samples+' samples · '+
    mib(lastPhoto.bytes)+' peak photo buffers.';
  get('#download').href='data/'+key+'.osm.gz';
}

const request = () => page.request();

function picture({interval,resized,aspect}) {
  if (busy) return;
  if (playing) time+=Math.min(0.2,interval/1000);
  const picture=frame(land,mode,view,time,aspect,reset||resized);
  if (session.compact) {
    const medium=picture.dynamics.environment.medium;
    medium.mist=medium.mist.filter(layer=>!layer.terrain);
  }
  return picture;
}

function home() {
  view={...sites[key],x:0,y:0};
  reset=true;
  request();
}

async function load(site,sky) {
  const owner=session;
  if (!owner || failure || ui.capture || owner.signal.aborted) return;
  owner.next={site,sky};
  if (owner.loading) return;
  owner.loading=true;
  const {signal,compact}=owner;
  try {
    pause();
    while (owner.next) {
      ({site:key,sky:mode}=owner.next);
      owner.next=undefined;
      const change=!land || land.key!==key;
      const season=seasonOf(mode);
      time=0; reset=true;
      selection();
      if (change || land.season!==season) {
        block('Reading elevations…');
        if (change) land=current=undefined;
        await new Promise(requestAnimationFrame);
        signal.throwIfAborted();
        const fresh=await show(renderer,key,season,label=>{output.value=label+'…';},land,signal,compact);
        signal.throwIfAborted();
        land=fresh;
      }
      if (change) home();
    }
    block('');
    request();
  } catch (e) { if (!signal.aborted) fail(e); }
  finally { owner.loading=false; }
}

function pan(dx,dy,zoom=1) {
  if (busy) return;
  const site=sites[key];
  view.azimuth=clamp(view.azimuth+dx,site.azimuth-28,site.azimuth+28);
  view.pitch=clamp(view.pitch+dy,-33,12);
  view.vertical=clamp(view.vertical*zoom,19,site.vertical+7);
  request();
}

function lookAround() {
  return attachLook(canvas,{
    enabled:()=>!busy,
    read:()=>({heading:view.azimuth*rad,pitch:view.pitch*rad,fovY:view.vertical*rad}),
    write({heading,pitch,fovY}) {
      Object.assign(view,{azimuth:heading/rad,pitch:pitch/rad,vertical:fovY/rad});
      request();
    },
    limits() {
      const site=sites[key];
      return {minHeading:(site.azimuth-28)*rad,maxHeading:(site.azimuth+28)*rad,
        minPitch:-33*rad,maxPitch:12*rad,minFovY:19*rad,maxFovY:(site.vertical+7)*rad};
    },
    anglePerPixel:(fovY,height)=>fovY/height,
    wheelDelta:e=>clamp(e.deltaY,-140,140),
  });
}

get('#out').onclick=()=>pan(0,0,1.15);
get('#in').onclick=()=>pan(0,0,1/1.15);
get('#reset').onclick=home;
get('#more').addEventListener('click',()=>{ if (land && current) describe(); });
get('#info').ontoggle=()=>{ if (get('#info').open) pause(); };
get('#names').onclick=()=>{
  peaks.hidden=!peaks.hidden;
  get('#names').ariaPressed=String(!peaks.hidden);
  markers();
};
play.onclick=()=>{
  if (playing) return pause();
  playing=true;
  ui.playing(true);
  request();
};

window.addEventListener('keydown',e=>{
  if (e.defaultPrevented || get('dialog[open]') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (busy || ui.capture) return;
  const k=e.key.toLowerCase();
  if (/^[1-8]$/.test(k)) load(key,Object.keys(weather)[Number(k)-1]);
  else if (['a','d','w','s'].includes(k)) {
    const angle=(view.azimuth+({w:0,d:90,s:180,a:270})[k])*rad;
    const stride=key==='gladyszow'?1:0.33;
    view.x=clamp(view.x+stride*Math.sin(angle),-6,6);
    view.y=clamp(view.y+stride*Math.cos(angle),-6,6);
    request();
  } else if (k.startsWith('arrow')) {
    pan(k==='arrowleft'?-1:k==='arrowright'?1:0,k==='arrowdown'?-1:k==='arrowup'?1:0);
  } else {
    const id=({p:'names','+':'in','=':'in','-':'out'})[k];
    if (!id) return;
    get('#'+id).click();
  }
  e.preventDefault();
});

try {
  block('Starting WebGPU…');
  engine=await import('@map3d/engine');
  ({show}=await import('./scene.js'));
  canvas.parentElement.classList.toggle('wide',!ui.graphics.choice);
  page=ui.run({
    desktop:{
      rendererOptions:{samples:4,shadowSize:3072,nearShadowSize:2048,uploadBudgetMs:26},
      size({width,ratio}) {
        const w=16*clamp(Math.round(width*ratio/16),24,96);
        return {width:w,height:w*9/16};
      },
    },
    rendererOptions:{vertexLimit:24_000_000},
    loading:()=>busy,
    continuous:()=>playing && !busy,
    async setup({renderer:gpu,signal,compact}) {
      block('Checking local data…');
      const catalogue=await loadCatalogue(signal);
      signal.throwIfAborted();
      if (!selected.has('site') && !catalogue[key]) key=Object.keys(catalogue)[0] ?? key;
      session={signal,compact};
      renderer=gpu;
      signal.addEventListener('abort',()=>{
        session=land=current=renderer=undefined;
        peaks.replaceChildren();
        delete document.body.dataset.ready;
      },{once:true});
      renderer.setLut(engine.createLut(32,cloudContrast));
      document.addEventListener('visibilitychange',()=>{ if (document.hidden) pause(); },{signal});
      await load(key,mode);
      signal.throwIfAborted();
      return lookAround();
    },
    frame:picture,
    onDraw(info,input) {
      current=input;
      if (info.requested || info.resized || reset) markers();
      reset=false;
      document.body.dataset.drawn=key;
      const exposure=ui.presented(info,input);
      if (exposure) {
        pause();
        reset=true;
        return exposure;
      }
    },
    onError:fail,
  });
} catch (e) { fail(e); }
