import { stageFrame, step } from '@map3d/kit';
import { observer } from './sightlines.js';
import { rad } from './geodesy.js';

export const weather = {
  clear:'Summer noon', cumulus:'Passing clouds', morning:'Valley mist', front:'Storm front',
  clearing:'Rain clearing', autumn:'Autumn beech', winter:'Windblown snow', dusk:'Dusk',
};
export const seasonOf = mode => mode==='autumn' || mode==='winter' ? mode : 'summer';

// In display space, deepen bright blues and lift near-neutral highlights.
// Leave the darker colours of the receding ridges alone.
export function cloudContrast([r,g,b]) {
  const y=0.2126*r+0.7152*g+0.0722*b;
  const chroma=Math.max(r,g,b)-Math.min(r,g,b);
  const blue=step(0.06,0.236,b-r)*step(0.416,0.535,y);
  const light=step(0.51,0.82,y)*(1-step(0.037,0.212,chroma));
  const filter=c=>c*(1-0.21*blue)+0.62*light*(1-c);
  return [filter(r)-0.046*blue,filter(g),filter(b)+0.046*blue];
}

function atmosphere(key,mode,time) {
  const high = key==='karpacz', low = key==='gladyszow';
  const base = low ? 1450 : high ? 2160 : 1920;
  const valley = low ? 525 : high ? 940 : 764;
  const duskWind=low ? [2,-0.3] : high ? [1.65,-2.16] : [3,1.5];
  const windEN = ({ front:[11,4], morning:[0.8,-0.5], winter:[7,1.54], dusk:duskWind })[mode] || [3,-5];

  // Integrate cloud drift in metres. The shadow maps and the sky
  // receive the same layer, independent of the motion of the viewer.
  function layer(baseZ,topZ,cover,tau,x,y,erosion=0.61,g=0.61) {
    return { kind:'cumulus', baseZ,topZ,cover,tau,erosion,g,
      offsetEN:[x+time*windEN[0]*2.3,y+time*windEN[1]*2.3] };
  }
  function wisps(above,depth,cover,tau,x,y,g) {
    return { kind:'cirrus', baseZ:base+above, topZ:base+above+depth, cover,tau,g,
      offsetEN:[x+time*windEN[0]*4,y+time*windEN[1]*4] };
  }
  const fair = { molecularPerM:[2.5e-6,9.73e-6,27.5e-6], aerosolPerM:[2.2e-6,2.2e-6,2.2e-6], groundAlbedo:0.09 };
  const clear = { molecularPerM:[2.15e-6,9.1e-6,28e-6], aerosolPerM:[1.65e-6,1.76e-6,1.85e-6], groundAlbedo:0.073 };
  const common = { seed:45, timeS:time, quality:'volume', extendedRange:true, windEN,
    mistOffsetEN:windEN.map(w=>w*time), direct:0.91, diffuse:0.9, air:fair,
    mist:[{baseZ:valley, scaleM:low||high?420:320, sigmaPerM:0.000032, haze:0.12}] };

  // A broad inversion across the valley, plus a bank following local
  // terrain. Angles, air and exposure describe scenarios, not forecasts.
  const dawn = low ? [
    {baseZ:480,scaleM:115,sigmaPerM:0.00025,haze:0.006,g:0.41},
    {baseZ:12,scaleM:57,sigmaPerM:0.00089,terrain:true,g:0.31},
  ] : high ? [
    {baseZ:1100,scaleM:116,sigmaPerM:0.00042,haze:0.004,g:0.4},
    {baseZ:12,scaleM:60,sigmaPerM:0.00018,terrain:true,g:0.31},
  ] : [
    {baseZ:807,scaleM:72,sigmaPerM:0.00075,haze:0.007},
    {baseZ:16,scaleM:35,sigmaPerM:0.00155,terrain:true},
  ];
  const options = {
    clear:{ sun:[180,61], exposure:0.04, layers:[],
      mist:[{baseZ:valley,scaleM:420,sigmaPerM:0.000018,haze:0.11}] },
    cumulus:low ? {
      sun:[191.4,59.6], exposure:0.07, layers:[layer(1620,2390,0.09,4,-445,1200)],
    } : high ? {
      sun:[100,42], exposure:0.26, layers:[layer(2140,2890,0.105,6,-725,749)],
    } : {
      sun:[118,39], exposure:-0.15, saturation:0.81, warmth:-0.1, air:clear, direct:1.22, diffuse:0.91,
      layers:[layer(1475,2005,0.013,7.6,-3550,11545,1,0.46)],
    },
    morning:low||high ? {
      sun:low?[86,9.25]:[85,7.3], exposure:low?1:0.94, warmth:high?-0.21:-0.31,
      saturation:0.76, layers:[], direct:1.04, mist:dawn,
    } : {
      sun:[71,7], exposure:0.92, warmth:-0.65, saturation:0.59, layers:[], direct:0.92, diffuse:1.7, mist:dawn,
    },
    // Keep detail in the ragged lower bank even on long, grazing rays.
    // A separate stratus deck screens direct sun through the breaks.
    front:{ sun:[124,32], exposure:0.17, wetness:0.27, direct:1.04, diffuse:0.57, warmth:-0.43,
      layers:[layer(base-460,base-61,0.66,6.2,3810,-5090,0.92,0.44),
        {kind:'closed',baseZ:base+1210,topZ:base+1660,cover:1,tau:1.39}],
      mist:[{baseZ:valley+110,scaleM:410,sigmaPerM:0.000117,haze:0.18}] },
    clearing:{ sun:[231,29], exposure:0.29, wetness:0.48, rainRate:0.00000102,
      direct:1.04, diffuse:0.96, warmth:-0.27, saturation:0.84,
      layers:[layer(base-120,base+410,0.103,6.3,3450,961,0.92)], mist:[
        {baseZ:valley,scaleM:245,sigmaPerM:0.000122,haze:0.076},
        {baseZ:6,scaleM:12,sigmaPerM:0.00046,terrain:true}] },
    autumn:{ sun:[193,28], exposure:0.05, warmth:-0.1, saturation:0.84, direct:1.08, diffuse:1.24,
      layers:[layer(base+240,base+860,0.034,5,3780,1420,0.92)] },
    winter:{ sun:[161,17], exposure:0.38, warmth:-0.52, snowCover:0.81,
      layers:[high ? layer(base+235,base+900,0.043,4.7,-424,1020,0.92,0.53)
        : layer(base+235,base+1050,0.11,4.1,-424,1020)] },
    dusk:low ? {
      sun:[276,1.65], exposure:1.75, warmth:-0.25, daylight:0.89, night:0.48,
      direct:0.85,diffuse:1,layers:[layer(base+160,base+880,0.118,4.2,-720,1480)],
    } : {
      sun:high?[259,1.74]:[251,1.51], exposure:high?2.19:2.06, warmth:-0.55, saturation:0.83,
      daylight:0.91, night:0.67, direct:1.04, diffuse:high?5.72:4.6,
      layers:high ? [wisps(140,330,0.127,0.12,4120,-270,0.4),wisps(630,370,0.074,0.055,-1190,3700,0.27)]
        : [wisps(140,330,0.17,0.12,7520,-2170,0.4),wisps(630,370,0.16,0.055,2210,1800,0.27)],
    },
  };
  const { sun,exposure,warmth=-0.16,saturation=0.82,daylight=1,night=0,wetness=0.07,...medium } = options[mode];
  const season = seasonOf(mode);
  return { exposure,warmth,saturation, environment:{
    sunAzimuth:sun[0]*rad, sunElevation:sun[1]*rad, daylight, night, wetness,
    seasons:{spring:0,summer:0,autumn:0,winter:0,[season]:1},
    medium:{...common,...medium},
  } };
}

export function frame(land,mode,view,time,aspect=16/9,reset=false) {
  const { azimuth,pitch,vertical,x=0,y=0 } = view;
  const eye=observer(land.site,land.mesh,x,y), a=azimuth*rad, p=pitch*rad;
  const reach=land.key==='gladyszow' ? 510 : 20;
  const target=[eye[0]+reach*Math.sin(a)*Math.cos(p),eye[1]+reach*Math.cos(a)*Math.cos(p),eye[2]+reach*Math.sin(p)];
  const { exposure,warmth,saturation,environment }=atmosphere(land.key,mode,time);
  environment.medium.reset=reset;
  return stageFrame({
    aspect,time,eye,target,fovY:vertical*rad,blur:0,near:land.key==='gladyszow'?6:0.85,far:64000,
    environment, effects:{
      sky:1,srgbInput:true,tilt:0,exposure,warmth,saturation,agx:true,wireAa:true,
      lut:mode==='cumulus' && land.key==='carynska' ? 1 : 0,
      shadowRange:2250,nearShadowRange:land.key==='gladyszow'?940:40,softShadows:0.72,
      groundVariation:mode==='winter' && land.key==='carynska' ? 0.62 : 1,
      groundContact:0.88,crownShading:1,surfaceDetail:true,precipitation:5,
      reflections:mode==='clearing' && land.key==='carynska' ? 0.025 : 0.74,waves:0.12,
    },
  });
}
